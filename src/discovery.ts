import { needsCaller } from './diagnosis.ts';
import type { ReadResult } from './evidence.ts';

// Follow only successful tool results. The model can use the remaining calls for gaps.
export function discover(read: (name: string, args: Record<string, unknown>) => ReadResult, budget: number) {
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
  for (const path of files) {
    if (calls >= budget) break;
    if (/^public\/.*\.[cm]?[jt]sx?$/.test(path)) observe('read_file', { path, from: 1, to: 80 });
  }
}
