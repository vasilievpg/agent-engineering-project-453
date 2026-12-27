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

export function workspace(copy: Copy, event: ShopEvent, outputBytes: number) {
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
  async function install(deadline: number) {
    if (ready) return true;
    const store = resolve(process.env.APP_PNPM_STORE ?? 'var/pnpm-store');
    const result = await command(root, 'pnpm', ['install', '--frozen-lockfile', '--ignore-scripts', '--prefer-offline', '--store-dir', store], deadline);
    ready = result.code === 0 && !result.timedOut;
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
        const base = await vitest(root, paths, deadline, origin);
        const route = event.tags.route;
        if (route !== '/api/search') return { ...base, reason: undefined };
        if (base.runtimeErrors) return { ...base, reason: 'TEST_RUNTIME_ERROR' as const };
        const modules = clientModules(original, route).map(p => join(root, p));
        const reason = await searchCheck(root, paths, deadline, route, origin, modules, base);
        return { ...base, reason, failedOnBase: base.failedOnBase && !reason };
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
  return { baseSha, execute, install, checks, changes, intact, regression, format, target };
}
