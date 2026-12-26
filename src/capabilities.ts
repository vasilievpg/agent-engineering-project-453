import { z } from 'zod';
import { command } from './command.ts';
import { containsCredential, readable } from './evidence.ts';
import { withShopServer } from './shop-server.ts';

// Catalog control from the shop contract. No query or expected result is selected here.
export const catalogPath = '/api/products';

export function clientModules(files: Record<string, string>, route: string) {
  return Object.keys(files).filter(path => readable(path) && /^public\/.*\.[cm]?[jt]s$/.test(path)
    && files[path].includes(route) && !containsCredential(files[path]));
}

const facts = z.object({
  packages: z.array(z.string()),
  builders: z.array(z.object({ module: z.string(), name: z.string() })),
  products: z.array(z.object({ id: z.number().int(), name: z.string() })),
});
export type Capabilities = NonNullable<Awaited<ReturnType<typeof inspectShop>>>;

// Run in a clean child, never load shop modules in the agent process. Check
// that an export actually carries an opaque value to the incident route.
const probe = `
import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
const { modules, route, catalogPath } = JSON.parse(process.argv[1]);
const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
const packages = Object.keys({...manifest.dependencies, ...manifest.devDependencies}).filter(name => {
  try { return existsSync(new URL(import.meta.resolve(name))); } catch { return false; }
}).sort();
const origin = process.env.SHOP_BASE_URL;
const response = await fetch(new URL(catalogPath, origin), {redirect:'error', signal:AbortSignal.timeout(3000)});
if (!response.ok) process.exit(1);
const { products } = await response.json();
const builders = [];
for (const module of modules) {
  const exports = await import('./' + module).catch(() => ({}));
  for (const [name, fn] of Object.entries(exports)) {
    if (typeof fn !== 'function') continue;
    try {
      const marker = randomUUID();
      const value = await fn(marker);
      if (typeof value !== 'string') continue;
      const url = new URL(value, origin);
      if (url.origin === origin && url.pathname === route && [...url.searchParams.values()].includes(marker)) {
        builders.push({module, name});
      }
    } catch { /* Not a usable URL builder in this runtime. */ }
  }
}
console.log(JSON.stringify({packages, builders, products:products.map(({id,name}) => ({id,name}))}));`;

export async function inspectShop(root: string, baseSha: string, modules: string[], route: string, deadline: number) {
  return withShopServer(root, baseSha, deadline, async origin => {
    const args = ['--input-type=module', '-e', probe, JSON.stringify({ modules, route, catalogPath })];
    const result = await command(root, process.execPath, args, Math.min(deadline, performance.now() + 10000), { SHOP_BASE_URL: origin });
    if (result.code !== 0 || result.timedOut) return;
    try {
      const { packages, builders, products } = facts.parse(JSON.parse(result.output.trim().split('\n').at(-1)!));
      return { baseSha, packages, builders, http: { global: 'fetch', originVariable: 'SHOP_BASE_URL' },
        catalog: { path: catalogPath, products } };
    } catch { return; }
  });
}
