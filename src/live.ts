import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { OpenAIChatCompletionsModel } from '@openai/agents';
import OpenAI from 'openai';
import { z } from 'zod';
import { investigate } from './investigate.ts';

// Project only the fields needed for diagnosis. Exclude headers, users and SDK context.
const frame = z.object({
  filename: z.string(), function: z.string().optional(), lineno: z.number().optional(), in_app: z.boolean().optional(),
});
const eventSchema = z.object({
  event_id: z.string().regex(/^[a-f0-9]{32}$/), release: z.string().regex(/^[a-f0-9]{40}$/),
  tags: z.object({ route: z.string() }),
  exception: z.object({ values: z.array(z.object({
    type: z.string(), value: z.string(), stacktrace: z.object({
      frames: z.array(frame).transform(frames => frames.filter(f => f.in_app)),
    }),
  })).min(1) }),
});

// Read regular source blobs from the recorded commit, not the current working tree.
function shopFiles(shop: string, revision: string) {
  const git = (...args: string[]) => execFileSync('git', ['--no-replace-objects', '-C', shop, ...args], {
    encoding: 'utf8', env: { PATH: process.env.PATH, GIT_NO_LAZY_FETCH: '1' }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (git('rev-parse', '--verify', `${revision}^{commit}`).trim() !== revision) throw new Error('Revision mismatch');
  const files: Record<string, string> = {};
  for (const entry of git('ls-tree', '-rlz', revision, '--', 'src', 'public').split('\0')) {
    const match = /^100(?:644|755) blob ([a-f0-9]+) +(\d+)\t((?:src|public)\/[\w./-]+\.[jt]s)$/.exec(entry);
    if (!match || Number(match[2]) > 128000 || /\/(?:\.|node_modules\/)/.test(match[3])) continue;
    files[match[3]] = git('cat-file', 'blob', match[1]);
  }
  if (!Object.keys(files).length) throw new Error('No shop sources');
  return files;
}

async function main() {
  const [shop, eventId] = process.argv.slice(2);
  if (!shop || !eventId) throw new Error('Missing shop or event ID');
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error('Missing key');
  const model = process.env.MODEL_ID ?? 'openai/gpt-4.1-mini';
  const raw = readFileSync(`${shop}/var/events.jsonl`, 'utf8').trim().split('\n')
    .map(line => JSON.parse(line)).find(item => item.event_id === eventId);
  const event = eventSchema.parse(raw);
  const files = shopFiles(shop, event.release);
  const client = new OpenAI({
    apiKey, baseURL: 'https://openrouter.ai/api/v1', maxRetries: 0, timeout: 30000,
    logLevel: 'off', fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }),
  });
  const live = new OpenAIChatCompletionsModel(client, model);
  const run = await investigate({
    event, files, live, github: false,
    config: { maxModelCalls: 9, maxTurns: 9, maxToolCalls: 12, timeoutMs: 90000 },
  }, async () => { throw new Error('Publication disabled'); });
  const trace = run.trace.map(({ name, result }) => ({
    name, ok: result.ok, evidence: result.ok ? result.evidence.map(e => e.id) : [],
    error: !result.ok ? result.error : undefined,
  }));
  const record = {
    model, mode: run.mode, stop: run.stop, release: event.release, eventId,
    incidentKey: run.incidentKey, turns: run.turns, calls: run.calls, validationErrors: run.validationErrors,
    trace, report: run.report,
  };
  const output = `reports/${eventId}-${Date.now()}.json`;
  mkdirSync('reports', { recursive: true, mode: 0o700 });
  writeFileSync(output, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  console.log(run.mode, run.stop, run.turns, 'model calls,', run.calls, 'tool calls.', output);
  if (run.stop !== 'INVESTIGATED') process.exitCode = 1;
}

main().catch(error => {
  const status = error instanceof OpenAI.APIError ? `OpenRouter HTTP ${error.status ?? 'connection error'}` : error.name;
  console.error(`Investigation failed (${status}). Check the local event, shop revision and provider settings.`);
  process.exitCode = 1;
});
