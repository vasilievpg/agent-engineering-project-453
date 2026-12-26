import { mkdirSync, writeFileSync } from 'node:fs';
import { OpenAIChatCompletionsModel } from '@openai/agents';
import OpenAI from 'openai';
import { InputError, liveInput } from './live-input.ts';
import { publishIssue } from './github.ts';
import { investigate } from './investigate.ts';

async function main() {
  const input = liveInput(process.argv.slice(2));
  const { event, files, target, model, config, apiKey, baseURL } = input;
  const eventId = event.event_id;
  if (!apiKey) throw new InputError('Set the API key for the selected provider.');
  const client = new OpenAI({
    apiKey, baseURL, maxRetries: 0, timeout: 30000,
    logLevel: 'off', fetch: (url, init) => fetch(url, { ...init, redirect: 'error' }),
  });
  const live = new OpenAIChatCompletionsModel(client, model);
  const run = await investigate({
    event, files, live, github: target ?? false,
    config,
  }, async request => {
    if (!target) throw new Error('Publication disabled');
    try { return await publishIssue(target, request); } catch {
      console.error('Cannot confirm publication. Check GitHub before you retry with the saved report.');
      process.exitCode = 1;
      return undefined;
    }
  });
  const trace = run.trace.map(({ origin, name, result }) => ({
    origin, name, ok: result.ok, evidence: result.ok ? result.evidence.map(e => e.id) : [],
    error: !result.ok ? result.error : undefined,
  }));
  const record = {
    phase: 'investigate', baseSha: event.release, model, mode: run.mode, stop: run.stop, release: event.release, eventId,
    incidentKey: run.incidentKey, turns: run.turns, calls: run.calls, validationErrors: run.validationErrors,
    trace, report: run.report, publication: 'publication' in run ? run.publication : undefined,
  };
  const output = `reports/${eventId}-${Date.now()}.json`;
  mkdirSync('reports', { recursive: true, mode: 0o700 });
  writeFileSync(output, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
  console.log(run.mode, run.stop, run.turns, 'model calls,', run.calls, 'tool calls.', output);
  if (record.publication) {
    console.log(record.publication);
    if ('saveState' in input) input.saveState(record.publication);
  } else if (run.stop !== 'INVESTIGATED') process.exitCode = 1;
}

main().catch(error => {
  if (error instanceof InputError) {
    console.error(error.message);
    process.exitCode = 1;
    return;
  }
  const status = error instanceof OpenAI.APIError ? `Provider HTTP ${error.status ?? 'connection error'}` : error.name;
  console.error(`Investigation failed (${status}). Check the local event, shop revision, provider settings and GitHub access.`);
  process.exitCode = 1;
});
