import { test } from 'node:test';
import { readRequirements } from './requirements.ts';

const requirements = readRequirements();

// Optional observer for the in-process reporter. Never run the action twice.
export const observations = {
  record: (_name: string, _output: unknown) => {},
};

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
          test(name, async () => {
            const output = await act(arrange());
            observations.record(name, output);
            check(output);
          });
        },
      };
    },
  };
}
