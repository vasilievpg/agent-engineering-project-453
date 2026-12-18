import { mkdirSync, writeFileSync } from 'node:fs';
import { OpenAIChatCompletionsModel } from '@openai/agents';
import OpenAI from 'openai';
import { loadShop } from './shop.ts';
import { githubTarget, publishIssue } from './github.ts';
import { investigate } from './investigate.ts';

async function main() {
  const [shop, eventId, flag, repository, ...extra] = process.argv.slice(2);
  if (flag !== undefined && (flag !== '--publish' || !repository || extra.length)) throw new Error('Invalid arguments');
  if (!shop || !eventId) throw new Error('Missing shop or event ID');
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error('Missing key');
  const model = process.env.MODEL_ID ?? 'openai/gpt-4.1-mini';
  const { event, files } = loadShop(shop, eventId);
  const target = repository ? githubTarget(shop, repository, event.release) : undefined;
  const client = new OpenAI({
    apiKey, baseURL: 'https://openrouter.ai/api/v1', maxRetries: 0, timeout: 30000,
    logLevel: 'off', fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }),
  });
  const live = new OpenAIChatCompletionsModel(client, model);
  const run = await investigate({
    event, files, live, github: target ?? false,
    config: { maxModelCalls: 9, maxTurns: 9, maxToolCalls: 12, timeoutMs: 90000 },
  }, async request => {
    if (!target) throw new Error('Publication disabled');
    try { return await publishIssue(target, request); } catch {
      console.error('Cannot confirm publication. Check GitHub before you retry with the saved report.');
      process.exitCode = 1;
      return undefined;
    }
  });
  const trace = run.trace.map(({ name, result }) => ({
    name, ok: result.ok, evidence: result.ok ? result.evidence.map(e => e.id) : [],
    error: !result.ok ? result.error : undefined,
  }));
  const record = {
    model, mode: run.mode, stop: run.stop, release: event.release, eventId,
    incidentKey: run.incidentKey, turns: run.turns, calls: run.calls, validationErrors: run.validationErrors,
    trace, report: run.report, publication: 'publication' in run ? run.publication : undefined,
  };
  const output = `reports/${eventId}-${Date.now()}.json`;
  mkdirSync('reports', { recursive: true, mode: 0o700 });
  writeFileSync(output, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  console.log(run.mode, run.stop, run.turns, 'model calls,', run.calls, 'tool calls.', output);
  if (record.publication) console.log(record.publication);
  else if (run.stop !== 'INVESTIGATED') process.exitCode = 1;
}

main().catch(error => {
  const status = error instanceof OpenAI.APIError ? `OpenRouter HTTP ${error.status ?? 'connection error'}` : error.name;
  console.error(`Investigation failed (${status}). Check the local event, shop revision, provider settings and GitHub access.`);
  process.exitCode = 1;
});
