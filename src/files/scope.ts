import { createHash } from 'node:crypto';
import { access, chmod, mkdir, readdir, rm, stat, lstat, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const ARTIFACT_ROOT_NAME = '.lark-channel-artifacts';
export const ARTIFACT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SEARCH_DEPTH = 8;
const cleanupRoots = new Set<string>();
let cleanupTimer: ReturnType<typeof setInterval> | undefined;

export interface FileScope {
  cwd: string;
  artifactRoot: string;
  artifactDir: string;
}

export interface AllowedFile {
  absolutePath: string;
  basename: string;
  size: number;
}

export async function ensureFileScope(cwd: string, scopeId: string): Promise<FileScope> {
  const cwdReal = await realpath(cwd);
  if (isInsideArtifactTree(cwdReal)) {
    throw new Error('工作目录不能位于 bridge artifact 目录内。');
  }
  const artifactRoot = join(cwdReal, ARTIFACT_ROOT_NAME);
  const artifactDir = join(artifactRoot, scopeHash(scopeId));
  const existingRoot = await lstat(artifactRoot).catch(() => undefined);
  if (existingRoot?.isSymbolicLink() || (existingRoot && !existingRoot.isDirectory())) {
    throw new Error('bridge artifact 目录必须是工作目录内的普通目录。');
  }
  if (!existingRoot) await mkdir(artifactRoot, { mode: 0o700 });
  const rootInfo = await lstat(artifactRoot);
  const artifactRootReal = await realpath(artifactRoot);
  if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory() || !isWithin(cwdReal, artifactRootReal)) {
    throw new Error('bridge artifact 目录必须是工作目录内的普通目录。');
  }
  trackArtifactRoot(artifactRootReal);
  await cleanupArtifacts(artifactRootReal);
  const existingScope = await lstat(artifactDir).catch(() => undefined);
  if (existingScope?.isSymbolicLink() || (existingScope && !existingScope.isDirectory())) {
    throw new Error('当前会话 artifact 目录无效。');
  }
  if (!existingScope) await mkdir(artifactDir, { mode: 0o700 });
  const scopeInfo = await lstat(artifactDir);
  const artifactDirReal = await realpath(artifactDir);
  if (scopeInfo.isSymbolicLink() || !scopeInfo.isDirectory() || !isWithin(artifactRootReal, artifactDirReal)) {
    throw new Error('当前会话 artifact 目录无效。');
  }
  await chmod(artifactRootReal, 0o700).catch(() => undefined);
  await chmod(artifactDirReal, 0o700).catch(() => undefined);
  return { cwd: cwdReal, artifactRoot: artifactRootReal, artifactDir: artifactDirReal };
}

export async function resolveAllowedFile(
  inputPath: string,
  scope: FileScope,
  maxFileBytes: number,
): Promise<AllowedFile> {
  const candidate = resolve(scope.cwd, inputPath);
  let canonical: string;
  try {
    canonical = await realpath(candidate);
  } catch {
    throw new Error('文件不存在或不可访问。');
  }

  const info = await stat(canonical).catch(() => undefined);
  if (!info?.isFile()) throw new Error('只能发送普通文件。');
  try {
    await access(canonical, constants.R_OK);
  } catch {
    throw new Error('文件不可读。');
  }
  if (info.size > maxFileBytes) {
    throw new Error(`文件超过大小限制（${formatBytes(maxFileBytes)}）。`);
  }

  const insideCwd = isWithin(scope.cwd, canonical);
  const insideArtifactRoot = isWithin(scope.artifactRoot, canonical);
  const insideCurrentArtifact = isWithin(scope.artifactDir, canonical);
  if (!insideCwd || (insideArtifactRoot && !insideCurrentArtifact)) {
    throw new Error('文件不在当前会话允许发送的目录中。');
  }
  return { absolutePath: canonical, basename: basename(canonical), size: info.size };
}

export async function findExactFile(
  clue: string,
  scope: FileScope,
): Promise<AllowedFile[]> {
  const query = unquote(clue.trim());
  if (!query) return [];
  if (hasPathSeparator(query) || isAbsolute(query)) {
    const candidate = resolve(scope.cwd, query);
    try {
      return [await resolveAllowedFile(candidate, scope, Number.POSITIVE_INFINITY)];
    } catch {
      return [];
    }
  }

  const matches: AllowedFile[] = [];
  const roots = [scope.cwd, scope.artifactDir];
  for (const root of roots) {
    await collectByName(root, query, scope, matches);
  }
  return matches;
}

export async function cleanupArtifacts(root: string, now = Date.now()): Promise<void> {
  const rootStat = await lstat(root).catch(() => undefined);
  if (!rootStat) return;
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return;
  const rootReal = await realpath(root).catch(() => undefined);
  if (!rootReal) return;
  await cleanDirectory(rootReal, rootReal, now);
}

async function cleanDirectory(root: string, dir: string, now: number): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(dir, entry.name);
    const info = await lstat(path).catch(() => undefined);
    if (!info || info.isSymbolicLink()) continue;
    if (info.isDirectory()) {
      await cleanDirectory(root, path, now);
      const children = await readdir(path).catch(() => ['.']);
      if (children.length === 0 && path !== root && dirname(path) !== root) {
        await rm(path).catch(() => undefined);
      }
    } else if (info.isFile() && now - info.mtimeMs > ARTIFACT_TTL_MS) {
      await rm(path).catch(() => undefined);
    }
  }
}

function trackArtifactRoot(root: string): void {
  cleanupRoots.add(root);
  if (cleanupTimer) return;
  cleanupTimer = setInterval(() => {
    for (const artifactRoot of cleanupRoots) {
      void cleanupArtifacts(artifactRoot).catch(() => undefined);
    }
  }, 24 * 60 * 60 * 1000);
  cleanupTimer.unref();
}

async function collectByName(
  root: string,
  name: string,
  scope: FileScope,
  out: AllowedFile[],
  depth = 0,
): Promise<void> {
  if (depth > MAX_SEARCH_DEPTH) return;
  const rootReal = await realpath(root).catch(() => undefined);
  if (!rootReal) return;
  const entries = await readdir(rootReal, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const path = join(rootReal, entry.name);
    if (rootReal === scope.cwd && entry.name === ARTIFACT_ROOT_NAME) continue;
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    if (entry.isDirectory() && !entry.isSymbolicLink()) {
      await collectByName(path, name, scope, out, depth + 1);
      continue;
    }
    if (!entry.isFile() || entry.name !== name) continue;
    try {
      out.push(await resolveAllowedFile(path, scope, Number.POSITIVE_INFINITY));
    } catch {
      // Invalid, oversized, or out-of-scope files are not exact matches.
    }
  }
}

function scopeHash(scopeId: string): string {
  return createHash('sha256').update(scopeId).digest('hex').slice(0, 32);
}

function isInsideArtifactTree(path: string): boolean {
  let current = path;
  while (true) {
    if (basename(current) === ARTIFACT_ROOT_NAME) return true;
    const parent = dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

function isWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function hasPathSeparator(value: string): boolean {
  return value.includes('/') || value.includes('\\');
}

function unquote(value: string): string {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    return value.slice(1, -1);
  }
  return value;
}

function formatBytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(bytes % (1024 * 1024) === 0 ? 0 : 1)} MiB`;
}
