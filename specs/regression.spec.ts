import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openShop } from '../src/repository.ts';
import { workspace } from '../src/workspace.ts';
import type { ReadResult } from '../src/evidence.ts';
import type { vitest } from '../src/vitest.ts';
import type { Model } from '@openai/agents';
import { reproduce as runShop } from '../src/reproduce.ts';
import { scriptedModel } from '../src/scripted.ts';
import { check } from '../src/check.ts';
import { failedSearch } from './search.ts';
import { incidentKey, sha256 } from '../src/evidence.ts';

// A real HTTP route and a deliberately mismatched caller. No fixed source goes to the agent.
const broken = 'export const searchUrl = term => `/api/search?query=${encodeURIComponent(term)}`;';
const fixed = broken.replace('?query=', '?q=');
const client = 'public/api.js';
const path = 'tests/results.test.ts';
const files = {
  'package.json': readFileSync('shop-deps/package.json', 'utf8'),
  'pnpm-lock.yaml': readFileSync('shop-deps/pnpm-lock.yaml', 'utf8'),
  Makefile: 'test:\n\tpnpm test\nlint:\n\t@echo lint-complete\n',
  'tests/old.test.ts': 'import {test, expect} from "vitest"; test("old", () => expect(1).toBe(1));',
  [client]: broken,
  'public/form.js': 'import {searchUrl} from "./api.js"; export const send = term => fetch(searchUrl(term));',
  'src/search.ts': `export function find(params) {
  const query = params.get("q");
  if (query === null) throw new Error("Missing required search parameter q");
  return [{id:1,name:"Book"},{id:2,name:"Pen"}].filter(p => p.name.includes(query));
}`,
  'src/server.ts': `import {createServer} from "node:http";
import {find} from "./search.ts";
export const server = createServer((req,res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/health") {
    if (mode === 'timeout' || !ready) { ready = true; res.writeHead(503).end(); return; }
    log({health:true});
    res.end(JSON.stringify({status:'ok', release:process.env.RELEASE, runId:process.env.RUN_ID})); return;
  }
  if (mode === 'lost') process.exit(1);
  if (url.pathname === "/api/products") res.end(JSON.stringify({products:find(new URLSearchParams({q:""}))}));
  if (url.pathname === "/api/search") {
    try { res.end(JSON.stringify({products:find(url.searchParams)})); }
    catch { res.writeHead(500).end(JSON.stringify({error:"missing"})); }
  }
});
import { appendFileSync, readdirSync } from 'node:fs';
const log = entry => appendFileSync('events.ndjson', JSON.stringify(entry)+'\\n');
let ready = false;
const mode = 'normal';
if (import.meta.main) {
  if (mode === 'crash') process.exit(2);
  const {HOST, PORT, RELEASE, RUN_ID, DATA_DIR} = process.env;
  server.listen(Number(PORT), HOST, () => {
    const listening = server.address();
    log({pid:process.pid, release:RELEASE, data:DATA_DIR, clean:!readdirSync(DATA_DIR).length,
      credentials:Object.keys(process.env).filter(key=>/TOKEN|API_KEY|SECRET/.test(key)), listening});
    console.log(JSON.stringify({listening, release:RELEASE, runId:RUN_ID}));
  });
}`,
  'src/telemetry.ts': 'export const enabled = true;',
  '.github/workflows/check.yml': 'name: check',
};
const event = failedSearch({ github: false }).event;
const call = (name: string, args = {}) => ({ id: name + sha256(JSON.stringify(args)).slice(0, 12), name, arguments: args });
const write = (path: string, content: string) => call('write_file', { path, content });
const reads = Object.entries(files).filter(([file]) => /^(src|public)\//.test(file));
const report = {
  incidentKey: incidentKey(event), title: 'Search', hypotheses: [], questions: [], action: 'Check the response.',
  facts: [{ claim: 'Missing q', refs: ['event:search-1'] }, ...reads.map(([file, text]) => ({
    claim: `The caller sends query but the server expects q: ${file}`, refs: [`source:${file}:1-80:${sha256(text)}`],
  }))],
};
const testBody = `import {test, expect} from 'vitest';
import {once} from 'node:events';
import {server} from '../src/server.ts';
import {searchUrl} from '../public/api.js';
test('matching book IDs', async () => {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  try {
    const response = await fetch('http://127.0.0.1:' + server.address().port + searchUrl('Book'));
    const body = await response.json();
    expect(body.products?.map(p => p.id) ?? []).toEqual([1]);
  } finally { server.close(); }
});`;

type Outcome = { stop?: string; regression?: Awaited<ReturnType<typeof vitest>>; changedFiles?: Record<string, string> };
function run(content: string, base = files) {
  const replies = [
    { calls: [call('read_event'), ...reads.map(([path]) => call('read_file', { path }))] },
    { calls: [], report }, { calls: [write(client, fixed)] },
    { calls: [write(path, content)] }, { calls: [], report },
  ];
  return check({ operation: 'run', input: { repository: { files: base }, event,
    model: { provider: 'scripted', replies }, config: { maxTurns: 6 } } }) as Promise<Outcome>;
}
function tools(calls: ReturnType<typeof call>[], base = files) {
  return check({ operation: 'tools', repository: { files: base }, event, calls }) as Promise<Outcome & { results?: ReadResult[] }>;
}

test('REG-01: failing original tests stop the run before any edit', async () => {
  const result = await run(testBody, { ...files, Makefile: 'test:\n\t@false\n' });
  assert.equal(result.stop, 'BASE_CHECKS_FAILED');
  assert.equal('repair' in result, false);
});

test('REG-02: limit full writes by path and UTF-8 size, reject arbitrary commands', async () => {
  const result = await tools([write('src/a.ts', 'x'), write(client, 'y'), write(path, 'z'),
    write('src/b.ts', 'я'.repeat(64001)), write('../outside', 'x'), call('shell')]);
  assert.deepEqual(result.changedFiles, { 'src/a.ts': 'x', [client]: 'y', [path]: 'z' });
  assert.deepEqual(result.results?.map(r => r.ok), [true, true, true, false, false, false]);
});

test('REG-08: preserve existing tests, Git, CI and telemetry', async () => {
  const protectedPaths = ['tests/old.test.ts', '.git/config', '.github/workflows/check.yml', 'src/telemetry.ts'];
  const result = await tools(protectedPaths.flatMap(path => [write(path, 'changed'), call('read_file', { path })]));
  assert.deepEqual(result.changedFiles, {});
  assert.deepEqual(result.results?.map(r => r.ok), [false, true, false, false, false, false, false, true]);
});

// Reuse a single SDK run. The control receives the bytes returned by the workflow.
let attempt: ReturnType<typeof run> | undefined;
const reproduce = () => attempt ??= run(testBody);
test('REG-04: a completed assertion on the original search yields failure evidence', async () => {
  const result = await reproduce();
  assert.equal(result.stop, 'REGRESSION_REPRODUCED');
  assert.ok('regression' in result && result.regression?.failedOnBase);
  assert.equal(result.regression.failedTests, 1);
  assert.equal(result.regression.runtimeErrors, 0);
  assert.match(result.regression.output, /AssertionError/);
  assert.equal('publication' in result, false);
});
test('REG-06: restore candidate code and the new test after checking the base', async () => {
  const result = await reproduce();
  assert.deepEqual(result.changedFiles, { [client]: fixed, [path]: testBody });
});
test('REG-03: the identical client-to-server result test passes on a separate corrected fixture', async () => {
  const result = await reproduce();
  assert.ok('regression' in result && result.regression?.failedOnBase);
  const body = result.changedFiles?.[path];
  assert.equal(body, testBody);
  const control = await tools([write(path, body), call('run_checks')], { ...files, [client]: fixed });
  const checks = control.results?.at(-1);
  assert.ok(checks?.ok);
  assert.equal((checks.data as {passed:boolean}).passed, true);
  assert.match(JSON.stringify(checks.data), /lint-complete/);
  assert.deepEqual(control.changedFiles, { [path]: body });
});
for (const [kind, content] of [
  ['passing', files['tests/old.test.ts']], ['import', `import './missing.ts';\n${testBody}`],
  ['runtime', `throw new Error('setup failed');\n${testBody}`],
]) {
  test(`REG-05: the ${kind} result cannot prove reproduction`, async () => {
    const result = await run(content);
    assert.equal(result.stop, 'REGRESSION_NOT_REPRODUCED');
    assert.ok('regression' in result && result.regression?.failedOnBase === false);
    assert.equal(result.changedFiles?.[client], fixed);
  });
}

test('REG-07: shop commands use a clean environment and terminate their process group', async () => {
  const { command } = await import('../src/command.ts');
  const cwd = process.cwd();
  const result = await command(cwd, process.execPath, ['-e', `
    const child = require('node:child_process').spawn(process.execPath, ['-e','setInterval(()=>{},1000)']);
    console.log(JSON.stringify({pid:child.pid, clean:!['OPENAI_API_KEY','OPENROUTER_API_KEY','GITHUB_TOKEN','GH_TOKEN','MODEL_API_KEY'].some(k => k in process.env)}));
    setInterval(()=>{},1000);`], performance.now() + 1500);
  const {pid, clean} = JSON.parse(result.output);
  assert.equal(clean, true);
  assert.equal(result.timedOut, true);
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('REG-01: an incorrect release stops before checks or model calls', async () => {
  const result = await check({ operation: 'run', input: { repository: { files, ref: 'other' }, event,
    model: { provider: 'scripted', replies: [] } } });
  assert.equal('stop' in result && result.stop, 'SOURCE_REF_MISMATCH');
});

test('REG-05: give the author one correction for a missing test without resetting the budget', async () => {
  const denied = { calls: [write('tests/old.test.ts', testBody)] };
  const done = { calls: [], report };
  const corrected = { calls: [write(path, testBody)] };
  for (const refused of [true, false]) {
    const replies = [
      { calls: [call('read_event'), ...reads.map(([path]) => call('read_file', { path }))] }, done,
      ...(refused ? [denied] : [done]), refused ? corrected : denied, done,
      corrected, done, // A second correction must never reach this write.
    ];
    const result = await check({ operation: 'run', input: { repository: { files }, event,
      model: { provider: 'scripted', replies }, config: { maxModelCalls: 7 } } }) as Outcome & {
      repair: { turns: number; trace: { result: ReadResult }[] };
    };
    assert.equal(result.stop, refused ? 'REGRESSION_REPRODUCED' : 'REGRESSION_TEST_REQUIRED');
    assert.deepEqual(result.repair.trace.map(t => t.result.ok), refused ? [false, true] : [false]);
    const rejection = result.repair.trace[0].result;
    assert.ok(!rejection.ok && rejection.error === 'PATH_DENIED');
    if (refused) {
      assert.match(rejection.hint ?? '', /new test file/i);
      assert.deepEqual(result.changedFiles, { [path]: testBody });
    }
    assert.ok(result.repair.turns <= 3);
  }
});

// The script supplies proposals only. SDK tools, Git, HTTP and Vitest remain real.
const lookup = "searchUrl('Book')";
const assertion = 'expect(body.products?.map(p => p.id) ?? []).toEqual([1]);';
const manual = testBody.replace(lookup, "'/api/search?q=Book'").replace("import {searchUrl} from '../public/api.js';", '');
const unused = testBody.replace(lookup, "'/api/search?query=Book'");
const statusOnly = testBody.replace(assertion, 'expect(response.status).toBe(200);');
const emptyLoop = testBody.replace(assertion, 'for (const item of body.products ?? []) expect(item.id).toBe(1);');
const invented = testBody.replace(lookup, "searchUrl('Missing')");

async function proposals(first: string, second: string) {
  const done = { calls: [], report };
  const propose = (content: string) => ({ calls: [write(path, content)] });
  const replies = [
    { calls: [call('read_event'), ...reads.map(([path]) => call('read_file', { path }))] }, done,
    propose(first), done, propose(second), done, propose(testBody), done,
  ];
  return await check({ operation: 'run', input: { repository: { files }, event,
    model: { provider: 'scripted', replies }, config: { maxModelCalls: replies.length } } }) as Outcome & {
      repair: { validationErrors: string[]; turns: number };
    };
}

for (const [title, body, reason] of [
  ['a passing direct request bypasses the client', manual, 'CLIENT_REQUEST_REQUIRED'],
  ['an unused import and a manually copied client URL cannot prove the failure', unused, 'CLIENT_REQUEST_REQUIRED'],
  ['the search term matches nothing in the catalog', invented, 'CATALOG_MATCH_REQUIRED'],
  ['a status failure is not a product assertion', statusOnly, 'PRODUCT_ASSERTION_REQUIRED'],
  ['an empty loop never checks the expected products', emptyLoop, 'PRODUCT_ASSERTION_REQUIRED'],
  ['a nonempty but unrelated product does not prove a match', testBody.replace(assertion,
    'expect(body.products?.length ?? 0).toBeGreaterThan(0);'), 'PRODUCT_ASSERTION_REQUIRED'],
] as const) {
  test(`REG-03: ${title}`, async () => {
    const result = await proposals(body, body);
    assert.equal(result.stop, 'REGRESSION_NOT_REPRODUCED');
    assert.deepEqual(result.repair.validationErrors, [reason, reason]);
    assert.equal(result.regression?.failedOnBase, false);
    assert.equal(result.regression?.runtimeErrors, 0);
  });
}

test('REG-04: only the corrected client request and catalog assertion count on the base', async () => {
  const corrected = testBody.replace('import {searchUrl}', 'import {searchUrl as build}').replace(lookup, "build('Book')");
  const result = await proposals(manual, corrected);
  assert.equal(result.stop, 'REGRESSION_REPRODUCED');
  assert.deepEqual(result.repair.validationErrors, ['CLIENT_REQUEST_REQUIRED']);
  assert.deepEqual(result.changedFiles, { [path]: corrected });
  assert.equal(result.regression?.failedOnBase, true);
  assert.equal(result.regression?.runtimeErrors, 0);
  assert.match(result.regression.output, /AssertionError/);
});

test('REG-05: stop after the second semantic error even with budget for a valid third test', async () => {
  const result = await proposals(unused, invented);
  assert.equal(result.stop, 'REGRESSION_NOT_REPRODUCED');
  assert.deepEqual(result.repair.validationErrors, ['CLIENT_REQUEST_REQUIRED', 'CATALOG_MATCH_REQUIRED']);
  assert.equal(result.repair.turns, 4);
  assert.deepEqual(result.changedFiles, { [path]: invented });
});

const hosted = `import { test, expect } from 'vitest';
import { appendFileSync } from 'node:fs';
import { searchUrl } from '../public/api.js';
const origin = process.env.SHOP_BASE_URL;
appendFileSync('events.ndjson', JSON.stringify({loaded:true,origin})+'\\n');
test('client results from the hosted shop', async () => {
  const response = await fetch(origin + searchUrl('Book'));
  const result = await response.json();
  expect(result.products?.map(p => p.id) ?? []).toEqual([1]);
});`;

type Audit = { pid: number; release: string; data: string; clean: boolean; credentials: string[];
  listening: {address: string; port: number}; health?: boolean; loaded?: boolean; origin?: string };
async function hostedRun(mode = 'normal', content = hosted) {
  const server = files['src/server.ts'].replace("mode = 'normal'", `mode = '${mode}'`);
  using copy = openShop({ files: { ...files, 'src/server.ts': server } }, event.release);
  assert.ok(copy.files);
  const shop = workspace(copy, event, 26000);
  const deadline = performance.now() + 30000;
  assert.ok(await shop.install(deadline));
  const candidate = 'throw new Error("candidate must not start");';
  for (const [file, text] of [[client, fixed], ['src/server.ts', candidate], [path, content]]) {
    assert.ok((await shop.execute('write_file', {path:file, content:text}, deadline)).ok);
  }
  const regression = await shop.regression([path], mode === 'timeout' ? performance.now() + 1800 : deadline);
  const audit = join(copy.root, 'events.ndjson');
  const entries: Audit[] = existsSync(audit) ? readFileSync(audit, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  assert.deepEqual(shop.changes(), { [client]:fixed, 'src/server.ts':candidate, [path]:content });
  assert.ok(shop.intact());
  return { entries, regression, sha:copy.baseSha, root:copy.root };
}
let first: ReturnType<typeof hostedRun> | undefined;
const initial = () => first ??= hostedRun();

test('REG-09: the original shop is ready before the first test import', async () => {
  const {entries, sha} = await initial();
  assert.equal(entries[0].release, sha);
  assert.ok(entries[0].clean);
  assert.equal(entries[1].health, true);
  assert.ok(entries.findIndex(e => e.loaded) > 1);
});
test('REG-09: unchanged test uses the assigned origin on two different ports', async () => {
  const runs = [await initial(), await hostedRun()];
  for (const {entries, regression} of runs) {
    assert.ok(regression.failedOnBase);
    const {address, port} = entries[0].listening;
    assert.ok(entries.some(e => e.loaded));
    assert.ok(entries.filter(e => e.loaded).every(e => e.origin === `http://${address}:${port}`));
  }
  assert.notEqual(runs[0].entries[0].listening.port, runs[1].entries[0].listening.port);
});
test('REG-04: hosted search fails only on the returned IDs, not the test environment', async () => {
  const result = await run(hosted);
  assert.equal(result.stop, 'REGRESSION_REPRODUCED');
  assert.equal(result.regression?.runtimeErrors, 0);
  assert.match(result.regression!.output, /AssertionError/);
});

test('REG-10: startup failure, readiness timeout and lost server are not client failures', async () => {
  for (const mode of ['crash', 'timeout', 'lost']) {
    const {regression, entries} = await hostedRun(mode);
    assert.equal(regression.reason, 'APPLICATION_UNAVAILABLE');
    assert.equal(regression.failedOnBase, false);
    assert.equal(entries.some(e => e.loaded), mode === 'lost');
  }
});

test('REG-11: stop the shop and remove its data on accepted RED, rejection and timeout', async () => {
  for (const {entries,root} of [await initial(), await hostedRun('normal', hosted.replace('toEqual([1])', 'toEqual([])')), await hostedRun('timeout')]) {
    assert.ok(entries[0]?.pid);
    assert.equal(existsSync(entries[0].data), false);
    assert.equal(existsSync(root), false);
    assert.throws(() => process.kill(entries[0].pid, 0), {code:'ESRCH'});
  }
});

test('REG-11: bind only loopback and omit credentials from the server environment', async () => {
  const {entries} = await initial();
  assert.deepEqual(entries[0].credentials, []);
  assert.equal(entries[0].listening.address, '127.0.0.1');
});

// Observe the first author request, not the contents of the final report.
type Capabilities = {
  baseSha: string; packages: string[]; http: { global: string; originVariable: string };
  builders: { module: string; name: string }[];
  catalog: { path: string; products: { id: number; name: string }[] };
};
async function authorCase(renamed: boolean, selection: number) {
  const { [client]: source, ...rest } = files;
  const module = renamed ? 'public/transport.js' : client;
  const name = renamed ? 'locate' : 'searchUrl';
  const snapshot = {
    ...rest,
    [module]: source.replace('searchUrl', name) + '\nexport const unrelated = () => "/unrelated";',
    'public/form.js': rest['public/form.js'].replaceAll('searchUrl', name).replace('api.js', module.slice(7)),
    'src/search.ts': renamed ? rest['src/search.ts'].replace('Book', 'Map').replace('Pen', 'Ink') : rest['src/search.ts'],
  };
  let instructions = '';
  let facts: Capabilities | undefined;
  let proposal = '';
  const live: Model = {
    ...scriptedModel([]),
    async getResponse(request) {
      const first = typeof request.input === 'string' ? request.input : request.input[0];
      const input = typeof first === 'string' ? first : 'content' in first && first.content;
      assert.ok(typeof input === 'string');
      const initial = JSON.parse(input);
      const author = 'remainingCalls' in initial;
      if (author && !proposal) {
        instructions = request.systemInstructions ?? '';
        facts = initial.capabilities;
        assert.ok(facts, 'No verified capabilities reached the author before the first write');
        const product = facts.catalog.products[selection];
        const builder = facts.builders[0];
        proposal = `import { test, expect } from 'vitest';
import { ${builder.name} as build } from '../${builder.module}';
test('item chosen by author', async () => {
 const response = await ${facts.http.global}(process.env.${facts.http.originVariable} + build(${JSON.stringify(product.name)}));
 const actual = await response.json();
 expect(actual.products?.map(row => row.id) ?? []).toEqual([${product.id}]);
});`;
        return scriptedModel([{ calls: [write(path, proposal)] }]).getResponse(request);
      }
      const refs = (author ? initial.evidence : initial.observations).map((e: {ref?:string}) => e.ref).filter(Boolean);
      return scriptedModel([{calls: [], report: { ...report, decision:'repair', facts:[{claim:'The caller and server disagree.', refs}] }}]).getResponse(request);
    },
  };
  const result = await runShop({ repository: {files:snapshot}, live, event,
    config: {maxModelCalls: 6, maxToolCalls: 15, maxTurns: 5, timeoutMs: 30000} });
  assert.ok(facts, result.stop);
  assert.equal(result.stop, 'REGRESSION_REPRODUCED');
  assert.ok('changedFiles' in result);
  assert.deepEqual(result.changedFiles, { [path]: proposal });
  assert.equal(facts.baseSha, result.baseSha);
  return { facts, instructions, proposal };
}

test('REG-12: changing the client export and catalog updates facts, not instructions', async () => {
  const original = await authorCase(false, 0);
  const changed = await authorCase(true, 0);
  assert.equal(original.instructions, changed.instructions);
  assert.notEqual(original.facts.baseSha, changed.facts.baseSha);
  assert.deepEqual(original.facts.builders, [{module:client, name:'searchUrl'}]);
  assert.deepEqual(changed.facts.builders, [{module:'public/transport.js', name:'locate'}]);
  assert.deepEqual(original.facts.catalog.products.map(p => p.name), ['Book','Pen']);
  assert.deepEqual(changed.facts.catalog.products.map(p => p.name), ['Map','Ink']);
  assert.ok(changed.facts.packages.includes('vitest'));
  assert.ok(!changed.facts.packages.includes('node-fetch'));
  assert.deepEqual(changed.facts.http, {global:'fetch', originVariable:'SHOP_BASE_URL'});
});

test('REG-13: the same verified capabilities permit two different author choices', async () => {
  const a = await authorCase(true, 0);
  const b = await authorCase(true, 1);
  assert.deepEqual(a.facts, b.facts);
  assert.deepEqual(Object.keys(a.facts).sort(), ['baseSha','builders','catalog','http','packages']);
  assert.deepEqual(a.facts.catalog, { path:'/api/products', products:[{id:1,name:'Map'},{id:2,name:'Ink'}] });
  assert.doesNotMatch(a.instructions, /transport\.js|\blocate\b|\bMap\b|\bInk\b|\bBook\b|\bPen\b/);
  assert.notEqual(a.proposal, b.proposal);
});

test('REG-14: a submitted test runs on the incident base without another diagnosis', async () => {
  let submissions = 0;
  let written = '';
  const live: Model = {
    ...scriptedModel([]),
    async getResponse(request) {
      const first = typeof request.input === 'string' ? request.input : request.input[0];
      const text = typeof first === 'string' ? first : 'content' in first && first.content;
      assert.ok(typeof text === 'string');
      const input = JSON.parse(text);
      if (!input.capabilities) {
        const refs = input.observations.flatMap((o: {ref?:string}) => o.ref ? [o.ref] : []);
        return scriptedModel([{calls:[], report:{...report, decision:'repair', facts:[{claim:'The caller and handler use different parameter names.', refs}]}}]).getResponse(request);
      }
      if (submissions++ === 0) {
        const {catalog, builders, http} = input.capabilities as Capabilities;
        const chosen = catalog.products.at(-1)!;
        written = `import { test, expect } from 'vitest';
import { ${builders[0].name} as build } from '../${builders[0].module}';
test('the customer finds the chosen item', async () => {
  const response = await ${http.global}(process.env.${http.originVariable} + build(${JSON.stringify(chosen.name)}));
  const data = await response.json();
  expect(data.products?.map(p => p.id) ?? []).toContain(${chosen.id});
});`;
        return scriptedModel([{calls:[write(path, written)]}]).getResponse(request);
      }
      // A redundant diagnosis would omit the event, as in the rejected run.
      return scriptedModel([{calls:[], report:{...report, decision:'repair', facts:[{claim:"Client sends query.", refs:[input.evidence.find((e: {value:{path?:string}}) => e.value.path === client).ref]}]}}]).getResponse(request);
    },
  };
  const result = await runShop({ repository:{files, ref:event.release}, event, live,
    config:{maxTurns:5, maxModelCalls:4, maxToolCalls:12, timeoutMs:30000} });
  assert.equal(result.stop, 'REGRESSION_REPRODUCED', JSON.stringify('repair' in result && result.repair.validationErrors));
  assert.ok('regression' in result && result.regression);
  assert.ok('changedFiles' in result);
  assert.equal(submissions, 1);
  assert.equal(result.capabilities?.baseSha, result.baseSha);
  assert.equal(result.repair.report?.incidentKey, incidentKey(event));
  assert.deepEqual(result.repair.report?.facts, result.investigation.report?.facts);
  assert.ok(result.repair.report?.facts.some(f => f.refs.includes(`event:${event.event_id}`)));
  assert.deepEqual(result.changedFiles, {[path]:written});
  assert.equal(result.regression.failedOnBase, true);
  assert.equal(result.regression.runtimeErrors, 0);
  assert.match(result.regression.output, /AssertionError: expected \[\] to (deeply )?include 2/);
});
