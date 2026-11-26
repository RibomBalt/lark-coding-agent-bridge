import { delimiter, dirname, join, resolve } from 'node:path';
import type { AgentRunOptions } from './types';

export interface LarkChannelEnvContext {
  profile?: string;
  rootDir?: string;
  configPath?: string;
  larkCliConfigDir?: string;
  larkCliSourceConfigFile?: string;
}

export function buildLarkChannelEnv(context?: LarkChannelEnvContext): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    LARK_CHANNEL: '1',
  };
  const profile = nonEmpty(context?.profile);
  if (profile) env.LARK_CHANNEL_PROFILE = profile;

  const rootDir = nonEmpty(context?.rootDir);
  if (rootDir) env.LARK_CHANNEL_HOME = rootDir;

  const configPath =
    nonEmpty(context?.larkCliSourceConfigFile) ??
    nonEmpty(context?.configPath) ??
    (rootDir ? join(rootDir, 'config.json') : undefined);
  if (configPath) env.LARK_CHANNEL_CONFIG = configPath;

  const larkCliConfigDir = nonEmpty(context?.larkCliConfigDir);
  if (larkCliConfigDir) env.LARKSUITE_CLI_CONFIG_DIR = larkCliConfigDir;

  return env;
}

export function buildAgentProcessEnv(
  context: LarkChannelEnvContext | undefined,
  sendFileBinding: AgentRunOptions['sendFileBinding'],
): NodeJS.ProcessEnv {
  const env = buildLarkChannelEnv(context);
  const bridgeBinDir = process.argv[1] ? dirname(resolve(process.argv[1])) : undefined;
  if (bridgeBinDir && sendFileBinding) {
    env.PATH = [bridgeBinDir, process.env.PATH].filter(Boolean).join(delimiter);
  }
  if (sendFileBinding) {
    env.LARK_SEND_FILE_SOCKET = sendFileBinding.socketPath;
    env.LARK_SEND_FILE_TOKEN = sendFileBinding.token;
  }
  return env;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? value : undefined;
}
