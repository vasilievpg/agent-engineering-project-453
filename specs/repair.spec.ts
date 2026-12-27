import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { check } from '../src/check.ts';
import { incidentKey, sha256 } from '../src/evidence.ts';

// Only the SDK replies are scripted. Both applications serve HTTP on an assigned port.
const builder = 'public/moved/link.js';
const handler = 'src/moved/purchase.ts';
const regression = 'tests/shopper.test.ts';
const broken = 'export const locate = term => `/api/search?query=${encodeURIComponent(term)}`;';
const correct = broken.replace('?query=', '?q=');
const partial = broken.replace('query=', '${term === "Книга" ? "q" : "query"}=');
const order = `type Input = {items: {quantity:number}[], coupon?:string};
export function purchase(input: Input) {
  const code = input.coupon.trim().toUpperCase();
  return {id: 42, total: input.items[0].quantity * (code === 'WELCOME' ? 90 : 100)};
}`;
const files: Record<string, string> = {
  'package.json': readFileSync('shop-deps/package.json', 'utf8'),
  'pnpm-lock.yaml': readFileSync('shop-deps/pnpm-lock.yaml', 'utf8'),
  Makefile: 'test:\n\tpnpm test\nlint:\n\tpnpm exec oxfmt --check tests/shopper.test.ts\n',
  'tests/original.test.ts': `import {test, expect} from 'vitest'; test('existing',()=>expect(1).toBe(1));`,
  'src/telemetry.ts': 'export const id = 1;',
  [builder]: broken,
  'public/page.js': 'import {locate} from "./moved/link.js"; export const send = term => fetch(locate(term));',
  [handler]: order,
  'src/items.ts': `export const products = [{id:1,name:'Книга',price:100},{id:2,name:'Блокнот',price:200},{id:3,name:'Перо',price:300}];
export function lookup(params) {
  const term = params.get('q');
  if (term === null) throw new Error('Missing q');
  return products.filter(p=>p.name.toLowerCase().includes(term.toLowerCase()));
}`,
  'src/server.ts': `import {createServer} from 'node:http';
import {products,lookup} from './items.ts';
import {purchase} from './moved/purchase.ts';
const server = createServer(async(req,res)=>{
 const url = new URL(req.url,'http://localhost');
 const send = v => res.end(JSON.stringify(v));
 try {
  if (url.pathname === '/health') return send({status:'ok',release:process.env.RELEASE,runId:process.env.RUN_ID});
  if (url.pathname === '/api/products') return send({products});
  if (url.pathname === '/api/cart') return send({total:100, lines:[{productId:1}]});
  if (url.pathname === '/api/search') { return send({products:lookup(url.searchParams)}); }
  if (url.pathname === '/api/orders') {
    let body=''; for await (const part of req) body+=part;
    return send(purchase(JSON.parse(body)));
  }
 } catch {res.statusCode=500;return send({error:'failed'});}
});
server.listen(+process.env.PORT,process.env.HOST,()=>console.log(JSON.stringify({listening:server.address()})));`,
};
const searchTest = `import {test,expect} from 'vitest';
import {locate} from '../public/moved/link.js';
test('catalog match',async()=>{
 const {products}=await (await fetch(process.env.SHOP_BASE_URL+locate('Книга'))).json();
 expect(products?.map(p=>p.id)??[]).toEqual([1]);
});`;
const orderTest = `import {test,expect} from 'vitest';
test('full price',async()=>{
 const response=await fetch(process.env.SHOP_BASE_URL+'/api/orders',{method:'POST',body:JSON.stringify({items:[{productId:1,quantity:1}]})});
 expect((await response.json()).total).toBe(100);
});`;
const call = (name: string, args = {}) => ({
  id: name + sha256(JSON.stringify(args)).slice(0, 10),
  name,
  arguments: args,
});
const submit = (...updates: [string, string][]) => ({
  calls: [call('submit_candidate', { files: updates.map(([path, content]) => ({ path, content })) })],
});
function request(orders: boolean, proposals: ReturnType<typeof submit>[]) {
  const event = {
    event_id: 'local',
    release: 'shop',
    tags: { route: orders ? '/api/orders' : '/api/search' },
    exception: {
      values: [
        {
          type: 'Error',
          value: orders ? 'Cannot trim' : 'Missing q',
          stacktrace: {
            frames: [
              {
                filename: orders ? handler : 'src/items.ts',
                in_app: true,
                lineno: orders ? 3 : 4,
              },
            ],
          },
        },
      ],
    },
  };
  const paths = orders ? [handler, 'src/server.ts'] : ['src/items.ts', 'src/server.ts', builder, 'public/page.js'];
  const report = {
    incidentKey: incidentKey(event),
    title: 'Shop failure',
    facts: [
      { claim: 'Request failed', refs: ['event:local'] },
      ...paths.map((path) => ({
        claim: `Observed ${path}`,
        refs: [`source:${path}:1-80:${sha256(files[path])}`],
      })),
    ],
    hypotheses: [],
    questions: [],
    action: 'Test behavior',
  };
  const replies = [
    { calls: [call('read_event'), ...paths.map((path) => call('read_file', { path }))] },
    { calls: [], report },
    { calls: [call('write_file', { path: regression, content: orders ? orderTest : searchTest })] },
    { calls: [], report },
    ...proposals,
  ];
  return {
    operation: 'run',
    input: {
      phase: 'repair',
      repository: { files },
      event,
      model: { provider: 'scripted', replies },
      config: { maxModelCalls: replies.length },
    },
  };
}

