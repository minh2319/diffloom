import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getRepoStatus } from '../src/extension/git/gitStatus';
import { createRefresher } from '../src/extension/panel/refresher';
import { useRepoStore } from '../src/webview/store/repoStore';
import { emitHostEvent, openRealStore, waitFor } from './helpers/realStore';
import { TestRepo } from './helpers/testRepo';

describe('deciding what to refresh', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('runs once for a burst of file changes', () => {
    const run = vi.fn();
    const refresher = createRefresher(run, 100);
    refresher.request('files', false);
    refresher.request('files', false);
    vi.advanceTimersByTime(100);
    expect(run.mock.calls).toEqual([['files']]);
  });

  it('refreshes everything when one of the waiting requests needs it', () => {
    const run = vi.fn();
    const refresher = createRefresher(run, 100);
    refresher.request('all', false);
    refresher.request('files', true);
    vi.advanceTimersByTime(100);
    refresher.request('files', true);
    expect(run.mock.calls).toEqual([['all'], ['files']]);
  });

  it('still refreshes while files keep changing', () => {
    const run = vi.fn();
    const refresher = createRefresher(run, 100);
    for (let i = 0; i < 60; i++) {
      refresher.request('files', false);
      vi.advanceTimersByTime(50);
    }
    expect(run.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(run.mock.calls.length).toBeLessThan(6);
  });

  it('does nothing after it was disposed', () => {
    const run = vi.fn();
    const refresher = createRefresher(run, 100);
    refresher.request('all', false);
    refresher.dispose();
    vi.advanceTimersByTime(1000);
    expect(run).not.toHaveBeenCalled();
  });
});

describe('reading the status', () => {
  let repo: TestRepo;
  beforeEach(async () => {
    repo = await TestRepo.create();
    await repo.write('a', '1\n');
    repo.commitAll('base');
  });
  afterEach(() => TestRepo.cleanup());

  it('asks git once for views that refresh together, and again for later ones', async () => {
    const [first, second] = await Promise.all([getRepoStatus(repo.dir), getRepoStatus(repo.dir)]);
    expect(second).toBe(first);
    await repo.write('a', '2\n');
    const later = await getRepoStatus(repo.dir);
    expect(later).not.toBe(first);
    expect(later.files.map((f) => f.path)).toEqual(['a']);
  });

  it('leaves the log alone when only files changed', async () => {
    await openRealStore(repo.dir);
    useRepoStore.getState().setActiveTab('log');
    await waitFor(() => useRepoStore.getState().commitDetail !== null, 'commit detail');
    const before = useRepoStore.getState().logCommits;
    await repo.write('a', '3\n');
    emitHostEvent({ event: 'refreshRequested', filesOnly: true });
    await waitFor(() => useRepoStore.getState().status?.files.length === 1, 'status');
    await new Promise((r) => setTimeout(r, 100));
    expect(useRepoStore.getState().logCommits).toBe(before);
  });

  it('updates the local side of an open comparison when only files changed', async () => {
    await openRealStore(repo.dir);
    useRepoStore.getState().setActiveTab('log');
    await waitFor(() => useRepoStore.getState().commitDetail !== null, 'commit detail');
    const file = useRepoStore.getState().commitDetail!.files[0];
    await useRepoStore.getState().selectCommitFile(file, 'compareLocal');
    await repo.write('a', 'new\n');
    emitHostEvent({ event: 'refreshRequested', filesOnly: true });
    await waitFor(
      () => useRepoStore.getState().commitDiffDoc?.rightContent === 'new\n',
      'comparison with the new content',
    );
  });

  it('keeps every loaded page of the log on a refresh', async () => {
    for (let i = 0; i < 14; i++) {
      repo.git('commit', '-q', '--allow-empty', '-m', `c${i}`);
    }
    await openRealStore(repo.dir);
    useRepoStore.setState({ logQuery: { limit: 10 } });
    useRepoStore.getState().setActiveTab('log');
    await waitFor(() => useRepoStore.getState().logCommits.length === 10, 'first page');
    await waitFor(() => useRepoStore.getState().commitDetail !== null, 'commit detail');
    await useRepoStore.getState().loadGitLog(false);
    expect(useRepoStore.getState().logCommits).toHaveLength(15);
    repo.git('commit', '-q', '--allow-empty', '-m', 'newest');
    emitHostEvent({ event: 'refreshRequested' });
    await waitFor(() => useRepoStore.getState().logCommits[0].subject === 'newest', 'new commit');
    expect(useRepoStore.getState().logCommits.length).toBeGreaterThanOrEqual(15);
  });
});
