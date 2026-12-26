import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';

export class InputError extends Error {}

type Identity = { repository: string; incidentKey: string; release: string; baseSha: string };
const link = z.url({ protocol: /^https?$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.search && !url.hash;
});
const number = z.number().int().positive();
const issueRef = z.object({ issueNumber: number, issueUrl: link });
const prRef = z.object({ prNumber: number, prUrl: link });

// The adapter accepts untrusted paths. Never follow a link to a different directory.
function directory(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) mkdirSync(path, { mode: 0o700 });
  else if (!stat.isDirectory()) throw new InputError('PATH_DENIED');
}

function stateFile(path: string) {
  const file = resolve(path);
  const root = [resolve('var'), resolve(tmpdir())].find(dir => file.startsWith(dir + sep));
  if (!root || path.split(/[\\/]/).includes('..') || !/^[\w-][\w.-]*\.json$/.test(basename(file)) || basename(file) === 'package.json') {
    throw new InputError('PATH_DENIED');
  }
  directory(root);
  let parent = root;
  for (const part of relative(root, dirname(file)).split(sep).filter(Boolean)) {
    if (!/^[\w-][\w.-]*$/.test(part)) throw new InputError('PATH_DENIED');
    parent = join(parent, part);
    directory(parent);
  }
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536)) throw new InputError('PATH_DENIED');
  return { file, exists: !!stat };
}

export function prepareState(path: string, identity: Identity) {
  const { file, exists } = stateFile(path);
  const previous = exists ? JSON.parse(readFileSync(file, 'utf8')) : undefined;
  if (exists && Object.entries(identity).some(([key, value]) => previous?.[key] !== value)) {
    throw new InputError('STATE_INPUT_MISMATCH');
  }
  // Retain a known PR reference, never a raw API response or a stale issue link.
  const pr = prRef.safeParse(previous?.publication).data;
  return (issue: { issueNumber: number; issueUrl?: string }) => {
    const publication = { ...issueRef.parse(issue), ...pr };
    const state = { ...identity, phase: 'investigate', updatedAt: new Date().toISOString(), publication };
    const temp = join(dirname(file), `.${randomUUID()}.tmp`);
    try {
      writeFileSync(temp, JSON.stringify(state, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      renameSync(temp, file);
    } finally { rmSync(temp, { force: true }); }
  };
}

export function saveReport(record: { incidentKey: string; [key: string]: unknown }) {
  directory('reports');
  const path = `reports/${record.incidentKey}-${randomUUID()}.json`;
  writeFileSync(path, JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return path;
}
