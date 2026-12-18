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
export type ReadResult = { ok: true; data: unknown; evidence: Evidence[] } | { ok: false; error: string; truncated?: boolean };

export function readEvent(event: ShopEvent): ReadResult {
  const id = `event:${event.event_id}`;
  return { ok: true, data: event, evidence: [{ id, kind: 'event', value: event }] };
}

type Range = { path: string; from?: number; to?: number };

export function readFile(files: Record<string, string>, { path, from = 1, to = 80 }: Range): ReadResult {
  if (!readable(path) || !Object.hasOwn(files, path)) return { ok: false, error: 'PATH_DENIED' };
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to - from >= 80) {
    return { ok: false, error: 'LINE_LIMIT' };
  }
  if (Buffer.byteLength(files[path]) > 128000) return { ok: false, error: 'FILE_LIMIT' };
  const lines = files[path].split(/\r?\n/).slice(from - 1, to);
  const data = { path, from, lines };
  const id = `source:${path}:${from}-${to}:${sha256(lines.join('\n'))}`;
  return { ok: true, data, evidence: [{ id, kind: 'source', value: data }] };
}

function readable(path: string) {
  const allowed = /^(?:(?:src|public|tests)\/|(?:README(?:\.md)?|Makefile|package\.json|tsconfig\.json)$)/;
  return allowed.test(path) && !path.includes('\\') && path.split('/').every(part =>
    part && !part.startsWith('.') && part !== 'node_modules');
}

export function readTool(event: ShopEvent, files: Record<string, string>, name: string,
  args: Record<string, unknown>, outputBytes = 26000): ReadResult {
  let result: ReadResult;
  if (name === 'read_event') result = readEvent(event);
  else if (name === 'list_files') result = { ok: true, data: Object.keys(files).filter(readable).sort(), evidence: [] };
  else if (name === 'read_file' && typeof args.path === 'string') {
    result = readFile(files, { path: args.path, from: (args.from ?? 1) as number, to: (args.to ?? 80) as number });
  } else return { ok: false, error: 'TOOL_DENIED' };
  if (Buffer.byteLength(JSON.stringify(result)) > outputBytes) {
    return { ok: false, error: 'OUTPUT_LIMIT: request a narrower range', truncated: true };
  }
  return result;
}
