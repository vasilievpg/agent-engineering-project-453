import { z } from 'zod';
import type { Evidence } from './evidence.ts';

const fact = z.object({ claim: z.string(), refs: z.array(z.string()) });
const decision = z.enum(['repair', 'needs_context']);
const schema = z.object({
  incidentKey: z.string(), title: z.string().trim().min(1).max(200),
  facts: z.array(fact), hypotheses: z.array(fact.extend({ check: z.string().trim().min(1) })),
  questions: z.array(z.string()), action: z.string().trim().min(1),
  decision: decision.optional(),
});
// Constrain the live response before the independent evidence check.
export function liveReport(key: string) {
  return schema.extend({ incidentKey: z.literal(key), decision });
}

// Build the provider schema after each tool round. The Runner still parses the original
// report type so an out-of-set reference reaches validation and can be corrected.
export function proposalSchema(key: string, refs: string[]) {
  const cited = fact.extend({ claim: z.string().min(1), refs: z.array(z.enum(refs)).min(1) });
  const proposal = liveReport(key).extend({
    facts: z.array(cited).min(1),
    hypotheses: z.array(cited.extend({ check: z.string().min(1) })),
  });
  return z.toJSONSchema(proposal, { target: 'draft-7' });
}

export type Report = z.infer<typeof schema>;

export function validate(text: string, key: string, evidence: Evidence[], references?: ReadonlyMap<string, string>) {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return 'INVALID_REPORT'; }
  const parsed = schema.safeParse(value);
  if (!parsed.success || parsed.data.incidentKey !== key) return 'INVALID_REPORT';
  const report = parsed.data;
  const ids = new Set(evidence.map(e => e.id));
  for (const item of [...report.facts, ...report.hypotheses]) {
    if (references) item.refs = item.refs.map(ref => references.get(ref) ?? ref);
    const { claim, refs } = item;
    if (!claim.trim() || !refs.length || refs.some(ref => !ids.has(ref))) return 'UNKNOWN_EVIDENCE';
  }
  const event = evidence.find(e => e.kind === 'event');
  if (!event || !report.facts.some(f => f.refs.includes(event.id))) return 'EVENT_EVIDENCE_REQUIRED';
  if (!evidence.some(e => e.kind === 'source')) return 'SOURCE_EVIDENCE_REQUIRED';
  return report;
}

export type Target = { repository: string; release: string };
export type IssueRequest = { path: '/issues'; title: string; body: string; incidentKey: string };

export function issueRequest(report: Report, evidence: Evidence[], target?: Target): IssueRequest {
  const ids = [...new Set(evidence.map(e => e.id))];
  const link = (id: string) => {
    const source = /^source:([^:]+):(\d+)-(\d+):/.exec(id);
    if (!source || !target) return `\`${id}\``;
    const [, path, from, to] = source;
    return `[${path}:${from}-${to}](https://github.com/${target.repository}/blob/${target.release}/${path}#L${from}-L${to})`;
  };
  const cite = ({ claim, refs }: Report['facts'][number]) => `- ${claim} ${refs.map(link).join(', ')}`;
  const body = [
    '## Facts', ...report.facts.map(cite),
    ...(report.hypotheses.length ? ['', '## Possible causes', ...report.hypotheses.flatMap(h => [cite(h), `  - Check: ${h.check}`])] : []),
    '', '## Next action', report.action,
    ...(report.questions.length ? ['', '## Open questions', ...report.questions.map(q => `- ${q}`)] : []),
    '', '<details>', '<summary>Evidence IDs</summary>', '', ...ids.map(id => `- \`${id}\``), '', '</details>',
    '', `Incident: ${report.incidentKey}`,
  ].join('\n');
  return { path: '/issues', title: report.title, body, incidentKey: report.incidentKey };
}
