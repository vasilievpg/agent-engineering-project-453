import assert from 'node:assert/strict';
import { scenario } from '../spec/scenario.ts';
import { failedSearch, investigateSearch } from './search.ts';

scenario('Report the failed search without proposing a repair')
  .covers('INV-01')
  .given(() => failedSearch({ github: true }))
  .when(investigateSearch)
  .then(({ run, requests }) => {
    assert.equal(run.mode, 'mock');
    assert.equal(run.stop, 'ISSUE_OPENED');
    assert.deepEqual(requests.map(r => r.path), ['/issues']);
    assert.ok(requests[0].body.includes(run.incidentKey));
    assert.match(requests[0].body, /event:search-1/);
    assert.match(requests[0].body, /source:src\/search.ts:1-1:[a-f0-9]+/);
    assert.deepEqual(run.trace.map(call => call.name), ['read_event', 'read_file']);
  });

scenario('Return the report without a GitHub destination')
  .covers('INV-02')
  .given(() => failedSearch({ github: false }))
  .when(investigateSearch)
  .then(({ run, requests }) => {
    assert.equal(run.stop, 'INVESTIGATED');
    assert.equal(run.report?.title, 'Search failed');
    assert.deepEqual(run.report.facts[0].refs, ['event:search-1']);
    assert.deepEqual(requests, []);
  });

scenario('Reject a fact that cites a file the agent never read')
  .covers('INV-03')
  .given(() => failedSearch({ github: true, model: 'invented reference' }))
  .when(investigateSearch)
  .then(({ run, requests }) => {
    assert.ok(run.validationErrors.includes('UNKNOWN_EVIDENCE'));
    assert.equal(run.report, undefined);
    assert.deepEqual(requests, []);
  });

scenario('Stop a model that keeps reading the same event')
  .covers('INV-04')
  .given(() => failedSearch({ github: true, model: 'loop', maxToolCalls: 2 }))
  .when(investigateSearch)
  .then(({ run, requests }) => {
    assert.equal(run.stop, 'TOOL_BUDGET');
    assert.deepEqual(run.trace.map(call => call.name), ['read_event', 'read_event']);
    assert.equal(run.calls, 2);
    assert.deepEqual(requests, []);
  });
