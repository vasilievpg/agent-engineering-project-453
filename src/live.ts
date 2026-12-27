import { OpenAIChatCompletionsModel } from '@openai/agents';
import OpenAI from 'openai';
import { InputError, saveReport } from './state.ts';
import { liveInput } from './live-input.ts';
import { publishIssue } from './github.ts';
import { reproduce } from './reproduce.ts';
import { incidentKey } from './evidence.ts';
import { refresh } from './publication.ts';
import { investigate } from './investigate.ts';

async function main() {
  const input = liveInput(process.argv.slice(2));
  if(input.ci){
    const r=await refresh(input.ci,{incidentKey:incidentKey(input.event),release:input.event.release});
    console.log('ci',r.stop,'model calls',r.modelCalls);
    if(r.stop!=='PR_OPENED')process.exitCode=1;
    return;
  }
  const { event, model, config, apiKey, baseURL } = input;
  await input.publicationRun?.existing?.();
  const eventId = event.event_id;
  if (!apiKey) throw new InputError('Set the API key for the selected provider.');
  let requests=0;
  const client = new OpenAI({
    apiKey, baseURL, maxRetries: 0, timeout: 30000,
    logLevel: 'off', fetch: (url, init) => {
      if(requests>=config.maxModelCalls)throw new InputError('MODEL_BUDGET');
      requests++;
      return fetch(url, { ...init, redirect: 'error' });
    },
  });
  const live = new OpenAIChatCompletionsModel(client, model);
  if (input.reproduction) {
    const result = await reproduce({ event, config, repository: input.reproduction, live, dryRun: input.dryRun, publicationRun:input.publicationRun }, true);
    const path = saveReport({ ...result, model, requests, release: event.release, eventId });
    console.log(result.mode, result.stop, path);
    if (result.stop !== 'VERIFIED_LOCAL' && result.stop !== 'DRY_RUN' && result.stop !== 'PR_OPENED') process.exitCode = 1;
    return;
  }
  const { files, target } = input;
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
  const stop = input.dryRun && run.stop === 'INVESTIGATED' ? 'DRY_RUN' : run.stop;
  const record = {
    phase: 'investigate', baseSha: event.release, model, mode: run.mode, stop, release: event.release, eventId,
    incidentKey: run.incidentKey, turns: run.turns, calls: run.calls, validationErrors: run.validationErrors,
    trace, report: run.report, publication: 'publication' in run ? run.publication : undefined,
  };
  const output = saveReport(record);
  console.log(run.mode, stop, run.turns, 'model calls,', run.calls, 'tool calls.', output);
  if (record.publication) {
    console.log(record.publication);
    if ('saveState' in input) input.saveState?.(record.publication);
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
