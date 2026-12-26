import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { shopFiles } from './shop.ts';

export const repositorySchema = z.object({
  files: z.record(z.string(), z.string()).optional(), url: z.string().optional(), ref: z.string().optional(),
});

// No Git credentials, global filters or hooks from the host. Never execute shop code here.
export function snapshot(repo: z.infer<typeof repositorySchema>, release: string) {
  if (repo.ref !== undefined && repo.ref !== release) return { error: 'SOURCE_REF_MISMATCH' } as const;
  const root = mkdtempSync(join(tmpdir(), 'incident-'));
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000,
    env: {
      PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
      // A repeated files snapshot must identify the same base after a restart.
      GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
    },
  }).trim();
  try {
    if (repo.files) {
      const entries = Object.entries(repo.files);
      if (entries.length > 4096) return { error: 'INPUT_LIMIT' } as const;
      for (const [path, content] of entries) {
        if (path.includes('\\') || path.includes('\0') || path.split('/').some(part =>
          !part || ['.', '..', '.git', 'node_modules'].includes(part.toLowerCase()) || /^\.env(?:\.|$)/i.test(part))) {
          return { error: 'PATH_DENIED' } as const;
        }
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), content, { flag: 'wx' });
      }
      git('init', '-q');
      git('add', '-f', '--', '.');
      git('-c', 'user.name=Agent', '-c', 'user.email=agent@example.invalid', 'commit', '-qm', 'Snapshot', '--allow-empty');
      return { baseSha: git('rev-parse', 'HEAD'), files: repo.files };
    }
    if (!repo.url || repo.url !== process.env.SHOP_URL) return { error: 'SHOP_URL_DENIED' } as const;
    if (!repo.ref || !/^[a-f0-9]{40}$/.test(repo.ref)) return { error: 'SOURCE_REF_MISMATCH' } as const;
    git('clone', '--no-checkout', '--no-local', '--', repo.url, '.');
    try {
      if (git('rev-parse', '--verify', `${repo.ref}^{commit}`) !== release) return { error: 'SOURCE_REF_MISMATCH' } as const;
    } catch { return { error: 'SOURCE_REF_MISMATCH' } as const; }
    return { baseSha: release, files: shopFiles(root, release) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
