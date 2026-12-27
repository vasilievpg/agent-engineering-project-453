import { clientModules, inspectShop } from './capabilities.ts';
import { expected, repair as fix } from './repair.ts';
import { verify, routes } from './verify.ts';
import { incidentKey } from './evidence.ts';
import { investigate, type Input } from './investigate.ts';
import { openShop, type Repository } from './repository.ts';
import { workspace } from './workspace.ts';

type Source = Pick<Input, 'event' | 'config'> & { repository: Repository; dryRun?: boolean };
type Provider = Pick<Extract<Input, { live: unknown }>, 'live'> | Pick<Extract<Input, { replies: unknown }>, 'replies'>;

// Direct callers can stop after Step 5. The public repair entry continues to candidate validation.
export async function reproduce(input: Source & Provider, candidate = false) {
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
  const route=event.tags.route;
  if (candidate && !routes.includes(route)) return {...base,stop:'UNSUPPORTED_ROUTE'};
  const capabilities = route === '/api/search' ? await inspectShop(copy.root, copy.baseSha,
    clientModules(copy.files, route), route, setupDeadline) : undefined;
  if (route === '/api/search' && !capabilities) return { ...base, stop: 'APPLICATION_UNAVAILABLE' };
  const builder=capabilities?.builders.find(b=>b.module==='public/api.js' && b.name==='searchUrl') ??
    (capabilities?.builders.length===1 ? capabilities.builders[0] : undefined);
  const baseline=candidate ? await verify(copy.root,copy.baseSha,route,setupDeadline,builder) : undefined;
  if (candidate && !baseline) return {...base,stop:'APPLICATION_UNAVAILABLE'};
  if (baseline && !baseline.controlsPassed) return {...base,baseline,stop:'BASE_CHECKS_FAILED'};
  if (baseline?.targetPassed) return {...base,baseline,stop:'ALREADY_FIXED'};
  const offline = async () => { throw new Error('Publication disabled'); };
  const options = { ...input, files: copy.files, github: false };
  const investigation = await investigate(options, offline);
  const investigated = { ...base, baseline, baselineChecks, investigation };
  if (investigation.stop !== 'INVESTIGATED' || !investigation.report) return { ...investigated, stop: investigation.stop };
  const deadline = performance.now() + config.timeoutMs;
  const remaining = { ...config, maxModelCalls: config.maxModelCalls - investigation.turns };
  const provider = 'live' in input ? { live: input.live } : {
    replies: input.replies.slice(Math.min(investigation.turns, input.replies.length - 1)),
  };
  let regression: Awaited<ReturnType<typeof shop.regression>> | undefined;
  if (!shop.intact()) return { ...investigated, stop: 'PROTECTED_CHANGE' };
  const repair = await investigate({ ...options, ...provider, config: remaining }, offline, {
    shop, deadline, capabilities,
    confirmed: { baseSha: copy.baseSha, report: investigation.report, evidence: investigation.evidence },
    requiredBehavior: expected[route],
    failure: () => regression?.passed ? 'The proposed test PASSED on the known broken release. It must not endorse the failure as expected behavior.' : regression?.output.split('\n').slice(0, 3).join('\n').replaceAll(copy.root, '.').slice(0, 500),
    async review() {
      if (!shop.intact()) return;
      const tests = Object.keys(shop.changes()).filter(path => path.startsWith('tests/'));
      regression = await shop.regression(tests, deadline);
      return regression.reason;
    },
  });
  const edited = { ...investigated, capabilities, repair, modelCalls: investigation.turns + repair.turns };
  if (!shop.intact()) return { ...edited, stop: 'PROTECTED_CHANGE' };
  if (repair.stop === 'APPLICATION_UNAVAILABLE') return { ...edited, regression, stop: repair.stop };
  if (repair.stop !== 'INVESTIGATED' && repair.stop !== 'REGRESSION_NOT_REPRODUCED') return { ...edited, stop: repair.stop };
  if (!regression) return { ...edited, stop: 'REGRESSION_TEST_REQUIRED' };
  if (baseline && regression.failedOnBase) {
    const result = await fix({input:options, root:copy.root, shop, builder, deadline, baseline,
      report:investigation.report, evidence:investigation.evidence, regression,
      used:investigation.turns + repair.turns, calls:repair.calls, stageTurns:repair.turns});
    const { trace, turns, ...rest } = result;
    const stop = input.dryRun && result.stop === 'VERIFIED_LOCAL' ? 'DRY_RUN' : result.stop;
    return { ...edited, ...rest, stop, repair:{...repair,stop:result.stop,turns:repair.turns+turns,
      calls:repair.calls+trace.length,trace:[...repair.trace,...trace]},durationMs:Math.round(performance.now()-started) };
  }
  const stop = regression.failedOnBase ? 'REGRESSION_REPRODUCED' : 'REGRESSION_NOT_REPRODUCED';
  return { ...edited, stop, regression, changedFiles: shop.changes(), durationMs: Math.round(performance.now() - started) };
}
