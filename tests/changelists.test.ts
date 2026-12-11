import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Changelist, FileChange } from '../src/shared/protocol';
import {
  changelistLookup,
  moveToChangelist,
  readChangelists,
  removeChangelist,
  setActiveChangelist,
} from '../src/webview/lib/changelists';
import { buildChangesTree, collectNodeFilePaths } from '../src/webview/lib/changesTree';
import { useActionStore } from '../src/webview/store/actionStore';
import { useChangelistStore } from '../src/webview/store/changelistStore';
import { useRepoStore } from '../src/webview/store/repoStore';
import { openRealStore, useSavedChangelists } from './helpers/realStore';
import { TestRepo } from './helpers/testRepo';

const file = (path: string, stageState: FileChange['stageState'] = 'unstaged'): FileChange => ({
  path,
  indexStatus: '.',
  worktreeStatus: 'M',
  stageState,
  displayStatus: stageState === 'untracked' ? 'untracked' : 'modified',
});

describe('changelists', () => {
  it('keeps every file in at most one list', () => {
    let lists: Changelist[] = [{ name: 'A', paths: ['x', 'y'] }];
    lists = moveToChangelist(lists, ['y', 'z'], 'B');
    expect(lists).toEqual([
      { name: 'A', paths: ['x'] },
      { name: 'B', paths: ['y', 'z'] },
    ]);
    expect(moveToChangelist(lists, ['x', 'z'], null)).toEqual([
      { name: 'A', paths: [] },
      { name: 'B', paths: ['y'] },
    ]);
  });

  it('ignores stored data it does not understand', () => {
    expect(readChangelists(null)).toEqual([]);
    expect(readChangelists([{ name: 'A', paths: ['x', 1] }, { name: '' }, 'B'])).toEqual([
      { name: 'A', paths: ['x'] },
    ]);
  });

  it('shows each list as its own group, including new files put in it', () => {
    const files = [file('a'), file('b'), file('new', 'untracked'), file('c', 'conflicted')];
    const lists = [
      { name: 'Local', paths: ['b', 'new', 'c', 'not-changed'] },
      { name: 'Empty', paths: [] },
    ];
    const groups = buildChangesTree(files, '', true, lists);
    expect(groups.map((g) => [g.name, collectNodeFilePaths(g)])).toEqual([
      ['Merge Conflicts', ['c']],
      ['Changes', ['a']],
      ['Local', ['b', 'new']],
      ['Empty', []],
    ]);
    expect(buildChangesTree(files, 'a', true, lists).map((g) => g.name)).toEqual(['Changes']);
  });

  it('keeps Changes as a place to move files back to while there are other lists', () => {
    const lists = [{ name: 'L', paths: ['a'] }];
    const names = (f: FileChange[], l: Changelist[], filter = '') =>
      buildChangesTree(f, filter, true, l).map((g) => g.name);
    expect(names([file('a')], lists)).toEqual(['Changes', 'L']);
    expect(names([file('a')], lists, 'a')).toEqual(['L']);
    expect(names([file('a', 'untracked')], [])).toEqual(['Unversioned Files']);
  });

  it('finds a renamed file by the name it had when it was put in the list', () => {
    const renamed = { ...file('new-name', 'staged'), origPath: 'old-name' };
    const groups = buildChangesTree([renamed], '', true, [{ name: 'L', paths: ['old-name'] }]);
    expect(groups.map((g) => [g.name, collectNodeFilePaths(g)])).toEqual([
      ['Changes', []],
      ['L', ['new-name']],
    ]);
  });
});

