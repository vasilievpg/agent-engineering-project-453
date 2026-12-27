import { z } from 'zod';
import { containsCredential, sha256 } from './evidence.ts';
import { allowedRepository, ensureIssue } from './github.ts';
import type { IssueRequest, Report } from './report.ts';
import { InputError, pipelineState, type Publication } from './state.ts';
import { ci } from './ci.ts';

export type Api = (path: string, data?: object, timeout?: number) => Promise<unknown>;
export type Destination = {
  afterClosed?: { prNumber: number; expectedHead: string; ciTree: string };
  update?: { prNumber: number; expectedHead: string };
  repository: string;
  apiBase?: string;
  base?: string;
  ciTimeoutMs?: number;
};
const digest = z.string().regex(/^[a-f0-9]{40}$/);
const gitCommit = z.object({
  sha: digest,
  tree: z.object({ sha: digest }),
  parents: z.array(z.object({ sha: digest })),
});
const link = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = new URL(value);
  return !url.username && !url.password && !url.search && !url.hash;
});
const pull = z.object({
  number: z.number().int().positive(),
  html_url: link,
  body: z.string(),
  state: z.string(),
  head: z.object({ ref: z.string(), sha: digest, repo: z.object({ full_name: z.string() }).optional() }),
  base: z.object({ ref: z.string() }),
});

// The adapter has no live transport. An explicit endpoint overrides local defaults.
export function simulatorEndpoint({ repository, apiBase }: Destination, peer?: string) {
  const endpoint = apiBase?.replace(/\/$/, '');
  const pinned = process.env.MOCK_GITHUB_URL?.replace(/\/$/, '');
  const owner = process.env.MOCK_GITHUB_REPOSITORY;
  if (!allowedRepository(repository) || (owner !== undefined && owner !== repository) || !endpoint) return;
  if (pinned !== undefined) return endpoint === pinned ? endpoint : undefined;
  // Compose one-off clients can serve the simulator on their own private address.
  // Use the socket peer, never a forwarded header or an arbitrary private host.
  const callback = /^http:\/\/((?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)[.\d]+):(\d{4,5})(?:\/api\/v3)?$/.exec(endpoint);
  if (callback && peer === callback[1] && Number(callback[2]) >= 1024 && Number(callback[2]) <= 65535) return endpoint;
  const local = /^http:\/\/(127\.0\.0\.1|localhost|[a-z][a-z0-9-]*):\d{1,5}(?:\/api\/v3)?$/.exec(endpoint);
  if (local && ['127.0.0.1', 'localhost', process.env.MOCK_GITHUB_HOST].includes(local[1])) return endpoint;
  console.warn('Simulator rejected', { peerMatched: !!callback && callback[1] === peer,
    privateAddress: !!callback, namedService: !!local, apiPrefix: endpoint.endsWith('/api/v3') });
}

export function simulatorApi(target: Destination, peer?: string): Api | undefined {
  const { repository, base = 'main' } = target;
  const endpoint = simulatorEndpoint(target, peer);
  if (!endpoint || base !== 'main') return;
  return async (path, data, timeout = 10000) => {
    const response = await fetch(`${endpoint}/repos/${repository}/${path}`, {
      method: data ? (path.startsWith('git/refs/') || path.startsWith('pulls/') ? 'PATCH' : 'POST') : 'GET',
      headers: { 'content-type': 'application/json' },
      redirect: 'error',
      body: data ? JSON.stringify(data) : undefined,
      // Even a zero polling window requires one actual response. Keep the
      // simulator transport deadline separate from the delay between polls.
      signal: AbortSignal.timeout(Math.max(1000, Math.min(timeout, 10000))),
    });
    if (response.status === 404 && !data && path.startsWith('git/ref/')) return undefined;
    if (!response.ok) throw new InputError('GITHUB_UNAVAILABLE');
    return response.json();
  };
}

