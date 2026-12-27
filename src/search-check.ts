import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { vitest } from './vitest.ts';

export const reasons = {
  TEST_RUNTIME_ERROR: 'The test could not run. Check your imports and use the provided shop origin. Keep the actual client request and check the returned product identities.',
  CLIENT_REQUEST_REQUIRED: 'The request did not use the client URL builder. Follow the real caller through to the HTTP request.',
  CATALOG_MATCH_REQUIRED: 'No catalog match was confirmed. Choose a search term from the application data.',
  PRODUCT_ASSERTION_REQUIRED: 'The first failure did not identify incorrect products. Remove preliminary assertions. Treat a missing collection as empty and check product identities in a single assertion.',
};

type Control = 'matches' | 'empty' | 'unrelated';
type Product = { id: number; name: string };

// Runs inside Vitest only in separate diagnostic runs. A URL fragment lets the
// observer follow a builder result to fetch without changing the HTTP request.
function observe(modules: string[], route: string, control: Control, handler: string[] | null, origin: string, record: (fact: string) => void,
  mock: (path: string, factory: (load: () => Promise<Record<string, unknown>>) => Promise<unknown>) => void) {
  const built = new Map<string, { target: string; term: string }>();
  for (const path of modules) {
    mock(path, async load => Object.fromEntries(Object.entries(await load()).map(([key, value]) => {
      if (typeof value !== 'function') return [key, value];
      return [key, function (this: unknown, ...args: unknown[]) {
        const result = value.apply(this, args);
        if (typeof result !== 'string' || typeof args[0] !== 'string') return result;
        const url = URL.parse(result, 'http://localhost');
        if (!url || url.pathname !== route || ![...url.searchParams.values()].includes(args[0])) return result;
        const tag = '#' + crypto.randomUUID();
        built.set(tag, { target: url.pathname + url.search, term: args[0] });
        return result + tag;
      }];
    })));
  }
  // A test may pass builder-produced searchParams straight to the handler.
  // In diagnostic runs only, follow that exact object and vary the return value.
  if (handler) {
    const [path, name] = handler;
    const linked = new WeakMap<URLSearchParams, { query: string; term: string }>();
    const Original = globalThis.URL;
    globalThis.URL = class extends Original {
      constructor(input: string | URL, base?: string | URL) {
        super(input, base);
        const source = built.get(this.hash);
        if (source && source.target === this.pathname + this.search)
          linked.set(this.searchParams, { query: this.searchParams.toString(), term: source.term });
      }
    };
    mock(path, async load => {
      const actual = await load();
      const original = actual[name];
      if (typeof original !== 'function') return actual;
      const catalog = await fetch(new URL('/api/products', origin), { signal: AbortSignal.timeout(3000) });
      const { products } = await catalog.json() as { products: Product[] };
      return { ...actual, [name](params: URLSearchParams) {
        const source = linked.get(params);
        if (!source || params.toString() !== source.query) {
          record('manual');
          return original(params);
        }
        const matches = products.filter(p => p.name.toLowerCase().includes(source.term.toLowerCase()));
        const other = products.filter(p => !matches.includes(p));
        if (!catalog.ok || !source.term.trim() || !matches.length) record('missing');
        else if (!other.length) record('inconclusive');
        else record('direct');
        if (control === 'empty') return [];
        return control === 'matches' ? matches : matches.map((_, i) => other[i % other.length]);
      } };
    });
  }
  const request = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname !== route) return request(input, init);
    const source = built.get(url.hash);
    const response = await request(input, init);
    if (!source || source.target !== url.pathname + url.search) {
      record('manual');
      return response;
    }
    const catalog = await request(new URL('/api/products', url.origin), { signal: AbortSignal.timeout(3000) });
    const { products } = await catalog.json() as { products: Product[] };
    const matches = products.filter(p => p.name.toLowerCase().includes(source.term.toLowerCase()));
    if (!catalog.ok || !source.term.trim() || !matches.length) {
      record('missing');
      return response;
    }
    const other = products.filter(p => !matches.includes(p));
    if (!other.length) { record('inconclusive'); return response; }
    record('linked');
    await response.body?.cancel();
    const unrelated = matches.map((_, i) => other[i % other.length]);
    return Response.json({ products: control === 'matches' ? matches : control === 'empty' ? [] : unrelated });
  };
}

// The original test and server are never rewritten. Control responses can veto
// a result, but can never supply the original assertion failure.
export async function searchCheck(root: string, paths: string[], deadline: number, route: string, origin: string,
  modules: string[], base: Awaited<ReturnType<typeof vitest>>): Promise<keyof typeof reasons | undefined> {
  const frame = /\bat (\w+) \(([^()\n]+\/src\/[\w./-]+\.[jt]s):\d+:\d+\)/.exec(base.output);
  const handler = frame && frame[2].startsWith(`${root}/src/`) && !frame[2].includes('..')
    ? [frame[2], frame[1]] : null;
  let missingFailures: string[] = [];
  const dir = mkdtempSync(join(root, '.observation-'));
  const config = join(dir, 'config.mjs');
  const setup = join(dir, 'observe.mjs');
  try {
    writeFileSync(config, `export default { test: { setupFiles: [${JSON.stringify(setup)}] } }`);
    for (const control of ['matches', 'empty', 'unrelated'] as const) {
      const log = join(dir, control);
      writeFileSync(log, '');
      writeFileSync(setup, `import { vi } from 'vitest';
        import { appendFileSync } from 'node:fs';
        (${observe.toString()})(...${JSON.stringify([modules, route, control, handler, origin])},
          fact => appendFileSync(${JSON.stringify(log)}, fact + '\\n'), vi.doMock);`);
      const result = await vitest(root, paths, deadline, origin, config);
      const facts = readFileSync(log, 'utf8').trim().split('\n');
      if (facts.includes('manual') || !facts[0]) return 'CLIENT_REQUEST_REQUIRED';
      if (facts.includes('missing')) return 'CATALOG_MATCH_REQUIRED';
      if (facts.includes('inconclusive')) return 'PRODUCT_ASSERTION_REQUIRED';
      if (control === 'matches') {
        if (!result.passed || (!base.failedOnBase && !(facts.includes('direct') && 'incidentFailure' in base && base.incidentFailure))) return 'PRODUCT_ASSERTION_REQUIRED';
      } else if (facts.includes('direct')) {
        // A throw inside the base handler and a failed comparison have different
        // columns. Both diagnostic failures must hit the same test and assertion.
        const location = (id: string) => id.replace(/:\d+\)?$/, '');
        if (!result.failedOnBase || !base.failedCases.every(id => result.failedCases.some(f => location(f) === location(id))))
          return 'PRODUCT_ASSERTION_REQUIRED';
        if (control === 'empty') missingFailures = result.failedCases;
        else if (!missingFailures.length || !missingFailures.every(id => result.failedCases.includes(id)))
          return 'PRODUCT_ASSERTION_REQUIRED';
      } else if (!result.failedOnBase || !base.failedCases.every(id => result.failedCases.includes(id))) {
        return 'PRODUCT_ASSERTION_REQUIRED';
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
