import assert from 'node:assert/strict';
import type { Model } from '@openai/agents';
import { scenario } from '../spec/scenario.ts';
import { investigate, type IssueRequest } from '../src/investigate.ts';
import { scriptedModel } from '../src/scripted.ts';
import { shop } from './diagnosis.ts';

function delivery(missing: boolean) {
  const files: Record<string, string> = {
    'src/router.ts': [
      'import { quote } from "./fees.ts";',
      'export function dispatch(req) {',
      '  const url = new URL(req.url);',
      '  if (req.method === "GET" && url.pathname === "/delivery") {',
      '    return quote(url.searchParams);',
      '  }',
      '}',
    ].join('\n'),
    'src/fees.ts': [
      'export function quote(params: URLSearchParams) {',
      '  const area = params.get("zone");',
      '  if (area === null) throw new Error("Missing zone");',
      '  return area;',
      '}',
    ].join('\n'),
    'public/widget.js': [
      'import { rate } from "./routes.js";',
      'async function send(options, target) {',
      '  return fetch(target, options);',
      '}',
      'export const submit = code => send({}, rate(code));',
    ].join('\n'),
    'public/routes.js': 'export const home = "/";',
    'public/archive.js': 'export const rate = () => "/delivery?area=old";',
  };
  if (!missing) files['public/routes.js'] += '\nexport const rate = code => `/delivery?area=${encodeURIComponent(code)}`;';
  const event = {
    event_id: 'delivery', release: missing ? 'r5' : 'r4', tags: { route: '/delivery' },
    exception: { values: [{ type: 'Error', value: 'Missing zone', stacktrace: { frames: [
      { filename: '/app/src/router.ts', in_app: true, lineno: 5, function: 'dispatch' },
      { filename: '/app/src/fees.ts', in_app: true, lineno: 3, function: 'quote' },
    ] } }] },
  };
  return { event, files };
}

// This SDK substitute cannot ask for files. It can only cite observations the agent supplies.
function reviewer(): Model {
  let attempt = 0;
  return {
    ...scriptedModel([]),
    async getResponse(request) {
      const first = typeof request.input === 'string' ? request.input : request.input[0];
      const text = typeof first === 'string' ? first : 'content' in first && first.content;
      assert.ok(typeof text === 'string' && text.startsWith('{'), 'No discovery observations reached the model');
      const { incidentKey, observations } = JSON.parse(text);
      type Observation = { ref: string; data: { lines?: string[] } };
      const sources: Observation[] = observations.filter((item: Observation) => item.data?.lines);
      const source = (pattern: RegExp) => sources.filter(item => item.data.lines!.some(line => pattern.test(line))).map(item => item.ref);
      const { data: event, ref } = observations.find((item: { name: string }) => item.name === 'read_event');
      const order = event.exception.values[0].type === 'TypeError';
      const facts = [{ claim: event.exception.values[0].value, refs: [ref] }];
      const gap = attempt++ > 0 && !source(/encodeURIComponent/).length && !order;
      if (order) facts.push({ claim: 'An optional coupon is trimmed without a guard.', refs: source(/coupon/) });
      else {
        facts.push({ claim: 'The route passes parameters to a handler that requires zone.', refs: source(/quote\(/) });
        facts.push({ claim: 'Submit passes the result of rate to the fetch wrapper.', refs: source(/function send/) });
        // Try the same named but unconnected builder first if the real one is missing.
        if (!gap) facts.push({ claim: 'The URL includes area instead of zone.', refs: source(/encodeURIComponent/).length ? source(/encodeURIComponent/) : source(/\/delivery\?area=/) });
      }
      return scriptedModel([{ calls: [], report: {
        incidentKey, title: 'Request failed', facts, decision: gap ? 'needs_context' : 'repair',
        questions: gap ? ['What does the imported rate return?'] : [], hypotheses: [],
        action: gap ? 'Obtain the rate implementation from this release.' : 'Correct the input handling.',
      } }]).getResponse(request);
    },
  };
}

const config = { maxTurns: 9, maxModelCalls: 9, maxToolCalls: 12, timeoutMs: 90000, outputBytes: 26000 };
async function discover(input: ReturnType<typeof delivery> | ReturnType<typeof shop>) {
  const requests: IssueRequest[] = [];
  const run = await investigate({ ...input, config, live: reviewer(), github: input.event.release === 'r5' }, async request => {
    requests.push(request);
    return { issueNumber: 1 };
  });
  return { run, requests, input };
}

function verify({ run, requests, input }: Awaited<ReturnType<typeof discover>>, stop: string) {
  assert.deepEqual(requests, []);
  assert.equal(run.stop, stop);
  assert.equal(run.calls, run.trace.length);
  assert.ok(run.calls <= config.maxToolCalls && run.turns <= config.maxModelCalls);
  assert.deepEqual(run.evidence, run.trace.flatMap(({ result }) => result.ok ? result.evidence : []));
  const report = run.report!;
  const refs = new Set(report.facts.flatMap(fact => fact.refs));
  const cited = run.evidence.filter(item => refs.has(item.id));
  assert.deepEqual(new Set(cited.map(item => item.id)), refs);
  assert.deepEqual(cited.find(item => item.kind === 'event')?.value, input.event);
  return (path: string, ...lines: number[]) => {
    for (const line of lines) assert.ok(cited.some(item => item.kind === 'source' && item.value.path === path &&
      item.value.lines[line - item.value.from] === input.files[path].split('\n')[line - 1]), `Missing ${path}:${line}`);
  };
}

scenario('Discover a request through a wrapper and a conditional route without a read script')
  .covers('INV-05').given(() => delivery(false)).when(discover).then(result => {
    const requireLines = verify(result, 'INVESTIGATED');
    requireLines('src/router.ts', 1, 3, 4, 5);
    requireLines('src/fees.ts', 1, 2, 3);
    requireLines('public/widget.js', 1, 2, 3, 5);
    requireLines('public/routes.js', 2);
    assert.equal(result.run.report?.decision, 'repair');
  });

scenario('Discover the optional field and server failure without reading client code')
  .covers('INV-05').given(() => shop('order')).when(discover).then(result => {
    verify(result, 'INVESTIGATED')('src/checkout.ts', 1, 3);
    assert.equal(result.run.report?.decision, 'repair');
    assert.ok(!result.run.trace.some(call => call.name === 'read_file' && JSON.stringify(call.args).includes('public/')));
  });

scenario('Reject a disconnected builder for the same route and request its missing implementation')
  .covers('INV-06').given(() => delivery(true)).when(discover).then(result => {
    const requireLines = verify(result, 'NEEDS_CONTEXT');
    requireLines('src/fees.ts', 2, 3);
    requireLines('public/widget.js', 1, 3, 5);
    assert.deepEqual(result.run.validationErrors, ['INVALID_REPORT']);
    assert.equal(result.run.report?.decision, 'needs_context');
    assert.match(result.run.report!.questions.join(' '), /rate/);
    assert.match(result.run.report!.action, /Obtain the rate implementation/);
    assert.ok(!result.run.report!.facts.some(fact => fact.claim.includes('instead of')));
  });
