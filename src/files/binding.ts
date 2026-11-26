import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, rm } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sendFile, type SendFileTarget } from './send';
import type { FileScope } from './scope';

const MAX_REQUEST_BYTES = 64 * 1024;

export interface FileSendBinding {
  socketPath: string;
  token: string;
  close(): Promise<void>;
}

export async function createFileSendBinding(options: {
  scope: FileScope;
  maxFileBytes: number;
  target: SendFileTarget;
  env: NodeJS.ProcessEnv;
}): Promise<FileSendBinding> {
  const token = randomBytes(32).toString('hex');
  const socketPath =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\lark-channel-file-${token.slice(0, 24)}`
      : join(tmpdir(), `lcf-${token.slice(0, 20)}.sock`);
  const clients = new Set<Socket>();
  let server: Server;

  server = createServer((socket) => {
    clients.add(socket);
    socket.setTimeout(5 * 60_000);
    let input = '';
    let settled = false;
    socket.on('data', (chunk) => {
      input += chunk.toString('utf8');
      if (Buffer.byteLength(input, 'utf8') > MAX_REQUEST_BYTES) {
        socket.destroy();
        return;
      }
      if (!input.includes('\n') || settled) return;
      settled = true;
      void handleRequest(input.slice(0, input.indexOf('\n')), token, options)
        .then((response) => socket.end(`${JSON.stringify(response)}\n`))
        .catch((err: unknown) =>
          socket.end(`${JSON.stringify({ ok: false, error: errorText(err) })}\n`),
        );
    });
    socket.on('close', () => clients.delete(socket));
    socket.on('timeout', () => socket.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  if (process.platform !== 'win32') await chmod(socketPath, 0o600).catch(() => undefined);

  return {
    socketPath,
    token,
    async close() {
      for (const client of clients) client.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (process.platform !== 'win32') await rm(socketPath, { force: true }).catch(() => undefined);
    },
  };
}

async function handleRequest(
  line: string,
  expectedToken: string,
  options: {
    scope: FileScope;
    maxFileBytes: number;
    target: SendFileTarget;
    env: NodeJS.ProcessEnv;
  },
): Promise<{ ok: true; fileName: string } | { ok: false; error: string }> {
  let request: { token?: unknown; path?: unknown };
  try {
    request = JSON.parse(line) as { token?: unknown; path?: unknown };
  } catch {
    return { ok: false, error: '文件发送请求格式无效。' };
  }
  if (typeof request.token !== 'string' || !safeTokenEqual(request.token, expectedToken)) {
    return { ok: false, error: '文件发送授权已失效。' };
  }
  if (typeof request.path !== 'string' || !request.path.trim()) {
    return { ok: false, error: '请提供文件路径。' };
  }
  try {
    const result = await sendFile(request.path, options);
    return { ok: true, fileName: result.fileName };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

function safeTokenEqual(token: string, expected: string): boolean {
  const provided = Buffer.from(token);
  const trusted = Buffer.from(expected);
  return provided.length === trusted.length && timingSafeEqual(provided, trusted);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
