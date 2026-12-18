import { test } from 'node:test';
import { readFileSync } from 'node:fs';

const requirements = new Set<string>();
const text = readFileSync('docs/behavior.md', 'utf8');
for (const [, id] of text.matchAll(/^## ([A-Z]+-\d+)$/gm)) {
  if (requirements.has(id)) throw new Error(`Duplicate requirement: ${id}`);
  requirements.add(id);
}

export function scenario(title: string) {
  return {
    covers(id: string) {
      if (!requirements.has(id)) throw new Error(`Unknown requirement: ${id}`);
      return { given: <Input>(arrange: () => Input) => example(`${id}: ${title}`, arrange) };
    },
  };
}

function example<Input>(name: string, arrange: () => Input) {
  return {
    when<Output>(act: (input: Input) => Promise<Output>) {
      return {
        then(check: (result: Output) => void) {
          test(name, async () => check(await act(arrange())));
        },
      };
    },
  };
}
