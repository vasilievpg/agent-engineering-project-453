import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import type { IssueRequest, Target } from './report.ts';

export function allowedRepository(repository: string) {
  return /^[\w-]+\/[\w-][\w.-]*$/.test(repository) && repository.toLowerCase() !== 'hexlet-components/incident-lab';
}

// Only the operator selects the destination. Do not infer it from the report.
export function githubTarget(shop: string, repository: string, release: string): Target {
  const origin = execFileSync('git', ['-C', shop, 'remote', 'get-url', 'origin'], {
    encoding: 'utf8', env: { PATH: process.env.PATH }, stdio: ['ignore', 'pipe', 'ignore'],
  }).trim().replace(/\.git$/, '');
  if (!allowedRepository(repository)
      || ![`git@github.com:${repository}`, `https://github.com/${repository}`].includes(origin)) {
    throw new Error('GITHUB_TARGET_DENIED');
  }
  return { repository, release };
}

// Let gh handle credentials. Do not pass the model key or include CLI errors in a report.
function api(path: string, data?: object): unknown {
  const { PATH, HOME, GH_CONFIG_DIR, GH_TOKEN, GITHUB_TOKEN, DBUS_SESSION_BUS_ADDRESS, XDG_RUNTIME_DIR } = process.env;
  const args = ['api', '--hostname', 'github.com', path];
  if (data) args.push('--method', 'POST', '--input', '-');
  return JSON.parse(execFileSync('gh', args, {
    encoding: 'utf8', input: JSON.stringify(data), stdio: ['pipe', 'pipe', 'pipe'], timeout: 20000, maxBuffer: 16_000_000,
    env: { PATH, HOME, GH_CONFIG_DIR, GH_TOKEN, GITHUB_TOKEN, DBUS_SESSION_BUS_ADDRESS, XDG_RUNTIME_DIR, GH_PROMPT_DISABLED: '1' },
  }));
}

const issue = z.object({ number: z.number().int().positive(), html_url: z.string(), body: z.string().nullable(), pull_request: z.unknown().optional() });

export function publishIssue({ repository, release }: Target, request: IssueRequest) {
  if (!/^[a-f0-9]{40}$/.test(release) || !/^[a-f0-9]{64}$/.test(request.incidentKey)) throw new Error('Invalid identifiers');
  const repo = `repos/${repository}`;
  const login = z.object({ login: z.string() }).parse(api('user')).login;
  const info = z.object({ full_name: z.literal(repository), has_issues: z.literal(true), archived: z.literal(false) }).parse(api(repo));
  if (info.full_name.split('/')[0] !== login) throw new Error('GITHUB_TARGET_DENIED');
  z.object({ sha: z.literal(release) }).parse(api(`${repo}/commits/${release}`));
  return ensureIssue(request, (query, data) => api(`${repo}/issues${query}`, data), repository);
}

export async function ensureIssue(request: IssueRequest, send: (query: string, data?: object) => unknown, repository?: string) {
  const matches = (item: z.infer<typeof issue>) => !item.pull_request && item.body?.split(/\r?\n/).includes(`Incident: ${request.incidentKey}`);
  async function find() {
    for (let page = 1; ; page++) {
      const items = issue.array().parse(await send(`?state=all&per_page=100&page=${page}`));
      const found = items.find(matches);
      if (found || items.length < 100) return found;
    }
  }
  let result = await find();
  if (!result) {
    try {
      result = issue.parse(await send('', { title: request.title, body: request.body }));
    } catch (error) {
      // GitHub may have accepted the write before the response was lost.
      result = await find();
      if (!result) throw error;
    }
  }
  if (!matches(result) || (repository && result.html_url !== `https://github.com/${repository}/issues/${result.number}`)) {
    throw new Error('Invalid issue response');
  }
  return { issueUrl: result.html_url, issueNumber: result.number };
}
