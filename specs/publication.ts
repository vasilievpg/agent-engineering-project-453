import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { text } from 'node:stream/consumers';
import { setTimeout as wait } from 'node:timers/promises';
import { incidentKey } from '../src/evidence.ts';
import { failedSearch } from './search.ts';

const host = '127.0.0.1';
const repository = 'example/shop';
export const issue = { issueNumber: 42, issueUrl: `https://example.invalid/${repository}/issues/42` };
const { event, files, replies } = failedSearch({ github: true });
export const identity = { repository, incidentKey: incidentKey(event), release: event.release };

async function listen(server: Server) {
  server.listen(0, host);
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return address.port;
}

async function start(root: string) {
  const probe = createServer();
  const port = await listen(probe);
  await probe[Symbol.asyncDispose]();
  const base = `http://${host}:${port}`;
  const child = spawn(process.execPath, [resolve('src/server.ts')], {
    cwd: root, stdio: ['ignore', 'ignore', 'inherit'],
    env: { PATH: process.env.PATH, HOST: host, PORT: String(port), GH_TOKEN: 'synthetic-only', GITHUB_TOKEN: 'synthetic-only' },
  });
  const exited = once(child, 'exit');
  async function stop() { child.kill(); await exited; }
  for (let i = 0; i < 200 && child.exitCode === null; i++) {
    if (await fetch(`${base}/health`).then(r => r.ok, () => false)) return { base, stop };
    await wait(50);
  }
  await stop();
  throw new Error('Local adapter failed to start');
}

type Result = {
  stop: string; baseSha: string; publication?: typeof issue;
  investigation?: { calls: number; validationErrors: string[]; report?: { title: string } };
};

export function example() {
  const root = mkdtempSync(join(tmpdir(), 'publication-'));
  mkdirSync(join(root, 'var'));
  const path = join(root, 'var/state.json');
  const state = () => existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  const methods: string[] = [];
  const issues: { number: number; html_url: string; body: string }[] = [];
  let fault: 'disconnect' | '502' | undefined;
  let credentials = false;
  const fake = createServer(async (req, res) => {
    methods.push(req.method!);
    const body = await text(req);
    credentials ||= !!req.headers.authorization || JSON.stringify([req.headers, req.url, body]).includes('synthetic-only');
    if (req.url?.split('?')[0] !== `/repos/${repository}/issues`) return res.writeHead(404).end();
    if (req.method === 'GET') return res.end(JSON.stringify(issues));
    if (req.method !== 'POST') return res.writeHead(405).end();
    const number = 42 + issues.length;
    const created = { number, html_url: `https://example.invalid/${repository}/issues/${number}`, body: JSON.parse(body).body };
    issues.push(created);
    const failure = fault;
    fault = undefined;
    if (failure === 'disconnect') return res.destroy();
    if (failure === '502') return res.writeHead(502).end();
    res.writeHead(201).end(JSON.stringify({ ...created, privateField: 'not-for-state' }));
  });
  return async function exercise<T>(act: (context: {
    root: string; path: string; state: typeof state;
    run: (dryRun?: boolean) => Promise<Result>; restart: () => Promise<void>;
    loseResponse: (how: 'disconnect' | '502') => void;
  }) => Promise<T>) {
    let agent: Awaited<ReturnType<typeof start>> | undefined;
    try {
      const apiBase = `http://${host}:${await listen(fake)}`;
      agent = await start(root);
      const results: Result[] = [];
      const run = async (dryRun = false) => {
        const input = {
          phase: 'investigate', event, repository: { files }, model: { provider: 'scripted', replies },
          github: { repository, apiBase }, statePath: 'var/state.json', dryRun,
        };
        const response = await fetch(`${agent!.base}/check`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15000),
          body: JSON.stringify({ operation: 'run', input }),
        });
        const result = await response.json() as Result;
        results.push(result);
        return result;
      };
      const observed = await act({ root, path, state, run, loseResponse: how => { fault = how; },
        restart: async () => { await agent!.stop(); agent = await start(root); },
      });
      assert.equal(credentials, false, 'The simulator must not receive credentials');
      const last = results.at(-1)!;
      return {
        observed, results, methods, issues, state: state(), requests: methods.filter(method => method !== 'GET'),
        run: { mode: 'mock', stop: last.stop, calls: last.investigation?.calls ?? 0, validationErrors: last.investigation?.validationErrors ?? [] },
      };
    } finally {
      await agent?.stop();
      await fake[Symbol.asyncDispose]();
      rmSync(root, { recursive: true, force: true });
    }
  };
}
