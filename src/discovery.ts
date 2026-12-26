import { needsCaller } from './diagnosis.ts';
import type { ReadResult } from './evidence.ts';

// Follow only successful tool results. The model can use the remaining calls for gaps.
export function discover(read: (name: string, args: Record<string, unknown>) => ReadResult, budget: number, sources: Record<string, string> = {}) {
  let calls = 0;
  const paths = new Map<string, number>();
  function observe(name: string, args = {}) {
    const result = read(name, args);
    calls++;
    return result;
  }
  if (!budget) return;
  const event = observe('read_event');
  if (!event.ok || calls >= budget) return;
  const selected = event.evidence[0];
  if (selected?.kind !== 'event') return;
  const list = observe('list_files');
  if (!list.ok) return;
  const files = list.data as string[];
  const frames = selected.value.exception.values.at(-1)?.stacktrace?.frames.filter(f => f.in_app).reverse() ?? [];
  let caller = false;
  for (const frame of frames) {
    if (calls >= budget) break;
    const file = frame.filename?.replaceAll('\\', '/');
    const path = files.find(p => p === file || file?.endsWith(`/${p}`));
    if (!path) continue;
    const line = frame.lineno ?? 1;
    const from = line <= 80 ? 1 : line - 65;
    const previous = paths.get(path);
    if (previous && line >= previous && line < previous + 80) continue;
    paths.set(path, from);
    const result = observe('read_file', { path, from, to: from + 79 });
    if (frame === frames[0] && result.ok) {
      const item = result.evidence[0];
      caller = item?.kind === 'source' && needsCaller(item.value, frame.lineno);
      if (!caller) break;
    }
  }
  if (!caller) return;
  // Use the route as a search term, never as proof. Only a successful bounded
  // read can supply the import and dispatch lines for the investigation.
  for (const path of files) {
    if (calls >= budget) break;
    if (!path.startsWith('src/') || paths.has(path) || !sources[path]) continue;
    const line = sources[path].split(/\r?\n/).findIndex(text => text.includes(selected.value.tags.route));
    if (line < 0) continue;
    const from = line < 79 ? 1 : Math.max(1, line - 60);
    observe('read_file', { path, from, to: from + 79 });
    break;
  }
  for (const path of files) {
    if (calls >= budget) break;
    if (/^public\/.*\.[cm]?[jt]sx?$/.test(path)) observe('read_file', { path, from: 1, to: 80 });
  }
}
