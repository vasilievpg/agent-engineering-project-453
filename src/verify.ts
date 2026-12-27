import { z } from 'zod';
import { command } from './command.ts';
import { withShopServer } from './shop-server.ts';

const products = z.array(z.object({ id: z.number().int(), name: z.string(), price: z.number().int() }));
type Catalog = z.infer<typeof products>;
const terms = ['Книга', 'бЛоКнОт', 'not-a-product-739'];
export const routes = ['/api/search', '/api/cart', '/api/orders'];

// The contract's public entry point takes precedence. For moved clients use
// the unique export verified on the base, never a URL supplied by the author.
export type Builder = { module: string; name: string };
async function urls(root: string, origin: string, builder: Builder, deadline: number) {
  const script = `const {origin, builder, terms} = JSON.parse(process.argv[1]);
    const client = await import('./'+builder.module);
    console.log(JSON.stringify(terms.map(term => new URL(client[builder.name](term),origin).href)));`;
  const result = await command(
    root,
    process.execPath,
    ['--input-type=module', '-e', script, JSON.stringify({ origin, builder, terms })],
    deadline,
  );
  if (result.code !== 0 || result.timedOut) return [];
  try {
    return z.array(z.string()).length(3).parse(JSON.parse(result.output));
  } catch {
    return [];
  }
}

export async function verify(
  root: string,
  release: string,
  route: string,
  deadline: number,
  builder?: Builder,
  previous?: Catalog,
) {
  return withShopServer(root, release, deadline, async (origin, runId) => {
    const checks: { name: string; status: number; passed: boolean }[] = [];
    async function probe(name: string, path: string, accept: (body: unknown) => boolean, order?: object) {
      let status = 0,
        passed = false;
      try {
        const address = new URL(path, origin);
        if (address.origin !== origin || (name.startsWith('target:') && address.pathname !== route))
          throw new Error('Invalid target');
        const response = await fetch(address, {
          method: order ? 'POST' : 'GET',
          body: order ? JSON.stringify(order) : undefined,
          headers: { 'x-run-id': runId, 'content-type': 'application/json' },
          redirect: 'error',
          signal: AbortSignal.timeout(Math.max(1, Math.floor(Math.min(5000, deadline - performance.now())))),
        });
        status = response.status;
        passed = response.ok && accept(await response.json());
      } catch {
        /* Missing fields, invalid JSON and unavailable requests all fail closed. */
      }
      checks.push({ name, status, passed });
    }
    let catalog: Catalog = [];
    await probe('control:catalog', '/api/products', (body) => {
      catalog = z.object({ products }).parse(body).products;
      return catalog.length === 3 && (!previous || JSON.stringify(catalog) === JSON.stringify(previous));
    });
    const first = catalog[0];
    const items = (quantity: number) => [{ productId: first?.id, quantity }];
    function cart(body: unknown, saved = false) {
      const value = z
        .object({ total: z.number(), lines: z.array(z.object({ productId: z.number().optional() })) })
        .parse(body);
      return (
        value.total === first.price &&
        value.lines.length === 1 &&
        (!saved || value.lines[0].productId === first.id)
      );
    }
    await probe('control:cart', '/api/cart', cart);
    await probe(
      'control:coupon',
      '/api/orders',
      (body) => z.object({ total: z.number() }).parse(body).total === Math.round(first.price * 0.9),
      { items: items(1), coupon: 'WELCOME' },
    );
    const controlsPassed = checks.every((c) => c.passed);
    const targets = route === '/api/search' && builder ? await urls(root, origin, builder, deadline) : [];
    for (let i = 0; i < 3; i++) {
      if (route === '/api/search') {
        const expected = catalog
          .filter((p) => p.name.toLowerCase().includes(terms[i].toLowerCase()))
          .map((p) => p.id);
        await probe(`target:search:${i}`, targets[i] ?? '', (body) => {
          const ids = z
            .object({ products: z.array(z.object({ id: z.number().int() })) })
            .parse(body)
            .products.map((p) => p.id);
          return JSON.stringify(ids) === JSON.stringify(expected) && (i !== 2 || ids.length === 0);
        });
      } else if (route === '/api/cart')
        await probe(`target:cart:${i}`, '/api/cart?saved=1', (body) => cart(body, true));
      else if (route === '/api/orders')
        await probe(
          `target:order:${i + 1}`,
          '/api/orders',
          (body) => {
            const order = z.object({ id: z.number().int(), total: z.number() }).parse(body);
            return order.total === first.price * (i + 1);
          },
          { items: items(i + 1) },
        );
    }
    const successes = checks.slice(3).filter((c) => c.passed).length;
    const targetPassed = successes === 3;
    return {
      release,
      runId,
      checks,
      controlsPassed,
      targetPassed,
      successes,
      errors: 3 - successes,
      passed: controlsPassed && targetPassed,
      catalog,
    };
  });
}
export type Verification = NonNullable<Awaited<ReturnType<typeof verify>>>;
