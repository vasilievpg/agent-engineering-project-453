import { clientModules, inspectShop } from './capabilities.ts';
import { incidentKey } from './evidence.ts';
import { investigate, type Input } from './investigate.ts';
import { openShop, type Repository } from './repository.ts';
import { workspace } from './workspace.ts';

type Source = Pick<Input, 'event' | 'config'> & { repository: Repository };
type Provider = Pick<Extract<Input, { live: unknown }>, 'live'> | Pick<Extract<Input, { replies: unknown }>, 'replies'>;

// Stop at the evidence for the original failure. No publisher or candidate acceptance here.
export async function reproduce(input: Source & Provider) {
  const { event, config, repository } = input;
  const started = performance.now();
  const mode = 'live' in input ? 'live' : 'mock';
  const identity = { incidentKey: incidentKey(event), mode };
  using copy = openShop(repository, event.release, 'live' in input);
  if (!copy.files) return { ...identity, stop: copy.error };
  const shop = workspace(copy, event, config.outputBytes ?? 26000);
  const base = { ...identity, baseSha: copy.baseSha };
  const setupDeadline = started + config.timeoutMs;
  if (!await shop.install(setupDeadline)) return { ...base, stop: 'APPLICATION_SETUP_FAILED' };
  const baselineChecks = await shop.checks(setupDeadline, false);
  if (!baselineChecks.passed || !shop.intact()) return { ...base, baselineChecks, stop: 'BASE_CHECKS_FAILED' };
  const offline = async () => { throw new Error('Publication disabled'); };
  const options = { ...input, files: copy.files, github: false };
  const investigation = await investigate(options, offline);
  const investigated = { ...base, baselineChecks, investigation };
  if (investigation.stop !== 'INVESTIGATED' || !investigation.report) return { ...investigated, stop: investigation.stop };
  const deadline = performance.now() + config.timeoutMs;
  const remaining = { ...config, maxModelCalls: config.maxModelCalls - investigation.turns };
  const provider = 'live' in input ? { live: input.live } : {
    replies: input.replies.slice(Math.min(investigation.turns, input.replies.length - 1)),
  };
  let regression: Awaited<ReturnType<typeof shop.regression>> | undefined;
  const route = event.tags.route;
  const capabilities = route === '/api/search' ? await inspectShop(copy.root, copy.baseSha,
    clientModules(copy.files, route), route, deadline) : undefined;
  if (route === '/api/search' && !capabilities) return { ...investigated, stop: 'APPLICATION_UNAVAILABLE' };
  if (!shop.intact()) return { ...investigated, stop: 'PROTECTED_CHANGE' };
  const repair = await investigate({ ...options, ...provider, config: remaining }, offline, {
    shop, deadline, capabilities,
    confirmed: { baseSha: copy.baseSha, report: investigation.report, evidence: investigation.evidence },
    async review() {
      if (!shop.intact()) return;
      const tests = Object.keys(shop.changes()).filter(path => path.startsWith('tests/'));
      regression = await shop.regression(tests, deadline);
      return regression.reason;
    },
  });
  const edited = { ...investigated, capabilities, repair };
  if (!shop.intact()) return { ...edited, stop: 'PROTECTED_CHANGE' };
  if (repair.stop === 'APPLICATION_UNAVAILABLE') return { ...edited, regression, stop: repair.stop };
  if (repair.stop !== 'INVESTIGATED' && repair.stop !== 'REGRESSION_NOT_REPRODUCED') return { ...edited, stop: repair.stop };
  if (!regression) return { ...edited, stop: 'REGRESSION_TEST_REQUIRED' };
  const stop = regression.failedOnBase ? 'REGRESSION_REPRODUCED' : 'REGRESSION_NOT_REPRODUCED';
  return { ...edited, stop, regression, changedFiles: shop.changes(), durationMs: Math.round(performance.now() - started) };
}
