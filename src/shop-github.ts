import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import { incidentKey, type ShopEvent } from './evidence.ts';
import { branchFor, type Api, type DestinationRun } from './publication.ts';
import { InputError } from './state.ts';

const owner = 'vasilievpg';
const repository = `${owner}/incident-lab`;
const root = `https://api.github.com/repos/${repository}`;
const web = `https://github.com/${repository}`;
const issueNumber = 4;
export const existingTarget = z
  .strictObject({
    repository: z.literal(repository),
    base: z.literal('main').default('main'),
    existingIssueOnly: z.literal(true),
    issueNumber: z.literal(issueNumber),
    afterClosed: z
      .strictObject({
        prNumber: z.int().positive(),
        expectedHead: z.string().regex(/^[0-9a-f]{40}$/),
        ciTree: z.string().regex(/^[0-9a-f]{40}$/),
      })
      .optional(),
    update: z
      .strictObject({ prNumber: z.int().positive(), expectedHead: z.string().regex(/^[0-9a-f]{40}$/) })
      .optional(),
    ciTimeoutMs: z.int().min(1).max(300000).optional(),
  })
  .refine((t) => !(t.update && t.afterClosed));

function checkOrigin(shop: string) {
  for (const direction of [[], ['--push']]) {
    const origin = execFileSync('git', ['-C', shop, 'remote', 'get-url', ...direction, '--all', 'origin'], {
      env: { PATH: process.env.PATH },
      stdio: 'pipe',
      encoding: 'utf8',
      timeout: 5000,
    })
      .trim()
      .replace(/\.git$/, '');
    if (origin !== web && origin !== `git@github.com:${repository}`) throw new InputError('GITHUB_TARGET_DENIED');
  }
}

