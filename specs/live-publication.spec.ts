import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { incidentKey, sha256 } from '../src/evidence.ts';
import { pipeline, portable } from './shop-pipeline.ts';

// Exercise the real CLI in a clean child. No external fetch or real gh credentials.
const fake = `import {appendFileSync, readFileSync} from 'node:fs';
const {owner,base,body,apiBase,scenario,replies,previous}=JSON.parse(readFileSync('fake.json'));
let turn=0, reads=0;
const local=globalThis.fetch;
globalThis.fetch=async (url,init={})=>{
 const address=new URL(url instanceof Request?url.url:url);
 if(address.hostname==='127.0.0.1')return local(url,init);
 if(address.href==='https://openrouter.ai/api/v1/chat/completions'){
  const message=replies[turn++];if(!message)throw Error('Exhausted');
  return Response.json({id:'local',object:'chat.completion',created:1,model:'openai/gpt-4.1-mini',choices:[{index:0,message:{role:'assistant',...message},finish_reason:message.tool_calls?'tool_calls':'stop'}]});
 }
 const prefix='/repos/'+owner;
 if(address.origin!=='https://api.github.com'||(!address.pathname.startsWith(prefix+'/')&&address.pathname!==prefix))throw Error('Unapproved origin');
 const suffix=address.pathname.slice(prefix.length);
 appendFileSync('calls', (init.method??'GET')+' '+suffix+'\\n');
 if(!suffix)return Response.json({full_name:owner,owner:{login:'vasilievpg'},permissions:{push:true},archived:false,default_branch:'main'});
 if(suffix==='/issues/4'){
  reads++;
  if(scenario==='absent')return new Response(null,{status:404});
  if(scenario==='unavailable')return new Response(null,{status:503});
  const value=scenario==='wrong key'||(scenario==='changed'&&reads>1)?'unrelated':scenario==='wrong base'?body.replace(base,'0'.repeat(40)):body;
  return Response.json({number:4,state:'open',repository_url:'https://api.github.com/repos/'+(scenario==='wrong owner'?'other/shop':owner),html_url:'https://github.com/'+owner+'/issues/4',body:value});
 }
 if(previous && suffix==='/pulls/5')return Response.json(previous);
 if(suffix.startsWith('/issues'))return new Response(null,{status:403});
 const response=await local(apiBase+'/repos/example/shop'+suffix+address.search,{method:init.method,body:init.body,headers:{'content-type':'application/json'}});
 if(response.ok&&suffix==='/pulls'&&init.method==='GET')return Response.json((await response.json()).map(p=>({...p,html_url:'https://github.com/'+owner+'/pull/7',head:{...p.head,repo:{full_name:owner}},base:{...p.base,repo:{full_name:owner}}})));
 return response;
};`;
async function fixture(t: TestContext) {
  const p = await pipeline(t);
  const owner = 'vasilievpg/incident-lab';
  const root = resolve(p.shop, '..');
  const origin = `git@github.com:${owner}.git`;
  p.git('remote', 'add', 'origin', origin);
  mkdirSync(join(root, 'var'));
  writeFileSync(join(root, 'gh'), '#!/bin/sh\n[ "$1 $2" = "auth token" ] || exit 1\necho local-fake\n', {
    mode: 0o700,
  });
  writeFileSync(join(root, 'transport.mjs'), fake);
  const source = readFileSync(join(p.shop, 'src/order.ts'), 'utf8');
  const event = {
    event_id: 'a'.repeat(32),
    release: p.base,
    tags: { route: '/api/orders' },
    exception: {
      values: [
        {
          type: 'Error',
          value: 'Cannot trim',
          stacktrace: { frames: [{ filename: 'src/order.ts', lineno: 3, in_app: true }] },
        },
      ],
    },
  };
  const key = incidentKey(event);
  const body = `Incident: ${key}\nevent:${event.event_id}\nhttps://github.com/${owner}/blob/${p.base}/src/order.ts`;
  const report = {
    incidentKey: key,
    title: 'Order failed',
    decision: 'repair',
    facts: [
      { claim: 'Order failed', refs: [`event:${event.event_id}`] },
      { claim: 'The optional coupon is read as a string', refs: [`source:src/order.ts:1-80:${sha256(source)}`] },
    ],
    hypotheses: [],
    questions: [],
    action: 'Allow orders without a coupon',
  };
  const content = portable;
  const tool = (name: string, args: object) => ({
    content: null,
    tool_calls: [{ id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  });
  async function run(
    scenario: string,
    repository = owner,
    expectedHead?: string,
    replacement?: { tree: string; old: string; open?: boolean },
  ) {
    const change = source
      .replace('input.coupon.trim()', expectedHead ? "(input.coupon ?? '').trim()" : 'input.coupon?.trim()')
      .replace('input.quantity *', scenario === 'partial' ? '1 *' : 'input.quantity *');
    const replies = [
      { content: JSON.stringify(report) },
      tool('write_file', { path: 'tests/no-code.test.ts', content }),
      tool('submit_candidate', { files: [{ path: 'src/order.ts', content: change }] }),
    ];
    const config = {
      phase: 'repair',
      repository: { url: p.shop, ref: p.base },
      event,
      model: { provider: 'compatible', baseUrl: 'https://openrouter.ai/api/v1', id: 'openai/gpt-4.1-mini' },
      statePath: 'var/live.json',
      config: { maxModelCalls: 3 },
      github: {
        repository,
        existingIssueOnly: true,
        ...(replacement && {
          afterClosed: { prNumber: 5, expectedHead: replacement.old, ciTree: replacement.tree },
        }),
        issueNumber: 4,
        ...(expectedHead && { update: { prNumber: 7, expectedHead } }),
        base: 'main',
        ...(scenario === 'other API' ? { apiBase: p.apiBase } : {}),
      },
    };
    writeFileSync(join(root, 'input.json'), JSON.stringify(config));
    writeFileSync(
      join(root, 'fake.json'),
      JSON.stringify({
        previous: replacement && {
          number: 5,
          state: replacement.open ? 'open' : 'closed',
          merged: false,
          html_url: `https://github.com/${owner}/pull/5`,
          body: `Closes #4\nIncident: ${key}`,
          head: { repo: { full_name: owner }, sha: replacement.old, ref: oldBranch },
          base: { ref: 'main', repo: { full_name: owner }, sha: p.base },
        },
        scenario,
        owner,
        body,
        base: p.base,
        replies,
        apiBase: p.apiBase,
      }),
    );
    writeFileSync(join(root, 'calls'), '');
    const child = spawn(
      process.execPath,
      ['--import', './transport.mjs', resolve('src/live.ts'), '--input', 'input.json', '--publish', repository],
      {
        cwd: root,
        env: {
          HOME: root,
          PATH: `${root}:${process.env.PATH}`,
          APP_PNPM_STORE: resolve('var/pnpm-store'),
          APP_PNPM_CACHE: resolve('var/pnpm-cache'),
          npm_config_offline: 'true',
          OPENROUTER_API_KEY: 'synthetic-only',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let log = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (b) => {
        log += b;
      });
    const [code] = await once(child, 'exit');
    assert.doesNotMatch(log, /synthetic-only|local-fake/);
    const calls = readFileSync(join(root, 'calls'), 'utf8');
    const state = existsSync(join(root, 'var/live.json'))
      ? JSON.parse(readFileSync(join(root, 'var/live.json'), 'utf8'))
      : undefined;
    return { code, log, calls, state };
  }
  const oldBranch = `repair/${sha256(`${key}:${p.base}`).slice(0, 24)}`;
  return { p, run, origin, oldBranch };
}

test('LIVE-01: pin the live destination and publish only the independently verified tree', async (t) => {
  const { run, p, origin } = await fixture(t);
  const rejected = await run('partial');
  assert.match(rejected.log, /VERIFICATION_FAILED/);
  assert.deepEqual(p.writes, []);
  for (const repo of ['hexlet-components/incident-lab', 'vasilievpg/agent-engineering-project-453', 'other/shop'])
    assert.equal((await run('wrong target', repo)).calls, '');
  assert.equal((await run('other API')).calls, '');
  p.git('remote', 'set-url', 'origin', 'https://github.com/other/shop');
  assert.equal((await run('wrong remote')).calls, '');
  p.git('remote', 'set-url', 'origin', origin);
  const result = await run('success');
  assert.equal(result.code, 0);
  assert.match(result.log, /PR_OPENED/);
  assert.equal(
    result.state.publication.treeSha,
    p.git('rev-parse', result.state.publication.commitSha + '^{tree}'),
  );
  assert.match(p.pulls[0].body, /^Closes #4$/m);
  assert.deepEqual(p.writes, ['git/trees', 'git/commits', 'git/refs', 'pulls']);
  assert.doesNotMatch(result.calls, /POST \/issues/);
});
test('LIVE-02: require the same open issue before writing and recheck it at publication', async (t) => {
  const { run, p } = await fixture(t);
  for (const failure of ['absent', 'unavailable', 'wrong key', 'wrong base', 'wrong owner', 'changed']) {
    const result = await run(failure);
    assert.notEqual(result.code, 0);
    assert.match(result.calls, /GET \/issues\/4/);
    assert.doesNotMatch(result.calls, /POST /);
    assert.deepEqual(p.writes, []);
    if (failure === 'changed') assert.ok(result.calls.split('GET /issues/4').length >= 3);
  }
});

test('PR-04: update only the pinned head, keep unrelated work and reconcile the same PR', async (t) => {
  const { run, p } = await fixture(t);
  const first = await run('success');
  assert.equal(first.code, 0, first.log);
  const pr = p.pulls[0];
  const ref = `git/refs/heads/${pr.head.ref}`;
  p.git('read-tree', pr.head.sha);
  writeFileSync(join(p.shop, 'notes.txt'), 'retain this');
  p.git('add', 'notes.txt');
  const head = p.git('commit-tree', p.git('write-tree'), '-p', pr.head.sha, '-m', 'maintenance');
  p.git('read-tree', p.base);
  p.git('update-ref', `refs/heads/${pr.head.ref}`, head);
  p.branches.set(pr.head.ref, head);
  pr.head.sha = head;
  const before = [...p.writes];
  const stale = await run('update', undefined, first.state.publication.commitSha);
  assert.notEqual(stale.code, 0);
  assert.match(stale.log, /HEAD_MISMATCH/);
  assert.doesNotMatch(stale.calls, /POST |PATCH /);
  assert.deepEqual(p.writes, before);
  p.lost.add(ref);
  p.lost.add('pulls/7');
  const result = await run('update', undefined, head);
  assert.equal(result.code, 0, result.log);
  const saved = result.state.publication;
  assert.equal(p.git('rev-parse', saved.commitSha + '^'), head);
  assert.equal(p.git('show', saved.commitSha + ':notes.txt'), 'retain this');
  assert.equal(p.git('rev-parse', saved.commitSha + '^{tree}'), saved.treeSha);
  assert.equal(pr.head.sha, saved.commitSha);
  assert.equal(p.pulls.length, 1);
  assert.equal(saved.prNumber, pr.number);
  assert.deepEqual(p.writes.slice(before.length), ['git/trees', 'git/commits', ref, 'pulls/7']);
  assert.match(result.calls, /PATCH \/git\/refs\/heads\/repair\//);
  assert.match(result.calls, /PATCH \/pulls\/7/);
  assert.ok(pr.body.includes(saved.treeSha) && pr.body.includes(p.base));
  assert.match(pr.body, /^Closes #4$/m);
  for (const section of ['Риски', 'Границы проверки', 'Как отменить изменение'])
    assert.ok(pr.body.split('\n').includes(`## ${section}`));
});

async function replacementFixture(t: TestContext) {
  const { p, run, oldBranch } = await fixture(t);
  mkdirSync(join(p.shop, '.github/workflows'), { recursive: true });
  for (const name of ['check', 'pr-title'])
    writeFileSync(join(p.shop, `.github/workflows/${name}.yml`), `name: ${name}\n`);
  const lock = join(p.shop, 'pnpm-lock.yaml');
  writeFileSync(lock, readFileSync(lock, 'utf8') + '\n# Reviewed dependencies\n');
  p.git('add', '-f', '.github', 'pnpm-lock.yaml');
  const tree = p.git('write-tree');
  for (const path of ['.github/workflows/check.yml', '.github/workflows/pr-title.yml', 'pnpm-lock.yaml'])
    p.infrastructure.set(path, p.git('rev-parse', `${tree}:${path}`));
  const ci = p.git('commit-tree', tree, '-p', p.base, '-m', 'ci: reviewed tooling');
  p.git('update-ref', 'refs/heads/ci-only', ci);
  writeFileSync(join(p.shop, 'tests/old.test.ts'), '// Must not be inherited');
  p.git('add', 'tests/old.test.ts');
  const unsafe = p.git('write-tree');
  const old = p.git('commit-tree', unsafe, '-p', ci, '-m', 'test: previous attempt');
  p.git('update-ref', `refs/heads/${oldBranch}`, old);
  p.branches.set(oldBranch, old);
  p.git('read-tree', p.base);
  return {
    p,
    oldBranch,
    old,
    unsafe,
    tree,
    go: (candidate = tree, open = false) => run('fresh', undefined, undefined, { tree: candidate, old, open }),
  };
}

test('LIVE-03: create one replacement only after closure and leave the previous branch intact', async (t) => {
  const { p, go, oldBranch, old } = await replacementFixture(t);
  const blocked = await go(undefined, true);
  assert.notEqual(blocked.code, 0);
  assert.deepEqual(p.writes, []);
  const r = await go();
  assert.equal(r.code, 0, r.log);
  assert.notEqual(r.state.publication.branch, oldBranch);
  assert.equal(p.branches.get(oldBranch), old);
  assert.equal(p.branches.size, 2);
  assert.equal(p.pulls.length, 1);
  assert.match(p.pulls[0].body, /^Closes #4$/m);
  const writes = [...p.writes];
  await go();
  assert.deepEqual(p.writes, writes);
  assert.equal(p.pulls.length, 1);
});

test('LIVE-04: reject old tests and publish only pinned CI files plus the verified repair', async (t) => {
  const { p, go, unsafe } = await replacementFixture(t);
  const rejected = await go(unsafe);
  assert.match(rejected.log, /INFRASTRUCTURE_DENIED/);
  assert.deepEqual(p.writes, []);
  const r = await go();
  assert.equal(r.code, 0, r.log);
  const { commitSha, treeSha } = r.state.publication;
  assert.equal(p.git('rev-parse', commitSha + '^'), p.base);
  assert.equal(p.git('rev-parse', commitSha + '^{tree}'), treeSha);
  assert.equal(p.git('ls-tree', commitSha, 'tests/old.test.ts'), '');
  assert.deepEqual(
    p.git('diff', '--name-only', p.base, commitSha).split('\n').sort(),
    [...p.infrastructure.keys(), 'src/order.ts', 'tests/no-code.test.ts'].sort(),
  );
  for (const [path, sha] of p.infrastructure) assert.equal(p.git('rev-parse', `${commitSha}:${path}`), sha);
});
