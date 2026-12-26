import assert from 'node:assert/strict';
import { scenario } from '../spec/scenario.ts';
import { incidentKey, readTool } from '../src/evidence.ts';
import type { Reply } from '../src/scripted.ts';
import { checkDiagnosis, inspect, shop, type Case } from './diagnosis.ts';

// Only the offline replay supplies model decisions. The Runner must obtain every cited ID again.
function replay(example: Case, premature = false) {
  const { event, files } = shop(example);
  const replies: Reply[] = [];
  function read(name: string, args: Record<string, unknown> = {}) {
    replies.push({ calls: [{ id: String(replies.length), name, arguments: args }] });
    const result = readTool(event, files, name, args);
    assert.ok(result.ok);
    return result.evidence.map(item => item.id);
  }
  const eventRefs = read('read_event');
  read('list_files');
  const order = example === 'order';
  const handler = read('read_file', { path: order ? 'src/checkout.ts' : 'src/lookup.ts' });
  const base = {
    incidentKey: incidentKey(event), title: 'Request failed',
    facts: [
      { claim: event.exception.values[0].value, refs: eventRefs },
      { claim: order ? 'The handler calls trim on an optional coupon without a guard.'
        : 'The search handler throws if term is absent.', refs: handler },
    ],
    hypotheses: [], questions: [], decision: 'repair', action: 'Correct the input handling.',
  };
  if (order) {
    replies.push({ calls: [], report: base });
    return replies;
  }
  const form = read('read_file', { path: 'public/form.js' });
  const cause = 'The form uses lookup, which sends text instead of the required term.';
  function propose(builder: string[]) {
    replies.push({ calls: [], report: {
      ...base, facts: [...base.facts, { claim: cause, refs: [...form, ...builder, ...handler] }],
    } });
  }
  if (premature) {
    const unrelated = example === 'missing'
      ? read('read_file', { path: 'public/history.js' })
      : read('read_file', { path: 'public/transport.js', from: 1, to: 1 });
    propose(unrelated);
  }
  if (example === 'search') {
    propose(read('read_file', { path: 'public/transport.js', from: 2, to: 2 }));
  } else {
    replies.push({ calls: [], report: {
      ...base, decision: 'needs_context', questions: ['Which parameter does lookup send?'],
      hypotheses: [{ claim: 'The form may omit term.', refs: [...form, ...handler], check: 'Inspect the URL from lookup.' }],
      action: 'Obtain the missing request builder from this release.',
    } });
  }
  return replies;
}

scenario('Link the form and URL builder to the failing search handler')
  .covers('INV-05')
  .given(() => replay('search'))
  .when(replies => inspect('search', { replies }))
  .then(checkDiagnosis);

scenario('Explain an unchecked optional order field without a client read')
  .covers('INV-05')
  .given(() => replay('order'))
  .when(replies => inspect('order', { replies }))
  .then(checkDiagnosis);

scenario('Reject a reference to the same builder range with different content')
  .covers('INV-03')
  .given(() => {
    const replies = replay('search');
    const { event, files } = shop('search');
    const path = 'public/transport.js';
    const previous = readTool(event, { ...files, [path]: files[path].replace('?text=', '?term=') },
      'read_file', { path, from: 2, to: 2 });
    assert.ok(previous.ok);
    const report = replies.at(-1)!.report as { facts: { refs: string[] }[] };
    report.facts.at(-1)!.refs = [previous.evidence[0].id];
    return replies;
  })
  .when(replies => inspect('search', { replies }, true))
  .then(({ run, requests }) => {
    assert.ok(run.validationErrors.includes('UNKNOWN_EVIDENCE'));
    assert.equal(run.report, undefined);
    assert.deepEqual(requests, []);
  });

scenario('Obtain the builder line before accepting a diagnosis that cites only its neighbour')
  .covers('INV-06')
  .given(() => replay('search', true))
  .when(replies => inspect('search', { replies }))
  .then(checkDiagnosis);

scenario('Do not publish a diagnosis based on a different route when the builder is missing')
  .covers('INV-06')
  .given(() => replay('missing', true))
  .when(replies => inspect('missing', { replies }, true))
  .then(checkDiagnosis);

scenario('Return the open question and a check instead of publishing a hypothesis')
  .covers('INV-06')
  .given(() => replay('missing'))
  .when(replies => inspect('missing', { replies }, true))
  .then(result => {
    checkDiagnosis(result);
    assert.ok(result.run.report?.hypotheses.length);
  });