describe('the active changelist', () => {
  const where = (lists: Changelist[], files: FileChange[]) =>
    Object.fromEntries(files.map((f) => [f.path, changelistLookup(lists)(f)]));

  it('gets new changes, while files that were already changed stay where they are', () => {
    const before = [file('a'), file('b'), file('u', 'untracked')];
    const lists = setActiveChangelist([{ name: 'L', paths: ['b'] }], 'L', before);
    const after = [...before, file('c'), file('v', 'untracked')];
    expect(where(lists, after)).toEqual({ a: null, b: 'L', c: 'L', u: null, v: null });

    const back = setActiveChangelist(lists, null, after);
    expect(where(back, [...after, file('d')])).toEqual({
      a: null,
      b: 'L',
      c: 'L',
      d: null,
      u: null,
      v: null,
    });
  });

  it('lets files be moved back to Changes while another list is active', () => {
    const files = [file('a')];
    const lists = setActiveChangelist([{ name: 'L', paths: ['a'] }], 'L', files);
    expect(where(moveToChangelist(lists, ['a'], null), files)).toEqual({ a: null });
  });

  it('puts the files of a deleted list in Changes, whichever list is active', () => {
    const files = [file('a'), file('b')];
    const lists = [
      { name: 'L', paths: ['a'] },
      { name: 'M', paths: ['b'] },
    ];
    const active = setActiveChangelist(lists, 'L', files);
    expect(where(removeChangelist(active, 'M'), files)).toEqual({ a: 'L', b: null });
    const noneActive = removeChangelist(active, 'L');
    expect(where(noneActive, [...files, file('c')])).toEqual({ a: null, b: 'M', c: null });
    expect(noneActive.some((l) => l.active)).toBe(false);
  });

  it('never shows the stored part of Changes as a list of its own', () => {
    const lists = setActiveChangelist([{ name: 'L', paths: [] }], 'L', [file('a')]);
    expect(buildChangesTree([file('a')], '', true, lists).map((g) => g.name)).toEqual([
      'Changes',
      'L',
    ]);
    expect(readChangelists(JSON.parse(JSON.stringify(lists)))).toEqual(lists);
  });
});

