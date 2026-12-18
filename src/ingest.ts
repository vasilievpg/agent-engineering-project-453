import { z } from 'zod';
import { incidentKey } from './evidence.ts';

const text = z.string().min(1);
export const eventSchema = z.looseObject({
  event_id: text, release: text, tags: z.looseObject({ route: text, run_id: text.optional() }),
  exception: z.looseObject({ values: z.array(z.looseObject({
    type: text, value: z.string(), stacktrace: z.looseObject({ frames: z.array(z.looseObject({
      filename: z.string().optional(), function: z.string().optional(), in_app: z.boolean().optional(),
    })) }).optional(),
  })).min(1) }),
});
type Event = z.infer<typeof eventSchema>;

export function ingest(events: string, filters: { runId?: string; release?: string } = {}) {
  const rejected: { line: number; error: string }[] = [];
  const groups = new Map<string, { key: string; route: string; type: string; message: string; events: Event[] }>();
  const seen = new Set<string>();
  for (const [index, line] of events.split('\n').entries()) {
    if (!line.trim()) continue;
    let event: Event;
    try { event = eventSchema.parse(JSON.parse(line)); } catch {
      rejected.push({ line: index + 1, error: 'INVALID_EVENT' });
      continue;
    }
    if (filters.runId && filters.runId !== event.tags.run_id) continue;
    if (filters.release && filters.release !== event.release) continue;
    if (seen.has(event.event_id)) continue;
    seen.add(event.event_id);
    const key = incidentKey(event);
    const { type, value } = event.exception.values.at(-1)!;
    const group = groups.get(key) ?? { key, route: event.tags.route, type, message: value, events: [] as Event[] };
    group.events.push(event);
    groups.set(key, group);
  }
  return { incidents: [...groups.values()], rejected };
}
