import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { command } from './command.ts';
import { containsCredential } from './evidence.ts';

const report = z.object({
  numRuntimeErrorTestSuites: z.number().int().nonnegative().optional(),
  testResults: z.array(z.object({
    name: z.string(), status: z.string(), message: z.string().optional(),
    assertionResults: z.array(z.object({
      fullName: z.string(), status: z.string(), failureMessages: z.array(z.string()),
    })),
  })),
});
const badImport = /ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|Cannot find module|Failed to resolve import|does not provide an export|Transform failed/;

export async function vitest(root: string, paths: string[], deadline: number, origin: string, config?: string, incident?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'vitest-'));
  const file = join(dir, 'result.json');
  try {
    const run = await command(root, 'pnpm', ['exec', 'vitest', 'run', ...paths, ...(config ? ['--config', config] : []), '--reporter=json', `--outputFile=${file}`], deadline, { SHOP_BASE_URL: origin });
    const invalid = { failedOnBase: false, failedTests: 0, runtimeErrors: 1, passed: false, failedCases: [] as string[], output: run.output };
    if (run.code === null || run.timedOut) return invalid;
    let data;
    try { data = report.parse(JSON.parse(readFileSync(file, 'utf8'))); } catch { return invalid; }
    const suites = data.testResults;
    // Vitest filters match substrings. An unrelated file must not supply the failure.
    if (!paths.length || suites.length !== paths.length || !paths.every(p => suites.some(s => s.name === resolve(root, p)))) return invalid;
    const assertions = suites.flatMap(s => s.assertionResults);
    const failures = assertions.filter(a => a.status === 'failed');
    const messages = assertions.flatMap(a => a.failureMessages);
    // Vitest 5 can omit the runtime counter. Collection errors live on the suite.
    const runtimeErrors = Math.max(data.numRuntimeErrorTestSuites ?? 0,
      suites.filter(s => s.message || (s.status === 'failed' && !s.assertionResults.some(a => a.status === 'failed'))).length,
      messages.filter(m => badImport.test(m)).length);
    const text = [...messages, ...suites.map(s => s.message), run.output].filter(Boolean).join('\n');
    // A direct handler call can throw the recorded exception before expect().
    // This is only a candidate: the search controls still have to prove the link.
    const incidentFailure = !!incident && run.code !== 0 && !runtimeErrors && failures.length === 1 &&
      failures[0].failureMessages.some(message => message.split('\n')[0].endsWith(`: ${incident}`) &&
        message.split('\n')[1]?.includes(`(${root}/src/`));
    return {
      incidentFailure,
      failedOnBase: run.code !== 0 && failures.length > 0 && !runtimeErrors &&
        failures.every(a => a.failureMessages.some(m => /AssertionError|Assertion failed|expected .* to /i.test(m))),
      failedTests: failures.length, runtimeErrors,
      failedCases: suites.flatMap(s => s.assertionResults.filter(a => a.status === 'failed').map(a => {
        const line = a.failureMessages.join('\n').split('\n').find(l => l.includes(s.name.slice(root.length + 1) + ':'));
        return `${s.name.slice(root.length + 1)}:${a.fullName}:${line?.trim() ?? ''}`;
      })),
      passed: run.code === 0 && !runtimeErrors && suites.every(s => s.assertionResults.some(a => a.status === 'passed')) && !failures.length,
      output: containsCredential(text) ? '[redacted]' : text.slice(0, 16000),
    };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
