import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface RecordingExecutableOptions {
  exitCode?: number;
  stdout?: string;
  stderr?: string;
}

/** Create an executable that records argv, cwd, and selected bridge env vars. */
export async function writeRecordingExecutable(
  root: string,
  name: string,
  recordPath: string,
  options: RecordingExecutableOptions = {},
): Promise<string> {
  await mkdir(root, { recursive: true });
  const script = join(root, `${name}.mjs`);
  const executable = join(
    root,
    process.platform === 'win32' ? `${name}.CMD` : name,
  );
  const source = [
    `import { writeFile } from 'node:fs/promises';`,
    `const envKeys = ['LARK_CHANNEL', 'LARK_CHANNEL_HOME', 'LARK_CHANNEL_PROFILE', 'LARK_CHANNEL_CONFIG', 'LARKSUITE_CLI_CONFIG_DIR', 'FAKE_EXECUTABLE_RECORD'];`,
    `const env = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));`,
    `await writeFile(process.env.FAKE_EXECUTABLE_RECORD, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), env }), 'utf8');`,
    `if (${JSON.stringify(options.stdout ?? '')}) process.stdout.write(${JSON.stringify(options.stdout ?? '')});`,
    `if (${JSON.stringify(options.stderr ?? '')}) process.stderr.write(${JSON.stringify(options.stderr ?? '')});`,
    `process.exitCode = ${options.exitCode ?? 0};`,
  ].join('\n');
  if (process.platform === 'win32') {
    await writeFile(script, `#!${process.execPath}\n${source}\n`, { mode: 0o755 });
    await chmod(script, 0o755);
    await writeFile(
      executable,
      `@echo off\r\n"${process.execPath}" "${script}" %*\r\nexit /b %errorlevel%\r\n`,
      { mode: 0o755 },
    );
  } else {
    await writeFile(executable, `#!${process.execPath}\n${source}\n`, { mode: 0o755 });
    await chmod(executable, 0o755);
  }
  return executable;
}

export async function writeVersionExecutable(
  root: string,
  name: string,
  version: string,
  marker = '',
): Promise<string> {
  await mkdir(root, { recursive: true });
  const file = join(root, process.platform === 'win32' && !isCmd(name) ? `${name}.CMD` : name);
  await writeVersionExecutableFile(file, version, marker);
  return file;
}

export async function writeVersionExecutableFile(
  file: string,
  version: string,
  marker = '',
): Promise<void> {
  if (isCmd(file)) {
    const remark = marker ? `rem ${marker}\r\n` : '';
    await writeFile(file, `@echo off\r\necho ${version}\r\n${remark}`, { mode: 0o755 });
    return;
  }

  const comment = marker ? `// ${marker}\n` : '';
  await writeFile(file, `#!${process.execPath}\nconsole.log(${JSON.stringify(version)});\n${comment}`, {
    mode: 0o755,
  });
  await chmod(file, 0o755);
}

function isCmd(path: string): boolean {
  return path.toLowerCase().endsWith('.cmd');
}
