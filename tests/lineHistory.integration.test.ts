import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computeDiff } from '../src/shared/diffEngine';
import { committedRange } from '../src/shared/linePatch';
import type { GitLogPage, LineSelection } from '../src/shared/protocol';
import { useRepoStore } from '../src/webview/store/repoStore';
import { openRealStore, waitFor } from './helpers/realStore';
import { TestRepo } from './helpers/testRepo';

const diff = (left: string, right: string) =>
  computeDiff(left, right, { path: 'f', whitespaceMode: 'none', editable: true });
const right = (start: number, end: number): LineSelection => ({ side: 'right', start, end });

describe('finding the committed lines behind a selection', () => {
  it('follows lines that moved because of edits above them', () => {
    const doc = diff('a\nb\nc\nd\n', 'new\na\nb\nc\nd\n');
    expect(committedRange(doc, right(2, 4))).toEqual({ start: 1, end: 3 });
    expect(committedRange(doc, { side: 'left', start: 1, end: 2 })).toEqual({ start: 1, end: 2 });
  });

  it('uses the old lines of a change, and knows when there are none', () => {
    const doc = diff('a\nb\nc\nd\n', 'a\nB1\nB2\nc\nd\nnew\n');
    expect(committedRange(doc, right(1, 3))).toEqual({ start: 1, end: 2 });
    expect(committedRange(doc, right(0, 4))).toEqual({ start: 0, end: 3 });
    expect(committedRange(doc, right(5, 6))).toBeNull();
    expect(committedRange(diff('', 'x\n'), right(0, 1))).toBeNull();
  });
});

describe('history of a few lines', () => {
  let repo: TestRepo;
  const commit = async (path: string, content: string, message: string) => {
    await repo.write(path, content);
    repo.commitAll(message);
  };

  beforeEach(async () => {
    repo = await TestRepo.create();
    await commit('f [x].txt', 'a\nb\nc\nd\n', 'one');
    await commit('f [x].txt', 'a\nB\nc\nd\n', 'two');
    repo.git('mv', 'f [x].txt', 'g.txt');
    await commit('g.txt', 'a\nB\nc\nd\nz\n', 'three');
    await commit('g.txt', 'top\na\nBB\nc\nd\nz\n', 'four');
  });
  afterEach(() => TestRepo.cleanup());

  it('lists the commits that changed them, also from before a rename', async () => {
    const lines = { path: 'g.txt', start: 3, end: 3, rev: repo.git('rev-parse', 'HEAD').trim() };
    const page = await repo.call<GitLogPage>({ type: 'getGitLog', query: { lines } });
    expect(page.commits.map((c) => c.subject)).toEqual(['four', 'two', 'one']);

    // Later commits move the lines, but not what was asked for
    await commit('g.txt', '0\n0\n0\n0\ntop\na\nBB\nc\nd\nz\n', 'five');
    const later = await repo.call<GitLogPage>({ type: 'getGitLog', query: { lines } });
    expect(later.commits.map((c) => c.subject)).toEqual(['four', 'two', 'one']);

    const filtered = await repo.call<GitLogPage>({
      type: 'getGitLog',
      query: { lines, search: 'tw', path: 'other', branch: 'nope', content: 'x' },
    });
    expect(filtered.commits.map((c) => c.subject)).toEqual(['two']);
  });

  it('opens from a selection in an edited file and shows the file in each commit', async () => {
    await repo.write('g.txt', 'mine\ntop\na\nBB\nc\nd\nz\n');
    await openRealStore(repo.dir);
    const s = useRepoStore.getState;
    await s().requestSelectFile('g.txt');
    await waitFor(() => s().diffDoc?.path === 'g.txt', 'diff');
    s().showLineHistory({ side: 'right', start: 3, end: 4 });
    await waitFor(() => s().logCommits.length === 3 && s().commitDiffDoc !== null, 'line history');
    expect(s().activeTab).toBe('log');
    expect(s().logQuery.lines).toMatchObject({ path: 'g.txt', start: 3, end: 3 });
    expect(s().commitDiffDoc?.path).toBe('g.txt');

    await s().selectCommit(s().logCommits[2].hash);
    await waitFor(() => s().commitDiffDoc?.path === 'f [x].txt', 'the file under its old name');

    s().setActiveTab('log', 'g.txt');
    expect(s().logQuery.lines).toBeUndefined();
  });

  it('says so when the lines are not in any commit', async () => {
    await repo.write('g.txt', 'top\na\nBB\nc\nd\nz\nmine\n');
    await openRealStore(repo.dir);
    const s = useRepoStore.getState;
    await s().requestSelectFile('g.txt');
    await waitFor(() => s().diffDoc?.path === 'g.txt', 'diff');
    s().showLineHistory({ side: 'right', start: 6, end: 7 });
    expect(s().activeTab).toBe('diff');
    expect(s().toast?.text).toMatch(/not in a commit yet/);
  });
});
