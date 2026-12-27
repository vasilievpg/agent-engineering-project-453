import { clientModules, inspectShop } from './capabilities.ts';
import { expected, repair as fix } from './repair.ts';
import { verify, routes } from './verify.ts';
import { incidentKey } from './evidence.ts';
import { investigate, type Input } from './investigate.ts';
import { openShop, type Repository } from './repository.ts';
import { publisher, type DestinationRun } from './publication.ts';
import { issueRequest } from './report.ts';
import { InputError } from './state.ts';
import { workspace } from './workspace.ts';

type Source = Pick<Input, 'event' | 'config'> & { repository: Repository; dryRun?: boolean; publicationRun?: DestinationRun };
type Provider = Pick<Extract<Input, { live: unknown }>, 'live'> | Pick<Extract<Input, { replies: unknown }>, 'replies'>;

// Direct callers can stop after Step 5. The public repair entry continues to candidate validation.
export async function reproduce(input: Source & Provider, candidate = false) {
  const { event, config, repository } = input;
  const started = performance.now();
  const mode = 'live' in input ? 'live' : 'mock';
  const identity = { incidentKey: incidentKey(event), mode };
  using copy = openShop(repository, event.release, 'live' in input);
  if (!copy.files) return { ...identity, stop: copy.error };
  const pinned = input.publicationRun?.target.update;
  const parent = pinned?.expectedHead ?? copy.baseSha;
  const ciTree = input.publicationRun?.target.afterClosed?.ciTree;
  const infrastructure: {path:string;sha:string}[]=[];
  if(ciTree){
    try {
      const paths=['.github/workflows/check.yml','.github/workflows/pr-title.yml','pnpm-lock.yaml'];
      if(pinned || copy.git('cat-file','-t',ciTree)!=='tree' ||
        copy.git('diff','--no-renames','--name-only',copy.baseSha,ciTree)!==paths.join('\n'))throw new Error();
      for(const path of paths){
        const sha=copy.git('rev-parse',`${ciTree}:${path}`);
        if(copy.git('ls-tree',ciTree,'--',path)!==`100644 blob ${sha}\t${path}`)throw new Error();
        infrastructure.push({path,sha});
      }
    } catch {return {...identity,baseSha:copy.baseSha,stop:'INFRASTRUCTURE_DENIED'};}
  }
  const shop = workspace(copy, event, config.outputBytes ?? 26000, parent,ciTree);
  const base = { ...identity, baseSha: copy.baseSha };
  const destination = input.dryRun ? undefined : input.publicationRun;
  const publication = destination && publisher(destination, { incidentKey: identity.incidentKey, release: event.release },
    copy.baseSha, copy.git('rev-parse', `${copy.baseSha}^{tree}`));
  if (pinned) {
    try {
      copy.git('merge-base', '--is-ancestor', copy.baseSha, parent);
      if (copy.git('rev-parse', `${parent}^{commit}`) !== parent) return {...base,stop:'HEAD_MISMATCH'};
    } catch { return {...base,stop:'HEAD_MISMATCH'}; }
  }
  await publication?.preflight(pinned ? copy.git('rev-parse', `${parent}^{tree}`) : undefined);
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
  const findings = { ...base, baseline, baselineChecks, investigation };
  if (investigation.stop !== 'INVESTIGATED' || !investigation.report) return { ...findings, stop: investigation.stop };
  const issue = await publication?.issue(issueRequest(investigation.report, investigation.evidence));
  const investigated = { ...findings, ...(issue && { publication: issue }) };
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
    const local = { ...edited, ...rest, stop, repair:{...repair,stop:result.stop,turns:repair.turns+turns,
      calls:repair.calls+trace.length,trace:[...repair.trace,...trace]},durationMs:Math.round(performance.now()-started) };
    if (!publication || !issue || stop !== 'VERIFIED_LOCAL') return local;
    if (!result.verification?.passed || !result.localCommitSha || !result.treeSha ||
      result.verification.release !== result.localCommitSha || !result.regression.failedOnBase || !result.checks?.passed ||
      !shop.intact() || copy.git('rev-parse', `${result.localCommitSha}^{tree}`) !== result.treeSha ||
      copy.git('rev-parse', `${result.localCommitSha}^`) !== parent) return {...local,stop:'TREE_MISMATCH'};
    const cleanCheck = await shop.cleanCheck(result.localCommitSha, deadline, mode === 'mock' && !!repository.files);
    if (!cleanCheck.passed) {
      publication.failedCheck(issue, cleanCheck);
      return { ...local, cleanCheck, stop: 'CHECKS_FAILED' };
    }
    try {
      const remote = await publication.publish({infrastructure,localCommitSha:result.localCommitSha,treeSha:result.treeSha,
        changedFiles:result.changedFiles,red:result.regression.output,behavior:result.preparation.expected,report:investigation.report,
        passed:result.verification.checks.filter(c=>c.passed).length}, issue);
      return {...local,cleanCheck,...remote,durationMs:Math.round(performance.now()-started)};
    } catch (error) {
      return {...local,cleanCheck,stop:error instanceof InputError?error.message:'PUBLICATION_FAILED'};
    }
  }
  const stop = regression.failedOnBase ? 'REGRESSION_REPRODUCED' : 'REGRESSION_NOT_REPRODUCED';
  return { ...edited, stop, regression, changedFiles: shop.changes(), durationMs: Math.round(performance.now() - started) };
}
