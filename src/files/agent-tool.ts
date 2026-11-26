import { connect } from 'node:net';

export async function runSendFileTool(args: string[]): Promise<number> {
  if (args.length !== 1 || !args[0]) {
    process.stderr.write('用法：lark_send_file <文件路径>\n');
    return 2;
  }
  const socketPath = process.env.LARK_SEND_FILE_SOCKET;
  const token = process.env.LARK_SEND_FILE_TOKEN;
  if (!socketPath || !token) {
    process.stderr.write('文件发送工具未绑定到当前 bridge 会话。\n');
    return 2;
  }

  try {
    return await sendRequest(socketPath, token, args[0]);
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}

function sendRequest(socketPath: string, token: string, path: string): Promise<number> {
  return new Promise((resolve) => {
    const socket = connect(socketPath);
    let response = '';
    let completed = false;
    const finish = (code: number): void => {
      if (completed) return;
      completed = true;
      resolve(code);
    };
    socket.once('connect', () => socket.write(`${JSON.stringify({ token, path })}\n`));
    socket.on('data', (chunk) => {
      response += chunk.toString('utf8');
      const newline = response.indexOf('\n');
      if (newline < 0) return;
      try {
        const result = JSON.parse(response.slice(0, newline)) as {
          ok: boolean;
          fileName?: string;
          error?: string;
        };
        if (result.ok && result.fileName) {
          process.stdout.write(`已发送文件：${result.fileName}\n`);
          finish(0);
        } else {
          process.stderr.write(`${result.error ?? '文件发送失败。'}\n`);
          finish(1);
        }
      } catch {
        process.stderr.write('文件发送服务返回了无效响应。\n');
        finish(1);
      }
      socket.end();
    });
    socket.once('error', (err) => {
      process.stderr.write(`文件发送服务不可用：${err.message}\n`);
      finish(1);
    });
    socket.setTimeout(10 * 60_000, () => {
      socket.destroy(new Error('发送超时'));
    });
  });
}
