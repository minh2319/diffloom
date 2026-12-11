import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { usePreferences } from './helpers/realStore';
import { openRealStore, waitFor } from './helpers/realStore';
import { TestRepo } from './helpers/testRepo';
import { useActionStore } from '../src/webview/store/actionStore';
import { useRepoStore } from '../src/webview/store/repoStore';

const store = () => useRepoStore.getState();
const actions = () => useActionStore.getState();

describe('actions from the UI', () => {
  let repo: TestRepo;

  beforeEach(async () => {
    repo = await TestRepo.create();
    await repo.write('a.txt', '1\n2\n3\n');
    await repo.write('b.txt', '1\n');
    repo.commitAll('base');
  });
  afterEach(() => TestRepo.cleanup());

  it('offers to undo a revert right in the notification', async () => {
    await repo.write('a.txt', 'precious\n');
    await openRealStore(repo.dir);
    await store().discardActiveFile();
    expect(await repo.read('a.txt')).toBe('1\n2\n3\n');
    expect(store().toast?.undo).toBeDefined();

    await actions().undo(store().toast!.undo!);
    expect(await repo.read('a.txt')).toBe('precious\n');
    expect(store().selectedPath).toBe('a.txt');
    expect(store().toast?.undo).toBeDefined();
  });

  it('gives the message back when a commit is undone', async () => {
    await repo.write('a.txt', 'x\n');
    repo.git('add', '-A');
    await openRealStore(repo.dir);
    store().setCommitMessage('my long message');
    await actions().commit(false);
    expect(repo.subjects()).toEqual(['my long message', 'base']);
    expect(store().commitMessage).toBe('');
    await actions().undo(store().toast!.undo!);
    expect(repo.subjects()).toEqual(['base']);
    expect(store().commitMessage).toBe('my long message');
  });

  it('stops before committing a problem and commits only when told to', async () => {
    await repo.write('debug.js', 'debugger;\n');
    repo.git('add', '-A');
    await openRealStore(repo.dir);
    store().setCommitMessage('msg');
    await actions().commit(false);
    expect(repo.subjects()).toEqual(['base']);
    expect(actions().dialog).toMatchObject({
      kind: 'commitWarnings',
      warnings: [{ path: 'debug.js', line: 1 }],
    });
    await actions().commit(false, true);
    expect(actions().dialog).toBeNull();
    expect(repo.subjects()).toEqual(['msg', 'base']);
  });

  it('keeps the commit and says so when only the push fails', async () => {
    await repo.write('a.txt', 'x\n');
    repo.git('add', '-A');
    await openRealStore(repo.dir);
    store().setCommitMessage('msg');
    await actions().commit(true);
    expect(store().commitMessage).toBe('');
    expect(store().toast).toMatchObject({ kind: 'error' });
    expect(store().toast?.text).toMatch(/^Committed .* push failed/);
  });

  it('stages and unstages selected lines of the open diff', async () => {
    await repo.write('a.txt', '1\nx\ny\n2\n3\n');
    await openRealStore(repo.dir);
    await store().applySelectedLines('stage', { side: 'right', start: 2, end: 3 });
    expect(repo.git('show', ':a.txt')).toBe('1\ny\n2\n3\n');
    await store().applySelectedLines('unstage', { side: 'right', start: 1, end: 3 });
    expect(repo.git('show', ':a.txt')).toBe('1\n2\n3\n');
  });

  it('stashes selected files and leaves the rest', async () => {
    await repo.write('a.txt', 'A\n');
    await repo.write('b.txt', 'B\n');
    await openRealStore(repo.dir);
    await store().createStash('', true, ['a.txt']);
    expect(repo.status()).toBe(' M b.txt\n');
  });

  it('remembers view preferences', async () => {
    const saved = usePreferences();
    await openRealStore(repo.dir);
    store().adjustCodeFontSize(2);
    store().setThemePreference('light');
    store().setViewMode('unified');
    await waitFor(() => saved.viewMode === 'unified', 'preferences saved');
    await openRealStore(repo.dir);
    expect(store()).toMatchObject({ codeFontSize: 15, themePreference: 'light', viewMode: 'unified' });
  });

  it('ignores damaged preferences', async () => {
    Object.assign(usePreferences(), { codeFontSize: 'big', viewMode: 'x', flatMode: true });
    await openRealStore(repo.dir);
    expect(store()).toMatchObject({ codeFontSize: 13, viewMode: 'sideBySide', flatMode: true });
  });

  describe('Compare with Local draft', () => {
    let first: string;

    beforeEach(async () => {
      first = repo.head();
      await repo.write('a.txt', '1\n2\n3\n4\n');
      repo.commitAll('second');
      await openRealStore(repo.dir);
      store().setActiveTab('log');
      await waitFor(() => store().commitDetail !== null, 'commit detail');
      await store().selectCommitFile(store().commitDetail!.files[0], 'compareLocal');
      store().setCompareDraft('my draft\n');
    });

    const ways: Array<[string, () => unknown]> = [
      ['selecting another commit', () => store().selectCommit(first)],
      ['opening the plain commit diff', () =>
        store().selectCommitFile(store().commitDetail!.files[0], 'commit')],
      ['closing the diff', () => store().closeCommitDiff()],
    ];
    it.each(ways)('asks before %s', async (_name, leave) => {
      await leave();
      expect(store().compareDraft).toBe('my draft\n');
      expect(store().pendingCompareLeave).not.toBeNull();

      await store().confirmSwitchFile('cancel');
      expect(store().compareDraft).toBe('my draft\n');
      expect(store().pendingCompareLeave).toBeNull();

      await leave();
      await store().confirmSwitchFile('save');
      expect(await repo.read('a.txt')).toBe('my draft\n');
      expect(store().compareDraft).toBeNull();
    });

    it('drops the draft only on discard, then goes where the user wanted', async () => {
      await store().selectCommit(first);
      await store().confirmSwitchFile('discard');
      expect(store().selectedCommitHash).toBe(first);
      expect(store().compareDirty).toBe(false);
      expect(await repo.read('a.txt')).toBe('1\n2\n3\n4\n');
    });
  });

  describe('branches and remotes', () => {
    let origin: TestRepo;

    beforeEach(async () => {
      origin = await TestRepo.create('--bare');
      repo.git('remote', 'add', 'origin', origin.dir);
      repo.git('push', '-qu', 'origin', 'main');
    });

    const diverge = async () => {
      const other = await TestRepo.cloneOf(origin);
      await other.write('theirs', 't');
      other.commitAll('theirs');
      other.git('push', '-q');
      await repo.write('ours', 'o');
      repo.commitAll('ours');
    };

    it('asks how to pull when both sides moved, then does it', async () => {
      await diverge();
      await openRealStore(repo.dir);
      await actions().pull();
      expect(actions().dialog).toMatchObject({ kind: 'pull', reason: 'diverged' });
      await actions().pull('rebase');
      expect(actions().dialog).toBeNull();
      expect(repo.subjects()).toEqual(['ours', 'theirs', 'base']);
    });

    it('shows the outgoing commits before pushing', async () => {
      await repo.write('a.txt', 'x\n');
      repo.commitAll('outgoing');
      await openRealStore(repo.dir);
      await actions().openPushDialog();
      expect(actions().dialog).toMatchObject({
        kind: 'push',
        plan: { commits: [{ subject: 'outgoing' }], behind: 0 },
      });
      await actions().push({ remote: 'origin', remoteBranch: 'main' });
      expect(actions().dialog).toBeNull();
      expect(origin.subjects('main')).toEqual(['outgoing', 'base']);
    });

    it('updates the push dialog instead of failing when the remote moved', async () => {
      await diverge();
      await openRealStore(repo.dir);
      await actions().openPushDialog();
      expect(actions().dialog).toMatchObject({ kind: 'push', plan: { behind: 0 } });
      await actions().push({ remote: 'origin', remoteBranch: 'main' });
      expect(actions().dialog).toMatchObject({ kind: 'push', plan: { behind: 1 } });
      expect(origin.subjects('main')).toEqual(['theirs', 'base']);
    });

    it('offers to carry changes when a switch is blocked', async () => {
      repo.git('checkout', '-qb', 'topic');
      await repo.write('a.txt', 'ONE\n2\n3\n');
      repo.commitAll('topic');
      repo.git('checkout', '-q', 'main');
      await repo.write('a.txt', 'local\n2\n3\n');
      await openRealStore(repo.dir);
      expect(await actions().switchBranch('topic', false)).toBe(false);
      expect(actions().dialog).toMatchObject({ kind: 'switchBlocked', branch: 'topic' });
      await actions().switchBranch('topic', false, true);
      // Both sides changed the same line, so the user gets a conflict to resolve, not a lost edit
      expect(store().mergeDoc?.path).toBe('a.txt');
      expect(repo.git('stash', 'list')).not.toBe('');
    });

    it('asks before force deleting an unmerged branch and can bring it back', async () => {
      repo.git('checkout', '-qb', 'topic');
      await repo.write('a.txt', 'topic\n');
      const tip = repo.commitAll('topic');
      repo.git('checkout', '-q', 'main');
      await openRealStore(repo.dir);
      await actions().deleteBranch('topic', false);
      expect(actions().dialog).toMatchObject({ kind: 'deleteUnmerged', name: 'topic' });
      await actions().deleteBranch('topic', true);
      expect(repo.git('branch', '--list', 'topic')).toBe('');
      await actions().undo(store().toast!.undo!);
      expect(repo.head('topic')).toBe(tip);
    });
  });

  it('lists recovery points and restores one file from them', async () => {
    await repo.write('a.txt', 'A\n');
    await repo.write('b.txt', 'B\n');
    await openRealStore(repo.dir);
    await store().discardFiles([
      { path: 'a.txt', isUntracked: false },
      { path: 'b.txt', isUntracked: false },
    ]);
    store().setActiveTab('recovery');
    await waitFor(() => actions().snapshotDiff !== null, 'recovery diff');
    expect(actions().snapshots[0].label).toBe('Revert 2 files');
    expect(actions().snapshotFiles.map((f) => f.path)).toEqual(['a.txt', 'b.txt']);
    await actions().restore(actions().snapshots[0].id, ['b.txt']);
    expect(repo.status()).toBe(' M b.txt\n');
  });
});
