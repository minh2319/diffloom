import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  cherryPickCommit,
  createBranchAtCommit,
  getCommitDetail,
  getGitLog,
  loadCommitFileDiff,
  loadCompareWithBranchDiff,
  loadCompareWithLocalDiff,
  parseDecorateFullRefs,
  resetToCommit,
  revertCommit,
} from '../src/extension/git/gitLog';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe('parseDecorateFullRefs', () => {
  it('accurately classifies HEAD, local branches with slashes, remotes, and tags', () => {
    const refs = parseDecorateFullRefs(
      'HEAD -> refs/heads/feat/login, refs/remotes/origin/feat/login, refs/remotes/origin/HEAD, tag: refs/tags/v0.5.0, refs/heads/main',
    );
    expect(refs).toEqual([
      { name: 'feat/login', kind: 'local', isHead: true },
      { name: 'origin/feat/login', kind: 'remote' },
      { name: 'v0.5.0', kind: 'tag' },
      { name: 'main', kind: 'local' },
    ]);
  });
});

describe('gitLog integration', () => {
  it('supports paginated log, filters, commit detail, commit diff, compare-with-local, cherry-pick, revert, branch, and reset', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-log-'));
    tempDirs.push(dir);
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.name', 'Alice'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.email', 'alice@example.com'], { cwd: dir });

    await fs.writeFile(path.join(dir, 'index.ts'), 'export const v = 1;\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'chore: initial commit'], { cwd: dir });
    const c1 = String((await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout).trim();

    await execFileAsync('git', ['checkout', '-b', 'feat/extra'], { cwd: dir });
    await fs.writeFile(path.join(dir, 'extra.ts'), 'export const extra = true;\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'feat(extra): add extra module\n\nDetailed body line.'], {
      cwd: dir,
    });
    const cExtra = String((await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout).trim();

    await execFileAsync('git', ['checkout', 'main'], { cwd: dir });
    await fs.writeFile(path.join(dir, 'index.ts'), 'export const v = 2;\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'feat: bump version to 2'], { cwd: dir });
    const c2 = String((await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout).trim();

    // Full log across all branches
    const allLog = await getGitLog(dir, { branch: '--all', limit: 10 });
    expect(allLog.commits).toHaveLength(3);
    expect(allLog.hasMore).toBe(false);

    // Search by subject & by short SHA
    const bySubject = await getGitLog(dir, { search: 'extra module' });
    expect(bySubject.commits.map((c) => c.hash)).toEqual([cExtra]);
    const bySha = await getGitLog(dir, { search: c1.slice(0, 7) });
    expect(bySha.commits.map((c) => c.hash)).toEqual([c1]);

    // Filter by path
    const byPath = await getGitLog(dir, { path: 'extra.ts' });
    expect(byPath.commits.map((c) => c.hash)).toEqual([cExtra]);

    // Commit detail (including body and numstat)
    const detail = await getCommitDetail(dir, cExtra);
    expect(detail.subject).toBe('feat(extra): add extra module');
    expect(detail.body).toBe('Detailed body line.');
    expect(detail.files).toEqual([
      { path: 'extra.ts', origPath: undefined, status: 'added', additions: 1, deletions: 0 },
    ]);

    // Historical commit diff for c2 (v=1 -> v=2)
    const commitDiff = await loadCommitFileDiff(dir, c2, c1, 'index.ts', undefined, 'none');
    expect(commitDiff.editable).toBe(false);
    expect(commitDiff.leftContent).toBe('export const v = 1;\n');
    expect(commitDiff.rightContent).toBe('export const v = 2;\n');

    // Compare c1 with current local file (editable!)
    await fs.writeFile(path.join(dir, 'index.ts'), 'export const v = 99;\n', 'utf8');
    const compareLocal = await loadCompareWithLocalDiff(dir, c1, 'index.ts', 'none');
    expect(compareLocal.editable).toBe(true);
    expect(compareLocal.leftContent).toBe('export const v = 1;\n');
    expect(compareLocal.rightContent).toBe('export const v = 99;\n');

    // Compare working tree against another branch ('feat/extra')
    const compareBranch = await loadCompareWithBranchDiff(dir, 'feat/extra', 'index.ts', 'none');
    expect(compareBranch.editable).toBe(true);
    expect(compareBranch.leftContent).toBe('export const v = 1;\n');
    expect(compareBranch.rightContent).toBe('export const v = 99;\n');

    // Clean working tree then test cherry-pick, revert, createBranchAtCommit, and reset
    await fs.writeFile(path.join(dir, 'index.ts'), 'export const v = 2;\n', 'utf8');
    await cherryPickCommit(dir, cExtra);
    expect(await fs.readFile(path.join(dir, 'extra.ts'), 'utf8')).toBe('export const extra = true;\n');

    const pickedHash = String((await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout).trim();
    await revertCommit(dir, pickedHash);
    await expect(fs.stat(path.join(dir, 'extra.ts'))).rejects.toThrow();

    await createBranchAtCommit(dir, 'release/v1', c1);
    const branchName = String(
      (await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir })).stdout,
    ).trim();
    expect(branchName).toBe('release/v1');

    await resetToCommit(dir, c2, 'hard');
    expect(await fs.readFile(path.join(dir, 'index.ts'), 'utf8')).toBe('export const v = 2;\n');

    // Invalid hash rejected
    await expect(getCommitDetail(dir, '--bad-flag')).rejects.toThrow();
  });
});
