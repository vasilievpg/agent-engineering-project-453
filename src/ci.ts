import { setTimeout as wait } from 'node:timers/promises';
import { z } from 'zod';
import type { Publication } from './state.ts';
import type { Api } from './publication.ts';

const run = z.object({
  name: z.string(),
  status: z.string(),
  conclusion: z.string().nullish(),
  head_sha: z.string().optional(),
  html_url: z.url({ protocol: /^https?$/ }).optional(),
});
const checks = z.object({ check_runs: z.array(run) });

export async function ci(api: Api, saved: Publication, timeoutMs: number) {
  const deadline = performance.now() + timeoutMs;
  const publication = { ...saved };
  delete publication.ciStatus;
  do {
    try {
      const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
      const result = checks.parse(await api(`commits/${saved.commitSha}/check-runs`, undefined, remaining));
      const required = ['check', 'lint'].map((name) =>
        result.check_runs.find(
          (item) => item.name === name && (!item.head_sha || item.head_sha === saved.commitSha),
        ),
      );
      const url = required.find((item) => item?.html_url)?.html_url;
      if (url) {
        const link = new URL(url);
        if (!link.username && !link.password && !link.search && !link.hash) publication.ciUrl = url;
      }
      if (
        required.some((item) => item?.status === 'completed' && item.conclusion && item.conclusion !== 'success')
      ) {
        publication.ciStatus = 'failure';
        return { stop: 'CI_FAILED', publication };
      }
      if (required.every((item) => item?.status === 'completed' && item.conclusion === 'success')) {
        publication.ciStatus = 'success';
        return { stop: 'PR_OPENED', publication };
      }
    } catch {
      return { stop: 'CI_FETCH_UNAVAILABLE', publication };
    }
    await wait(Math.max(0, Math.ceil(Math.min(1000, deadline - performance.now()))));
  } while (performance.now() < deadline);
  publication.ciStatus = 'pending';
  return { stop: 'CI_PENDING', publication };
}