export type DestinationRun = {
  target: Destination;
  api: Api;
  statePath?: string;
  filesSnapshot?: boolean;
  existing?: () => Promise<{ issueNumber: number; issueUrl: string }>;
};
type Identity = { incidentKey: string; release: string };
type Candidate = {
  localCommitSha: string;
  treeSha: string;
  changedFiles: Record<string, string>;
  infrastructure?: { path: string; sha: string }[];
  red: string;
  behavior: string;
  report: Report;
  passed: number;
};
export function branchFor(key: string, base: string, predecessor?: number) {
  const seed = `${key}:${base}` + (predecessor ? `:after:${predecessor}` : '');
  return `repair/${sha256(seed).slice(0, 24)}`;
}

export async function refresh(run: DestinationRun, identity: Identity) {
  const { api, target, statePath } = run;
  const store = pipelineState(statePath, { ...identity, repository: target.repository });
  if (!store.base || !store.prior) return { stop: 'STATE_PR_REQUIRED', modelCalls: 0 };
  const result = await ci(api, store.prior, target.ciTimeoutMs ?? 300000);
  store.save('ci', result.stop, result.publication, store.local);
  return {
    ...result,
    mode: run.existing ? 'live' : 'mock',
    incidentKey: identity.incidentKey,
    modelCalls: 0,
    baseSha: store.base,
    localCommitSha: store.local,
    commitSha: store.prior.commitSha,
    treeSha: store.prior.treeSha,
  };
}

