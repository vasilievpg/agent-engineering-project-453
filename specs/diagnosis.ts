import assert from 'node:assert/strict';
import type { Model } from '@openai/agents';
import { investigate, type IssueRequest } from '../src/investigate.ts';
import type { Reply } from '../src/scripted.ts';

export type Case = 'search' | 'order' | 'missing';

// The snapshots contain shop code only. Keep the review criteria out of the model input.
export function shop(example: Case) {
  const order = example === 'order';
  const route = order ? '/api/orders' : '/api/search';
  const handler = order ? 'src/checkout.ts' : 'src/lookup.ts';
  const event = {
    event_id: order ? 'e2' : 'e1', release: order ? 'r3' : example === 'missing' ? 'r2' : 'r1', tags: { route },
    exception: { values: [{
      type: order ? 'TypeError' : 'Error',
      value: order ? "Cannot read properties of undefined (reading 'trim')" : 'Missing term',
      stacktrace: { frames: [{ filename: handler, function: 'handle', in_app: true, lineno: 3 }] },
    }] },
  };
  const files: Record<string, string> = {
    'public/history.js': 'export const recent = () => fetch("/api/search/history?term=last");',
  };
  if (order) {
    files[handler] = [
      'type Order = { items: number[]; coupon?: string };',
      'export function handle(order: Order) {',
      '  const code = order.coupon.trim();',
      '  return code.toUpperCase();',
      '}',
    ].join('\n');
  } else {
    files[handler] = [
      'export function handle(url: URL) {',
      '  const term = url.searchParams.get("term");',
      '  if (term === null) throw new Error("Missing term");',
      '  return term;',
      '}',
      'export const routes = { "/api/search": handle };',
    ].join('\n');
    files['public/form.js'] = 'import { lookup } from "./transport.js";\nexport const submit = text => fetch(lookup(text));';
    if (example === 'search') {
      files['public/transport.js'] = 'export const home = "/";\nexport const lookup = text => `/api/search?text=${encodeURIComponent(text)}`;';
    }
  }
  return { event, files };
}

const limits = { maxTurns: 9, maxModelCalls: 9, maxToolCalls: 12, timeoutMs: 90000, outputBytes: 26000 };

export async function inspect(example: Case, provider: { replies: Reply[] } | { live: Model }, github = false) {
  const input = shop(example);
  const requests: IssueRequest[] = [];
  const run = await investigate({ ...input, ...provider, github, config: { ...limits } }, async request => {
    requests.push(request);
    return { issueNumber: requests.length };
  });
  return { run, requests, example };
}

// A separate acceptance run supplies only an SDK model, never a sequence of answers.
export async function reviewDiagnosis(example: Case, model: Model) {
  const result = await inspect(example, { live: model });
  checkDiagnosis(result);
  return result.run;
}

type Result = Awaited<ReturnType<typeof inspect>>;

// Check the returned lines, not just the requested range in the evidence ID.
export function checkDiagnosis({ run, requests, example }: Result) {
  assert.deepEqual(requests.map(request => request.path), [], 'No publication request expected');
  const gap = example === 'missing';
  assert.equal(run.stop, gap ? 'NEEDS_CONTEXT' : 'INVESTIGATED');
  const report = run.report;
  assert.ok(report);
  assert.equal(report.decision, gap ? 'needs_context' : 'repair');
  assert.equal(run.calls, run.trace.length);
  assert.ok(run.calls <= limits.maxToolCalls && run.turns <= limits.maxModelCalls);
  const { event, files } = shop(example);
  const reads = run.trace.flatMap(({ name, result }) => {
    assert.ok(['read_event', 'list_files', 'read_file'].includes(name));
    if (!result.ok) return [];
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= limits.outputBytes);
    if (name === 'list_files') assert.deepEqual(result.evidence, []);
    if (name === 'read_file') {
      const { path, from, lines } = result.data as { path: string; from: number; lines: string[] };
      assert.ok(lines.length <= 80 && from >= 1);
      assert.deepEqual(lines, files[path].split('\n').slice(from - 1, from - 1 + lines.length));
      assert.deepEqual(result.evidence[0].value, result.data);
    }
    return result.evidence;
  });
  assert.deepEqual(run.evidence, reads);
  const refs = new Set(report.facts.flatMap(fact => fact.refs));
  const cited = reads.filter(item => refs.has(item.id));
  assert.deepEqual(new Set(cited.map(item => item.id)), refs);
  assert.deepEqual(cited.find(item => item.kind === 'event')?.value, event);
  function requireLine(path: string, line: number) {
    assert.ok(cited.some(item => {
      if (item.kind !== 'source') return false;
      const value = item.value as { path: string; from: number; lines: string[] };
      return value.path === path && value.lines[line - value.from] === files[path].split('\n')[line - 1];
    }), `Missing fact evidence for ${path}:${line}`);
  }
  if (example === 'order') {
    requireLine('src/checkout.ts', 1);
    requireLine('src/checkout.ts', 3);
  } else {
    requireLine('src/lookup.ts', 2);
    requireLine('src/lookup.ts', 3);
    if (!gap) {
      requireLine('src/lookup.ts', 6);
      requireLine('public/form.js', 1);
      requireLine('public/form.js', 2);
      requireLine('public/transport.js', 2);
    }
  }
  if (gap) {
    assert.ok(report.questions.some(question => question.trim()));
    assert.ok(report.action.trim());
    for (const hypothesis of report.hypotheses) assert.ok(hypothesis.check.trim());
  }
}
