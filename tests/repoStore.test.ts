import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiffDocument, HostEventEnvelope, RepoStatus } from '../src/shared/protocol';
import type { GitBridge } from '../src/webview/bridge/vscodeBridge';
import { resetRepoStoreForTest, setBridgeForTest, useRepoStore } from '../src/webview/store/repoStore';

function makeStatus(repoRoot: string, files: string[]): RepoStatus {
  return {
    repoRoot,
    repoName: repoRoot.split('/').pop() ?? repoRoot,
    branch: {
      name: 'main',
      oid: 'abc1234',
      upstream: null,
      ahead: 0,
      behind: 0,
      detached: false,
      unborn: false,
    },
    files: files.map((p) => ({
      path: p,
      indexStatus: '.',
      worktreeStatus: 'M',
      stageState: 'unstaged',
      displayStatus: 'modified',
    })),
  };
}

function makeDiff(path: string): DiffDocument {
  return {
    path,
    kind: 'text',
    leftContent: 'a\n',
    rightContent: 'b\n',
    leftSize: 2,
    rightSize: 2,
    hunks: [
      {
        id: 0,
        kind: 'modify',
        leftStart: 0,
        leftEnd: 1,
        rightStart: 0,
        rightEnd: 1,
        leftWordSpans: [],
        rightWordSpans: [],
        stageState: 'unstaged',
      },
    ],
    wordDiffSkipped: false,
    lineEnding: '\n',
    editable: true,
  };
}

