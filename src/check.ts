import { config } from './limits.ts';
import { z } from 'zod';
import { incidentKey, sha256, type ReadResult } from './evidence.ts';
import { allowedRepository, ensureIssue } from './github.ts';
import { eventSchema, ingest } from './ingest.ts';
import { investigate } from './investigate.ts';
import { issueRequest, validate, type IssueRequest } from './report.ts';
import { InputError, prepareState, saveReport } from './state.ts';
import { reproduce } from './reproduce.ts';
import { workspace } from './workspace.ts';
import { openShop, repositorySchema, snapshot } from './repository.ts';

const call = z.object({ id: z.string(), name: z.string(), arguments: z.record(z.string(), z.unknown()) });
const model = z.object({ provider: z.literal('scripted'), replies: z.array(z.object({
  calls: z.array(call), report: z.unknown().optional(),
})) });
const github = z.object({ repository: z.string(), apiBase: z.string().optional() });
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
function simulator({ repository, apiBase }: z.infer<typeof github>) {
  if (!allowedRepository(repository) || !apiBase) return;
  const base = apiBase.replace(/\/$/, '');
  const configured = process.env.MOCK_GITHUB_URL?.replace(/\/$/, '');
  const local = /^http:\/\/(?:127\.0\.0\.1|localhost):\d+(?:\/api\/v3)?$/.test(base);
  if (!base || (configured !== undefined ? base !== configured : !local)) return;
  return (request: IssueRequest) => ensureIssue(request, async (query, data) => {
    const response = await fetch(`${base}/repos/${repository}/issues${query}`, {
      method: data ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('GitHub simulator error');
    return response.json();
  });
}

export async function check(body: Record<string, unknown>, defaultPhase = 'reproduce') {
  const operation = body.operation;
  if (operation === 'ingest') {
    const input = z.object({ events: z.string(), filters: z.object({ runId: z.string().optional(), release: z.string().optional() }).optional() }).parse(body);
    return ingest(input.events, input.filters);
  }
  if (operation === 'publish_issue') {
    const input = publicationInput.parse(body);
    const send = simulator(input.github);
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
  const input = runInput.parse(operation === 'run' ? body.input : body);
  const { event, model, config } = input;
  if (operation === 'run' && (input.phase ?? 'repair') === 'repair') {
    return reproduce({ repository: input.repository, config, event, replies: model.replies, dryRun: input.dryRun },
      (input.phase ?? defaultPhase) === 'repair');
  }
  const shop = snapshot(input.repository, event.release);
  if (!shop.files) return operation === 'run' && shop.error === 'SOURCE_REF_MISMATCH' ? { stop: shop.error } : { error: shop.error };
  if (operation === 'run' && input.phase !== 'investigate') return { error: 'UNSUPPORTED_PHASE' };
  const destination = operation === 'run' && !input.dryRun ? input.github : undefined;
  const send = destination && simulator(destination);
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
