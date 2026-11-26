import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NormalizedMessage } from '@larksuite/channel';
import { ActiveRuns } from '../../../src/bot/active-runs.js';
import { tryHandleCommand, type CommandContext, type Controls } from '../../../src/commands/index.js';
import { createDefaultProfileConfig } from '../../../src/config/profile-schema.js';
import { SessionStore } from '../../../src/session/store.js';
import { WorkspaceStore } from '../../../src/workspace/store.js';
import { createFakeAgent } from '../../helpers/fake-agent.js';
import { createFakeChannel, type FakeChannel } from '../../helpers/fake-channel.js';
import { writeRecordingExecutable } from '../../helpers/fake-executable.js';

const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe('/file command', () => {
  it('directly sends a unique exact match through the current profile in the current topic', async () => {
    const h = await makeHarness();
    const file = join(h.workspace, 'meeting notes.txt');
    await writeFile(file, 'minutes');
    vi.stubEnv('PATH', [h.binDir, process.env.PATH].filter(Boolean).join(delimiter));
    vi.stubEnv('LARK_CHANNEL_HOME', h.tmp);
    vi.stubEnv('FAKE_EXECUTABLE_RECORD', h.recordPath);

    await expect(h.run('/file "meeting notes.txt"', { topic: true })).resolves.toBe(true);

    const record = JSON.parse(await readFile(h.recordPath, 'utf8')) as {
      args: string[];
      env: Record<string, string | undefined>;
    };
    expect(record.args).toContain('om-trigger');
    expect(record.args).toContain('--reply-in-thread');
    expect(record.args).toContain('./meeting notes.txt');
    expect(record.env).toMatchObject({
      LARK_CHANNEL: '1',
      LARK_CHANNEL_PROFILE: 'claude',
      LARK_CHANNEL_HOME: h.tmp,
      LARKSUITE_CLI_CONFIG_DIR: join(h.tmp, 'profiles', 'claude', 'lark-cli'),
    });
    expect(lastMarkdown(h.channel)).toContain('已发送文件');
  });

  it('returns unmatched or ambiguous filenames to the agent without sending', async () => {
    const h = await makeHarness();
    const nested = join(h.workspace, 'nested');
    await mkdir(nested);
    await writeFile(join(h.workspace, 'duplicate.txt'), 'first');
    await writeFile(join(nested, 'duplicate.txt'), 'second');

    await expect(h.run('/file not-yet-generated.zip')).resolves.toBe(false);
    await expect(h.run('/file duplicate.txt')).resolves.toBe(false);
    await expect(readFile(h.recordPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(h.channel.sent).toEqual([]);
  });

  it('does not hand an explicit out-of-scope path to agent search', async () => {
    const h = await makeHarness();
    const outside = join(h.tmp, 'outside.txt');
    await writeFile(outside, 'private');

    await expect(h.run(`/file ${outside}`)).resolves.toBe(true);

    expect(lastMarkdown(h.channel)).toContain('不在当前会话允许发送的目录中');
    await expect(readFile(h.recordPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

async function makeHarness(): Promise<{
  tmp: string;
  workspace: string;
  binDir: string;
  recordPath: string;
  channel: FakeChannel;
  run(content: string, options?: { topic?: boolean }): Promise<boolean>;
}> {
  const tmp = await mkdtemp(join(tmpdir(), 'file-command-'));
  roots.push(tmp);
  const workspace = join(tmp, 'workspace');
  const binDir = join(tmp, 'bin');
  const recordPath = join(tmp, 'send-record.json');
  await mkdir(workspace);
  await writeRecordingExecutable(binDir, 'lark-cli', recordPath);

  const channel = createFakeChannel();
  const sessions = new SessionStore(join(tmp, 'sessions.json'));
  const workspaces = new WorkspaceStore(join(tmp, 'workspaces.json'));
  const scope = 'chat-1:topic-1';
  workspaces.setCwd(scope, workspace);
  const profileConfig = createDefaultProfileConfig({
    agentKind: 'claude',
    accounts: { app: { id: 'app-id', secret: 'app-secret', tenant: 'feishu' } },
    access: { admins: ['ou-admin'] },
  });
  const controls = {
    profile: 'claude',
    profileConfig,
    botOwnerId: 'ou-admin',
    ownerRefreshState: 'ok',
    async refreshOwner() {},
    async restart() {},
    async exit() {},
    configPath: join(tmp, 'config.json'),
    cfg: profileConfig,
    processId: 'proc-file-test',
  } satisfies Controls;

  return {
    tmp,
    workspace,
    binDir,
    recordPath,
    channel,
    async run(content, options = {}) {
      const message = {
        messageId: 'om-trigger',
        chatId: 'oc-chat',
        chatType: 'group',
        senderId: 'ou-admin',
        senderName: 'Owner',
        content,
        resources: [],
        mentions: [],
        mentionedBot: true,
        ...(options.topic ? { threadId: 'omt-topic' } : {}),
      } as unknown as NormalizedMessage;
      const context: CommandContext = {
        channel: channel as unknown as CommandContext['channel'],
        msg: message,
        scope: options.topic ? scope : 'oc-chat',
        chatMode: options.topic ? 'topic' : 'group',
        sessions,
        workspaces,
        agent: createFakeAgent(),
        activeRuns: new ActiveRuns(),
        controls,
      };
      if (!options.topic) workspaces.setCwd('oc-chat', workspace);
      return tryHandleCommand(context);
    },
  };
}

function lastMarkdown(channel: FakeChannel): string {
  const content = channel.sent.at(-1)?.content as { markdown?: unknown } | undefined;
  expect(content?.markdown).toBeTypeOf('string');
  return content!.markdown as string;
}
