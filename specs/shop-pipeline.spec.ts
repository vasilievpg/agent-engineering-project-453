import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { test } from 'node:test';
import { pipeline } from './shop-pipeline.ts';

test('PR-01: independent verification identifies the local commit and the published tree', async (t) => {
  const p = await pipeline(t);
  const r = await p.run();
  assert.equal(r.stop, 'PR_OPENED');
  assert.equal(r.baseSha, p.base);
  assert.match(r.localCommitSha, /^[a-f0-9]{40}$/);
  assert.equal(r.localCommitSha, r.verification.release);
  assert.ok(r.verification.passed);
  assert.notEqual(r.commitSha, r.localCommitSha);
  assert.equal(r.commitSha, r.publication.commitSha);
  assert.equal(p.git('rev-parse', r.commitSha + '^'), p.base);
  assert.equal(p.git('rev-parse', r.commitSha + '^{tree}'), r.treeSha);
  assert.equal(r.treeSha, r.publication.treeSha);
  assert.deepEqual(p.git('diff', '--name-only', p.base, r.commitSha).split('\n'), [
    'src/order.ts',
    'tests/no-code.test.ts',
  ]);
  for (const [path, content] of Object.entries(r.changedFiles))
    assert.equal(p.git('show', `${r.commitSha}:${path}`), String(content).trim());
  assert.equal(p.git('status', '--porcelain'), '');
  assert.equal(p.git('rev-parse', 'main'), p.base);
});
test('PR-02: a partial repair retains the issue but cannot publish', async (t) => {
  const p = await pipeline(t);
  p.mode.partial = true;
  const r = await p.run();
  assert.equal(r.stop, 'VERIFICATION_FAILED');
  assert.ok(r.checks.passed);
  assert.equal(r.verification.passed, false);
  assert.deepEqual(p.writes, ['issues']);
  assert.equal(p.state().publication.issueNumber, 42);
});
test('PR-02: deny a foreign destination, wrong base or different tree before creating a branch', async (t) => {
  const p = await pipeline(t);
  for (const [repository, base] of [
    ['other/shop', 'main'],
    ['hexlet-components/incident-lab', 'main'],
    ['example/shop', 'other'],
  ]) {
    assert.equal((await p.run({ github: { apiBase: p.apiBase, repository, base } })).stop, 'GITHUB_TARGET_DENIED');
  }
  assert.equal((await p.run({ repository: { url: p.shop, ref: '0'.repeat(40) } })).stop, 'SOURCE_REF_MISMATCH');
  p.mode.wrongBase = true;
  assert.equal((await p.run()).stop, 'SOURCE_REF_MISMATCH');
  assert.deepEqual(p.writes, []);
  p.mode.wrongBase = false;
  p.mode.wrongTree = true;
  assert.equal((await p.run()).stop, 'TREE_MISMATCH');
  assert.equal(p.branches.size, 0);
  assert.equal(p.pulls.length, 0);
  assert.equal(p.issues.length, 1);
});
test('PR-03: the review links the issue and explains evidence, limits and rollback', async (t) => {
  const p = await pipeline(t);
  const r = await p.run();
  assert.equal(r.stop, 'PR_OPENED');
  const [pr] = p.pulls;
  assert.equal(pr.base.ref, 'main');
  assert.notEqual(pr.head.ref, 'main');
  assert.equal(p.branches.get(pr.head.ref), r.commitSha);
  assert.equal(r.publication.branch, pr.head.ref);
  assert.match(pr.title, /^fix: /);
  assert.match(pr.body, /^Closes #42$/m);
  for (const fact of [
    p.base,
    r.treeSha,
    'optional coupon',
    'Allow orders',
    'AssertionError',
    'tests',
    'lint',
    '6/6',
    'Risk',
    'Limit',
    'Rollback',
    'data',
  ])
    assert.ok(pr.body.includes(fact), fact);
});
test('PR-04: restart and lost state recover the same issue, branch and PR', async (t) => {
  const p = await pipeline(t);
  const first = await p.run();
  assert.equal(first.stop, 'PR_OPENED');
  const writes = [...p.writes];
  await p.restart();
  for (const missing of [false, true]) {
    if (missing) rmSync(p.statePath);
    const r = await p.run();
    assert.equal(r.stop, 'PR_OPENED');
    assert.deepEqual(r.publication, first.publication);
    assert.equal(p.state().publication.commitSha, first.commitSha);
    assert.deepEqual(p.writes, writes);
  }
  const saved = readFileSync(p.statePath, 'utf8');
  const dry = await p.run({ dryRun: true });
  assert.equal(dry.stop, 'DRY_RUN');
  assert.ok(dry.verification.passed);
  assert.deepEqual(p.writes, writes);
  assert.equal(readFileSync(p.statePath, 'utf8'), saved);
});
test('PR-04: reconcile lost acknowledgements without a second create', async (t) => {
  const p = await pipeline(t);
  for (const path of ['issues', 'git/refs', 'pulls']) p.lost.add(path);
  const r = await p.run();
  assert.equal(r.stop, 'PR_OPENED');
  assert.equal(p.lost.size, 0);
  for (const path of ['issues', 'git/refs', 'pulls']) assert.equal(p.writes.filter((w) => w === path).length, 1);
  assert.equal(p.state().publication.prNumber, 7);
  assert.equal(p.pulls.length, 1);
});
test('PR-05: CI is separate from local checks, bound to the exact published SHA and recoverable', async (t) => {
  const p = await pipeline(t);
  p.mode.ci = 'failure';
  const r = await p.run();
  assert.equal(r.stop, 'CI_FAILED');
  assert.ok(r.checks.passed && r.verification.passed);
  assert.equal(r.publication.ciStatus, 'failure');
  assert.equal(r.publication.ciUrl, `https://example.invalid/ci/${r.commitSha}`);
  for (const [ci, stop] of [
    ['pending', 'CI_PENDING'],
    ['foreign', 'CI_PENDING'],
    ['unavailable', 'CI_FETCH_UNAVAILABLE'],
    ['success', 'PR_OPENED'],
  ]) {
    p.mode.ci = ci;
    const next = await p.run({ phase: 'ci' });
    assert.equal(next.stop, stop);
    assert.equal(next.publication.prUrl, r.publication.prUrl);
    assert.equal(p.state().publication.commitSha, r.commitSha);
    assert.equal(p.state().stop, stop);
  }
  const paths = p.queries.filter((q) => q.endsWith('check-runs'));
  assert.ok(paths.length >= 5);
  assert.ok(paths.every((q) => q === `commits/${r.commitSha}/check-runs`));
});
test('PR-06: phase ci validates identity then refreshes without model calls or external writes', async (t) => {
  const p = await pipeline(t);
  assert.equal((await p.run({ phase: 'ci' })).stop, 'STATE_PR_REQUIRED');
  p.mode.ci = 'pending';
  const start = await p.run();
  assert.equal(start.stop, 'CI_PENDING');
  const writes = [...p.writes];
  const queries = [...p.queries];
  const saved = readFileSync(p.statePath, 'utf8');
  const mismatch = await p.run({
    phase: 'ci',
    event: {
      event_id: 'other',
      release: 'other',
      tags: { route: '/api/cart' },
      exception: { values: [{ type: 'Error', value: 'cart' }] },
    },
  });
  assert.equal(mismatch.stop, 'STATE_INPUT_MISMATCH');
  assert.equal(readFileSync(p.statePath, 'utf8'), saved);
  assert.deepEqual(p.queries, queries);
  p.mode.ci = 'success';
  await p.restart();
  const done = await p.run({ phase: 'ci' });
  assert.equal(done.stop, 'PR_OPENED');
  assert.equal(done.modelCalls, 0);
  assert.equal(done.commitSha, start.commitSha);
  assert.equal(p.state().publication.ciStatus, 'success');
  assert.deepEqual(p.writes, writes);
});

test('PR-01: clean shop check rejects a test that only works with the agent server', async (t) => {
  const p = await pipeline(t);
  p.mode.dependent = true;
  const r = await p.run();
  assert.equal(r.stop, 'CHECKS_FAILED');
  assert.equal(r.cleanCheck.passed, false);
  assert.match(r.cleanCheck.output, /undefined\/api\/orders/);
  assert.equal(p.state().stop, 'CHECKS_FAILED');
  assert.match(p.state().cleanCheck.output, /undefined\/api\/orders/);
  assert.deepEqual(p.writes, ['issues']); // The simulator retains the investigation per PR-02.
  p.mode.dependent = false;
  const accepted = await p.run();
  assert.equal(accepted.stop, 'PR_OPENED');
  assert.equal(accepted.cleanCheck.passed, true);
  assert.match(accepted.cleanCheck.output, /2 passed/);
});
