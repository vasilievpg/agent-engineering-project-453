import { readFileSync } from 'node:fs';

// A level-two heading starts a rule. The introduction is not a requirement.
export function readRequirements() {
  const rules = new Map<string, string>();
  const text = readFileSync('docs/behavior.md', 'utf8');
  for (const section of text.split(/^## +/m).slice(1)) {
    const [heading, ...lines] = section.split('\n');
    const id = heading.trim();
    if (!/^[A-Z]+-\d+$/.test(id)) throw new Error(`Invalid requirement ID: ${id}`);
    if (rules.has(id)) throw new Error(`Duplicate requirement: ${id}`);
    rules.set(id, lines.join('\n').trim());
  }
  if (!rules.size) throw new Error('No requirements found');
  return rules;
}
