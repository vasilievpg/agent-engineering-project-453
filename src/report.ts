import { z } from 'zod';
import type { Evidence } from './evidence.ts';

const fact = z.object({ claim: z.string(), refs: z.array(z.string()) });
const schema = z.object({
  incidentKey: z.string(), title: z.string().trim().min(1).max(200),
  facts: z.array(fact), hypotheses: z.array(fact.extend({ check: z.string() })),
  questions: z.array(z.string()), action: z.string(),
  decision: z.enum(['repair', 'needs_context']).optional(),
});
// Constrain the live response before the independent evidence check.
export function liveReport(key: string) {
  return schema.omit({ decision: true }).extend({ incidentKey: z.literal(key) });
}

export type Report = z.infer<typeof schema>;

export function validate(text: string, key: string, evidence: Evidence[]) {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return 'INVALID_REPORT'; }
  const parsed = schema.safeParse(value);
  if (!parsed.success || parsed.data.incidentKey !== key) return 'INVALID_REPORT';
  const report = parsed.data;
  const ids = new Set(evidence.map(e => e.id));
  for (const { claim, refs } of [...report.facts, ...report.hypotheses]) {
    if (!claim.trim() || !refs.length || refs.some(ref => !ids.has(ref))) return 'UNKNOWN_EVIDENCE';
  }
  const event = evidence.find(e => e.kind === 'event');
  if (!event || !report.facts.some(f => f.refs.includes(event.id))) return 'EVENT_EVIDENCE_REQUIRED';
  if (!evidence.some(e => e.kind === 'source')) return 'SOURCE_EVIDENCE_REQUIRED';
  return report;
}

export function issueBody(report: Report, evidence: Evidence[]) {
  return [
    `Incident: ${report.incidentKey}`, '', '## Facts',
    ...report.facts.map(f => `- ${f.claim} (${f.refs.join(', ')})`),
    '', '## Evidence', ...new Set(evidence.map(e => `- \`${e.id}\``)),
    '', '## Next action', report.action,
  ].join('\n');
}
