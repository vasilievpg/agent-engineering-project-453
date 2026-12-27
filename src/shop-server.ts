import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { startGroup } from './command.ts';

async function healthy(origin: string, release: string, runId: string, deadline: number) {
  const remaining = Math.floor(deadline - performance.now());
  if (remaining <= 0) return false;
  try {
    const response = await fetch(`${origin}/health`, {
      signal: AbortSignal.timeout(Math.min(remaining, 1000)), redirect: 'error', headers: { 'x-run-id': runId },
    });
    const status = await response.json();
    return response.ok && status.status === 'ok' && status.release === release && status.runId === runId;
  } catch { return false; }
}

// The shop announces its OS-assigned port. Only its own health response permits test import.
export async function withShopServer<T>(root: string, release: string, deadline: number,
  use: (origin: string, runId: string) => Promise<T>): Promise<T | undefined> {
  if (deadline - performance.now() <= 300) return;
  const runId = randomUUID();
  const data = mkdtempSync(join(tmpdir(), 'shop-data-'));
  const cleanup = () => rmSync(data, { force: true, recursive: true });
  const server = startGroup(root, process.execPath, ['src/server.ts'], deadline, {
    DATA_DIR: data, RELEASE: release, RUN_ID: runId,
  });
  process.once('exit', cleanup);
  const lines = createInterface({ input: server.child.stdout });
  server.child.stderr.resume();
  let origin = '';
  let closed = false;
  void server.closed.then(() => { closed = true; });
  lines.on('line', line => {
    if (origin) return;
    try {
      const address = JSON.parse(line).listening;
      if (address?.address === '127.0.0.1' && Number.isInteger(address.port) && address.port > 0) {
        origin = `http://127.0.0.1:${address.port}`;
      }
    } catch { /* Ignore non-JSON startup output. */ }
  });
  try {
    const readyBy = Math.min(deadline - 300, performance.now() + 12000);
    while (!closed && performance.now() < readyBy) {
      if (origin && await healthy(origin, release, runId, readyBy)) {
        const result = await use(origin, runId);
        if (!closed && await healthy(origin, release, runId, deadline - 150)) return result;
        return;
      }
      await pause(40);
    }
  } finally {
    lines.close();
    if (!closed) server.stop();
    await server.closed;
    process.off('exit', cleanup);
    cleanup();
  }
}
