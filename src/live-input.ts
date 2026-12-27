import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { InputError, prepareState } from './state.ts';
import { incidentKey } from './evidence.ts';
import { githubTarget } from './github.ts';
import { existingTarget, ownShop } from './shop-github.ts';
import { config } from './limits.ts';
import { eventSchema, loadShop, shopFiles } from './shop.ts';

const openRouter = 'https://openrouter.ai/api/v1';
const modelId = z.string().min(1).refine(id => id !== 'YOUR_MODEL_ID');
const schema = z.object({
  phase: z.enum(['investigate', 'repair']), event: eventSchema,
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

export function liveInput([first, second, flag, publish, ...extra]: string[]) {
  if (!first || !second || extra.length || (flag !== undefined && (flag !== '--publish' || !publish))) {
    throw new InputError('Use SHOP EVENT_ID or --input FILE, optionally followed by --publish OWNER/NAME.');
  }
  if (first !== '--input') {
    const { event, files } = loadShop(first, second);
    return {
      event, files, dryRun: false, target: publish ? githubTarget(first, publish, event.release) : undefined,
      config: config.parse({ maxModelCalls: 9, maxTurns: 9, maxToolCalls: 12, timeoutMs: 90000 }),
      model: process.env.MODEL_ID ?? 'openai/gpt-4.1-mini', baseURL: openRouter, apiKey: process.env.OPENROUTER_API_KEY,
    };
  }
  const raw = JSON.parse(readFileSync(second, 'utf8'));
  if (raw?.phase === 'ci' || (raw?.phase === 'repair' && publish)) {
    const { event, repository, github, statePath } = schema.pick({event:true,repository:true}).extend({
      github:existingTarget,statePath:z.string().regex(/^var\/[\w-]+\.json$/),
    }).parse(raw);
    const readOnly = raw.phase === 'ci';
    if (raw.dryRun || (readOnly ? !!publish : publish !== github.repository) || repository.url.includes('://') || resolve(second)===resolve(statePath)) throw new InputError('GITHUB_TARGET_DENIED');
    if(repository.ref!==event.release)throw new InputError('SOURCE_REF_MISMATCH');
    const shop=realpathSync(repository.url);
    const publicationRun=ownShop(shop,event,github,statePath,readOnly);
    if(readOnly)return {ci:publicationRun,event};
    const model=schema.shape.model.parse(raw.model);
    if(model.provider!=='compatible'||model.id!=='openai/gpt-4.1-mini')throw new InputError('MODEL_DENIED');
    const limits=config.parse(raw.config??{});
    return {reproduction:{url:shop,ref:repository.ref},event,publicationRun,dryRun:false,
      config:{...limits,maxModelCalls:Math.min(14,limits.maxModelCalls)}, model:model.id,baseURL:model.baseUrl,
      apiKey:process.env.OPENROUTER_API_KEY??process.env.MODEL_API_KEY};
  }
  const input = schema.parse(raw);
  const { event, repository, model, statePath, dryRun } = input;
  if (repository.ref !== event.release) throw new InputError('SOURCE_REF_MISMATCH');
  if (publish && (dryRun || publish !== input.github?.repository)) throw new InputError('GITHUB_TARGET_DENIED');
  if (input.phase === 'repair') {
    if (publish || input.github || statePath || repository.url.includes('://')) throw new InputError('Use a local shop without publication.');
    return {
      reproduction: { url: realpathSync(repository.url), ref: repository.ref },
      event, config: input.config, model: model.id, dryRun,
      baseURL: model.provider === 'openai' ? 'https://api.openai.com/v1' : model.baseUrl,
      apiKey: model.provider === 'openai' ? process.env.OPENAI_API_KEY : process.env.OPENROUTER_API_KEY ?? process.env.MODEL_API_KEY,
    };
  }
  const source = sources(repository.url, event.release, publish);
  if (statePath && !dryRun && resolve(second) === resolve(statePath)) throw new InputError('Unsafe state path');
  const saveState = statePath && !dryRun ? prepareState(statePath, {
    repository: input.github?.repository ?? shopIdentity(repository.url),
    incidentKey: incidentKey(event), release: event.release, baseSha: event.release,
  }) : undefined;
  return {
    event, ...source, config: input.config, model: model.id,
    baseURL: model.provider === 'openai' ? 'https://api.openai.com/v1' : model.baseUrl,
    apiKey: model.provider === 'openai' ? process.env.OPENAI_API_KEY : process.env.OPENROUTER_API_KEY ?? process.env.MODEL_API_KEY,
    dryRun, saveState,
  };
}
