import { run } from 'node:test';
import { execFileSync } from 'node:child_process';
import { globSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { readRequirements } from './requirements.ts';
import { render, type Example } from './render.ts';
import type { investigateSearch } from '../specs/search.ts';

const destination = 'build/requirements.html';
rmSync(destination, { force: true });
const rules = readRequirements();
const { observations } = await import('./scenario.ts');
const cases = new Map<string, Example>();
function example(name: string) {
  const existing = cases.get(name);
  if (existing) return existing;
  const id = name.split(':')[0];
  if (!rules.has(id)) return;
  const item: Example = { id, title: name.slice(id.length + 2), status: 'Not run' };
  cases.set(name, item);
  return item;
}

// Only publish selected fields. Never serialize the SDK history, errors or issue body.
observations.record = (name, output) => {
  const item = example(name);
  if (!item) return;
  const { run, requests } = output as Awaited<ReturnType<typeof investigateSearch>>;
  item.observed = {
    mode: run.mode, stop: run.stop, calls: run.calls,
    writes: requests.length, validation: [...new Set(run.validationErrors)],
  };
};

function revision() {
  const git = (...args: string[]) => execFileSync('git', args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  try {
    return git('rev-parse', '--short=12', 'HEAD') + (git('status', '--porcelain') ? ' + local changes' : '');
  } catch { return 'Unavailable'; }
}

const commit = revision();
const started = new Date().toISOString();
let failed = false;
const files = globSync('specs/*.spec.ts').sort();
const events = run({ files, isolation: 'none' });
for await (const event of events) {
  if (event.type === 'test:enqueue') example(event.data.name);
  if (event.type !== 'test:pass' && event.type !== 'test:fail') continue;
  const { name, skip, todo, details } = event.data;
  const item = example(name);
  if (skip || todo) continue;
  if (event.type === 'test:fail') {
    failed = true;
    console.error(name, details.error?.message);
  }
  if (item) {
    item.status = event.type === 'test:fail' ? 'Failed' : 'Passed';
    console.log(`${item.status}: ${name}`);
  }
}
mkdirSync('build', { recursive: true });
writeFileSync(destination, render(rules, [...cases.values()], { commit, started, failed }));
console.log(destination);
if (failed) process.exitCode = 1;
