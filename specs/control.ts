// Run only after a local search reproduction. Never expose the control to the model.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../src/evidence.ts';
import { openShop } from '../src/repository.ts';
import { workspace } from '../src/workspace.ts';
import { withShopServer } from '../src/shop-server.ts';
import { vitest } from '../src/vitest.ts';

const [url, report] = process.argv.slice(2);
const result = JSON.parse(readFileSync(report, 'utf8'));
assert.equal(result.regression?.failedOnBase, true);
assert.equal(result.regression.runtimeErrors, 0);
assert.match(result.regression.output, /AssertionError/);
const event = result.investigation.evidence.find((e: {kind: string}) => e.kind === 'event').value;
assert.equal(event.tags.route, '/api/search');
using copy = openShop({ url, ref: result.baseSha }, event.release, true);
assert.ok(copy.files);
const shop = workspace(copy, event, 26000);
const deadline = performance.now() + 90000;
assert.ok(await shop.install(deadline));
const paths = Object.keys(result.changedFiles).filter(p => p.startsWith('tests/'));
assert.ok(paths.length);
for (const path of paths) {
  const content = result.changedFiles[path];
  assert.ok((await shop.execute('write_file', { path, content }, deadline)).ok);
  console.log(path, sha256(content));
}
const path = 'public/api.js';
const content = copy.files[path].replace('?query=', '?q=');
assert.notEqual(content, copy.files[path]);
assert.ok((await shop.execute('write_file', { path, content }, deadline)).ok);
const green = await withShopServer(copy.root, copy.baseSha, deadline, origin => vitest(copy.root, paths, deadline, origin));
assert.ok(green, 'APPLICATION_UNAVAILABLE');
assert.ok(green.passed, green.output);
for (const file of paths) assert.equal(readFileSync(join(copy.root, file), 'utf8'), result.changedFiles[file]);
assert.ok(shop.intact());
console.log('PASS: identical test on the corrected control');
