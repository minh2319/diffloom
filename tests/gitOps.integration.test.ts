import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getRepoStatus, loadFileDiff } from '../src/extension/git/gitStatus';
import { listBranches, pullRemote, pushRemote } from '../src/extension/git/gitBranch';
import {
  addToGitignore,
  commit,
  commitAndPush,
  createBranch,
  discardFile,
  discardFiles,
  fetchRemote,
  getLastCommitMessage,
  getRecentCommitMessages,
  stageFiles,
  stageHunk,
  switchBranch,
  unstageFiles,
  unstageHunk,
  writeWorkingFile,
} from '../src/extension/git/gitOps';

describe('gitOps integration', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-ops-'));
    execFileSync('git', ['init'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: dir });
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('stages and unstages on unborn HEAD, commits, amends, and reads last commit message', async () => {
    const file = 'bài viết/hello world.txt';
    await fs.mkdir(path.join(dir, 'bài viết'), { recursive: true });
    await fs.writeFile(path.join(dir, file), 'v1\n');

    await stageFiles(dir, [file]);
    expect((await getRepoStatus(dir)).files[0].stageState).toBe('staged');

    await unstageFiles(dir, [file]);
    expect((await getRepoStatus(dir)).files[0].stageState).toBe('untracked');

    await stageFiles(dir, [file]);
    const c1 = await commit(dir, 'feat: initial commit', false);
    expect(c1.hash).toMatch(/^[0-9a-f]{7,40}$/);
    expect(await getLastCommitMessage(dir)).toBe('feat: initial commit');

    await fs.writeFile(path.join(dir, file), 'v2\n');
    await stageFiles(dir, [file]);
    await commit(dir, 'feat: amended commit', true);
    expect(await getLastCommitMessage(dir)).toBe('feat: amended commit');
  });

  it('discards tracked and untracked changes, preserves CRLF on write, and blocks path traversal', async () => {
    await fs.writeFile(path.join(dir, 'a.txt'), 'line1\r\nline2\r\n');
    await stageFiles(dir, ['a.txt']);
    await commit(dir, 'init', false);

    await writeWorkingFile(dir, 'a.txt', 'line1\nchanged\n', '\r\n');
    const raw = await fs.readFile(path.join(dir, 'a.txt'), 'utf8');
    expect(raw).toBe('line1\r\nchanged\r\n');

    await discardFile(dir, 'a.txt', false);
    expect(await fs.readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('line1\r\nline2\r\n');

    await fs.writeFile(path.join(dir, 'temp.txt'), 'junk');
    await discardFile(dir, 'temp.txt', true);
    await expect(fs.stat(path.join(dir, 'temp.txt'))).rejects.toThrow();

    await expect(writeWorkingFile(dir, '../escape.txt', 'x', '\n')).rejects.toMatchObject({ code: 'PATH_TRAVERSAL' });
  });

  it('reverts staged-modified, staged-deleted, and staged-added files cleanly against HEAD', async () => {
    await fs.writeFile(path.join(dir, 'keep.txt'), 'original\n');
    await fs.writeFile(path.join(dir, 'del.txt'), 'to-restore\n');
    await stageFiles(dir, ['keep.txt', 'del.txt']);
    await commit(dir, 'base', false);

    // Staged modification (M .)
    await fs.writeFile(path.join(dir, 'keep.txt'), 'staged-edit\n');
    await stageFiles(dir, ['keep.txt']);
    await discardFile(dir, 'keep.txt', false);
    expect(await fs.readFile(path.join(dir, 'keep.txt'), 'utf8')).toBe('original\n');
    expect((await getRepoStatus(dir)).files).toEqual([]);

    // Staged deletion (D .)
    execFileSync('git', ['rm', 'del.txt'], { cwd: dir });
    await discardFile(dir, 'del.txt', false);
    expect(await fs.readFile(path.join(dir, 'del.txt'), 'utf8')).toBe('to-restore\n');
    expect((await getRepoStatus(dir)).files).toEqual([]);

    // Staged addition (A .) — file not in HEAD
    await fs.writeFile(path.join(dir, 'brand-new.txt'), 'hello\n');
    await stageFiles(dir, ['brand-new.txt']);
    await discardFile(dir, 'brand-new.txt', false);
    await expect(fs.stat(path.join(dir, 'brand-new.txt'))).rejects.toThrow();
    expect((await getRepoStatus(dir)).files).toEqual([]);
  });

  it('unstages AM (staged then modified) files on unborn HEAD and rejects "." or dangling outside symlinks', async () => {
    await fs.writeFile(path.join(dir, 'am.txt'), 'v1\n');
    await stageFiles(dir, ['am.txt']);
    await fs.writeFile(path.join(dir, 'am.txt'), 'v2\n');
    await unstageFiles(dir, ['am.txt']);
    expect((await getRepoStatus(dir)).files[0].stageState).toBe('untracked');

    await expect(writeWorkingFile(dir, '.', 'x', '\n')).rejects.toMatchObject({ code: 'PATH_TRAVERSAL' });

    const outsideTarget = path.join(os.tmpdir(), `diffloom-outside-${Date.now()}.txt`);
    await fs.symlink(outsideTarget, path.join(dir, 'dangling-link.txt'));
    await expect(writeWorkingFile(dir, 'dangling-link.txt', 'pwn', '\n')).rejects.toMatchObject({
      code: 'PATH_TRAVERSAL',
    });
  });

  it('stages and unstages individual hunks in a multi-hunk file (including spaces/UTF-8 path)', async () => {
    const rel = 'bài viết/multi hunk.ts';
    await fs.mkdir(path.join(dir, 'bài viết'), { recursive: true });
    await fs.writeFile(
      path.join(dir, rel),
      ['1', '2', '3', '4', '5', '6', '7', '8'].join('\n') + '\n',
    );
    await stageFiles(dir, [rel]);
    await commit(dir, 'base multi', false);

    await fs.writeFile(
      path.join(dir, rel),
      ['1', 'TWO', '3', '4', '5', '6', 'SEVEN', '8'].join('\n') + '\n',
    );

    expect((await getRepoStatus(dir)).files[0].stageState).toBe('unstaged');

    // Stage hunk 0 only → status becomes partial, hunk 0 staged, hunk 1 unstaged
    await stageHunk(dir, rel, 0, 'none');
    expect((await getRepoStatus(dir)).files[0].stageState).toBe('partial');
    let diff = await loadFileDiff(dir, rel, { whitespaceMode: 'none' });
    expect(diff.hunks.map((h) => h.stageState)).toEqual(['staged', 'unstaged']);

    // Stage hunk 1 → status becomes staged, both staged
    await stageHunk(dir, rel, 1, 'none');
    expect((await getRepoStatus(dir)).files[0].stageState).toBe('staged');
    diff = await loadFileDiff(dir, rel, { whitespaceMode: 'none' });
    expect(diff.hunks.map((h) => h.stageState)).toEqual(['staged', 'staged']);

    // Unstage hunk 0 → status becomes partial, hunk 0 unstaged, hunk 1 staged
    await unstageHunk(dir, rel, 0, 'none');
    expect((await getRepoStatus(dir)).files[0].stageState).toBe('partial');
    diff = await loadFileDiff(dir, rel, { whitespaceMode: 'none' });
    expect(diff.hunks.map((h) => h.stageState)).toEqual(['unstaged', 'staged']);

    // Unstage hunk 1 → back to unstaged
    await unstageHunk(dir, rel, 1, 'none');
    expect((await getRepoStatus(dir)).files[0].stageState).toBe('unstaged');
  });

  it('lists, creates, switches branches and performs fetch, pull, push, and commitAndPush against bare remote', async () => {
    const bareDir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-bare-'));
    try {
      execFileSync('git', ['init', '--bare'], { cwd: bareDir });
      await fs.writeFile(path.join(dir, 'init.txt'), 'hello\n');
      await stageFiles(dir, ['init.txt']);
      await commit(dir, 'root', false);
      execFileSync('git', ['remote', 'add', 'origin', bareDir], { cwd: dir });
      await pushRemote(dir);

      await createBranch(dir, 'feat/demo', true);
      let branches = await listBranches(dir);
      expect(branches.find((b) => b.current)?.name).toBe('feat/demo');
      expect(branches.some((b) => !b.remote && !b.current)).toBe(true);

      await fs.writeFile(path.join(dir, 'feat.txt'), 'feature work\n');
      await stageFiles(dir, ['feat.txt']);
      const res = await commitAndPush(dir, 'feat: pushed via diffloom', false);
      expect(res.hash).toMatch(/^[0-9a-f]{7,40}$/);

      // Switch back to initial branch and verify fetch + pull work
      const mainBranch = branches.find((b) => !b.remote && !b.current)!.name;
      await switchBranch(dir, mainBranch);
      expect((await listBranches(dir)).find((b) => b.current)?.name).toBe(mainBranch);

      await fetchRemote(dir);
      await pullRemote(dir);
    } finally {
      await fs.rm(bareDir, { recursive: true, force: true });
    }
  });

  it('stages hunk on comma filenames, handles stageHunk on deleted files, and returns deduplicated recent commit messages', async () => {
    expect(await getRecentCommitMessages(dir)).toEqual([]);

    const commaFile = 'src/a,b.ts';
    await fs.mkdir(path.join(dir, 'src'), { recursive: true });
    await fs.writeFile(path.join(dir, commaFile), '1\n2\n3\n4\n5\n');
    await fs.writeFile(path.join(dir, 'gone.txt'), 'bye\n');
    await stageFiles(dir, [commaFile, 'gone.txt']);
    await commit(dir, 'feat: first', false);
    await commit(dir, 'feat: first', true); // test dedupe after another commit

    await fs.writeFile(path.join(dir, commaFile), '1\nTWO\n3\n4\nFIVE\n');
    await stageHunk(dir, commaFile, 0, 'none');
    expect((await getRepoStatus(dir)).files.find((f) => f.path === commaFile)?.stageState).toBe(
      'partial',
    );
    await stageFiles(dir, [commaFile]);
    await commit(dir, 'feat: second', false);

    await fs.unlink(path.join(dir, 'gone.txt'));
    await stageHunk(dir, 'gone.txt', 0, 'none');
    const goneEntry = (await getRepoStatus(dir)).files.find((f) => f.path === 'gone.txt');
    expect(goneEntry?.displayStatus).toBe('deleted');
    expect(goneEntry?.stageState).toBe('staged');

    await unstageHunk(dir, 'gone.txt', 0, 'none');
    expect((await getRepoStatus(dir)).files.find((f) => f.path === 'gone.txt')?.stageState).toBe(
      'unstaged',
    );

    await stageFiles(dir, ['gone.txt']);
    await commit(dir, 'feat: first', false);
    expect(await getRecentCommitMessages(dir, 10)).toEqual(['feat: first', 'feat: second']);
  });

  it('batch-discards tracked, untracked, and renamed files via discardFiles and manages .gitignore safely', async () => {
    await fs.writeFile(path.join(dir, 'orig.txt'), 'original body\n', 'utf8');
    await fs.writeFile(path.join(dir, 'mod.txt'), 'v1\n', 'utf8');
    await stageFiles(dir, ['orig.txt', 'mod.txt']);
    await commit(dir, 'chore: seed files', false);

    // Modify mod.txt, rename orig.txt -> moved.txt, and create an untracked file temp.log
    await fs.writeFile(path.join(dir, 'mod.txt'), 'v2\n', 'utf8');
    await execFileSync('git', ['mv', 'orig.txt', 'moved.txt'], { cwd: dir });
    await fs.writeFile(path.join(dir, 'temp.log'), 'untracked log\n', 'utf8');
    await fs.mkdir(path.join(dir, 'logs'), { recursive: true });
    await fs.writeFile(path.join(dir, 'logs', 'app.log'), 'nested log\n', 'utf8');

    await discardFiles(dir, [
      { path: 'mod.txt', isUntracked: false },
      { path: 'moved.txt', isUntracked: false, origPath: 'orig.txt' },
      { path: 'temp.log', isUntracked: true },
    ]);

    expect(await fs.readFile(path.join(dir, 'mod.txt'), 'utf8')).toBe('v1\n');
    expect(await fs.readFile(path.join(dir, 'orig.txt'), 'utf8')).toBe('original body\n');
    await expect(fs.stat(path.join(dir, 'moved.txt'))).rejects.toThrow();
    await expect(fs.stat(path.join(dir, 'temp.log'))).rejects.toThrow();

    // Add folder pattern to .gitignore twice (no duplicate) and reject traversal
    const first = await addToGitignore(dir, 'logs/');
    expect(first).toEqual({ added: true, pattern: 'logs/' });
    const dup = await addToGitignore(dir, './logs/');
    expect(dup).toEqual({ added: false, pattern: 'logs/' });
    expect(await fs.readFile(path.join(dir, '.gitignore'), 'utf8')).toBe('logs/\n');
    await expect(addToGitignore(dir, '../escape')).rejects.toThrow();

    const afterIgnore = await getRepoStatus(dir);
    expect(afterIgnore.files.map((f) => f.path)).toEqual(['.gitignore']);
  });
});