describe('changelists in a repository', () => {
  let repo: TestRepo;
  const lists = () => useChangelistStore.getState();

  beforeEach(async () => {
    repo = await TestRepo.create();
    for (const name of ['a', 'b', 'c']) {
      await repo.write(name, '1\n2\n3\n4\n5\n6\n7\n8\n9\n');
    }
    repo.commitAll('base');
  });
  afterEach(() => TestRepo.cleanup());

  it('remembers lists for each repository', async () => {
    const saved = useSavedChangelists();
    const other = await TestRepo.create();
    await repo.write('a', 'x\n');
    await openRealStore(repo.dir, other.dir);
    await lists().move(['a'], 'Local settings');
    expect(saved[repo.dir]).toEqual([{ name: 'Local settings', paths: ['a'] }]);

    await openRealStore(other.dir);
    await lists().load();
    expect(lists().lists).toEqual([]);
    await openRealStore(repo.dir);
    await lists().load();
    expect(lists().lists).toEqual([{ name: 'Local settings', paths: ['a'] }]);
  });

  it('refuses a second list with the same name', async () => {
    useSavedChangelists();
    await openRealStore(repo.dir);
    expect(await lists().create('One', ['a'])).toBe(true);
    expect(await lists().create(' one ', ['b'])).toBe(false);
    expect(await lists().create('Changes', [])).toBe(false);
    expect(await lists().create('Two', [])).toBe(true);
    expect(await lists().rename('Two', 'ONE')).toBe(false);
    expect(await lists().rename('One', 'ONE')).toBe(true);
    expect(lists().lists.map((l) => l.name)).toEqual(['ONE', 'Two']);
  });

  it('includes only one list in the commit and can undo that exactly', async () => {
    useSavedChangelists();
    await repo.write('a', '1\n2\n3\n4\n5\n6\n7\n8\nA\n');
    await repo.write('b', 'B\n2\n3\n4\n5\n6\n7\n8\n9\n');
    repo.git('add', 'b');
    await repo.write('b', 'B\n2\n3\n4\n5\n6\n7\n8\nB\n');
    await repo.write('new', 'n\n');
    await openRealStore(repo.dir);
    await lists().move(['a', 'new'], 'Mine');
    const before = repo.git('diff', '--cached');

    await lists().includeOnly('Mine');
    expect(repo.git('diff', '--cached', '--name-only').trim().split('\n')).toEqual(['a', 'new']);
    expect(await repo.read('b')).toBe('B\n2\n3\n4\n5\n6\n7\n8\nB\n');

    await useActionStore.getState().undo(useRepoStore.getState().toast!.undo!);
    expect(repo.git('diff', '--cached')).toBe(before);
  });

  it('keeps a partly included file of the list as it is', async () => {
    useSavedChangelists();
    await repo.write('a', 'A\n2\n3\n4\n5\n6\n7\n8\n9\n');
    repo.git('add', 'a');
    await repo.write('a', 'A\n2\n3\n4\n5\n6\n7\n8\nA\n');
    await repo.write('b', 'x\n');
    repo.git('add', 'b');
    await openRealStore(repo.dir);
    await lists().move(['b'], 'Other');
    await lists().includeOnly(null);
    expect(repo.status()).toContain('MM a');
    expect(repo.status()).toContain(' M b');
  });

  it('keeps a commit message for each list', async () => {
    const saved = useSavedChangelists();
    await repo.write('a', 'x\n');
    await repo.write('b', 'x\n');
    await openRealStore(repo.dir);
    expect(await lists().create('Docs', ['b'], { message: 'docs: b' })).toBe(true);
    const box = () => useRepoStore.getState().commitMessage;

    useRepoStore.getState().setCommitMessage('feat: half written');
    await lists().includeOnly('Docs');
    expect(box()).toBe('docs: b');
    await lists().includeOnly(null);
    expect(box()).toBe('feat: half written');
    await lists().includeOnly('Docs');
    await useRepoStore.getState().submitCommit();
    expect(repo.git('log', '-1', '--format=%s', '--name-only').trim()).toBe('docs: b\n\nb');
    expect(box()).toBe('');

    expect(saved[repo.dir].find((l) => l.name === 'Docs')?.message).toBeUndefined();

    await lists().includeOnly(null);
    expect(box()).toBe('feat: half written');
  });

  it('keeps the text in the box when the list has no message of its own', async () => {
    useSavedChangelists();
    await repo.write('a', 'x\n');
    await openRealStore(repo.dir);
    await lists().create('Docs', ['a']);
    useRepoStore.getState().setCommitMessage('written before choosing');
    await lists().includeOnly('Docs');
    expect(useRepoStore.getState().commitMessage).toBe('written before choosing');
    await lists().includeOnly(null);
    expect(useRepoStore.getState().commitMessage).toBe('written before choosing');
  });

  it('shows a stored message again after a restart', async () => {
    const saved = useSavedChangelists();
    saved[repo.dir] = [{ name: 'Changes', paths: [], message: 'half written' }];
    await repo.write('a', 'x\n');
    await openRealStore(repo.dir);
    await lists().load();
    await lists().includeOnly(null);
    expect(useRepoStore.getState().commitMessage).toBe('half written');
  });

  it('changes the commit box when the message of its list is edited', async () => {
    useSavedChangelists();
    await repo.write('a', 'x\n');
    await openRealStore(repo.dir);
    await lists().create('Docs', ['a'], { message: 'one' });
    await lists().includeOnly('Docs');
    await lists().rename('Docs', 'Manual', 'two');
    expect(useRepoStore.getState().commitMessage).toBe('two');
    await useRepoStore.getState().submitCommit();
    expect(lists().lists).toEqual([{ name: 'Manual', paths: ['a'] }]);
  });

  it('does not touch the message while amending', async () => {
    useSavedChangelists();
    await repo.write('a', 'x\n');
    await openRealStore(repo.dir);
    await lists().create('Docs', ['a'], { message: 'docs: a' });
    await useRepoStore.getState().toggleAmend(true);
    await lists().includeOnly('Docs');
    expect(useRepoStore.getState().commitMessage).toBe('base');
  });

  it('remembers the active list', async () => {
    useSavedChangelists();
    await repo.write('a', 'x\n');
    await openRealStore(repo.dir);
    await lists().create('Work', [], { active: true });
    await repo.write('b', 'x\n');
    await useRepoStore.getState().refreshStatus(true);
    await lists().load();
    const groups = buildChangesTree(useRepoStore.getState().status!.files, '', true, lists().lists);
    expect(groups.map((g) => [g.name, collectNodeFilePaths(g)])).toEqual([
      ['Changes', ['a']],
      ['Work', ['b']],
    ]);
  });
});