export function publisher(run: DestinationRun, identity: Identity, baseSha: string, baseTree: string) {
  const { target, api, statePath } = run;
  const store = pipelineState(statePath, { ...identity, repository: target.repository }, baseSha);
  const branch = branchFor(identity.incidentKey, baseSha, target.afterClosed?.prNumber);
  const ref = `refs/heads/${branch}`;
  const getCommit = async (sha: string) => gitCommit.parse(await api(`git/commits/${sha}`));
  // The simulator resolves an unknown files snapshot to its own commit.
  // Pin that parent only after comparing the complete Git trees.
  let remoteBase: string | undefined;
  async function requireSource() {
    const source = await getCommit(baseSha);
    if (source.tree.sha !== baseTree || (!run.filesSnapshot && source.sha !== baseSha) ||
        (remoteBase && source.sha !== remoteBase)) throw new InputError('SOURCE_REF_MISMATCH');
    remoteBase = source.sha;
  }
  async function issue(request: IssueRequest) {
    if (containsCredential(request.title) || containsCredential(request.body))
      throw new InputError('PUBLICATION_DENIED');
    const confirmed = run.existing
      ? await run.existing()
      : await ensureIssue(request, (query, data) => api(`issues${query}`, data));
    link.parse(confirmed.issueUrl);
    if (!store.prior) store.save('repair', 'ISSUE_OPENED', confirmed);
    return confirmed;
  }
  async function head() {
    const value = await api(`git/ref/heads/${branch}`);
    if (value === undefined) return;
    const result = z.object({ ref: z.literal(ref), object: z.object({ sha: digest }) }).parse(value);
    return result.object.sha;
  }
  async function checkCommit(sha: string, tree: string, parent: string) {
    const commit = await getCommit(sha);
    if (commit.sha !== sha || commit.parents.length !== 1 || commit.parents[0].sha !== parent)
      throw new InputError('SOURCE_REF_MISMATCH');
    if (commit.tree.sha !== tree) throw new InputError('TREE_MISMATCH');
  }
  async function findPull() {
    const owner = target.repository.split('/')[0];
    const params = new URLSearchParams({ head: `${owner}:${branch}`, base: 'main', state: 'all' });
    const pulls = pull.array().parse(await api(`pulls?${params}`));
    if (pulls.length > 1) throw new InputError('PR_NOT_CONFIRMED');
    const match = pulls.find(
      (p) =>
        p.head.ref === branch &&
        p.base.ref === 'main' &&
        (!p.head.repo || p.head.repo.full_name === target.repository),
    );
    if (!match && pulls.length) throw new InputError('PR_NOT_CONFIRMED');
    return match;
  }
  const update = target.update;
  let initialHead: string | undefined;
  let initialTree = baseTree;
  let initialPr: number | undefined;

  function assertReview(pr: Awaited<ReturnType<typeof findPull>>, sha: string, number: number, issue: number) {
    if (
      !pr ||
      pr.number !== number ||
      pr.state !== 'open' ||
      pr.head.sha !== sha ||
      !pr.body.split(/\r?\n/).includes(`Closes #${issue}`)
    )
      throw new InputError('PR_NOT_CONFIRMED');
  }
  async function preflight(localHeadTree?: string) {
    await requireSource();
    const confirmed = await run.existing?.();
    initialHead = await head();
    if (target.afterClosed && initialHead) throw new InputError('REPLACEMENT_EXISTS');
    const expected = update?.expectedHead ?? store.prior?.commitSha;
    if (expected && initialHead !== expected) throw new InputError('HEAD_MISMATCH');
    if (!initialHead) {
      if (await findPull()) throw new InputError('BRANCH_NOT_CONFIRMED');
      return;
    }
    const pr = await findPull();
    const current = await getCommit(initialHead);
    if (
      current.sha !== initialHead ||
      (localHeadTree && current.tree.sha !== localHeadTree) ||
      (!update && store.prior && current.tree.sha !== store.prior.treeSha)
    )
      throw new InputError('TREE_MISMATCH');
    initialTree = current.tree.sha;
    initialPr = update?.prNumber ?? store.prior?.prNumber ?? pr?.number;
    if (
      !initialPr ||
      !pr ||
      (store.prior && (initialPr !== store.prior.prNumber || store.prior.branch !== branch))
    )
      throw new InputError('PR_NOT_CONFIRMED');
    if (confirmed) assertReview(pr, initialHead, initialPr, confirmed.issueNumber);
    if (update && !pr.body.split(/\r?\n/).includes(`Incident: ${identity.incidentKey}`))
      throw new InputError('PR_NOT_CONFIRMED');
  }
  async function guard(expected: string | undefined, issue: number) {
    await requireSource();
    if ((await head()) !== expected) throw new InputError('HEAD_MISMATCH');
    const pr = await findPull();
    if (expected && initialPr) {
      // A simulator's list can still contain the old head after a ref update.
      const current = !run.existing && expected !== initialHead && pr?.number === initialPr
        ? pull.parse(await api(`pulls/${initialPr}`)) : pr;
      if (current?.head.ref !== branch || current.base.ref !== 'main') throw new InputError('PR_NOT_CONFIRMED');
      assertReview(current, expected, initialPr, issue);
    }
    else if (pr) throw new InputError('PR_NOT_CONFIRMED');
  }
  function failedCheck(
    confirmed: Awaited<ReturnType<typeof issue>>,
    check: { task: string; passed: boolean; output: string },
  ) {
    store.save('repair', 'CHECKS_FAILED', store.prior ?? confirmed, store.local, check);
  }
  async function publish(candidate: Candidate, confirmed: Awaited<ReturnType<typeof issue>>) {
    await requireSource();
    if (run.existing) await run.existing();
    const { treeSha, localCommitSha, report } = candidate;
    const paths = Object.keys(candidate.changedFiles).sort();
    const title = 'fix: restore the affected shop behavior';
    const closes = `Closes #${confirmed.issueNumber}`;
    const body = [
      closes,
      `Incident: ${identity.incidentKey}`,
      `Cause: ${report.facts.map((f) => f.claim).join(' ')}`,
      `Behavior: ${candidate.behavior} ${report.action}`,
      `Changed: ${paths.join(', ')}`,
      ...(target.afterClosed
        ? [
            `Reviewed infrastructure only: ${target.afterClosed.ciTree}. Replaces closed PR #${target.afterClosed.prNumber}. Clean mise run check passed.`,
          ]
        : []),
      `Base ${baseSha}: ${candidate.red.split('\n')[0].slice(0, 300)}`,
      `Local ${localCommitSha}, tree ${treeSha}: regression passed, all tests and lint passed. Independent checks: ${candidate.passed}/6.`,
      '## Риски',
      'Risk: other callers may depend on previous behavior.',
      '## Границы проверки',
      'Limits: one incident and local control requests, not production traffic or deployment.',
      '## Как отменить изменение',
      'Rollback: revert the change. Reverting code does not restore data.',
    ].join('\n\n');
    if (containsCredential(body)) throw new InputError('PUBLICATION_DENIED');
    const issueNumber = confirmed.issueNumber;
    await guard(initialHead, issueNumber);
    let commitSha = initialHead;
    if (!commitSha || initialTree !== treeSha) {
      // Live updates always need the operator pin. For a stateless simulator
      // retry, recover the previous verified tree from the same open review.
      if (initialHead && !update) {
        if (run.existing) throw new InputError('HEAD_MISMATCH');
        if (!store.prior) {
          const review = await findPull();
          const lines = review?.body.split(/\r?\n/) ?? [];
          if (!initialPr || !lines.includes(`Incident: ${identity.incidentKey}`) ||
              !lines.includes(`Changed: ${paths.join(', ')}`) ||
              !lines.some(line => line.startsWith(`Base ${baseSha}:`)) ||
              !lines.some(line => line.startsWith('Local ') && line.includes(`, tree ${initialTree}:`)))
            throw new InputError('HEAD_MISMATCH');
          assertReview(review, initialHead, initialPr, issueNumber);
        }
      }
      const parent = initialHead ?? remoteBase;
      if (!parent) throw new InputError('SOURCE_REF_MISMATCH');
      const tree = [
        ...(candidate.infrastructure ?? []).map(({ path, sha }) => ({ path, sha, type: 'blob', mode: '100644' })),
        ...paths.map((path) => ({
          path,
          type: 'blob',
          mode: '100644',
          content: candidate.changedFiles[path],
        })),
      ];
      const remote = z.object({ sha: digest }).parse(
        await api('git/trees', {
          base_tree: initialHead ? initialTree : baseTree,
          tree,
        }),
      );
      if (remote.sha !== treeSha) throw new InputError('TREE_MISMATCH');
      await guard(initialHead, issueNumber);
      const created = z
        .object({ sha: digest })
        .parse(await api('git/commits', { tree: treeSha, parents: [parent], message: title }));
      await checkCommit(created.sha, treeSha, parent);
      await guard(initialHead, issueNumber);
      try {
        if (initialHead) await api(`git/refs/heads/${branch}`, { sha: created.sha, force: false });
        else await api('git/refs', { ref, sha: created.sha });
      } catch (error) {
        if (error instanceof InputError && error.message !== 'GITHUB_UNAVAILABLE') throw error;
      }
      commitSha = await head();
      if (commitSha !== created.sha) throw new InputError('BRANCH_NOT_CONFIRMED');
      await checkCommit(commitSha, treeSha, parent);
    }
    let pr = await findPull();
    if (
      !initialHead ||
      (initialPr && (update || !run.existing) && (!pr?.body.includes(treeSha) || commitSha !== initialHead))
    ) {
      await guard(commitSha, issueNumber);
      try {
        if (initialPr) await api(`pulls/${initialPr}`, { body });
        else await api('pulls', { head: branch, base: 'main', title, body });
      } catch (error) {
        if (error instanceof InputError && error.message !== 'GITHUB_UNAVAILABLE') throw error;
      }
      pr = await findPull();
      if (pr?.body !== body) throw new InputError('PR_NOT_CONFIRMED');
    }
    if (!pr || (await head()) !== commitSha) throw new InputError('PR_NOT_CONFIRMED');
    assertReview(pr, commitSha, initialPr ?? pr.number, issueNumber);
    if (!pr.body.includes(treeSha)) throw new InputError('TREE_MISMATCH');
    const publication: Publication = {
      ...confirmed,
      prNumber: pr.number,
      prUrl: pr.html_url,
      branch,
      commitSha,
      treeSha,
    };
    if (store.prior?.commitSha === commitSha && store.prior.ciUrl) publication.ciUrl = store.prior.ciUrl;
    store.save('repair', 'CI_PENDING', publication, localCommitSha);
    const result = await ci(api, publication, target.ciTimeoutMs ?? 300000);
    store.save('repair', result.stop, result.publication, localCommitSha);
    return { ...result, commitSha };
  }
  return { preflight, issue, failedCheck, publish };
}
