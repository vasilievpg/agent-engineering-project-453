import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { incidentKey } from './evidence.ts';
import { githubTarget } from './github.ts';
import { config } from './limits.ts';
import { eventSchema, loadShop, shopFiles } from './shop.ts';

const openRouter = 'https://openrouter.ai/api/v1';
const modelId = z.string().min(1).refine(id => id !== 'YOUR_MODEL_ID');
const schema = z.object({
  phase: z.literal('investigate'), event: eventSchema,
  repository: z.object({ url: z.string().min(1), ref: z.string() }),
  model: z.discriminatedUnion('provider', [
    z.object({ provider: z.literal('openai'), id: modelId }),
    z.object({ provider: z.literal('compatible'), id: modelId, baseUrl: z.literal(openRouter) }),
  ]),
  config: config.prefault({}),
  github: z.strictObject({ repository: z.string(), base: z.string().optional() }).optional(),
  statePath: z.string().regex(/^var\/[\w-]+\.json$/).optional(), dryRun: z.boolean().default(false),
});

function sources(url: string, release: string, publish?: string) {
  const remote = /^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/.test(url);
  if (!remote && url.includes('://')) throw new Error('Unsupported repository URL');
  const shop = remote ? mkdtempSync(join(tmpdir(), 'incident-shop-')) : realpathSync(url);
  try {
    if (remote) execFileSync('git', ['clone', '--no-checkout', '--', url, shop], {
      env: { PATH: process.env.PATH, GIT_TERMINAL_PROMPT: '0' }, timeout: 30000, stdio: 'ignore',
    });
    const target = publish ? githubTarget(shop, publish, release) : undefined;
    return { target, files: shopFiles(shop, release) };
  } finally { if (remote) rmSync(shop, { recursive: true, force: true }); }
}

function shopIdentity(url: string) {
  return url.startsWith('https://') ? url.replace(/\.git$/, '') : realpathSync(url);
}

export class InputError extends Error {}

export function liveInput([first, second, flag, publish, ...extra]: string[]) {
  if (!first || !second || extra.length || (flag !== undefined && (flag !== '--publish' || !publish))) {
    throw new InputError('Use SHOP EVENT_ID or --input FILE, optionally followed by --publish OWNER/NAME.');
  }
  if (first !== '--input') {
    const { event, files } = loadShop(first, second);
    return {
      event, files, target: publish ? githubTarget(first, publish, event.release) : undefined,
      config: config.parse({ maxModelCalls: 9, maxTurns: 9, maxToolCalls: 12, timeoutMs: 90000 }),
      model: process.env.MODEL_ID ?? 'openai/gpt-4.1-mini', baseURL: openRouter, apiKey: process.env.OPENROUTER_API_KEY,
    };
  }
  const input = schema.parse(JSON.parse(readFileSync(second, 'utf8')));
  const { event, repository, model, statePath, dryRun } = input;
  if (repository.ref !== event.release) throw new InputError('SOURCE_REF_MISMATCH');
  if (publish && (dryRun || publish !== input.github?.repository)) throw new InputError('GITHUB_TARGET_DENIED');
  const source = sources(repository.url, event.release, publish);
  const identity = { repository: input.github?.repository ?? shopIdentity(repository.url), incidentKey: incidentKey(event), release: event.release };
  if (statePath && !dryRun) {
    mkdirSync('var', { recursive: true, mode: 0o700 });
    if (realpathSync('var') !== resolve('var') || resolve(second) === resolve(statePath)) throw new InputError('Unsafe state path');
    if (existsSync(statePath)) {
      const previous = JSON.parse(readFileSync(statePath, 'utf8'));
      if (Object.entries(identity).some(([key, value]) => previous[key] !== value)) throw new InputError('STATE_INPUT_MISMATCH');
    }
  }
  return {
    event, ...source, config: input.config, model: model.id,
    baseURL: model.provider === 'openai' ? 'https://api.openai.com/v1' : model.baseUrl,
    apiKey: model.provider === 'openai' ? process.env.OPENAI_API_KEY : process.env.OPENROUTER_API_KEY ?? process.env.MODEL_API_KEY,
    saveState(publication: { issueNumber: number; issueUrl?: string }) {
      if (!statePath || dryRun) return;
      const state = { ...identity, baseSha: event.release, phase: input.phase, updatedAt: new Date().toISOString(), publication };
      const temp = `${statePath}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(state, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      renameSync(temp, statePath);
    },
  };
}
