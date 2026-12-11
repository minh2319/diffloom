import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CommitFileChange, DiffDocument, GitLogPage, SnapshotEntry } from '../src/shared/protocol';
import { TestRepo } from './helpers/testRepo';

describe('undo and recovery', () => {
  let repo: TestRepo;
  const undo = (id: string, paths?: string[]) => repo.call({ type: 'restoreSnapshot', id, paths });
  const list = () => repo.call<SnapshotEntry[]>({ type: 'listSnapshots' });

  beforeEach(async () => {
    repo = await TestRepo.create();
    await repo.write('a.txt', '1\n');
    await repo.write('b.txt', '1\n');
    repo.commitAll('base');
  });
  afterEach(() => TestRepo.cleanup());

  it('undoes a file revert, including what was staged', async () => {
    await repo.write('a.txt', 'staged\n');
    repo.git('add', 'a.txt');
    await repo.write('a.txt', 'working\n');
    const id = await repo.snapshotIdOf({ type: 'discardFile', path: 'a.txt', isUntracked: false });
    expect(await repo.read('a.txt')).toBe('1\n');

    await undo(id);
    expect(await repo.read('a.txt')).toBe('working\n');
    expect(repo.git('show', ':a.txt')).toBe('staged\n');
  });

  it('undoing a file revert leaves later edits in other files alone', async () => {
    await repo.write('a.txt', 'mine\n');
    const id = await repo.snapshotIdOf({ type: 'discardFile', path: 'a.txt', isUntracked: false });
    await repo.write('b.txt', 'edited later\n');
    await undo(id);
    expect(await repo.read('a.txt')).toBe('mine\n');
    expect(await repo.read('b.txt')).toBe('edited later\n');
  });

  it('brings back deleted untracked files, executables, symlinks and odd names', async () => {
    // Windows has no tabs in file names, and no executable bit
    const isWindows = process.platform === 'win32';
    const odd = isWindows ? 'thư mục/[x] a b.txt' : 'thư mục/[x] a\tb.txt';
    repo.git('config', 'core.symlinks', 'true'); // Off by default in Git for Windows
    await repo.write(odd, 'odd\n');
    await repo.write('run.sh', 'echo\n');
    await fs.chmod(path.join(repo.dir, 'run.sh'), 0o755);
    await fs.symlink('a.txt', path.join(repo.dir, 'link'));
    await repo.write('bin.dat', Buffer.from([0, 255, 13, 10, 1]));
    const items = [odd, 'run.sh', 'link', 'bin.dat'].map((p) => ({ path: p, isUntracked: true }));
    const id = await repo.snapshotIdOf({ type: 'discardFiles', items });
    expect(repo.status()).toBe('');

    await undo(id);
    expect(await repo.read(odd)).toBe('odd\n');
    if (!isWindows) {
      expect((await fs.stat(path.join(repo.dir, 'run.sh'))).mode & 0o111).not.toBe(0);
    }
    expect(await fs.readlink(path.join(repo.dir, 'link'))).toBe('a.txt');
    expect(await fs.readFile(path.join(repo.dir, 'bin.dat'))).toEqual(Buffer.from([0, 255, 13, 10, 1]));
    expect(repo.git('diff', '--cached', '--name-only')).toBe('');
  });

  it('undoes the revert of a renamed file', async () => {
    repo.git('mv', 'a.txt', 'renamed.txt');
    const id = await repo.snapshotIdOf({
      type: 'discardFile',
      path: 'renamed.txt',
      origPath: 'a.txt',
      isUntracked: false,
    });
    expect(repo.status()).toBe('');
    await undo(id);
    expect(repo.status()).toBe('R  a.txt -> renamed.txt\n');
  });

  it('undoes a hard reset: commit, staged, unstaged and untracked files', async () => {
    await repo.write('a.txt', '2\n');
    const tip = repo.commitAll('second');
    await repo.write('a.txt', 'staged\n');
    repo.git('add', 'a.txt');
    await repo.write('b.txt', 'unstaged\n');
    await repo.write('new.txt', 'untracked\n');
    const before = repo.status();

    const id = await repo.snapshotIdOf({
      type: 'resetToCommit',
      hash: repo.head('HEAD~1'),
      mode: 'hard',
    });
    expect(await repo.read('a.txt')).toBe('1\n');

    await undo(id);
    expect(repo.head()).toBe(tip);
    expect(repo.git('symbolic-ref', 'HEAD').trim()).toBe('refs/heads/main');
    expect(repo.status()).toBe(before);
    expect(await repo.read('a.txt')).toBe('staged\n');
    expect(await repo.read('b.txt')).toBe('unstaged\n');
    expect(await repo.read('new.txt')).toBe('untracked\n');
  });

  it('undoes a commit and an amend, keeping the changes staged', async () => {
    const base = repo.head();
    await repo.write('a.txt', '2\n');
    repo.git('add', 'a.txt');
    await repo.write('b.txt', 'not staged\n');
    const commitId = await repo.snapshotIdOf({ type: 'commit', message: 'oops', amend: false });
    expect(repo.subjects()).toEqual(['oops', 'base']);
    const amendId = await repo.snapshotIdOf({ type: 'commit', message: 'amended', amend: true });
    expect(repo.subjects()).toEqual(['amended', 'base']);

    await undo(amendId);
    expect(repo.subjects()).toEqual(['oops', 'base']);
    await undo(commitId);
    expect(repo.head()).toBe(base);
    expect(repo.status()).toBe('M  a.txt\n M b.txt\n');
  });

  it('undoes an interactive rebase that dropped a commit', async () => {
    const base = repo.head();
    await repo.write('keep.txt', 'k');
    repo.commitAll('keep');
    await repo.write('lost.txt', 'l');
    const tip = repo.commitAll('lost');
    const plan = await repo.call<Array<Record<string, unknown>>>({
      type: 'getRebasePlan',
      ontoHash: base,
    });
    plan[1].action = 'drop';
    const id = await repo.snapshotIdOf({
      type: 'runInteractiveRebase',
      ontoHash: base,
      items: plan as never,
    });
    expect(await repo.exists('lost.txt')).toBe(false);
    await undo(id);
    expect(repo.head()).toBe(tip);
    expect(await repo.read('lost.txt')).toBe('l');
    expect(repo.status()).toBe('');
  });

  it('brings back a dropped stash and a deleted branch', async () => {
    await repo.write('a.txt', 'stashed\n');
    repo.git('stash', 'push', '-m', 'my work');
    const stashId = await repo.snapshotIdOf({ type: 'dropStash', stashRef: 'stash@{0}' });
    expect(repo.git('stash', 'list')).toBe('');
    await undo(stashId);
    expect(repo.git('stash', 'list')).toContain('my work');

    repo.git('branch', 'topic');
    const tip = repo.head();
    const branchId = await repo.snapshotIdOf({ type: 'deleteBranch', name: 'topic', force: false });
    expect(repo.git('branch', '--list', 'topic')).toBe('');
    await undo(branchId);
    expect(repo.head('topic')).toBe(tip);
  });

  it('can undo the undo', async () => {
    await repo.write('a.txt', 'one\n');
    const id = await repo.snapshotIdOf({ type: 'discardFile', path: 'a.txt', isUntracked: false });
    await repo.write('a.txt', 'two\n');
    const undoId = await repo.snapshotIdOf({ type: 'restoreSnapshot', id });
    expect(await repo.read('a.txt')).toBe('one\n');
    await undo(undoId);
    expect(await repo.read('a.txt')).toBe('two\n');
  });

  it('lists snapshots and restores a single file from one', async () => {
    await repo.write('a.txt', 'A\n');
    await repo.write('b.txt', 'B\n');
    await repo.write('gone.txt', 'G\n');
    const id = await repo.snapshotIdOf({ type: 'resetToCommit', hash: repo.head(), mode: 'hard' });
    await fs.rm(path.join(repo.dir, 'gone.txt'));
    await repo.write('later.txt', 'L\n');

    const [entry] = await list();
    expect(entry).toMatchObject({ id, label: 'Reset (hard)', branch: 'main', canRestoreAll: true });
    const files = await repo.call<CommitFileChange[]>({ type: 'getSnapshotFiles', id });
    expect(files.map((f) => `${f.status} ${f.path}`).sort()).toEqual([
      'added later.txt',
      'deleted gone.txt',
      'modified a.txt',
      'modified b.txt',
    ]);
    const doc = await repo.call<DiffDocument>({
      type: 'loadSnapshotFileDiff',
      id,
      path: 'a.txt',
      whitespaceMode: 'none',
    });
    expect(doc).toMatchObject({ leftContent: 'A\n', rightContent: '1\n', editable: false });

    await undo(id, ['a.txt', 'gone.txt']);
    expect(await repo.read('a.txt')).toBe('A\n');
    expect(await repo.read('gone.txt')).toBe('G\n');
    expect(await repo.read('b.txt')).toBe('1\n');
    expect(await repo.read('later.txt')).toBe('L\n');
  });

  it('keeps a half-resolved merge recoverable after aborting it', async () => {
    repo.git('checkout', '-qb', 'other');
    await repo.write('a.txt', 'theirs\n');
    repo.commitAll('theirs');
    repo.git('checkout', '-q', 'main');
    await repo.write('a.txt', 'ours\n');
    repo.commitAll('ours');
    expect(await repo.call({ type: 'mergeBranch', branch: 'other' })).toMatchObject({
      status: 'conflict',
    });
    await repo.write('a.txt', 'hand merged\n');
    await repo.call({ type: 'abortGitOperation' });
    expect(await repo.read('a.txt')).toBe('ours\n');

    const entry = (await list())[0];
    expect(entry.canRestoreAll).toBe(false);
    await undo(entry.id, ['a.txt']);
    expect(await repo.read('a.txt')).toBe('hand merged\n');
  });

  it('refuses a full restore while a merge is running and changes nothing', async () => {
    await repo.write('a.txt', 'x\n');
    const id = await repo.snapshotIdOf({ type: 'commit', message: 'nothing staged', amend: true });
    repo.git('checkout', '-qb', 'other');
    await repo.write('b.txt', 'theirs\n');
    repo.git('commit', '-qam', 'theirs');
    repo.git('checkout', '-q', 'main');
    await repo.write('b.txt', 'ours\n');
    repo.git('commit', '-qam', 'ours');
    await repo.call({ type: 'mergeBranch', branch: 'other' });
    const before = [repo.head(), repo.status()];
    await expect(undo(id)).rejects.toMatchObject({ code: 'OPERATION_IN_PROGRESS' });
    expect([repo.head(), repo.status()]).toEqual(before);
  });

  it('never shows up in the index, the log, the branches or the stash list', async () => {
    await repo.write('a.txt', '2\n');
    await repo.write('untracked.txt', 'u\n');
    const before = repo.status();
    await repo.call({ type: 'createSnapshot', label: 'Manual' });
    expect(repo.status()).toBe(before);
    const log = await repo.call<GitLogPage>({ type: 'getGitLog', query: {} });
    expect(log.commits.map((c) => c.subject)).toEqual(['base']);
    expect(repo.git('branch', '-a')).toBe('* main\n');
    expect(repo.git('stash', 'list')).toBe('');
  });

  it('leaves no snapshot behind when the action changed nothing', async () => {
    const res = await repo.send({ type: 'commit', message: 'empty', amend: false });
    expect(res.ok).toBe(false);
    expect(await list()).toEqual([]);
  });

  it('works before the first commit', async () => {
    const fresh = await TestRepo.create();
    await fresh.write('n.txt', 'n\n');
    const id = await fresh.snapshotIdOf({ type: 'discardFile', path: 'n.txt', isUntracked: true });
    await fresh.call({ type: 'restoreSnapshot', id });
    expect(await fresh.read('n.txt')).toBe('n\n');
  });

  it('keeps ignored files untouched by a full restore', async () => {
    await repo.write('.gitignore', 'ignored/\n');
    repo.commitAll('ignore');
    await repo.write('ignored/cache', 'cache\n');
    await repo.write('a.txt', 'x\n');
    const id = await repo.snapshotIdOf({ type: 'resetToCommit', hash: repo.head(), mode: 'hard' });
    await undo(id);
    expect(await repo.read('ignored/cache')).toBe('cache\n');
    expect(await repo.read('a.txt')).toBe('x\n');
  });

  it('gives back a half-edited conflict after accepting one side', async () => {
    repo.git('checkout', '-qb', 'other');
    await repo.write('a.txt', 'theirs\n');
    repo.commitAll('theirs');
    repo.git('checkout', '-q', 'main');
    await repo.write('a.txt', 'ours\n');
    repo.commitAll('ours');
    await repo.call({ type: 'mergeBranch', branch: 'other' });
    await repo.write('a.txt', 'careful hand merge\n');
    const id = await repo.snapshotIdOf({
      type: 'resolveConflictUsingSide',
      path: 'a.txt',
      side: 'theirs',
    });
    expect(await repo.read('a.txt')).toBe('theirs\n');
    await undo(id);
    expect(await repo.read('a.txt')).toBe('careful hand merge\n');
    expect(repo.status()).toBe('UU a.txt\n');
  });

  it('does not offer to undo a merge commit into the middle of the merge', async () => {
    repo.git('checkout', '-qb', 'other');
    await repo.write('a.txt', 'theirs\n');
    repo.commitAll('theirs');
    repo.git('checkout', '-q', 'main');
    await repo.write('b.txt', 'ours\n');
    repo.commitAll('ours');
    repo.git('merge', '--no-commit', '-q', 'other');
    const res = await repo.send({ type: 'commit', message: 'merged', amend: false });
    expect(res).toMatchObject({ ok: true });
    expect(res.ok && res.snapshotId).toBeFalsy();
    expect((await list())[0].canRestoreAll).toBe(false);
  });

  it('leaves a repository nested in an untracked folder alone', async () => {
    await repo.write('inner/file', 'inner\n');
    repo.git('-C', 'inner', 'init', '-q');
    const id = await repo.snapshotIdOf({ type: 'resetToCommit', hash: repo.head(), mode: 'hard' });
    await repo.write('inner/file', 'newer\n');
    await undo(id);
    expect(await repo.read('inner/file')).toBe('newer\n');
    expect(await repo.exists('inner/.git/HEAD')).toBe(true);
  });

  it('rejects ids that are not snapshots', async () => {
    await expect(undo('../../heads/main')).rejects.toMatchObject({ code: 'INVALID_SNAPSHOT' });
  });
});
