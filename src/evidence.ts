import { createHash } from 'node:crypto';

export type ShopEvent = {
  event_id: string;
  release: string;
  tags: { route: string };
  exception: { values: {
    type: string;
    stacktrace?: { frames: { in_app?: boolean; filename?: string; function?: string }[] };
  }[] };
};

export function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export function incidentKey(event: ShopEvent) {
  const exception = event.exception.values.at(-1)!;
  const frame = exception.stacktrace?.frames.findLast(f => f.in_app);
  const file = frame?.filename?.replace(/^.*\/src\//, 'src/');
  return sha256(JSON.stringify([event.tags.route, exception.type, file, frame?.function]));
}

export type Evidence = { kind: 'source' | 'event'; id: string; value: unknown };
export type ReadResult = { ok: true; data: unknown; evidence: Evidence[] } | { ok: false; error: string };

export function readEvent(event: ShopEvent): ReadResult {
  const id = `event:${event.event_id}`;
  return { ok: true, data: event, evidence: [{ id, kind: 'event', value: event }] };
}

type Range = { path: string; from?: number; to?: number };

export function readFile(files: Record<string, string>, { path, from = 1, to = 80 }: Range): ReadResult {
  const allowed = /^(?:(?:src|public|tests)\/|(?:README(?:\.md)?|Makefile|package\.json|tsconfig\.json)$)/;
  if (!allowed.test(path) || path.includes('\\') || path.split('/').some(part =>
    !part || part.startsWith('.') || part === 'node_modules') || !Object.hasOwn(files, path)) {
    return { ok: false, error: 'PATH_DENIED' };
  }
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to - from >= 80) {
    return { ok: false, error: 'LINE_LIMIT' };
  }
  if (Buffer.byteLength(files[path]) > 128000) return { ok: false, error: 'FILE_LIMIT' };
  const lines = files[path].split(/\r?\n/).slice(from - 1, to);
  const data = { path, from, lines };
  const id = `source:${path}:${from}-${to}:${sha256(lines.join('\n'))}`;
  return { ok: true, data, evidence: [{ id, kind: 'source', value: data }] };
}