// Only the CLI can construct this capability. No token, host, or command comes from model output.
export function ownShop(
  shop: string,
  event: ShopEvent,
  target: z.infer<typeof existingTarget>,
  statePath: string,
  readOnly: boolean,
): DestinationRun {
  existingTarget.parse(target);
  checkOrigin(shop);
  const key = incidentKey(event);
  const release = event.release;
  const issueUrl = `${web}/issues/${issueNumber}`;
  let authorization: string | undefined;
  async function request(path: string, data?: object, timeout = 15000) {
    if (!authorization) {
      const { HOME, PATH, GH_CONFIG_DIR, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS } = process.env;
      const token = execFileSync('gh', ['auth', 'token', '--hostname', 'github.com'], {
        encoding: 'utf8',
        stdio: 'pipe',
        timeout: 8000,
        env: { HOME, PATH, GH_CONFIG_DIR, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS, GH_PROMPT_DISABLED: '1' },
      }).trim();
      if (!token) throw new InputError('GITHUB_AUTH_REQUIRED');
      authorization = `Bearer ${token}`;
    }
    const response = await fetch(root + path, {
      method: data ? (path.startsWith('/git/refs/') || path.startsWith('/pulls/') ? 'PATCH' : 'POST') : 'GET',
      headers: {
        authorization,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'user-agent': 'incident-agent',
      },
      body: data ? JSON.stringify(data) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(Math.min(timeout, 15000)),
    });
    if (!data && response.status === 404 && path.startsWith('/git/ref/heads/repair/')) return undefined;
    if (!response.ok) throw new InputError('GITHUB_UNAVAILABLE');
    return response.json();
  }
  async function existing() {
    try {
      checkOrigin(shop);
      const repo = await request('');
      if (
        repo.full_name !== repository ||
        repo.owner?.login !== owner ||
        repo.archived !== false ||
        repo.default_branch !== 'main' ||
        repo.permissions?.push !== true
      )
        throw new Error();
      const main = await request('/git/ref/heads/main');
      if (main.object?.sha !== release) throw new Error();
      const issue = await request(`/issues/${issueNumber}`);
      if (
        issue.number !== issueNumber ||
        issue.html_url !== issueUrl ||
        issue.repository_url !== root ||
        issue.state !== 'open' ||
        issue.pull_request ||
        typeof issue.body !== 'string' ||
        !issue.body.split(/\r?\n/).includes(`Incident: ${key}`) ||
        !issue.body.includes(`${web}/blob/${release}/`) ||
        !issue.body.includes(`event:${event.event_id}`)
      )
        throw new Error();
      if (target.afterClosed) {
        const { prNumber, expectedHead } = target.afterClosed;
        const old = branchFor(key, release);
        const previous = await request(`/pulls/${prNumber}`);
        const retained = await request(`/git/ref/heads/${old}`);
        if (
          previous.number !== prNumber ||
          previous.html_url !== `${web}/pull/${prNumber}` ||
          previous.state !== 'closed' ||
          previous.merged !== false ||
          previous.head?.repo?.full_name !== repository ||
          previous.head.ref !== old ||
          previous.head.sha !== expectedHead ||
          previous.base?.repo?.full_name !== repository ||
          previous.base.ref !== 'main' ||
          previous.base.sha !== release ||
          retained?.ref !== `refs/heads/${old}` ||
          retained.object?.sha !== expectedHead ||
          !previous.body.split(/\r?\n/).includes(`Closes #${issueNumber}`) ||
          !previous.body.split(/\r?\n/).includes(`Incident: ${key}`)
        )
          throw new Error();
      }
      return { issueNumber, issueUrl };
    } catch {
      throw new InputError('EXISTING_ISSUE_REQUIRED');
    }
  }
  const branch = branchFor(key, release, target.afterClosed?.prNumber);
  let expectedHead = target.update?.expectedHead;
  const api: Api = async (path, data, timeout) => {
    if (data) {
      const allowed = target.update
        ? ['git/trees', 'git/commits', `git/refs/heads/${branch}`, `pulls/${target.update.prNumber}`]
        : ['git/trees', 'git/commits', 'git/refs', 'pulls'];
      if (
        readOnly ||
        !allowed.includes(path) ||
        (path === 'git/refs' &&
          !z
            .strictObject({ ref: z.literal(`refs/heads/${branch}`), sha: z.string().regex(/^[0-9a-f]{40}$/) })
            .safeParse(data).success) ||
        (path === 'pulls' &&
          !z.object({ head: z.literal(branch), base: z.literal('main') }).safeParse(data).success) ||
        (path.startsWith('git/refs/') &&
          !z.strictObject({ sha: z.string().regex(/^[a-f0-9]{40}$/), force: z.literal(false) }).safeParse(data)
            .success) ||
        (path.startsWith('pulls/') && !z.strictObject({ body: z.string() }).safeParse(data).success)
      )
        throw new InputError('GITHUB_TARGET_DENIED');
      await existing();
      if (target.update) {
        const tip = await request(`/git/ref/heads/${branch}`);
        if (tip?.ref !== `refs/heads/${branch}` || tip.object?.sha !== expectedHead)
          throw new InputError('HEAD_MISMATCH');
        // If the PATCH response is lost, the publisher reads both the ref and the PR before continuing.
        if (path === `git/refs/heads/${branch}`) expectedHead = z.object({ sha: z.string() }).parse(data).sha;
      }
    } else if (
      !/^commits\/[a-f0-9]{40}\/check-runs$/.test(path) &&
      (readOnly ||
        !/^(git\/commits\/[a-f0-9]{40}|git\/ref\/heads\/repair\/[a-f0-9]{24}|pulls\?head=[\w%.-]+&base=main&state=all)$/.test(
          path,
        ))
    )
      throw new InputError('GITHUB_TARGET_DENIED');
    const value = await request('/' + path, data, timeout);
    if (!data && path.startsWith('pulls?')) {
      if (
        !Array.isArray(value) ||
        value.some(
          (p) =>
            p.head?.repo?.full_name !== repository ||
            p.base?.repo?.full_name !== repository ||
            p.html_url !== `${web}/pull/${p.number}`,
        )
      )
        throw new InputError('PR_NOT_CONFIRMED');
    }
    if (path.endsWith('/check-runs')) {
      const sha = path.split('/')[1];
      value.check_runs = value.check_runs.filter((item: { head_sha?: string }) => item.head_sha === sha);
    }
    return value;
  };
  return { api, target, statePath, existing };
}
