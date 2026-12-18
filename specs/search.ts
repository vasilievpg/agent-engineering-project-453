import { createHash } from 'node:crypto';
import { investigate, type IssueRequest } from '../src/investigate.ts';
import { incidentKey } from '../src/evidence.ts';

const event = {
  event_id: 'search-1', release: 'sample', tags: { route: '/api/search' },
  exception: { values: [{
    type: 'Error', value: 'Missing required search parameter q',
    stacktrace: { frames: [{ filename: '/app/src/search.ts', function: 'searchProducts', in_app: true }] },
  }] },
};
const line = 'const query = params.get("q");';
const path = 'src/search.ts';
const digest = createHash('sha256').update(line).digest('hex');

type Setup = { github: boolean; model?: 'invented reference' | 'loop'; maxToolCalls?: number };

export function failedSearch({ github, model, maxToolCalls = 8 }: Setup) {
  const source = model === 'invented reference' ? 'src/unread.ts' : path;
  const readEvent = { calls: [{ id: 'event', name: 'read_event', arguments: {} }] };
  const readFile = { calls: [{ id: 'file', name: 'read_file', arguments: { path, from: 1, to: 1 } }] };
  const report = {
    incidentKey: incidentKey(event), title: 'Search failed',
    facts: [
      { claim: 'The server reported a missing q parameter.', refs: ['event:search-1'] },
      { claim: 'The server reads q.', refs: [`source:${source}:1-1:${digest}`] },
    ],
    questions: ['What did the client send?'], hypotheses: [], action: 'Inspect the client request.',
  };
  const replies = model === 'loop' ? [readEvent] : [readEvent, readFile, { calls: [], report }];
  return {
    event, files: { [path]: line }, github, replies,
    config: { maxTurns: 6, maxModelCalls: 5, maxToolCalls, timeoutMs: 5000 },
  };
}

export async function investigateSearch(input: ReturnType<typeof failedSearch>) {
  const requests: IssueRequest[] = [];
  const run = await investigate(input, async request => {
    requests.push(request);
    return { issueNumber: requests.length };
  });
  return { run, requests };
}
