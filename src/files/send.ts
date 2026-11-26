import { dirname } from 'node:path';
import { spawnProcess } from '../platform/spawn';
import { resolveAllowedFile, type FileScope } from './scope';

export interface SendFileTarget {
  chatId: string;
  chatType: string;
  messageId: string;
  replyInThread?: boolean;
}

export async function sendFile(
  inputPath: string,
  options: {
    scope: FileScope;
    maxFileBytes: number;
    target: SendFileTarget;
    cliBinary?: string;
    env?: NodeJS.ProcessEnv;
  },
): Promise<{ fileName: string }> {
  const file = await resolveAllowedFile(inputPath, options.scope, options.maxFileBytes);
  const args = [
    'im',
    '+messages-reply',
    '--message-id',
    options.target.messageId,
    ...(options.target.replyInThread ? ['--reply-in-thread'] : []),
    '--as',
    'bot',
    '--file',
    `./${file.basename}`,
  ];

  await new Promise<void>((resolve, reject) => {
    const child = spawnProcess(options.cliBinary ?? 'lark-cli', args, {
      cwd: dirname(file.absolutePath),
      env: options.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.once('error', (error) => reject(new Error(`无法启动 lark-cli：${error.message}`)));
    child.once('close', (code) => {
      if (code === 0) {
        resolve();
      } else {
        const detail = (stderr || stdout).trim().slice(0, 500);
        reject(new Error(detail || `lark-cli 发送失败（退出码 ${code ?? 'unknown'}）。`));
      }
    });
  });
  return { fileName: file.basename };
}
