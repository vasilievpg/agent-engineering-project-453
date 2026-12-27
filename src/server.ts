import { createServer, type IncomingMessage } from 'node:http';
import { z } from 'zod';
import { check } from './check.ts';

async function handle(request: IncomingMessage) {
  if (request.method === 'GET' && request.url === '/health') return { ok: true };
  if (request.method !== 'POST' || request.url !== '/check') return { error: 'UNKNOWN_OPERATION' };
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 4 * 1024 * 1024) {
      request.resume();
      return { error: 'INPUT_LIMIT' };
    }
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return check(z.record(z.string(), z.unknown()).parse(body), 'repair', request.socket.remoteAddress?.replace(/^::ffff:/, ''));
}

createServer(async (request, response) => {
  response.setHeader('content-type', 'application/json; charset=utf-8');
  try { response.end(JSON.stringify(await handle(request))); } catch (error) {
    const invalid = error instanceof SyntaxError || error instanceof z.ZodError;
    response.end(JSON.stringify({ error: invalid ? 'INVALID_INPUT' : 'CHECK_FAILED' }));
  }
}).listen(Number(process.env.PORT ?? 8080), process.env.HOST ?? '0.0.0.0');
