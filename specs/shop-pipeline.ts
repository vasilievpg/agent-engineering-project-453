import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import type { TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { incidentKey, sha256 } from '../src/evidence.ts';

const host = '127.0.0.1';
// Keep this adapter separate from the issue-only adapter and ephemeral shop ports.
const adapterHost = '127.0.0.2';
const owner = 'example/shop';
const file = 'src/order.ts';
const broken = `type Input = {coupon?: string, quantity: number};
export function total(input: Input) {
 const code = input.coupon.trim();
 return input.quantity * (code === 'WELCOME' ? 90 : 100);
}`;
const fixed = broken.replace('coupon.trim', 'coupon?.trim');
export const portable = `import { test, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
test('order without coupon',async()=>{
 const child=spawn(process.execPath,['src/server.ts'],{env:{HOST:'127.0.0.1',PORT:'0'},timeout:5000});
 const stopped=once(child,'close');
 try {
  const [line]=await once(child.stdout,'data');
  const res=await fetch('http://127.0.0.1:'+JSON.parse(line).listening.port+'/api/orders',{method:'POST',body:JSON.stringify({items:[{productId:1,quantity:1}]})});
  expect((await res.json()).total).toBe(100);
 } finally {child.kill();await stopped;}
});`;
const test = `import {test, expect} from 'vitest';
test('order without coupon',async()=>{
 const res=await fetch(process.env.SHOP_BASE_URL+'/api/orders',{method:'POST',body:JSON.stringify({items:[{productId:1,quantity:1}]})});
 expect((await res.json()).total).toBe(100);
});`;
const server = `import {createServer} from 'node:http'; import {total} from './order.ts';
const app=createServer(async(req,res)=>{
 const send=value=>res.end(JSON.stringify(value));
 if(req.url==='/health')return send({status:'ok',release:process.env.RELEASE,runId:process.env.RUN_ID});
 if(req.url==='/api/products')return send({products:[1,2,3].map(id=>({id,name:'item'+id,price:100*id}))});
 if(req.url==='/api/cart')return send({total:100,lines:[{productId:1}]});
 let body=''; for await(const part of req)body+=part;
 try { const {coupon,items}=JSON.parse(body);send({id:42,total:total({coupon,quantity:items[0].quantity})}); }
 catch {res.statusCode=500;send({error:'order failed'});}
});app.listen(+process.env.PORT,process.env.HOST,()=>console.log(JSON.stringify({listening:app.address()})));`;
async function listen(app: Server, addressHost = host) {
  app.listen(0, addressHost);
  await once(app, 'listening');
  const address = app.address();
  assert.ok(address && typeof address !== 'string');
  return address.port;
}

// The simulator builds actual Git trees independently of the workflow. Only remote
// responses are synthetic. Lost writes take effect before the 502 is sent.
export async function pipeline(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'publish-'));
  const shop = join(root, 'shop');
  mkdirSync(shop);
  const statePath = join(root, 'state.json');
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: shop,
      encoding: 'utf8',
      env: { PATH: process.env.PATH },
      stdio: 'pipe',
    }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Local');
  git('config', 'user.email', 'local@example.invalid');
  const files: Record<string, string> = {
    'package.json': readFileSync('shop-deps/package.json', 'utf8'),
    'pnpm-lock.yaml': readFileSync('shop-deps/pnpm-lock.yaml', 'utf8'),
    'mise.toml': `[tasks.check]
run = ["git diff --exit-code HEAD", 'test -z "$SHOP_BASE_URL"', "pnpm test"]`,
    Makefile: 'test:\n\tpnpm test\nlint:\n\tpnpm exec oxfmt --check src/order.ts tests/no-code.test.ts\n',
    'tests/base.test.ts': `import {test,expect} from 'vitest';test('works',()=>expect(1).toBe(1));`,
    'src/server.ts': server,
    [file]: broken,
    'src/telemetry.ts': 'export const retained = true;',
  };
  mkdirSync(join(shop, 'src'));
  mkdirSync(join(shop, 'tests'));
  for (const [path, content] of Object.entries(files)) writeFileSync(join(shop, path), content);
  git('add', '.');
  git('commit', '-qm', 'Initial shop');
  const base = git('rev-parse', 'HEAD');
  const baseTree = git('rev-parse', 'HEAD^{tree}');
  const event = {
    event_id: 'local',
    release: base,
    tags: { route: '/api/orders' },
    exception: {
      values: [
        {
          type: 'Error',
          value: 'Cannot trim',
          stacktrace: { frames: [{ filename: file, lineno: 3, in_app: true }] },
        },
      ],
    },
  };
  const report = {
    incidentKey: incidentKey(event),
    title: 'Orders without a coupon fail',
    facts: [
      { claim: 'Order failed', refs: ['event:local'] },
      { claim: 'The optional coupon is read as a string', refs: [`source:${file}:1-80:${sha256(broken)}`] },
    ],
    hypotheses: [],
    questions: [],
    action: 'Allow orders without a coupon',
  };
  const call = (name: string, args = {}) => ({ id: sha256(JSON.stringify([name, args])), name, arguments: args });
  const done = { calls: [], report };
  const mode = { dependent: false, ci: 'success', wrongTree: false, wrongBase: false, partial: false };
  const lost = new Set<string>();
  const writes: string[] = [];
  const queries: string[] = [];
  const issues: { number: number; html_url: string; body: string }[] = [];
  const pulls: {
    number: number;
    html_url: string;
    body: string;
    title: string;
    head: { ref: string; sha: string };
    base: { ref: string };
    state: string;
  }[] = [];
  const branches = new Map<string, string>();
  const infrastructure = new Map<string, string>();
  let failure: unknown;
  const api = createServer(async (req, res) => {
    const answer = (value: unknown, status = 200) => {
      res.statusCode = status;
      res.end(JSON.stringify(value));
    };
    try {
      assert.equal(req.headers.authorization, undefined);
      const url = new URL(req.url!, 'http://localhost');
      const prefix = `/repos/${owner}/`;
      assert.ok(url.pathname.startsWith(prefix));
      const path = decodeURIComponent(url.pathname.slice(prefix.length));
      if (req.method === 'GET') {
        queries.push(path);
        if (path === 'issues') return answer(issues);
        if (path === 'pulls') return answer(pulls);
        if (path === 'pulls/7') return answer(pulls[0]);
        if (path.startsWith('git/ref/heads/')) {
          const name = path.slice('git/ref/heads/'.length);
          const sha = name === 'main' ? base : branches.get(name);
          return sha ? answer({ ref: `refs/heads/${name}`, object: { sha } }) : answer({}, 404);
        }
        if (path.startsWith('git/commits/')) {
          const sha = path.split('/').at(-1)!;
          const parent = sha === base ? [] : [{ sha: git('rev-parse', sha + '^') }];
          return answer({
            sha: mode.wrongBase ? '0'.repeat(40) : sha,
            tree: { sha: git('rev-parse', sha + '^{tree}') },
            parents: parent,
          });
        }
        if (path.endsWith('/check-runs')) {
          if (mode.ci === 'unavailable') return answer({}, 503);
          const sha = path.split('/')[1];
          const runs = ['check', 'lint'].map((name) => ({
            name,
            head_sha: mode.ci === 'foreign' ? base : sha,
            status: mode.ci === 'pending' && name === 'lint' ? 'in_progress' : 'completed',
            conclusion: mode.ci === 'failure' && name === 'lint' ? 'failure' : 'success',
            html_url: `https://example.invalid/ci/${sha}`,
          }));
          return answer({ check_runs: runs });
        }
        return answer({}, 404);
      }
      assert.ok(req.method === 'POST' || req.method === 'PATCH');
      writes.push(path);
      const data = JSON.parse(await text(req));
      const created = (value: unknown) => (lost.delete(path) ? answer({}, 502) : answer(value, 201));
      if (req.method === 'PATCH') {
        const pr = pulls[0];
        if (path === `git/refs/heads/${pr.head.ref}`) {
          assert.equal(data.force, false);
          assert.equal(git('rev-parse', data.sha + '^'), branches.get(pr.head.ref));
          branches.set(pr.head.ref, data.sha);
          pr.head.sha = data.sha;
        } else {
          assert.equal(path, `pulls/${pr.number}`);
          assert.deepEqual(Object.keys(data), ['body']);
          pr.body = data.body;
        }
        return created(pr);
      }
      if (path === 'issues') {
        issues.push({ number: 42, html_url: 'https://example.invalid/issues/42', body: data.body });
        return created(issues.at(-1));
      }
      if (path === 'git/trees') {
        assert.equal(data.base_tree, pulls.length ? git('rev-parse', pulls[0].head.sha + '^{tree}') : baseTree);
        git('read-tree', data.base_tree);
        for (const entry of data.tree) {
          if (infrastructure.has(entry.path)) {
            assert.equal(entry.sha, infrastructure.get(entry.path));
            git('update-index', '--add', '--cacheinfo', entry.mode, entry.sha, entry.path);
            continue;
          }
          assert.ok([file, 'tests/no-code.test.ts'].includes(entry.path));
          const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
            cwd: shop,
            input: entry.content,
            encoding: 'utf8',
          }).trim();
          git('update-index', '--add', '--cacheinfo', entry.mode, blob, entry.path);
        }
        const sha = git('write-tree');
        git('read-tree', baseTree);
        return created({ sha: mode.wrongTree ? baseTree : sha });
      }
      if (path === 'git/commits') {
        assert.deepEqual(data.parents, [pulls[0]?.head.sha ?? base]);
        assert.match(data.message, /^fix:/);
        const sha = git('commit-tree', data.tree, '-p', data.parents[0], '-m', data.message);
        return created({ sha, tree: { sha: data.tree } });
      }
      if (path === 'git/refs') {
        const name = data.ref.slice('refs/heads/'.length);
        assert.notEqual(name, 'main');
        assert.ok(!branches.has(name));
        branches.set(name, data.sha);
        return created({ ref: data.ref, object: { sha: data.sha } });
      }
      if (path === 'pulls') {
        assert.ok(branches.has(data.head));
        pulls.push({
          number: 7,
          html_url: 'https://example.invalid/pull/7',
          state: 'open',
          title: data.title,
          body: data.body,
          head: { ref: data.head, sha: branches.get(data.head)! },
          base: { ref: data.base },
        });
        return created(pulls.at(-1));
      }
      throw new Error('Unexpected publication request');
    } catch (error) {
      failure = error;
      answer({}, 500);
    }
  });
  const apiBase = `http://${host}:${await listen(api)}`;
  let stop: () => Promise<void> = async () => {};
  let endpoint = '';
  t.after(async () => {
    await stop();
    await api[Symbol.asyncDispose]();
    rmSync(root, { recursive: true, force: true });
    if (failure) throw failure;
  });
  async function restart() {
    await stop();
    const probe = createServer();
    const port = await listen(probe, adapterHost);
    await probe[Symbol.asyncDispose]();
    endpoint = `http://${adapterHost}:${port}`;
    const child = spawn('make', ['start'], {
      detached: true,
      stdio: 'ignore',
      env: {
        PATH: process.env.PATH,
        HOME: root,
        HOST: adapterHost,
        PORT: String(port),
        SHOP_URL: shop,
        MOCK_GITHUB_URL: apiBase,
        MOCK_GITHUB_REPOSITORY: owner,
        npm_config_offline: 'true',
      },
    });
    const exited = once(child, 'exit');
    stop = async () => {
      if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid!, 'SIGTERM');
      await exited;
    };
    for (let i = 0; i < 200 && child.exitCode === null; i++) {
      if (
        await fetch(endpoint + '/health').then(
          (r) => r.ok,
          () => false,
        )
      )
        return;
      await wait(50);
    }
    throw new Error('Adapter unavailable');
  }
  await restart();
  async function run(override: Record<string, unknown> = {}) {
    const content = mode.partial ? fixed.replace('input.quantity *', '1 *') : fixed;
    const replies = [
      { calls: [call('read_event'), call('read_file', { path: file })] },
      done,
      {
        calls: [
          call('write_file', { path: file, content }),
          call('write_file', { path: 'tests/no-code.test.ts', content: mode.dependent ? test : portable }),
        ],
      },
      done,
    ];
    const input = {
      event,
      repository: { url: shop, ref: base },
      statePath,
      github: { apiBase, repository: owner, base: 'main', ciTimeoutMs: 160 },
      ...(override.phase === 'ci' ? {} : { model: { provider: 'scripted', replies } }),
      ...override,
    };
    const response = await fetch(endpoint + '/check', {
      method: 'POST',
      body: JSON.stringify({ operation: 'run', input }),
      signal: AbortSignal.timeout(60000),
    });
    return await response.json();
  }
  return {
    run,
    restart,
    git,
    base,
    mode,
    issues,
    pulls,
    branches,
    infrastructure,
    lost,
    writes,
    queries,
    apiBase,
    shop,
    statePath,
    state: () => JSON.parse(readFileSync(statePath, 'utf8')),
  };
}
