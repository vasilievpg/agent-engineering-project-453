import { z } from 'zod';

export const config = z.object({
  maxTurns: z.int().nonnegative().max(100).default(25), maxToolCalls: z.int().nonnegative().max(200).default(50),
  maxModelCalls: z.int().nonnegative().max(100).default(40), timeoutMs: z.int().positive().max(600000).default(600000),
  outputBytes: z.int().positive().max(4 * 1024 * 1024).default(26000),
});