describe('repoStore navigation & startup focusFile race', () => {
  beforeEach(() => {
    resetRepoStoreForTest();
  });

  it('preserves focusFile target when host event arrives while init() is awaiting listRepos()', async () => {
    let resolveListRepos!: (repos: { repoRoot: string; repoName: string }[]) => void;
    let hostListener: ((e: HostEventEnvelope) => void) | null = null;

    const mockBridge: GitBridge = {
      request: vi.fn(async () => []) as unknown as GitBridge['request'],
      onSnapshot: vi.fn(() => () => {}),
      listRepos: vi.fn(
        () =>
          new Promise<{ repoRoot: string; repoName: string }[]>((resolve) => {
            resolveListRepos = resolve;
          }),
      ),
      getRepoStatus: vi.fn(async (repoRoot) =>
        repoRoot === '/repo-b'
          ? makeStatus('/repo-b', ['first.ts', 'target.ts'])
          : makeStatus('/repo-a', ['other.ts']),
      ),
      loadFileDiff: vi.fn(async (_repoRoot, filePath) => makeDiff(filePath)),
      stageFiles: vi.fn(async () => {}),
      loadMergeConflict: vi.fn(async (_r, p) => ({
        path: p,
        conflictCode: 'UU',
        kind: 'text' as const,
        baseContent: '',
        leftContent: '',
        rightContent: '',
        initialResultContent: '',
        leftLabel: 'Yours',
        rightLabel: 'Theirs',
        leftExists: true,
        rightExists: true,
        leftSize: 0,
        rightSize: 0,
        lineEnding: '\n' as const,
        hunks: [],
      })),
      resolveMergeConflict: vi.fn(async () => {}),
      resolveConflictUsingSide: vi.fn(async () => {}),
      unstageFiles: vi.fn(async () => {}),
      stageHunk: vi.fn(async () => {}),
      unstageHunk: vi.fn(async () => {}),
      discardFile: vi.fn(async () => {}),
      discardFiles: vi.fn(async () => {}),
      addToGitignore: vi.fn(async (_r, p) => ({ added: true, pattern: p })),
      commit: vi.fn(async () => ({ hash: '1234567' })),
      commitAndPush: vi.fn(async () => ({ hash: '1234567' })),
      getLastCommitMessage: vi.fn(async () => ''),
      getRecentCommitMessages: vi.fn(async () => []),
      suggestCommitMessage: vi.fn(async () => ({
        message: 'feat: suggested commit',
        source: 'heuristic' as const,
        scope: 'workingTree' as const,
        fileCount: 1,
      })),
      writeWorkingFile: vi.fn(async () => {}),
      listBranches: vi.fn(async () => []),
      createBranch: vi.fn(async () => {}),
      fetch: vi.fn(async () => {}),
      getGitLog: vi.fn(async () => ({ commits: [], hasMore: false })),
      getCommitDetail: vi.fn(async (_r, h) => ({
        hash: h,
        shortHash: h.slice(0, 7),
        parents: [],
        authorName: 'Dev',
        authorEmail: 'dev@example.com',
        dateIso: '2026-12-11T00:00:00Z',
        subject: 'commit',
        body: '',
        refs: [],
        files: [],
      })),
      loadCommitFileDiff: vi.fn(async (_r, _h, _p, filePath) => makeDiff(filePath)),
      loadCompareWithLocalDiff: vi.fn(async (_r, _h, filePath) => makeDiff(filePath)),
      loadCompareWithBranchDiff: vi.fn(async (_r, _b, filePath) => makeDiff(filePath)),
      listStashes: vi.fn(async () => []),
      createStash: vi.fn(async () => {}),
      getStashFiles: vi.fn(async () => []),
      loadStashFileDiff: vi.fn(async (_r, _s, filePath) => makeDiff(filePath)),
      getRebasePlan: vi.fn(async () => []),
      runInteractiveRebase: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      continueRebase: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      abortRebase: vi.fn(async () => {}),
      getFileBlame: vi.fn(async () => []),
      continueGitOperation: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      skipGitOperation: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      abortGitOperation: vi.fn(async () => {}),
      resetToCommit: vi.fn(async () => {}),
      checkoutCommit: vi.fn(async () => {}),
      createBranchAtCommit: vi.fn(async () => {}),
      openGitLogPanel: vi.fn(async () => {}),
      openStashPanel: vi.fn(async () => {}),
      openInEditor: vi.fn(async () => {}),
      openFileDiff: vi.fn(async () => {}),
      revealSidebar: vi.fn(async () => {}),
      revealInOS: vi.fn(async () => {}),
      openFolder: vi.fn(async () => {}),
      onHostEvent: (cb) => {
        hostListener = cb;
        return () => {
          hostListener = null;
        };
      },
    };

    setBridgeForTest(mockBridge);
    const initPromise = useRepoStore.getState().init();

    // Host delivers focusFile while listRepos() is still pending
    hostListener!({ event: 'focusFile', repoRoot: '/repo-b', path: 'target.ts' });

    resolveListRepos([
      { repoRoot: '/repo-a', repoName: 'repo-a' },
      { repoRoot: '/repo-b', repoName: 'repo-b' },
    ]);
    await initPromise;

    expect(useRepoStore.getState().activeRepoRoot).toBe('/repo-b');
    expect(useRepoStore.getState().selectedPath).toBe('target.ts');
  });

  it('increments hunkNavSeq on stepHunk even for a 1-hunk file and on file switch', async () => {
    const mockBridge: GitBridge = {
      request: vi.fn(async () => []) as unknown as GitBridge['request'],
      onSnapshot: vi.fn(() => () => {}),
      listRepos: vi.fn(async () => [{ repoRoot: '/repo', repoName: 'repo' }]),
      getRepoStatus: vi.fn(async () => makeStatus('/repo', ['one.ts', 'two.ts'])),
      loadFileDiff: vi.fn(async (_r, p) => makeDiff(p)),
      stageFiles: vi.fn(async () => {}),
      loadMergeConflict: vi.fn(async (_r, p) => ({
        path: p,
        conflictCode: 'UU',
        kind: 'text' as const,
        baseContent: '',
        leftContent: '',
        rightContent: '',
        initialResultContent: '',
        leftLabel: 'Yours',
        rightLabel: 'Theirs',
        leftExists: true,
        rightExists: true,
        leftSize: 0,
        rightSize: 0,
        lineEnding: '\n' as const,
        hunks: [],
      })),
      resolveMergeConflict: vi.fn(async () => {}),
      resolveConflictUsingSide: vi.fn(async () => {}),
      unstageFiles: vi.fn(async () => {}),
      stageHunk: vi.fn(async () => {}),
      unstageHunk: vi.fn(async () => {}),
      discardFile: vi.fn(async () => {}),
      discardFiles: vi.fn(async () => {}),
      addToGitignore: vi.fn(async (_r, p) => ({ added: true, pattern: p })),
      commit: vi.fn(async () => ({ hash: '1234567' })),
      commitAndPush: vi.fn(async () => ({ hash: '1234567' })),
      getLastCommitMessage: vi.fn(async () => ''),
      getRecentCommitMessages: vi.fn(async () => []),
      suggestCommitMessage: vi.fn(async () => ({
        message: 'feat: suggested commit',
        source: 'heuristic' as const,
        scope: 'workingTree' as const,
        fileCount: 1,
      })),
      writeWorkingFile: vi.fn(async () => {}),
      listBranches: vi.fn(async () => []),
      createBranch: vi.fn(async () => {}),
      fetch: vi.fn(async () => {}),
      getGitLog: vi.fn(async () => ({ commits: [], hasMore: false })),
      getCommitDetail: vi.fn(async (_r, h) => ({
        hash: h,
        shortHash: h.slice(0, 7),
        parents: [],
        authorName: 'Dev',
        authorEmail: 'dev@example.com',
        dateIso: '2026-12-11T00:00:00Z',
        subject: 'commit',
        body: '',
        refs: [],
        files: [],
      })),
      loadCommitFileDiff: vi.fn(async (_r, _h, _p, filePath) => makeDiff(filePath)),
      loadCompareWithLocalDiff: vi.fn(async (_r, _h, filePath) => makeDiff(filePath)),
      loadCompareWithBranchDiff: vi.fn(async (_r, _b, filePath) => makeDiff(filePath)),
      listStashes: vi.fn(async () => []),
      createStash: vi.fn(async () => {}),
      getStashFiles: vi.fn(async () => []),
      loadStashFileDiff: vi.fn(async (_r, _s, filePath) => makeDiff(filePath)),
      getRebasePlan: vi.fn(async () => []),
      runInteractiveRebase: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      continueRebase: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      abortRebase: vi.fn(async () => {}),
      getFileBlame: vi.fn(async () => []),
      continueGitOperation: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      skipGitOperation: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      abortGitOperation: vi.fn(async () => {}),
      resetToCommit: vi.fn(async () => {}),
      checkoutCommit: vi.fn(async () => {}),
      createBranchAtCommit: vi.fn(async () => {}),
      openGitLogPanel: vi.fn(async () => {}),
      openStashPanel: vi.fn(async () => {}),
      openInEditor: vi.fn(async () => {}),
      openFileDiff: vi.fn(async () => {}),
      revealSidebar: vi.fn(async () => {}),
      revealInOS: vi.fn(async () => {}),
      openFolder: vi.fn(async () => {}),
      onHostEvent: () => () => {},
    };

    setBridgeForTest(mockBridge);
    await useRepoStore.getState().init();

    const seqAfterLoad = useRepoStore.getState().hunkNavSeq;
    useRepoStore.getState().stepHunk(1);
    expect(useRepoStore.getState().activeHunkIndex).toBe(0);
    expect(useRepoStore.getState().hunkNavSeq).toBe(seqAfterLoad + 1);

    await useRepoStore.getState().requestSelectFile('two.ts');
    expect(useRepoStore.getState().activeHunkIndex).toBe(0);
    expect(useRepoStore.getState().hunkNavSeq).toBeGreaterThan(seqAfterLoad + 1);

    // Cross-file auto-advance on F7 (autoAdvanceFile = true) wraps from last hunk of two.ts to one.ts
    useRepoStore.getState().stepHunk(1, true);
    await new Promise((r) => setTimeout(r, 20));
    expect(useRepoStore.getState().selectedPath).toBe('one.ts');
  });

  it('guards toggleHunkStage when there are unsaved changes and allows staging once clean', async () => {
    const stageHunkMock = vi.fn(async () => {});
    const mockBridge: GitBridge = {
      request: vi.fn(async () => []) as unknown as GitBridge['request'],
      onSnapshot: vi.fn(() => () => {}),
      listRepos: vi.fn(async () => [{ repoRoot: '/repo', repoName: 'repo' }]),
      getRepoStatus: vi.fn(async () => makeStatus('/repo', ['one.ts'])),
      loadFileDiff: vi.fn(async (_r, p) => makeDiff(p)),
      stageFiles: vi.fn(async () => {}),
      loadMergeConflict: vi.fn(async (_r, p) => ({
        path: p,
        conflictCode: 'UU',
        kind: 'text' as const,
        baseContent: '',
        leftContent: '',
        rightContent: '',
        initialResultContent: '',
        leftLabel: 'Yours',
        rightLabel: 'Theirs',
        leftExists: true,
        rightExists: true,
        leftSize: 0,
        rightSize: 0,
        lineEnding: '\n' as const,
        hunks: [],
      })),
      resolveMergeConflict: vi.fn(async () => {}),
      resolveConflictUsingSide: vi.fn(async () => {}),
      unstageFiles: vi.fn(async () => {}),
      stageHunk: stageHunkMock,
      unstageHunk: vi.fn(async () => {}),
      discardFile: vi.fn(async () => {}),
      discardFiles: vi.fn(async () => {}),
      addToGitignore: vi.fn(async (_r, p) => ({ added: true, pattern: p })),
      commit: vi.fn(async () => ({ hash: '1234567' })),
      commitAndPush: vi.fn(async () => ({ hash: '1234567' })),
      getLastCommitMessage: vi.fn(async () => ''),
      getRecentCommitMessages: vi.fn(async () => []),
      suggestCommitMessage: vi.fn(async () => ({
        message: 'feat: suggested commit',
        source: 'heuristic' as const,
        scope: 'workingTree' as const,
        fileCount: 1,
      })),
      writeWorkingFile: vi.fn(async () => {}),
      listBranches: vi.fn(async () => []),
      createBranch: vi.fn(async () => {}),
      fetch: vi.fn(async () => {}),
      getGitLog: vi.fn(async () => ({ commits: [], hasMore: false })),
      getCommitDetail: vi.fn(async (_r, h) => ({
        hash: h,
        shortHash: h.slice(0, 7),
        parents: [],
        authorName: 'Dev',
        authorEmail: 'dev@example.com',
        dateIso: '2026-12-11T00:00:00Z',
        subject: 'commit',
        body: '',
        refs: [],
        files: [],
      })),
      loadCommitFileDiff: vi.fn(async (_r, _h, _p, filePath) => makeDiff(filePath)),
      loadCompareWithLocalDiff: vi.fn(async (_r, _h, filePath) => makeDiff(filePath)),
      loadCompareWithBranchDiff: vi.fn(async (_r, _b, filePath) => makeDiff(filePath)),
      listStashes: vi.fn(async () => []),
      createStash: vi.fn(async () => {}),
      getStashFiles: vi.fn(async () => []),
      loadStashFileDiff: vi.fn(async (_r, _s, filePath) => makeDiff(filePath)),
      getRebasePlan: vi.fn(async () => []),
      runInteractiveRebase: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      continueRebase: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      abortRebase: vi.fn(async () => {}),
      getFileBlame: vi.fn(async () => []),
      continueGitOperation: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      skipGitOperation: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      abortGitOperation: vi.fn(async () => {}),
      resetToCommit: vi.fn(async () => {}),
      checkoutCommit: vi.fn(async () => {}),
      createBranchAtCommit: vi.fn(async () => {}),
      openGitLogPanel: vi.fn(async () => {}),
      openStashPanel: vi.fn(async () => {}),
      openInEditor: vi.fn(async () => {}),
      openFileDiff: vi.fn(async () => {}),
      revealSidebar: vi.fn(async () => {}),
      revealInOS: vi.fn(async () => {}),
      openFolder: vi.fn(async () => {}),
      onHostEvent: () => () => {},
    };

    setBridgeForTest(mockBridge);
    await useRepoStore.getState().init();

    useRepoStore.getState().updateDraftContent('unsaved edit\n');
    await useRepoStore.getState().toggleHunkStage(0, true);
    expect(stageHunkMock).not.toHaveBeenCalled();
    expect(useRepoStore.getState().toast?.text).toContain('Save the file');

    await useRepoStore.getState().saveDraft();
    await useRepoStore.getState().toggleHunkStage(0, true);
    expect(stageHunkMock).toHaveBeenCalledWith('/repo', 'one.ts', 0, 'none', undefined, undefined);
  });

  it('performs flicker-free background refresh without resetting hunkNavSeq on same file', async () => {
    let hostListener: ((e: HostEventEnvelope) => void) | null = null;
    let rightText = 'b\n';
    const loadFileDiffMock = vi.fn(async (_r: string, p: string) => ({
      ...makeDiff(p),
      rightContent: rightText,
    }));

    const mockBridge: GitBridge = {
      request: vi.fn(async () => []) as unknown as GitBridge['request'],
      onSnapshot: vi.fn(() => () => {}),
      listRepos: vi.fn(async () => [{ repoRoot: '/repo', repoName: 'repo' }]),
      getRepoStatus: vi.fn(async () => makeStatus('/repo', ['one.ts'])),
      loadFileDiff: loadFileDiffMock,
      stageFiles: vi.fn(async () => {}),
      loadMergeConflict: vi.fn(async (_r, p) => ({
        path: p,
        conflictCode: 'UU',
        kind: 'text' as const,
        baseContent: '',
        leftContent: '',
        rightContent: '',
        initialResultContent: '',
        leftLabel: 'Yours',
        rightLabel: 'Theirs',
        leftExists: true,
        rightExists: true,
        leftSize: 0,
        rightSize: 0,
        lineEnding: '\n' as const,
        hunks: [],
      })),
      resolveMergeConflict: vi.fn(async () => {}),
      resolveConflictUsingSide: vi.fn(async () => {}),
      unstageFiles: vi.fn(async () => {}),
      stageHunk: vi.fn(async () => {}),
      unstageHunk: vi.fn(async () => {}),
      discardFile: vi.fn(async () => {}),
      discardFiles: vi.fn(async () => {}),
      addToGitignore: vi.fn(async (_r, p) => ({ added: true, pattern: p })),
      commit: vi.fn(async () => ({ hash: '1234567' })),
      commitAndPush: vi.fn(async () => ({ hash: '1234567' })),
      getLastCommitMessage: vi.fn(async () => ''),
      getRecentCommitMessages: vi.fn(async () => []),
      suggestCommitMessage: vi.fn(async () => ({
        message: 'feat: suggested commit',
        source: 'heuristic' as const,
        scope: 'workingTree' as const,
        fileCount: 1,
      })),
      writeWorkingFile: vi.fn(async () => {}),
      listBranches: vi.fn(async () => []),
      createBranch: vi.fn(async () => {}),
      fetch: vi.fn(async () => {}),
      getGitLog: vi.fn(async () => ({ commits: [], hasMore: false })),
      getCommitDetail: vi.fn(async (_r, h) => ({
        hash: h,
        shortHash: h.slice(0, 7),
        parents: [],
        authorName: 'Dev',
        authorEmail: 'dev@example.com',
        dateIso: '2026-12-11T00:00:00Z',
        subject: 'commit',
        body: '',
        refs: [],
        files: [],
      })),
      loadCommitFileDiff: vi.fn(async (_r, _h, _p, filePath) => makeDiff(filePath)),
      loadCompareWithLocalDiff: vi.fn(async (_r, _h, filePath) => makeDiff(filePath)),
      loadCompareWithBranchDiff: vi.fn(async (_r, _b, filePath) => makeDiff(filePath)),
      listStashes: vi.fn(async () => []),
      createStash: vi.fn(async () => {}),
      getStashFiles: vi.fn(async () => []),
      loadStashFileDiff: vi.fn(async (_r, _s, filePath) => makeDiff(filePath)),
      getRebasePlan: vi.fn(async () => []),
      runInteractiveRebase: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      continueRebase: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      abortRebase: vi.fn(async () => {}),
      getFileBlame: vi.fn(async () => []),
      continueGitOperation: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      skipGitOperation: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      abortGitOperation: vi.fn(async () => {}),
      resetToCommit: vi.fn(async () => {}),
      checkoutCommit: vi.fn(async () => {}),
      createBranchAtCommit: vi.fn(async () => {}),
      openGitLogPanel: vi.fn(async () => {}),
      openStashPanel: vi.fn(async () => {}),
      openInEditor: vi.fn(async () => {}),
      openFileDiff: vi.fn(async () => {}),
      revealSidebar: vi.fn(async () => {}),
      revealInOS: vi.fn(async () => {}),
      openFolder: vi.fn(async () => {}),
      onHostEvent: (cb) => {
        hostListener = cb;
        return () => {
          hostListener = null;
        };
      },
    };

    setBridgeForTest(mockBridge);
    await useRepoStore.getState().init();

    const prevDoc = useRepoStore.getState().diffDoc;
    const seqBefore = useRepoStore.getState().hunkNavSeq;

    // 1. Unchanged background refreshRequested → skips diffDoc replacement & preserves hunkNavSeq
    hostListener!({ event: 'refreshRequested' });
    await new Promise((r) => setTimeout(r, 20));
    expect(useRepoStore.getState().diffDoc).toBe(prevDoc);
    expect(useRepoStore.getState().hunkNavSeq).toBe(seqBefore);

    // 2. Changed content on background refreshRequested → updates diffDoc WITHOUT changing hunkNavSeq
    rightText = 'updated line\n';
    hostListener!({ event: 'refreshRequested' });
    await new Promise((r) => setTimeout(r, 20));
    expect(useRepoStore.getState().diffDoc?.rightContent).toBe('updated line\n');
    expect(useRepoStore.getState().hunkNavSeq).toBe(seqBefore);
  });

  it('in sidebar surface mode: skips loadFileDiff on refresh and delegates file clicks to openFileDiff', async () => {
    const loadFileDiffMock = vi.fn(async (_r: string, p: string) => makeDiff(p));
    const openFileDiffMock = vi.fn(async () => {});
    const mockBridge: GitBridge = {
      request: vi.fn(async () => []) as unknown as GitBridge['request'],
      onSnapshot: vi.fn(() => () => {}),
      listRepos: vi.fn(async () => [{ repoRoot: '/repo', repoName: 'repo' }]),
      getRepoStatus: vi.fn(async () => makeStatus('/repo', ['one.ts', 'two.ts'])),
      loadFileDiff: loadFileDiffMock,
      stageFiles: vi.fn(async () => {}),
      loadMergeConflict: vi.fn(async (_r, p) => ({
        path: p,
        conflictCode: 'UU',
        kind: 'text' as const,
        baseContent: '',
        leftContent: '',
        rightContent: '',
        initialResultContent: '',
        leftLabel: 'Yours',
        rightLabel: 'Theirs',
        leftExists: true,
        rightExists: true,
        leftSize: 0,
        rightSize: 0,
        lineEnding: '\n' as const,
        hunks: [],
      })),
      resolveMergeConflict: vi.fn(async () => {}),
      resolveConflictUsingSide: vi.fn(async () => {}),
      unstageFiles: vi.fn(async () => {}),
      stageHunk: vi.fn(async () => {}),
      unstageHunk: vi.fn(async () => {}),
      discardFile: vi.fn(async () => {}),
      discardFiles: vi.fn(async () => {}),
      addToGitignore: vi.fn(async (_r, p) => ({ added: true, pattern: p })),
      commit: vi.fn(async () => ({ hash: '1234567' })),
      commitAndPush: vi.fn(async () => ({ hash: '1234567' })),
      getLastCommitMessage: vi.fn(async () => ''),
      getRecentCommitMessages: vi.fn(async () => []),
      suggestCommitMessage: vi.fn(async () => ({
        message: 'feat: suggested commit',
        source: 'heuristic' as const,
        scope: 'workingTree' as const,
        fileCount: 1,
      })),
      writeWorkingFile: vi.fn(async () => {}),
      listBranches: vi.fn(async () => []),
      createBranch: vi.fn(async () => {}),
      fetch: vi.fn(async () => {}),
      getGitLog: vi.fn(async () => ({ commits: [], hasMore: false })),
      getCommitDetail: vi.fn(async (_r, h) => ({
        hash: h,
        shortHash: h.slice(0, 7),
        parents: [],
        authorName: 'Dev',
        authorEmail: 'dev@example.com',
        dateIso: '2026-12-11T00:00:00Z',
        subject: 'commit',
        body: '',
        refs: [],
        files: [],
      })),
      loadCommitFileDiff: vi.fn(async (_r, _h, _p, filePath) => makeDiff(filePath)),
      loadCompareWithLocalDiff: vi.fn(async (_r, _h, filePath) => makeDiff(filePath)),
      loadCompareWithBranchDiff: vi.fn(async (_r, _b, filePath) => makeDiff(filePath)),
      listStashes: vi.fn(async () => []),
      createStash: vi.fn(async () => {}),
      getStashFiles: vi.fn(async () => []),
      loadStashFileDiff: vi.fn(async (_r, _s, filePath) => makeDiff(filePath)),
      getRebasePlan: vi.fn(async () => []),
      runInteractiveRebase: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      continueRebase: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      abortRebase: vi.fn(async () => {}),
      getFileBlame: vi.fn(async () => []),
      continueGitOperation: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      skipGitOperation: vi.fn(async () => ({ status: 'completed' as const, message: 'ok' })),
      abortGitOperation: vi.fn(async () => {}),
      resetToCommit: vi.fn(async () => {}),
      checkoutCommit: vi.fn(async () => {}),
      createBranchAtCommit: vi.fn(async () => {}),
      openGitLogPanel: vi.fn(async () => {}),
      openStashPanel: vi.fn(async () => {}),
      openInEditor: vi.fn(async () => {}),
      openFileDiff: openFileDiffMock,
      revealSidebar: vi.fn(async () => {}),
      revealInOS: vi.fn(async () => {}),
      openFolder: vi.fn(async () => {}),
      onHostEvent: () => () => {},
    };

    setBridgeForTest(mockBridge);
    useRepoStore.getState().setSurface('sidebar');
    await useRepoStore.getState().init();

    expect(loadFileDiffMock).not.toHaveBeenCalled();

    await useRepoStore.getState().requestSelectFile('two.ts');
    expect(useRepoStore.getState().selectedPath).toBe('two.ts');
    expect(openFileDiffMock).toHaveBeenCalledWith('/repo', 'two.ts');
    expect(loadFileDiffMock).not.toHaveBeenCalled();
  });
});
