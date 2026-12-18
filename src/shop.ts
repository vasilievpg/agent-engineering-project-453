import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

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
export function shopFiles(shop: string, revision: string, includeSupportFiles = false) {
  const git = (...args: string[]) => execFileSync('git', ['--no-replace-objects', '-C', shop, ...args], {
    encoding: 'utf8', env: { PATH: process.env.PATH, GIT_NO_LAZY_FETCH: '1' }, stdio: ['ignore', 'pipe', 'ignore'],
  });
  if (git('rev-parse', '--verify', `${revision}^{commit}`).trim() !== revision) throw new Error('Revision mismatch');
  const files: Record<string, string> = {};
  const paths = ['src', 'public'];
  if (includeSupportFiles) paths.push('tests', 'README', 'README.md', 'Makefile', 'package.json', 'tsconfig.json');
  for (const entry of git('ls-tree', '-rlz', revision, '--', ...paths).split('\0')) {
    const match = /^100(?:644|755) blob ([a-f0-9]+) +(\d+)\t([\w./-]+)$/.exec(entry);
    if (!match || Number(match[2]) > 128000 || /\/(?:\.|node_modules\/)/.test(match[3])) continue;
    if (!includeSupportFiles && !/\.[jt]s$/.test(match[3])) continue;
    files[match[3]] = git('cat-file', 'blob', match[1]);
  }
  if (!Object.keys(files).length) throw new Error('No shop sources');
  return files;
}

export function loadShop(shop: string, eventId: string) {
  const raw = readFileSync(`${shop}/var/events.jsonl`, 'utf8').trim().split('\n')
    .map(line => JSON.parse(line)).find(item => item.event_id === eventId);
  const event = eventSchema.parse(raw);
  const files = shopFiles(shop, event.release);
  return { event, files };
}