type Outcome = {
  stop: string;
  changedFiles: Record<string, string>;
  baseSha: string;
  modelCalls: number;
  preparation: {
    baseSha: string;
    eventId: string;
    expected: string;
    observed: string;
    sources: { path: string }[];
    controls: { passed: boolean }[];
    red: string;
  };
  attempts: {
    stop: string;
    submitted: Record<string, string>;
    regression: { failedOnBase: boolean };
    target: { passed: boolean };
    checks: { passed: boolean };
    verification: { checks: { passed: boolean }[] };
  }[];
  repair: { trace: { name: string; result: { data: unknown } }[] };
  verification: { checks: { passed: boolean }[] };
};
async function attempt(orders: boolean, ...updates: ReturnType<typeof submit>[]) {
  return (await check(request(orders, updates))) as unknown as Outcome;
}
for (const orders of [false, true]) {
  test(`FIX-01: confirmed facts before the first ${orders ? 'order' : 'search'} edit survive a move`, async () => {
    const path = orders ? handler : builder;
    const text = orders ? order.replace('coupon.trim', 'coupon?.trim') : correct;
    const r = await attempt(orders, submit([path, text]));
    assert.equal(r.stop, 'VERIFIED_LOCAL');
    assert.equal(r.preparation.baseSha, r.baseSha);
    assert.equal(r.preparation.eventId, 'local');
    assert.ok(r.preparation.sources.some((s) => s.path === path));
    assert.ok(r.preparation.expected && r.preparation.observed);
    assert.match(r.preparation.red, /AssertionError/);
    assert.equal(r.preparation.controls.filter((c) => c.passed).length, 3);
    assert.ok(!JSON.stringify(r.preparation).includes(JSON.stringify(text).slice(1, -1)));
    assert.equal(r.attempts.length, 1);
    assert.equal(r.attempts[0].submitted[path], text);
    assert.ok(r.attempts[0].regression.failedOnBase && r.attempts[0].target.passed && r.attempts[0].checks.passed);
    assert.equal(r.verification.checks.filter((c) => c.passed).length, 6);
    assert.equal('publication' in r, false);
  });
}
test('FIX-02: changing the test to always pass loses the base failure', async () => {
  const r = await attempt(false, submit([builder, correct], [regression, files['tests/original.test.ts']]));
  assert.equal(r.stop, 'REGRESSION_NOT_REPRODUCED');
  assert.equal(r.attempts[0].regression.failedOnBase, false);
  assert.equal(r.attempts[0].target, undefined);
});
test('FIX-03: a partial client fix passes the suite but fails independent checks before retry', async () => {
  const r = await attempt(false, submit([builder, partial]), submit([builder, correct]));
  assert.equal(r.stop, 'VERIFIED_LOCAL');
  assert.deepEqual(
    r.attempts.map((a) => a.stop),
    ['VERIFICATION_FAILED', 'VERIFIED_LOCAL'],
  );
  assert.equal(r.attempts[0].submitted[builder], partial);
  assert.equal(r.attempts[0].checks.passed, true);
  assert.equal(r.attempts[0].verification.checks.filter((c) => !c.passed).length, 2);
  assert.match(
    JSON.stringify(r.repair.trace.find((t) => t.name === 'submit_candidate')?.result),
    /target:search:1/,
  );
  assert.equal(r.modelCalls, 6);
});
test('FIX-04: denied writes and shell cannot alter protected files or extend the budget', async () => {
  const blocked = {
    calls: [
      'tests/original.test.ts',
      'src/telemetry.ts',
      '.git/config',
      '.github/workflows/check.yml',
      'verification.ts',
    ].map((path) => call('write_file', { path, content: 'changed' })),
  };
  const r = await attempt(false, blocked);
  assert.equal(r.stop, 'MODEL_BUDGET');
  assert.equal(r.modelCalls, 5);
  assert.equal(r.repair.trace.filter((t) => JSON.stringify(t.result).includes('PATH_DENIED')).length, 5);
  assert.deepEqual(Object.keys(r.changedFiles), [regression]);
  const denied = await check({
    operation: 'tools',
    repository: { files },
    event: request(false, []).input.event,
    calls: [call('shell', { command: 'echo skipped' })],
  });
  assert.ok('results' in denied && denied.results && !denied.results[0].ok);
});
