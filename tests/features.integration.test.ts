import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type {
  BranchListItem,
  CommitWarning,
  DiffDocument,
  GitLogPage,
  GitStashEntry,
  LineSelection,
  PushPlan,
  RebaseRunResult,
} from '../src/shared/protocol';
import { watchGitRepo } from '../src/extension/git/repoWatcher';
import { findNestedRepos } from '../src/extension/git/gitRunner';
import { waitFor } from './helpers/realStore';
import { TestRepo } from './helpers/testRepo';

describe('features', () => {
  let repo: TestRepo;

  beforeEach(async () => {
    repo = await TestRepo.create();
  });
  afterEach(() => TestRepo.cleanup());

  describe('line staging', () => {
    const load = () =>
      repo.call<DiffDocument>({ type: 'loadFileDiff', path: 'f', whitespaceMode: 'none' });
    const apply = async (action: 'stage' | 'unstage', selection: LineSelection) => {
      const doc = await load();
      await repo.call({
        type: 'applyLines',
        path: 'f',
        action,
        selection,
        whitespaceMode: 'none',
        expected: { head: doc.leftContent, index: doc.indexContent!, working: doc.rightContent },
      });
    };
    const index = () => repo.git('show', ':f');

    it('stages and unstages only the selected added lines', async () => {
      await repo.write('f', 'a\nz\n');
      repo.commitAll('base');
      await repo.write('f', 'a\n1\n2\n3\nz\n');
      await apply('stage', { side: 'right', start: 2, end: 3 });
      expect(index()).toBe('a\n2\nz\n');
      await apply('stage', { side: 'right', start: 1, end: 4 });
      expect(index()).toBe('a\n1\n2\n3\nz\n');
      await apply('unstage', { side: 'right', start: 1, end: 2 });
      expect(index()).toBe('a\n2\n3\nz\n');
      expect(await repo.read('f')).toBe('a\n1\n2\n3\nz\n');
    });

    it('stages one line out of a modified block, from either side', async () => {
      await repo.write('f', 'a\nb\nc\n');
      repo.commitAll('base');
      await repo.write('f', 'A\nB\nC\n');
      await apply('stage', { side: 'right', start: 1, end: 2 });
      expect(index()).toBe('a\nB\nc\n');
      await apply('stage', { side: 'left', start: 2, end: 3 });
      expect(index()).toBe('a\nB\nC\n');
      await apply('unstage', { side: 'left', start: 1, end: 2 });
      expect(index()).toBe('a\nb\nC\n');
    });

    it('stages selected deletions', async () => {
      await repo.write('f', '1\n2\n3\n4\n5\n');
      repo.commitAll('base');
      await repo.write('f', '1\n5\n');
      await apply('stage', { side: 'left', start: 2, end: 3 });
      expect(index()).toBe('1\n2\n4\n5\n');
      await apply('unstage', { side: 'left', start: 0, end: 5 });
      expect(index()).toBe('1\n2\n3\n4\n5\n');
    });

    it('keeps CRLF and the missing final newline', async () => {
      await repo.write('f', 'a\r\nb\r\nc');
      repo.commitAll('base');
      await repo.write('f', 'a\r\nX\r\nb\r\nY\r\nc');
      await apply('stage', { side: 'right', start: 3, end: 4 });
      expect(index()).toBe('a\r\nb\r\nY\r\nc');
    });

    it('refuses when nothing changed in the selection or the file is stale', async () => {
      await repo.write('f', 'a\nb\n');
      repo.commitAll('base');
      await repo.write('f', 'a\nB\n');
      await expect(apply('stage', { side: 'right', start: 0, end: 1 })).rejects.toMatchObject({
        code: 'NO_CHANGED_LINES',
      });
      const res = await repo.send({
        type: 'applyLines',
        path: 'f',
        action: 'stage',
        selection: { side: 'right', start: 1, end: 2 },
        whitespaceMode: 'none',
        expected: { head: 'a\nb\n', index: 'a\nb\n', working: 'old\n' },
      });
      expect(res).toMatchObject({ ok: false, error: { code: 'FILE_CHANGED' } });
      expect(repo.git('diff', '--cached')).toBe('');
    });
  });

  describe('branches', () => {
    beforeEach(async () => {
      await repo.write('f', 'base\n');
      repo.commitAll('base');
    });

    it('merges, rebases, renames and deletes branches', async () => {
      repo.git('checkout', '-qb', 'topic');
      await repo.write('t', 't');
      repo.commitAll('topic work');
      repo.git('checkout', '-q', 'main');
      await repo.write('m', 'm');
      repo.commitAll('main work');

      repo.git('checkout', '-q', 'topic');
      expect(await repo.call({ type: 'rebaseBranch', onto: 'main' })).toMatchObject({
        status: 'completed',
      });
      expect(repo.subjects()).toEqual(['topic work', 'main work', 'base']);

      repo.git('checkout', '-q', 'main');
      expect(await repo.call({ type: 'mergeBranch', branch: 'topic' })).toMatchObject({
        status: 'completed',
      });
      expect(repo.subjects()[0]).toBe('topic work');

      await repo.call({ type: 'renameBranch', name: 'topic', newName: 'feature/topic' });
      await repo.call({ type: 'deleteBranch', name: 'feature/topic', force: false });
      expect(repo.git('branch', '--format=%(refname:short)').trim()).toBe('main');
    });

    it('asks before deleting a branch with commits that exist nowhere else', async () => {
      repo.git('checkout', '-qb', 'topic');
      await repo.write('t', 't');
      repo.commitAll('only here');
      repo.git('checkout', '-q', 'main');
      await expect(
        repo.call({ type: 'deleteBranch', name: 'topic', force: false }),
      ).rejects.toMatchObject({ code: 'BRANCH_NOT_MERGED' });
      expect(repo.git('branch', '--list', 'topic')).not.toBe('');
      await repo.call({ type: 'deleteBranch', name: 'topic', force: true });
      expect(repo.git('branch', '--list', 'topic')).toBe('');
    });

    it('rejects option-like and invalid branch names', async () => {
      for (const name of ['--all', '-D', 'a..b', 'with space', '']) {
        await expect(repo.call({ type: 'mergeBranch', branch: name })).rejects.toThrow();
        await expect(repo.call({ type: 'deleteBranch', name, force: true })).rejects.toThrow();
        await expect(
          repo.call({ type: 'renameBranch', name: 'main', newName: name }),
        ).rejects.toThrow();
      }
      expect(repo.git('branch')).toBe('* main\n');
    });
  });

  describe('remotes', () => {
    let origin: TestRepo;
    let other: TestRepo;
    const plan = () => repo.call<PushPlan>({ type: 'getPushPlan' });
    const push = async (forceWithLease = false) => {
      const p = await plan();
      await repo.call({
        type: 'push',
        target: {
          remote: p.remote!,
          remoteBranch: p.remoteBranch,
          ...(forceWithLease ? { forceFrom: p.remoteHash ?? '' } : {}),
        },
      });
    };

    beforeEach(async () => {
      origin = await TestRepo.create('--bare');
      await repo.write('f', '1\n');
      repo.commitAll('one');
      repo.git('remote', 'add', 'origin', origin.dir);
      repo.git('push', '-qu', 'origin', 'main');
      other = await TestRepo.cloneOf(origin);
    });

    const diverge = async () => {
      await other.write('theirs', 't');
      other.commitAll('theirs');
      other.git('push', '-q');
      await repo.write('ours', 'o');
      repo.commitAll('ours');
    };

    it('shows exactly which commits a push would send', async () => {
      expect(await plan()).toMatchObject({ commits: [], behind: 0 });
      await repo.write('f', '2\n');
      repo.commitAll('two');
      await repo.write('f', '3\n');
      repo.commitAll('three');
      const p = await plan();
      expect(p).toMatchObject({ branch: 'main', remote: 'origin', remoteBranch: 'main', behind: 0 });
      expect(p.commits.map((c) => c.subject)).toEqual(['three', 'two']);
      await push();
      expect((await plan()).commits).toEqual([]);
      expect(origin.subjects('main')).toEqual(['three', 'two', 'one']);
    });

    it('publishes a new branch under its own name even when it tracks another branch', async () => {
      repo.git('checkout', '-q', '-b', 'topic', 'origin/main');
      await repo.write('t', 't');
      repo.commitAll('topic');
      const p = await plan();
      expect(p).toMatchObject({ remoteBranch: 'topic', remoteHash: null });
      expect(p.commits.map((c) => c.subject)).toEqual(['topic']);
      await push();
      expect(origin.subjects('main')).toEqual(['one']);
      expect(repo.git('rev-parse', '--abbrev-ref', '@{u}').trim()).toBe('origin/topic');
    });

    it('uses the only remote even when it is not called origin', async () => {
      repo.git('remote', 'rename', 'origin', 'company');
      repo.git('checkout', '-qb', 'topic');
      expect(await plan()).toMatchObject({ remote: 'company', remotes: ['company'] });
      await push();
      expect(origin.subjects('topic')).toEqual(['one']);
    });

    it('asks how to pull when both sides moved, then merges or rebases keeping local edits', async () => {
      await diverge();
      await repo.write('f', 'staged\n');
      repo.git('add', 'f');
      await repo.write('f', 'uncommitted\n');
      await expect(repo.call({ type: 'pull' })).rejects.toMatchObject({ code: 'PULL_DIVERGED' });
      expect(await repo.call({ type: 'pull', strategy: 'rebase' })).toMatchObject({
        status: 'completed',
      });
      expect(repo.subjects()).toEqual(['ours', 'theirs', 'one']);
      expect(await repo.read('f')).toBe('uncommitted\n');
      expect(repo.git('show', ':f')).toBe('staged\n');
      expect(repo.git('stash', 'list')).toBe('');
    });

    it('merges on pull without opening an editor', async () => {
      await diverge();
      repo.git('config', 'core.editor', 'false');
      expect(await repo.call({ type: 'pull', strategy: 'merge' })).toMatchObject({
        status: 'completed',
      });
      expect(repo.git('log', '-1', '--format=%P').trim().split(' ')).toHaveLength(2);
    });

    it('reports a pull conflict as a state to resolve, not as a failure', async () => {
      await other.write('f', 'theirs\n');
      other.commitAll('theirs');
      other.git('push', '-q');
      await repo.write('f', 'ours\n');
      repo.commitAll('ours');
      expect(await repo.call({ type: 'pull', strategy: 'merge' })).toMatchObject({
        status: 'conflict',
      });
    });

    it('explains a rejected push and force pushes only over what the user has seen', async () => {
      await diverge();
      await expect(push()).rejects.toMatchObject({ code: 'PUSH_REJECTED' });

      // The lease is taken from the last fetch, so unseen work on the remote is protected
      await expect(push(true)).rejects.toMatchObject({ code: 'PUSH_LEASE_STALE' });
      expect(origin.subjects('main')).toEqual(['theirs', 'one']);

      await repo.call({ type: 'fetch' });
      expect(await plan()).toMatchObject({ behind: 1 });
      await push(true);
      expect(origin.subjects('main')).toEqual(['ours', 'one']);
    });

    it('protects remote work even if a background fetch ran after the dialog opened', async () => {
      await diverge();
      const seen = await plan();
      repo.git('fetch', '-q');
      await expect(
        repo.call({
          type: 'push',
          target: { remote: 'origin', remoteBranch: 'main', forceFrom: seen.remoteHash! },
        }),
      ).rejects.toMatchObject({ code: 'PUSH_LEASE_STALE' });
    });

    it('lists how far each branch is from its upstream', async () => {
      await diverge();
      repo.git('fetch', '-q');
      const branches = await repo.call<BranchListItem[]>({ type: 'listBranches' });
      expect(branches.find((b) => b.name === 'main')).toMatchObject({ ahead: 1, behind: 1 });
    });
  });

  it('stashes only the selected files', async () => {
    await repo.write('a[1]', '1\n');
    await repo.write('b', '1\n');
    repo.commitAll('base');
    await repo.write('a[1]', '2\n');
    await repo.write('b', '2\n');
    await repo.write('new', 'n\n');
    await repo.call({
      type: 'createStash',
      message: 'part',
      includeUntracked: true,
      paths: ['a[1]', 'new'],
    });
    expect(repo.status()).toBe(' M b\n');
    repo.git('stash', 'pop', '-q');
    expect(await repo.read('a[1]')).toBe('2\n');
    expect(await repo.read('new')).toBe('n\n');
  });

  describe('stash safety', () => {
    beforeEach(async () => {
      await repo.write('f', 'base\n');
      await repo.write('g', 'base\n');
      repo.commitAll('base');
    });

    it('never drops a different stash when the list moved in the meantime', async () => {
      await repo.write('f', 'first\n');
      repo.git('stash', 'push', '-qm', 'first');
      const [seen] = await repo.call<GitStashEntry[]>({ type: 'listStashes' });
      await repo.write('f', 'second\n');
      repo.git('stash', 'push', '-qm', 'second');
      for (const type of ['dropStash', 'popStash', 'applyStash'] as const) {
        await expect(
          repo.call({ type, stashRef: seen.ref, expectedHash: seen.hash }),
        ).rejects.toMatchObject({ code: 'STASH_MOVED' });
      }
      expect(repo.git('stash', 'list').trim().split('\n')).toHaveLength(2);
      expect(repo.status()).toBe('');
    });

    it('puts staged changes back as staged', async () => {
      await repo.write('f', 'staged\n');
      repo.git('add', 'f');
      await repo.write('g', 'unstaged\n');
      repo.git('stash', 'push', '-q');
      await repo.call({ type: 'popStash', stashRef: 'stash@{0}' });
      expect(repo.status()).toBe('M  f\n M g\n');
    });

    it('reports conflicts and keeps the stash, and undoing a pop gives the stash back', async () => {
      await repo.write('f', 'stashed\n');
      repo.git('stash', 'push', '-qm', 'work');
      const id = await repo.snapshotIdOf({ type: 'popStash', stashRef: 'stash@{0}' });
      expect(repo.git('stash', 'list')).toBe('');
      await repo.call({ type: 'restoreSnapshot', id });
      expect(repo.git('stash', 'list')).toContain('work');
      expect(repo.status()).toBe('');

      await repo.write('f', 'committed\n');
      repo.commitAll('other');
      expect(await repo.call({ type: 'popStash', stashRef: 'stash@{0}' })).toMatchObject({
        status: 'conflict',
      });
      expect(repo.git('stash', 'list')).toContain('work');
      expect(repo.status()).toBe('UU f\n');
    });
  });

  it('switches branch carrying uncommitted work that git alone would refuse', async () => {
    await repo.write('f', '1\n2\n3\n4\n5\n6\n7\n');
    repo.commitAll('base');
    repo.git('checkout', '-qb', 'topic');
    await repo.write('f', 'ONE\n2\n3\n4\n5\n6\n7\n');
    repo.commitAll('topic');
    repo.git('checkout', '-q', 'main');
    await repo.write('f', '1\n2\n3\n4\n5\n6\nSEVEN\n');
    await repo.write('new', 'n\n');
    await expect(repo.call({ type: 'switchBranch', branch: 'topic' })).rejects.toMatchObject({
      code: 'LOCAL_CHANGES',
    });
    expect(
      await repo.call({ type: 'switchBranch', branch: 'topic', carryChanges: true }),
    ).toMatchObject({ status: 'completed' });
    expect(repo.git('symbolic-ref', '--short', 'HEAD').trim()).toBe('topic');
    expect(await repo.read('f')).toBe('ONE\n2\n3\n4\n5\n6\nSEVEN\n');
    expect(await repo.read('new')).toBe('n\n');
    expect(repo.git('stash', 'list')).toBe('');
  });

  it('switches to a branch that shares its name with a file', async () => {
    await repo.write('docs', 'x\n');
    repo.commitAll('base');
    repo.git('branch', 'docs');
    await repo.write('docs', 'edited\n');
    await repo.call({ type: 'switchBranch', branch: 'docs' });
    expect(repo.git('symbolic-ref', '--short', 'HEAD').trim()).toBe('docs');
    expect(await repo.read('docs')).toBe('edited\n');
  });

  // Windows does not allow * in file names
  it.skipIf(process.platform === 'win32')('ignores exactly the chosen file when its name looks like a pattern', async () => {
    for (const name of ['[id].ts', 'i.ts', '#notes', '!important', 'a*b', 'aXb']) {
      await repo.write(name, 'x');
    }
    for (const name of ['[id].ts', '#notes', '!important', 'a*b']) {
      await repo.call({ type: 'addToGitignore', pattern: name });
    }
    expect(repo.status()).toBe('?? .gitignore\n?? aXb\n?? i.ts\n');
  });

  it('opens files whose name starts with two dots', async () => {
    await repo.write('..config', 'x\n');
    const doc = await repo.call<DiffDocument>({
      type: 'loadFileDiff',
      path: '..config',
      isUntracked: true,
      whitespaceMode: 'none',
    });
    expect(doc.rightContent).toBe('x\n');
    await expect(
      repo.call({ type: 'loadFileDiff', path: '../x', whitespaceMode: 'none' }),
    ).rejects.toMatchObject({ code: 'PATH_TRAVERSAL' });
  });

  it('says that the commit worked when only the push failed', async () => {
    await repo.write('f', '1');
    repo.git('add', '-A');
    const res = await repo.call({ type: 'commitAndPush', message: 'kept', amend: false });
    expect(res).toMatchObject({ pushError: { code: 'NO_REMOTE' } });
    expect(repo.subjects()).toEqual(['kept']);
  });

  it('reports cherry-pick and revert conflicts as a state to resolve', async () => {
    await repo.write('f', '1\n');
    repo.commitAll('base');
    repo.git('checkout', '-qb', 'topic');
    await repo.write('f', '2\n');
    const pick = repo.commitAll('topic');
    repo.git('checkout', '-q', 'main');
    await repo.write('f', '3\n');
    const three = repo.commitAll('three');
    await repo.write('f', '4\n');
    repo.commitAll('four');
    for (const request of [
      { type: 'cherryPickCommit', hash: pick } as const,
      { type: 'revertCommit', hash: three } as const,
    ]) {
      expect(await repo.call(request)).toMatchObject({ status: 'conflict' });
      await repo.call({ type: 'abortGitOperation' });
      expect(repo.status()).toBe('');
    }
  });

  it.each(['rebaseBranch', 'mergeBranch'] as const)(
    'keeps partly staged files, new files and deletions staged through %s',
    async (type) => {
      const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
      const text = (changes: Record<number, string>) =>
        lines.map((l, i) => changes[i] ?? l).join('\n') + '\n';
      await repo.write('f', text({}));
      await repo.write('gone', 'x\n');
      repo.commitAll('base');
      repo.git('checkout', '-qb', 'topic');
      await repo.write('mine', '1\n');
      repo.commitAll('mine');
      repo.git('checkout', '-q', 'main');
      await repo.write('f', text({ 10: 'theirs' }));
      repo.commitAll('theirs');
      repo.git('checkout', '-q', 'topic');
      await repo.write('f', text({ 0: 'staged' }));
      await repo.write('new', 'staged\n');
      repo.git('rm', '-q', 'gone');
      repo.git('add', '-A');
      await repo.write('f', text({ 0: 'staged', 19: 'not staged' }));

      const request = type === 'rebaseBranch' ? { type, onto: 'main' } : { type, branch: 'main' };
      expect(await repo.call(request)).toMatchObject({ status: 'completed' });
      expect(repo.git('show', ':f')).toBe(text({ 0: 'staged', 10: 'theirs' }));
      expect(await repo.read('f')).toBe(text({ 0: 'staged', 10: 'theirs', 19: 'not staged' }));
      expect(repo.git('diff', '--cached', '--name-status').trim().split('\n')).toEqual([
        'M\tf',
        'D\tgone',
        'A\tnew',
      ]);
    },
  );

  it('leaves everything unstaged but intact when the staged part no longer fits', async () => {
    await repo.write('f', 'a\n');
    repo.commitAll('base');
    repo.git('checkout', '-qb', 'topic');
    repo.git('checkout', '-q', 'main');
    await repo.write('f', 'b\n');
    repo.commitAll('theirs');
    repo.git('checkout', '-q', 'topic');
    await repo.write('f', 'staged\n');
    repo.git('add', '-A');
    await repo.write('f', 'b\n');
    const res = await repo.call<RebaseRunResult>({ type: 'rebaseBranch', onto: 'main' });
    expect(res.status).toBe('completed');
    expect(await repo.read('f')).toBe('b\n');
    expect(repo.status()).toBe('');
  });

  it('says so when local edits could not be put back after a pull or rebase', async () => {
    await repo.write('f', '1\n');
    repo.commitAll('base');
    repo.git('checkout', '-qb', 'topic');
    repo.git('checkout', '-q', 'main');
    await repo.write('f', '2\n');
    repo.commitAll('main work');
    repo.git('checkout', '-q', 'topic');
    await repo.write('f', 'local\n');
    const res = await repo.call<RebaseRunResult>({ type: 'rebaseBranch', onto: 'main' });
    expect(res.status).toBe('conflict');
    expect(res.message).toMatch(/stash/);
    expect(repo.git('stash', 'list')).not.toBe('');
  });

  it('searches the log by changed code and by age', async () => {
    await repo.write('f', 'hello\n');
    repo.commitAll('adds hello');
    await repo.write('g', 'x\n');
    repo.git('add', '-A');
    repo.git('commit', '-qm', 'unrelated');
    await repo.write('f', 'bye\n');
    repo.commitAll('removes hello');
    const log = async (query: object) =>
      (await repo.call<GitLogPage>({ type: 'getGitLog', query })).commits.map((c) => c.subject);
    expect(await log({ content: 'hello' })).toEqual(['removes hello', 'adds hello']);
    expect(await log({ content: '--all' })).toEqual([]);
    expect(await log({ sinceDays: 7 })).toHaveLength(3);
    repo.git('commit', '-q', '--amend', '--no-edit', '--date=2001-01-01T00:00:00');
    expect(await log({ sinceDays: 1 })).toHaveLength(3);
  });

  it('warns about secrets, conflict markers, leftovers and huge files before committing', async () => {
    const check = () => repo.call<CommitWarning[]>({ type: 'checkCommit' });
    await repo.write('old.ts', `const k = "AKIA${'A'.repeat(16)}";\n`);
    repo.commitAll('already there');
    await repo.write('clean.md', 'Title\n=======\nconst only = 1\n');
    repo.git('add', '-A');
    expect(await check()).toEqual([]);

    const secret = `ghp_${'a1B2'.repeat(9)}`;
    await repo.write('src/a.ts', `ok\nconst t = "${secret}";\ndebugger;\n`);
    await repo.write('src/a.test.ts', 'it.only("x", () => {});\n');
    await repo.write('m.txt', '<<<<<<< HEAD\na\n=======\nb\n>>>>>>> other\n');
    await repo.write('.env', 'A=1\n');
    await repo.write('.env.example', 'A=\n');
    await repo.write('big.bin', Buffer.alloc(6 * 1024 * 1024, 1));
    await repo.write('not-staged.ts', 'debugger;\n');
    repo.git('add', 'src', 'm.txt', '.env', '.env.example', 'big.bin');
    const warnings = await check();
    expect(warnings.map((w) => `${w.kind} ${w.path}:${w.line ?? ''}`).sort()).toEqual([
      'conflict-marker m.txt:1',
      'large-file big.bin:',
      'leftover src/a.test.ts:1',
      'leftover src/a.ts:3',
      'secret .env:',
      'secret src/a.ts:2',
    ]);
    expect(JSON.stringify(warnings)).not.toContain(secret);
  });

  it('never locks the index to refresh, so Git commands in a terminal are not disturbed', async () => {
    await repo.write('f', '1');
    repo.commitAll('base');
    const soon = new Date(Date.now() + 5000);
    await fs.utimes(path.join(repo.dir, 'f'), soon, soon); // Git would like to note this down
    const index = path.join(repo.dir, '.git', 'index');
    const before = await fs.readFile(index);
    await repo.call({ type: 'getRepoStatus' });
    expect((await fs.readFile(index)).equals(before)).toBe(true);
  });

  it('finds repositories nested in a workspace folder', async () => {
    const inner = await TestRepo.create();
    repo.git('clone', '-q', inner.dir, 'packages/inner');
    repo.git('clone', '-q', inner.dir, 'node_modules/dep');
    expect(await findNestedRepos(repo.dir)).toEqual([path.join(repo.dir, 'packages', 'inner')]);
  });

  it('notices commits made in a linked worktree', async () => {
    await repo.write('f', '1');
    repo.commitAll('base');
    const tree = `${repo.dir}/wt`;
    repo.git('worktree', 'add', '-q', '-b', 'wt-branch', tree);
    let calls = 0;
    const watcher = watchGitRepo(tree, () => (calls += 1), 20);
    try {
      await new Promise((r) => setTimeout(r, 200));
      calls = 0;
      repo.git('update-ref', 'refs/heads/wt-branch', repo.git('commit-tree', 'HEAD^{tree}', '-m', 'x').trim());
      await waitFor(() => calls > 0, 'watcher callback');
    } finally {
      watcher.dispose();
    }
  });
});
