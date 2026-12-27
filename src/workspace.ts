import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { withShopServer } from './shop-server.ts';
import { clientModules } from './capabilities.ts';
import { command } from './command.ts';
import { containsCredential, readable, readTool, type ReadResult, type ShopEvent } from './evidence.ts';
import type { openShop } from './repository.ts';
import { searchCheck } from './search-check.ts';
import { routes, verify } from './verify.ts';
import { vitest } from './vitest.ts';

type Copy = Extract<ReturnType<typeof openShop>, { baseSha: string }>;
export type Workspace = ReturnType<typeof workspace>;

export function workspace(copy: Copy, event: ShopEvent, outputBytes: number, parent = copy.baseSha, initialTree = parent) {
  const { root, git, baseSha, files } = copy;
  git('checkout', '--detach', baseSha);
  const original = { ...files };
  const written = new Set<string>();
  const tracked = new Set(git('ls-files', '-z').split('\0'));
  let ready = false;

  function write(path: string, content: string): ReadResult {
    if (Buffer.byteLength(content) > 128000) return { ok: false, error: 'FILE_LIMIT' };
    const denied = { ok: false, error: 'PATH_DENIED' } as const;
    if (!readable(path) || !/^(src|public|tests)\//.test(path) || path === 'src/telemetry.ts' || containsCredential(content)) return denied;
    if (path.startsWith('tests/') && (tracked.has(path) || !path.endsWith('.test.ts'))) return denied;
    let dest = root;
    for (const part of path.split('/')) {
      dest = join(dest, part);
      const stat = lstatSync(dest, { throwIfNoEntry: false });
      if (stat && (dest === join(root, path) ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory())) return denied;
    }
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, content);
    written.add(path);
    files[path] = content;
    return { ok: true, data: { written: path }, evidence: [] };
  }
  function changes(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const path of written) {
      const text = readFileSync(join(root, path), 'utf8');
      if (text !== original[path]) out[path] = text;
    }
    return out;
  }
  async function dependencies(directory: string, deadline: number) {
    const store = resolve(process.env.APP_PNPM_STORE ?? 'var/pnpm-store');
    const result = await command(directory, 'pnpm', ['install', '--frozen-lockfile', '--ignore-scripts', '--prefer-offline', '--store-dir', store], deadline);
    return result.code === 0 && !result.timedOut;
  }
  async function install(deadline: number) {
    ready ||= await dependencies(root, deadline);
    return ready;
  }
  async function checks(deadline: number, lint = true) {
    if (lint && [...written].some(path => path.startsWith('tests/'))) {
      return await withShopServer(root, baseSha, deadline, origin => runChecks(deadline, lint, origin))
        ?? { passed: false, output: 'APPLICATION_UNAVAILABLE' };
    }
    return runChecks(deadline, lint);
  }
  async function runChecks(deadline: number, lint: boolean, origin?: string) {
    let output = '';
    for (const target of lint ? ['test', 'lint'] : ['test']) {
      const result = await command(root, 'make', [target], deadline, { SHOP_BASE_URL: origin });
      output = (output + result.output).slice(-16000);
      if (result.code !== 0 || result.timedOut) return { passed: false, output };
    }
    return { passed: true, output };
  }
  async function execute(name: string, args: Record<string, unknown>, deadline: number): Promise<ReadResult> {
    let result: ReadResult;
    if (name === 'write_file' && typeof args.path === 'string' && typeof args.content === 'string') {
      result = write(args.path, args.content);
    } else if (name === 'verify_app' && !Object.keys(args).length) {
      if (!routes.includes(event.tags.route)) return {ok:false,error:'UNSUPPORTED_ROUTE'};
      if (!await install(deadline)) return {ok:false,error:'APPLICATION_SETUP_FAILED'};
      const verified = await verify(root,baseSha,event.tags.route,deadline, {module:'public/api.js',name:'searchUrl'});
      if (!verified) return {ok:false,error:'APPLICATION_UNAVAILABLE'};
      result = { ok: true, data: verified, evidence: [{ kind: 'verification', id: `verification:${verified.runId}`, value: verified }] };
    } else if (name === 'run_checks' && !Object.keys(args).length) {
      if (!await install(deadline)) return { ok: false, error: 'APPLICATION_SETUP_FAILED' };
      result = { ok: true, data: await checks(deadline), evidence: [] };
    } else return readTool(event, files, name, args, outputBytes);
    return Buffer.byteLength(JSON.stringify(result)) <= outputBytes ? result :
      { ok: false, error: 'OUTPUT_LIMIT: request a narrower range', truncated: true };
  }
  function intact() {
    return git('rev-parse', 'HEAD') === baseSha && !git('diff', '--name-only', baseSha, '--', 'src/telemetry.ts', '.github', 'tests') &&
      [...written].every(path => readFileSync(join(root, path), 'utf8') === files[path]);
  }
  async function regression(paths: string[], deadline: number) {
    // Swap whole directories so even candidate-only modules disappear on the base.
    const backup = mkdtempSync(join(tmpdir(), 'candidate-'));
    const clearBackup = () => rmSync(backup, { recursive: true, force: true });
    process.once('exit', clearBackup);
    const moved: string[] = [];
    try {
      for (const dir of ['src', 'public']) {
        if (existsSync(join(root, dir))) renameSync(join(root, dir), join(backup, dir));
        moved.push(dir);
        if (git('ls-tree', baseSha, '--', dir)) git('restore', `--source=${baseSha}`, '--', dir);
      }
      const result = await withShopServer(root, baseSha, deadline, async origin => {
        const route = event.tags.route;
        const incident = route === '/api/search' ? event.exception.values.at(-1)?.value : undefined;
        const base = await vitest(root, paths, deadline, origin, undefined, incident);
        if (route !== '/api/search') return { ...base, reason: undefined };
        if (base.runtimeErrors) return { ...base, reason: 'TEST_RUNTIME_ERROR' as const };
        const modules = clientModules(original, route).map(p => join(root, p));
        const reason = await searchCheck(root, paths, deadline, route, origin, modules, base);
        return { ...base, reason, failedOnBase: (base.failedOnBase || ('incidentFailure' in base && base.incidentFailure)) && !reason };
      });
      return result ?? {
        reason: 'APPLICATION_UNAVAILABLE' as const, failedOnBase: false, failedTests: 0,
        runtimeErrors: 1, passed: false, failedCases: [], output: 'APPLICATION_UNAVAILABLE',
      };
    } finally {
      for (const dir of moved) {
        rmSync(join(root, dir), { recursive: true, force: true });
        if (existsSync(join(backup, dir))) renameSync(join(backup, dir), join(root, dir));
      }
      process.off('exit', clearBackup);
      clearBackup();
    }
  }
  async function format(deadline: number) {
    const paths = Object.keys(changes());
    if (!paths.length) return {passed:false,output:'NO_CHANGE'};
    const result = await command(root,'pnpm',['exec','oxfmt',...paths],deadline);
    for (const path of paths) files[path]=readFileSync(join(root,path),'utf8');
    return {passed:result.code===0 && !result.timedOut,output:result.output};
  }
  async function target(paths:string[],deadline:number) {
    return withShopServer(root,baseSha,deadline,origin=>vitest(root,paths,deadline,origin));
  }
  // Keep HEAD at the event revision for retries. Commit only the approved paths,
  // then export the committed index into a new directory without the author's build products.
  async function committed<T>(deadline: number, use: (directory: string, sha: string) => Promise<T>) {
    const directory = mkdtempSync(join(tmpdir(), 'verified-'));
    const cleanup = () => rmSync(directory, { recursive: true, force: true });
    process.once('exit', cleanup);
    try {
      const paths = Object.keys(changes()).sort();
      git('read-tree', initialTree);
      git('add', '-f', '--', ...paths);
      const treeSha = git('write-tree');
      const localCommitSha = git('-c', 'user.name=Agent', '-c', 'user.email=agent@example.invalid',
        'commit-tree', treeSha, '-p', parent, '-m', 'fix: restore shop behavior and cover the regression');
      const changed = git('diff', '--name-only', initialTree, localCommitSha).split('\n').filter(Boolean);
      if (changed.some(path => !paths.includes(path))) return;
      const patch = git('diff', '--no-ext-diff', parent, localCommitSha);
      git('read-tree', localCommitSha);
      git('checkout-index', '--all', `--prefix=${directory}/`);
      const same = () => !git(`--work-tree=${directory}`, 'diff', '--name-only', localCommitSha) &&
        paths.every(path => readFileSync(join(directory, path), 'utf8') === files[path]);
      if (!await dependencies(directory, deadline) || !same()) return;
      const verification = await use(directory, localCommitSha);
      if (same()) return { verification, localCommitSha, treeSha, patch };
    } finally {
      process.off('exit', cleanup);
      cleanup();
      git('read-tree', baseSha);
    }
  }
  // The verifier and the model never supply a server to this checkout.
  async function cleanCheck(sha: string, deadline: number, snapshot = false) {
    const home = mkdtempSync(join(tmpdir(), 'shop-check-'));
    const directory = join(home, 'shop');
    const task = snapshot ? 'make test lint' : 'mise run check';
    try {
      git('worktree', 'add', '--detach', directory, sha);
      if (!await dependencies(directory, deadline))
        return { task, passed: false, output: 'Frozen dependency installation failed' };
      // File bundles have the contract Make targets, not a provisioned CI toolchain.
      // A real checkout still requires the complete shop CI task.
      const result = snapshot ? await command(directory, 'make', ['test', 'lint'], deadline, { HOME: home })
        : await command(directory, 'mise', ['run', 'check'], deadline, {
        HOME: home, MISE_TRUSTED_CONFIG_PATHS: directory, MISE_OFFLINE: 'true',
        MISE_DATA_DIR: process.env.APP_MISE_DATA_DIR ?? join(home, 'tools'),
      });
      const unchanged = git('-C', directory, 'rev-parse', 'HEAD') === sha &&
        !git('-C', directory, 'diff', '--name-only', sha);
      const passed = unchanged && result.code === 0 && !result.timedOut;
      const output = !unchanged ? 'Candidate changed during check' : result.timedOut ? 'TIME_BUDGET' :
        result.output.replaceAll(home, '.').replaceAll(root, '.') || `${task} exit: ${result.code ?? 'not available'}`;
      return { task, passed, code: result.code, output };
    } catch {
      return { task, passed: false, output: 'Cannot verify clean checkout' };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
  return { parent, cleanCheck, baseSha, execute, install, checks, changes, intact, regression, format, target, committed };
}
