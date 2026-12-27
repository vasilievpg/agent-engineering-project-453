import { setTimeout as wait } from 'node:timers/promises';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { containsCredential } from './evidence.ts';

export type Exit = { code: number | null; output: string; timedOut: boolean };
type ShopEnv = { MISE_TRUSTED_CONFIG_PATHS?: string; MISE_DATA_DIR?: string; MISE_OFFLINE?: string; HOME?: string; DATA_DIR?: string; RELEASE?: string; RUN_ID?: string; SHOP_BASE_URL?: string };

// Each shop command owns a POSIX process group, including make, pnpm and test workers.
export function startGroup(cwd: string, program: string, args: string[], deadline: number, env: ShopEnv) {
  const child = spawn(program, args, {
    cwd, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: {
      PATH: process.env.PATH, CI: 'true', HOME: cwd, ...(program === 'mise' ? {} : { HOST: '127.0.0.1', PORT: '0' }), ...env,
      XDG_CACHE_HOME: process.env.APP_PNPM_CACHE ?? resolve('var/pnpm-cache'),
      npm_config_offline: process.env.npm_config_offline === 'true' ? 'true' : 'false',
    },
  });
  let timedOut = false;
  function kill(signal: NodeJS.Signals) {
    if (!child.pid) return;
    try { process.kill(-child.pid, signal); } catch { /* The group already exited. */ }
  }
  const stop = () => { kill('SIGKILL'); };
  const remaining = Math.max(0, deadline - performance.now() - 150);
  const timeout = setTimeout(() => { timedOut = true; kill('SIGTERM'); }, remaining);
  const force = setTimeout(stop, remaining + 100);
  const interrupt = () => process.exit(130);
  const terminate = () => process.exit(143);
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', terminate);
  process.prependOnceListener('exit', stop);
  const closed = new Promise<number | null>(resolve => {
    child.once('error', () => resolve(null));
    child.once('exit', stop);
    child.once('close', resolve);
  }).finally(async () => {
    clearTimeout(timeout);
    clearTimeout(force);
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', terminate);
    process.off('exit', stop);
    stop();
    // The leader can close its pipes before the kernel reaps its descendants.
    const until = Math.min(deadline, performance.now() + 120);
    while (child.pid && performance.now() < until) {
      try { process.kill(-child.pid, 0); } catch { break; }
      await wait(5);
    }
  });
  return { child, closed, stop, get timedOut() { return timedOut; } };
}

export async function command(cwd: string, program: string, args: string[], deadline: number, env: ShopEnv = {}): Promise<Exit> {
  if (deadline - performance.now() <= 150) return { code: null, timedOut: true, output: 'TIME_BUDGET' };
  const group = startGroup(cwd, program, args, Math.min(deadline, performance.now() + 90000), env);
  let output = '';
  const collect = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-16000); };
  group.child.stdout.on('data', collect);
  group.child.stderr.on('data', collect);
  const code = await group.closed;
  return { code, timedOut: group.timedOut, output: containsCredential(output) ? '[redacted]' : output };
}
