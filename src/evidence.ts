import { createHash } from 'node:crypto';

export type ShopEvent = {
  event_id: string;
  release: string;
  tags: { route: string };
  exception: { values: {
    type: string;
    value?: string;
    stacktrace?: { frames: { in_app?: boolean; filename?: string; function?: string; lineno?: number }[] };
  }[] };
};

export function sha256(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

export function incidentKey(event: ShopEvent) {
  const exception = event.exception.values.at(-1)!;
  const frame = exception.stacktrace?.frames.findLast(f => f.in_app);
  const filename = frame?.filename?.replaceAll('\\', '/');
  const file = filename && `src/${filename.replace(/^(?:.*\/)?src\//, '')}`;
  return sha256(JSON.stringify([event.tags.route, exception.type, file, frame?.function]));
}

export type Evidence = { kind: 'source' | 'event' | 'verification'; id: string; value: unknown };
export type ReadEvidence = { kind: 'source'; id: string; value: { path: string; from: number; lines: string[] } }
  | { kind: 'event'; id: string; value: ShopEvent }
  | { kind: 'verification'; id: string; value: import('./verify.ts').Verification };
export type ReadResult = { ok: true; data: unknown; evidence: ReadEvidence[] } | { ok: false; error: string; truncated?: boolean; hint?: string };

export function readEvent(event: ShopEvent): ReadResult {
  if (containsCredential(JSON.stringify(event))) return { ok: false, error: 'SENSITIVE_EVENT' };
  const id = `event:${event.event_id}`;
  return { ok: true, data: event, evidence: [{ id, kind: 'event', value: event }] };
}

type Range = { path: string; from?: number; to?: number };

export function readFile(files: Record<string, string>, { path, from = 1, to = 80 }: Range): ReadResult {
  if (!readable(path) || !Object.hasOwn(files, path)) return { ok: false, error: 'PATH_DENIED' };
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to - from >= 80) {
    return { ok: false, error: 'LINE_LIMIT', hint: 'Request a narrower range of 1 to 80 lines.' };
  }
  if (Buffer.byteLength(files[path]) > 128000) return { ok: false, error: 'FILE_LIMIT' };
  if (containsCredential(files[path])) return { ok: false, error: 'PATH_DENIED' };
  const lines = files[path].split(/\r?\n/).slice(from - 1, to);
  const data = { path, from, lines };
  const id = `source:${path}:${from}-${to}:${sha256(lines.join('\n'))}`;
  return { ok: true, data, evidence: [{ id, kind: 'source', value: data }] };
}

// Refuse the whole file, including ranges outside a recognizable credential.
export function containsCredential(content: string) {
  return /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:github_pat_|gh[pousr]_|sk-(?:proj-)?)[\w-]{16,}/.test(content)
    || /(?:authorization|api[_-]?key|access[_-]?token|password|client[_-]?secret)["']?\s*[:=]\s*["'][^"'\r\n]+["']/i.test(content);
}

export function readable(path: string) {
  const allowed = /^(?:(?:src|public|tests)\/|(?:README(?:\.md)?|Makefile|package\.json|tsconfig\.json)$)/;
  const sensitive = /(?:^|[-_.])(?:secrets?|credentials?|tokens?|passwords?|api[-_]?key|private[-_]?key|id_(?:rsa|dsa|ecdsa|ed25519))(?:[-_.]|$)|\.(?:pem|key|p12|pfx|jks)$/i;
  return allowed.test(path) && path.split('/').every(part =>
    /^[\w-][\w.-]*$/.test(part) && part !== 'node_modules' && !sensitive.test(part));
}

export function readTool(event: ShopEvent, files: Record<string, string>, name: string,
  args: Record<string, unknown>, outputBytes = 26000): ReadResult {
  let result: ReadResult;
  if (name === 'read_event') result = readEvent(event);
  else if (name === 'list_files') {
    const paths = Object.keys(files).filter(path => readable(path) && !containsCredential(files[path]));
    result = { ok: true, data: paths.sort(), evidence: [] };
  } else if (name === 'read_file' && typeof args.path === 'string') {
    result = readFile(files, { path: args.path, from: (args.from ?? 1) as number, to: (args.to ?? 80) as number });
  } else return { ok: false, error: 'TOOL_DENIED' };
  if (Buffer.byteLength(JSON.stringify(result)) > outputBytes) {
    return { ok: false, error: 'OUTPUT_LIMIT: request a narrower range', truncated: true };
  }
  return result;
}
