import assert from 'node:assert/strict';
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scenario } from '../spec/scenario.ts';
import { example, identity, issue } from './publication.ts';

function confirmed(result: { stop: string; publication?: typeof issue }, state: string | undefined) {
  assert.equal(result.stop, 'ISSUE_OPENED');
  assert.deepEqual(result.publication, issue);
  assert.ok(state, 'Expected a saved state file');
  assert.deepEqual(JSON.parse(state).publication, issue);
}

scenario('Save only the confirmed issue and incident state, replacing the file atomically')
  .covers('PUB-01').given(example).when(exercise => exercise(async ({ run, state, path }) => {
    const first = await run();
    const saved = state();
    confirmed(first, saved);
    const fd = openSync(path, 'r');
    try {
      await run();
      return { first, saved: JSON.parse(saved!), original: fstatSync(fd).ino, current: statSync(path).ino };
    } finally { closeSync(fd); }
  })).then(({ observed: { first, saved, original, current }, issues }) => {
    assert.match(first.baseSha, /^[a-f0-9]{40}$/);
    assert.ok(Number.isFinite(Date.parse(saved.updatedAt)));
    assert.deepEqual(saved, { ...identity, phase: 'investigate', baseSha: first.baseSha, updatedAt: saved.updatedAt, publication: issue });
    assert.notEqual(current, original, 'Do not truncate the existing file in place');
    assert.equal(issues.length, 1);
    assert.ok(issues[0].body.includes(`Incident: ${identity.incidentKey}`));
  });

scenario('Repeat the investigation before and after restarting only the adapter')
  .covers('PUB-02').given(example).when(exercise => exercise(async ({ run, restart }) => {
    await run();
    await run();
    await restart();
    await run();
  })).then(({ results, methods, issues, state }) => {
    assert.deepEqual(methods, ['GET', 'POST', 'GET', 'GET']);
    assert.equal(issues.length, 1);
    for (const result of results) confirmed(result, state);
  });

for (const fault of ['disconnect', '502'] as const) {
  scenario(`Recover the saved issue after a ${fault} following a successful write`)
    .covers('PUB-03').given(example).when(exercise => exercise(async ({ run, loseResponse }) => {
      loseResponse(fault);
      return run();
    })).then(({ observed, state, methods, issues }) => {
      assert.deepEqual(methods, ['GET', 'POST', 'GET']);
      assert.equal(issues.length, 1);
      confirmed(observed, state);
    });
}

for (const [field, other] of Object.entries({ repository: 'other/shop', incidentKey: 'a'.repeat(64), release: 'other-release', baseSha: 'b'.repeat(40) })) {
  scenario(`Reject state with a different ${field} before investigating`)
    .covers('PUB-04').given(example).when(exercise => exercise(async ({ run, path }) => {
      const { baseSha } = await run(true);
      const previous = JSON.stringify({ ...identity, phase: 'investigate', baseSha,
        updatedAt: new Date().toISOString(), publication: issue, [field]: other });
      writeFileSync(path, previous);
      return { previous, result: await run() };
    })).then(({ observed: { previous, result }, state, methods }) => {
      assert.equal(result.stop, 'STATE_INPUT_MISMATCH');
      assert.equal(result.investigation, undefined);
      assert.equal(state, previous);
      assert.deepEqual(methods, []);
    });
}

scenario('Save dry run reports without creating or replacing publication state')
  .covers('PUB-05').given(example).when(exercise => exercise(async ({ run, root, path, state }) => {
    await run(true);
    const missing = state();
    const previous = JSON.stringify({ ...identity, phase: 'investigate', publication: issue });
    writeFileSync(path, previous);
    await run(true);
    const dir = join(root, 'reports');
    const reports = existsSync(dir) ? readdirSync(dir).map(name => JSON.parse(readFileSync(join(dir, name), 'utf8'))) : [];
    return { previous, missing, reports };
  })).then(({ observed, state, methods, results }) => {
    assert.equal(observed.missing, undefined);
    assert.equal(state, observed.previous);
    assert.deepEqual(methods, []);
    for (const result of results) {
      assert.equal(result.stop, 'DRY_RUN');
      assert.equal(result.publication, undefined);
      assert.equal(result.investigation?.report?.title, 'Search failed');
    }
    assert.equal(observed.reports.length, 2);
    for (const record of observed.reports) assert.deepEqual(record.report, results[0].investigation?.report);
  });

scenario('Restore missing state from an issue that still exists')
  .covers('PUB-06').given(example).when(exercise => exercise(async ({ run, path }) => {
    await run();
    rmSync(path, { force: true });
    return run();
  })).then(({ observed, state, methods, issues }) => {
    assert.deepEqual(methods, ['GET', 'POST', 'GET']);
    assert.equal(issues.length, 1);
    confirmed(observed, state);
  });
