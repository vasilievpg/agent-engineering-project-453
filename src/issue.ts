import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { incidentKey, readEvent, readFile, type Evidence } from './evidence.ts';
import { githubTarget, publishIssue } from './github.ts';
import { issueRequest, validate } from './report.ts';
import { loadShop } from './shop.ts';

const saved = z.object({
  mode: z.literal('live'), stop: z.literal('INVESTIGATED'), eventId: z.string(), release: z.string(),
  incidentKey: z.string(), report: z.object({}).passthrough(),
  trace: z.array(z.object({ name: z.string(), ok: z.boolean(), evidence: z.array(z.string()) })),
});

async function main() {
  const [shop, repository, path, flag, ...extra] = process.argv.slice(2);
  if (!path || (flag !== undefined && flag !== '--publish') || extra.length) throw new Error('Invalid arguments');
  const run = saved.parse(JSON.parse(readFileSync(path, 'utf8')));
  const { event, files } = loadShop(shop, run.eventId);
  const key = incidentKey(event);
  if (event.release !== run.release || key !== run.incidentKey) throw new Error('Incident mismatch');
  const target = githubTarget(shop, repository, event.release);

  // Rebuild only the evidence recorded by successful reads, not everything in the checkout.
  const evidence: Evidence[] = [];
  for (const step of run.trace) {
    if (!step.ok || (step.name === 'list_files' && !step.evidence.length)) continue;
    const [id] = step.evidence;
    const source = /^source:([^:]+):(\d+)-(\d+):/.exec(id);
    const result = step.name === 'read_event' ? readEvent(event) : step.name === 'read_file' && source
      ? readFile(files, { path: source[1], from: Number(source[2]), to: Number(source[3]) }) : null;
    if (step.evidence.length !== 1 || !result?.ok || result.evidence[0].id !== id) throw new Error('Evidence mismatch');
    evidence.push(...result.evidence);
  }
  const report = validate(JSON.stringify(run.report), key, evidence);
  if (typeof report === 'string') throw new Error(report);
  if (report.decision === 'needs_context') throw new Error('NEEDS_CONTEXT');
  const request = issueRequest(report, evidence, target);
  if (!flag) return console.log(`${repository}\n${request.title}\n\n${request.body}`);
  const publication = await publishIssue(target, request);
  console.log(JSON.stringify({ stop: 'ISSUE_OPENED', incidentKey: key, release: event.release, publication }));
}

try { await main(); } catch {
  console.error('Cannot confirm publication. Check the report, local shop, GitHub destination and gh access.');
  process.exitCode = 1;
}
