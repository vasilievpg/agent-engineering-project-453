import { z } from 'zod';
import { readTool, sha256 } from './evidence.ts';
import { allowedRepository, ensureIssue } from './github.ts';
import { eventSchema, ingest } from './ingest.ts';
import { investigate } from './investigate.ts';
import { issueRequest, validate, type IssueRequest } from './report.ts';
import { repositorySchema, snapshot } from './repository.ts';

const call = z.object({ id: z.string(), name: z.string(), arguments: z.record(z.string(), z.unknown()) });
const model = z.object({ provider: z.literal('scripted'), replies: z.array(z.object({
  calls: z.array(call), report: z.unknown().optional(),
})) });
const config = z.object({
  maxTurns: z.int().nonnegative().max(100).default(25), maxToolCalls: z.int().nonnegative().max(200).default(50),
  maxModelCalls: z.int().nonnegative().max(100).default(40), timeoutMs: z.int().positive().max(600000).default(600000),
  outputBytes: z.int().positive().max(4 * 1024 * 1024).default(26000),
});
const github = z.object({ repository: z.string(), apiBase: z.string().optional() });
const source = z.object({ event: eventSchema, repository: repositorySchema, config: config.prefault({}) });
const runInput = source.extend({ model, phase: z.string().optional(), github: github.optional(), dryRun: z.boolean().optional() });
const publication = z.object({
  report: z.unknown(), incidentKey: z.string().min(1), github,
  evidence: z.array(z.object({ id: z.string(), kind: z.enum(['event', 'source']), value: z.unknown() })),
});

// The check server can only talk to a simulator. It never uses the CLI's GitHub credentials.
function simulator({ repository, apiBase }: z.infer<typeof github>) {
  if (!allowedRepository(repository) || !apiBase) return;
  const base = apiBase.replace(/\/$/, '');
  if (!/^http:\/\/(?:127\.0\.0\.1|localhost):\d+(?:\/api\/v3)?$/.test(base) && base !== process.env.MOCK_GITHUB_URL) return;
  return (request: IssueRequest) => ensureIssue(request, async (query, data) => {
    const response = await fetch(`${base}/repos/${repository}/issues${query}`, {
      method: data ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
    });
    if (!response.ok) throw new Error('GitHub simulator error');
    return response.json();
  });
}

export async function check(body: Record<string, unknown>) {
  const operation = body.operation;
  if (operation === 'ingest') {
    const input = z.object({ events: z.string(), filters: z.object({ runId: z.string().optional(), release: z.string().optional() }).optional() }).parse(body);
    return ingest(input.events, input.filters);
  }
  if (operation === 'publish_issue') {
    const input = publication.parse(body);
    const send = simulator(input.github);
    if (!send) return { error: 'GITHUB_TARGET_DENIED' };
    const report = validate(JSON.stringify(input.report), input.incidentKey, input.evidence);
    if (typeof report === 'string') return { error: report };
    return send(issueRequest(report, input.evidence));
  }
  if (operation === 'tools') {
    const input = source.extend({ calls: z.array(call) }).parse(body);
    const shop = snapshot(input.repository, input.event.release);
    if (!shop.files) return { error: shop.error };
    if (input.calls.length > input.config.maxToolCalls) return { error: 'TOOL_BUDGET' };
    const results = input.calls.map(({ name, arguments: args }) => readTool(input.event, shop.files, name, args, input.config.outputBytes));
    return { results, baseSha: shop.baseSha, changedFiles: {} };
  }
  if (operation !== 'investigate' && operation !== 'run') return { error: 'UNKNOWN_OPERATION' };
  const start = Date.now();
  const input = runInput.parse(operation === 'run' ? body.input : body);
  const { event, model, config } = input;
  const shop = snapshot(input.repository, event.release);
  if (!shop.files) return operation === 'run' && shop.error === 'SOURCE_REF_MISMATCH' ? { stop: shop.error } : { error: shop.error };
  if (operation === 'run' && input.phase !== 'investigate') return { error: 'UNSUPPORTED_PHASE' };
  const destination = operation === 'run' && !input.dryRun ? input.github : undefined;
  const send = destination && simulator(destination);
  if (destination && !send) return { stop: 'GITHUB_TARGET_DENIED' };
  const stage = await investigate({ event, files: shop.files, replies: model.replies, config, github: Boolean(send) },
    send ?? (async () => { throw new Error('Publication disabled'); }));
  const { stop, ...result } = stage;
  const investigation = { ...result, stop: stage.report ? 'COMPLETE' : stop };
  if (operation === 'investigate') return investigation;
  return {
    mode: 'mock', model: model.provider, incidentKey: stage.incidentKey, baseSha: shop.baseSha,
    stop, investigation, publication: 'publication' in stage ? stage.publication : undefined,
    durationMs: Date.now() - start, configHash: sha256(JSON.stringify(config)), inputHash: sha256(JSON.stringify(input)), toolsHash: stage.toolsHash,
  };
}
