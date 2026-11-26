import { mkdtemp, mkdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ARTIFACT_TTL_MS,
  cleanupArtifacts,
  ensureFileScope,
  findExactFile,
  resolveAllowedFile,
} from '../../../src/files/scope.js';

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe('file send scope', () => {
  it('keeps artifact files private to the current profile and chat scope', async () => {
    const { root, workspace } = await makeWorkspace();
    const current = await ensureFileScope(workspace, 'profile-a\0chat-a');
    const other = await ensureFileScope(workspace, 'profile-a\0chat-b');
    const privateArtifact = join(other.artifactDir, 'private.txt');
    await writeFile(privateArtifact, 'private');

    await expect(findExactFile('private.txt', current)).resolves.toEqual([]);
    await expect(resolveAllowedFile(privateArtifact, current, 100)).rejects.toThrow('不在当前会话允许');
  });

  it('keeps the current empty artifact directory after expiry cleanup', async () => {
    const { workspace } = await makeWorkspace();

    const scope = await ensureFileScope(workspace, 'profile-a\0chat-a');

    const artifactInfo = await stat(scope.artifactDir);
    expect(artifactInfo.isDirectory()).toBe(true);
  });

  it('removes files older than seven days without removing their session directory', async () => {
    const { workspace } = await makeWorkspace();
    const scope = await ensureFileScope(workspace, 'profile-a\0chat-a');
    const staleFile = join(scope.artifactDir, 'stale.zip');
    await writeFile(staleFile, 'stale');
    const old = new Date(Date.now() - ARTIFACT_TTL_MS - 1000);
    await utimes(staleFile, old, old);

    await cleanupArtifacts(scope.artifactRoot);

    await expect(stat(staleFile)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await stat(scope.artifactDir)).isDirectory()).toBe(true);
  });

  it('counts oversized files when deciding whether an exact filename is unique', async () => {
    const { workspace } = await makeWorkspace();
    const scope = await ensureFileScope(workspace, 'profile-a\0chat-a');
    const nested = join(workspace, 'nested');
    await mkdir(nested);
    await writeFile(join(workspace, 'report.txt'), 'small');
    await writeFile(join(nested, 'report.txt'), 'larger than the limit');

    await expect(findExactFile('report.txt', scope)).resolves.toHaveLength(2);
  });

  it('rejects paths outside the workspace even when called directly', async () => {
    const { root, workspace } = await makeWorkspace();
    const scope = await ensureFileScope(workspace, 'profile-a\0chat-a');
    const outside = join(root, 'outside.txt');
    await writeFile(outside, 'outside');

    await expect(resolveAllowedFile(outside, scope, 100)).rejects.toThrow('不在当前会话允许');
  });
});

async function makeWorkspace(): Promise<{ root: string; workspace: string }> {
  const root = await mkdtemp(join(tmpdir(), 'send-file-scope-'));
  roots.push(root);
  const workspace = join(root, 'workspace');
  await mkdir(workspace);
  return { root, workspace };
}
