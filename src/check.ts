import { config } from './limits.ts';
import { z } from 'zod';
import { incidentKey, sha256, type ReadResult } from './evidence.ts';
import { ensureIssue } from './github.ts';
import { eventSchema, ingest } from './ingest.ts';
import { investigate } from './investigate.ts';
import { issueRequest, validate, type IssueRequest } from './report.ts';
import { InputError, prepareState, saveReport } from './state.ts';
import { simulatorApi, simulatorEndpoint, refresh } from './publication.ts';
import { reproduce } from './reproduce.ts';
import { workspace } from './workspace.ts';
import { openShop, repositorySchema, snapshot } from './repository.ts';

const call = z.object({ id: z.string(), name: z.string(), arguments: z.record(z.string(), z.unknown()) });
const model = z.object({ provider: z.literal('scripted'), replies: z.array(z.object({
  calls: z.array(call), report: z.unknown().optional(),
})) });
const github = z.object({ repository: z.string(), apiBase: z.string().optional(), base: z.string().optional(), ciTimeoutMs: z.int().min(0).max(600000).optional() });
const source = z.object({ event: eventSchema, repository: repositorySchema, config: config.prefault({}) });
const runInput = source.extend({
  model, phase: z.string().optional(), github: github.optional(),
  statePath: z.string().min(1).optional(), dryRun: z.boolean().optional(),
});
const publicationInput = z.object({
  report: z.unknown(), incidentKey: z.string().min(1), github,
  evidence: z.array(z.object({ id: z.string(), kind: z.enum(['event', 'source']), value: z.unknown() })),
});

// The check server can only talk to a simulator. It never uses the CLI's GitHub credentials.
function simulator(target: z.infer<typeof github>, peer?: string) {
  const { repository } = target;
  const base = simulatorEndpoint(target, peer);
  if (!base) return;
  return (request: IssueRequest) => ensureIssue(request, async (query, data) => {
    const response = await fetch(`${base}/repos/${repository}/issues${query}`, {
      method: data ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('GitHub simulator error');
    return response.json();
  });
}

export async function check(body: Record<string, unknown>, defaultPhase = 'reproduce', peer?: string) {
  const operation = body.operation;
  if (operation === 'ingest') {
    const input = z.object({ events: z.string(), filters: z.object({ runId: z.string().optional(), release: z.string().optional() }).optional() }).parse(body);
    return ingest(input.events, input.filters);
  }
  if (operation === 'publish_issue') {
    const input = publicationInput.parse(body);
    const send = simulator(input.github, peer);
    if (!send) return { error: 'GITHUB_TARGET_DENIED' };
    const report = validate(JSON.stringify(input.report), input.incidentKey, input.evidence);
    if (typeof report === 'string') return { error: report };
    if (report.decision === 'needs_context') return { error: 'NEEDS_CONTEXT' };
    return send(issueRequest(report, input.evidence));
  }
  if (operation === 'tools') {
    const input = source.extend({ calls: z.array(call) }).parse(body);
    if (input.calls.length > input.config.maxToolCalls) return { error: 'TOOL_BUDGET' };
    const deadline = performance.now() + input.config.timeoutMs;
    using copy = openShop(input.repository, input.event.release);
    if (!copy.files) return { error: copy.error };
    const shop = workspace(copy, input.event, input.config.outputBytes);
    const results: ReadResult[] = [];
    for (const { name, arguments: args } of input.calls) results.push(await shop.execute(name, args, deadline));
    if (!shop.intact()) return { error: 'PROTECTED_CHANGE' };
    return { results, baseSha: copy.baseSha, changedFiles: shop.changes() };
  }
  if (operation !== 'investigate' && operation !== 'run') return { error: 'UNKNOWN_OPERATION' };
  const start = Date.now();
  if (operation === 'run' && z.object({phase:z.literal('ci')}).safeParse(body.input).success) {
    const input=runInput.omit({model:true}).parse(body.input);
    if(!input.statePath)return {stop:'STATE_PR_REQUIRED',modelCalls:0};
    const api=input.github && simulatorApi(input.github, peer);
    if(!api || !input.github || input.dryRun)return {stop:'GITHUB_TARGET_DENIED',modelCalls:0};
    if(input.repository.ref && input.repository.ref!==input.event.release)return {stop:'STATE_INPUT_MISMATCH',modelCalls:0};
    try {
      return await refresh({target:input.github,api,statePath:input.statePath},
        {incidentKey:incidentKey(input.event),release:input.event.release});
    } catch(error){if(error instanceof InputError)return {stop:error.message,modelCalls:0};throw error;}
  }
  const input = runInput.parse(operation === 'run' ? body.input : body);
  const { event, model, config } = input;
  if (input.repository.ref !== undefined && input.repository.ref !== event.release)
    return operation === 'run' ? { stop: 'SOURCE_REF_MISMATCH' } : { error: 'SOURCE_REF_MISMATCH' };
  if (operation === 'run' && (input.phase ?? 'repair') === 'repair') {
    const target = !input.dryRun && input.github;
    const api = target && simulatorApi(target, peer);
    if(target && !api)return {stop:'GITHUB_TARGET_DENIED'};
    const publicationRun = target && api ? {target,api,statePath:input.statePath,filesSnapshot:!!input.repository.files} : undefined;
    try {
      return await reproduce({repository:input.repository,config,event,replies:model.replies,dryRun:input.dryRun,publicationRun},
        !!publicationRun || (input.phase ?? defaultPhase) === 'repair');
    } catch(error){if(error instanceof InputError)return {stop:error.message};throw error;}
  }
  const shop = snapshot(input.repository, event.release);
  if (!shop.files) return operation === 'run' && shop.error === 'SOURCE_REF_MISMATCH' ? { stop: shop.error } : { error: shop.error };
  if (operation === 'run' && input.phase !== 'investigate') return { error: 'UNSUPPORTED_PHASE' };
  const destination = operation === 'run' && !input.dryRun ? input.github : undefined;
  const send = destination && simulator(destination, peer);
  if (destination && !send) return { stop: 'GITHUB_TARGET_DENIED' };
  let saveState;
  if (operation === 'run' && input.statePath && !input.dryRun) {
    try {
      saveState = prepareState(input.statePath, {
        repository: input.github?.repository ?? input.repository.url ?? 'files',
        incidentKey: incidentKey(event), release: event.release, baseSha: shop.baseSha,
      });
    } catch (error) {
      if (error instanceof InputError) return { stop: error.message };
      throw error;
    }
  }
  const stage = await investigate({ event, files: shop.files, replies: model.replies, config, github: Boolean(send) },
    send ?? (async () => { throw new Error('Publication disabled'); }));
  const { stop: outcome, ...result } = stage;
  const investigation = { ...result, stop: stage.report ? 'COMPLETE' : outcome };
  if (operation === 'investigate') return investigation;
  const publication = 'publication' in stage ? stage.publication : undefined;
  if (publication) saveState?.(publication);
  const stop = input.dryRun && outcome === 'INVESTIGATED' ? 'DRY_RUN' : outcome;
  const reportPath = stop === 'DRY_RUN' ? saveReport({
    phase: input.phase, stop, incidentKey: stage.incidentKey, release: event.release,
    baseSha: shop.baseSha, report: stage.report,
  }) : undefined;
  return {
    mode: 'mock', model: model.provider, incidentKey: stage.incidentKey, baseSha: shop.baseSha,
    stop, investigation, publication, reportPath,
    durationMs: Date.now() - start, configHash: sha256(JSON.stringify(config)), inputHash: sha256(JSON.stringify(input)), toolsHash: stage.toolsHash,
  };
}
