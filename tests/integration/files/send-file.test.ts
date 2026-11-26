import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFileSendBinding } from '../../../src/files/binding.js';
import { runSendFileTool } from '../../../src/files/agent-tool.js';
import { sendFile } from '../../../src/files/send.js';
import { ensureFileScope } from '../../../src/files/scope.js';
import { writeRecordingExecutable } from '../../helpers/fake-executable.js';

const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe('file send adapter', () => {
  it('uses a fake lark-cli reply command, cwd-relative basename, and profile environment', async () => {
    const h = await makeHarness();
    const file = join(h.workspace, 'release notes.txt');
    await writeFile(file, 'release notes');

    await sendFile(file, {
      scope: h.scope,
      maxFileBytes: 1024,
      target: {
        chatId: 'oc-chat',
        chatType: 'group',
        messageId: 'om-trigger',
        replyInThread: true,
      },
      env: h.env,
    });

    const record = JSON.parse(await readFile(h.recordPath, 'utf8')) as {
      args: string[];
      cwd: string;
      env: Record<string, string | undefined>;
    };
    expect(record.args).toEqual([
      'im',
      '+messages-reply',
      '--message-id',
      'om-trigger',
      '--reply-in-thread',
      '--as',
      'bot',
      '--file',
      './release notes.txt',
    ]);
    expect(record.cwd).toBe(h.workspace);
    expect(record.env).toMatchObject({
      LARK_CHANNEL: '1',
      LARK_CHANNEL_PROFILE: 'profile-test',
      LARKSUITE_CLI_CONFIG_DIR: '/private/profile/lark-cli',
    });
  });

  it('rejects oversize files before spawning lark-cli', async () => {
    const h = await makeHarness();
    const file = join(h.workspace, 'large.bin');
    await writeFile(file, 'larger than max');

    await expect(sendFile(file, {
      scope: h.scope,
      maxFileBytes: 4,
      target: { chatId: 'oc-chat', chatType: 'group', messageId: 'om-trigger' },
      env: h.env,
    })).rejects.toThrow('超过大小限制');
    await expect(readFile(h.recordPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('surfaces lark-cli permission failures to the caller', async () => {
    const h = await makeHarness({ exitCode: 1, stderr: 'missing im:message:send_as_bot scope' });
    const file = join(h.workspace, 'report.pdf');
    await writeFile(file, 'report');

    await expect(sendFile(file, {
      scope: h.scope,
      maxFileBytes: 1024,
      target: { chatId: 'oc-chat', chatType: 'group', messageId: 'om-trigger' },
      env: h.env,
    })).rejects.toThrow('missing im:message:send_as_bot scope');
  });

  it('sends through the bridge-owned IPC binding without accepting target overrides', async () => {
    const h = await makeHarness();
    const file = join(h.workspace, 'artifact.zip');
    await writeFile(file, 'artifact');
    const binding = await createFileSendBinding({
      scope: h.scope,
      maxFileBytes: 1024,
      target: {
        chatId: 'oc-fixed-chat',
        chatType: 'group',
        messageId: 'om-fixed-anchor',
        replyInThread: true,
      },
      env: h.env,
    });
    roots.push(binding.socketPath);
    vi.stubEnv('LARK_SEND_FILE_SOCKET', binding.socketPath);
    vi.stubEnv('LARK_SEND_FILE_TOKEN', binding.token);
    vi.stubEnv('LARK_SEND_FILE_CONTEXT', JSON.stringify({ messageId: 'om-agent-override' }));

    try {
      await expect(runSendFileTool([file])).resolves.toBe(0);
      const record = JSON.parse(await readFile(h.recordPath, 'utf8')) as { args: string[] };
      expect(record.args).toContain('om-fixed-anchor');
      expect(record.args).not.toContain('om-agent-override');
      expect(record.args).toContain('--reply-in-thread');
    } finally {
      await binding.close();
    }
  });
});

async function makeHarness(options: { exitCode?: number; stderr?: string } = {}): Promise<{
  workspace: string;
  scope: Awaited<ReturnType<typeof ensureFileScope>>;
  env: NodeJS.ProcessEnv;
  recordPath: string;
}> {
  const root = await mkdtemp(join(tmpdir(), 'send-file-integration-'));
  roots.push(root);
  const workspace = join(root, 'workspace');
  const binDir = join(root, 'bin');
  const recordPath = join(root, 'lark-cli-record.json');
  await mkdir(workspace);
  const scope = await ensureFileScope(workspace, 'profile-test\0chat-test');
  await writeRecordingExecutable(binDir, 'lark-cli', recordPath, options);
  return {
    workspace,
    scope,
    recordPath,
    env: {
      ...process.env,
      PATH: [binDir, process.env.PATH].filter(Boolean).join(delimiter),
      LARK_CHANNEL: '1',
      LARK_CHANNEL_PROFILE: 'profile-test',
      LARKSUITE_CLI_CONFIG_DIR: '/private/profile/lark-cli',
      FAKE_EXECUTABLE_RECORD: recordPath,
    },
  };
}
