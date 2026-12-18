import { readFileSync } from 'node:fs';

export type Example = {
  id: string;
  title: string;
  status: 'Passed' | 'Failed' | 'Not run';
  observed?: { mode: string; stop: string; calls: number; writes: number; validation: string[] };
};

type Status = Example['status'] | 'No scenario';
const labels: Status[] = ['Passed', 'Failed', 'Not run', 'No scenario'];
function status(items: Example[]): Status {
  if (!items.length) return 'No scenario';
  if (items.some(e => e.status === 'Failed')) return 'Failed';
  if (items.some(e => e.status === 'Not run')) return 'Not run';
  return 'Passed';
}

function escape(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function scenario(item: Example) {
  const observed = item.observed;
  const outcomes = observed ? [observed.stop, ...observed.validation] : [];
  const facts = observed ? `<div class="values">
    ${outcomes.map(value => `<code>${escape(value)}</code>`).join('')}
    <span>${observed.calls} tool call${observed.calls === 1 ? '' : 's'}</span>
    <span>${observed.writes} publication request${observed.writes === 1 ? '' : 's'}</span>
    <span>${escape(observed.mode)} mode</span></div>` : '<p>No result recorded.</p>';
  return `<div class="example"><h3>${escape(item.title)}</h3>
    <div class="line"><b data-status="${item.status}">${item.status}</b>${facts}</div></div>`;
}

export function render(rules: Map<string, string>, examples: Example[],
  run: { commit: string; started: string; failed: boolean }) {
  const sections = [...rules].map(([id, text]) => {
    const items = examples.filter(item => item.id === id);
    return { id, text, items, state: status(items) };
  });
  const count = (state: Status) => sections.filter(s => s.state === state).length;
  const style = readFileSync(new URL('./report.css', import.meta.url), 'utf8');
  const stamp = run.started.slice(0, 19).replace('T', ' ') + ' UTC';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Investigation requirements | Incident agent</title><style>${style}</style></head>
<body><main>
<header><strong>Incident agent</strong><span>Commit <code>${escape(run.commit)}</code></span></header>
<h1>Investigation requirements</h1>
<p class="meta">${stamp} · ${examples.length} linked scenarios</p>
${run.failed ? '<p class="warning">The test run failed. Check the terminal output before relying on these results.</p>' : ''}
<div class="counts" role="group" aria-label="Requirement counts">${labels.map(label => `<span data-status="${label}"><strong>${count(label)}</strong> ${label}</span>`).join('')}</div>
${sections.map(({ id, text, items, state }) => `<section id="${id}">
<div class="ref"><h2><a href="#${id}">${id}</a></h2><b data-status="${state}">${state}</b></div>
<div class="rule"><p>${escape(text).replace(/`([^`]+)`/g, '<code>$1</code>')}</p>
${items.length ? items.map(scenario).join('') : '<p class="meta">No executable scenario covers this requirement.</p>'}</div>
</section>`).join('')}
<footer>Mock runs use a scripted model and a local publisher. They do not prove live GitHub publication.</footer>
</main></body></html>`;
}
