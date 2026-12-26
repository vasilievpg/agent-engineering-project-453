import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { readable } from './evidence.ts';
import { ingest } from './ingest.ts';

// Project only the fields needed for diagnosis. Exclude headers, users and SDK context.
const frame = z.object({
  filename: z.string(), function: z.string().optional(), lineno: z.number().optional(), in_app: z.boolean().optional(),
});
export const eventSchema = z.object({
  event_id: z.string().regex(/^[a-f0-9]{32}$/), release: z.string().regex(/^[a-f0-9]{40}$/),
  tags: z.object({ route: z.string() }),
  exception: z.object({ values: z.array(z.object({
    type: z.string(), value: z.string(), stacktrace: z.object({
      frames: z.array(frame).transform(frames => frames.filter(f => f.in_app)),
    }),
  })).min(1) }),
});

// Read regular source blobs from the recorded commit, not the current working tree.
export function shopFiles(shop: string, revision: string) {
  const git = (...args: string[]) => execFileSync('git', ['--no-replace-objects', '-C', shop, ...args], {
    encoding: 'utf8', env: { PATH: process.env.PATH, GIT_NO_LAZY_FETCH: '1' }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (git('rev-parse', '--verify', `${revision}^{commit}`).trim() !== revision) throw new Error('Revision mismatch');
  const files: Record<string, string> = {};
  const paths = ['src', 'public', 'tests', 'README', 'README.md', 'Makefile', 'package.json', 'tsconfig.json'];
  for (const entry of git('ls-tree', '-rlz', revision, '--', ...paths).split('\0')) {
    const match = /^100(?:644|755) blob ([a-f0-9]+) +(\d+)\t([\w./-]+)$/.exec(entry);
    if (!match || Number(match[2]) > 128000 || !readable(match[3])) continue;
    files[match[3]] = git('cat-file', 'blob', match[1]);
  }
  return files;
}

export function loadShop(shop: string, eventId: string) {
  const path = join(realpathSync(shop), 'var/events.jsonl');
  if (realpathSync(path) !== path) throw new Error('PATH_DENIED');
  const { incidents, rejected } = ingest(readFileSync(path, 'utf8'));
  for (const { line, error } of rejected) console.error(`events.jsonl:${line}: ${error}`);
  const raw = incidents.flatMap(group => group.events).find(item => item.event_id === eventId);
  const event = eventSchema.parse(raw);
  const files = shopFiles(shop, event.release);
  return { event, files };
}
