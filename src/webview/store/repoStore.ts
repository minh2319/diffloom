import { create } from 'zustand';
import { describeShortcut } from '../lib/platform';
import { computeDiff } from '../../shared/diffEngine';
import { annotateHunkStageStates } from '../../shared/hunkPatch';
import type {
  BlameLineInfo,
  BranchListItem,
  CommitDetail,
  CommitFileChange,
  DiffDocument,
  DiscardTarget,
  FileChange,
  GitLogCommit,
  GitLogQuery,
  GitStashEntry,
  HunkBaseline,
  LineSelection,
  MergeDocument,
  RebasePlanItem,
  RebaseRunResult,
  RepoInfo,
  RepoStatus,
  WhitespaceMode,
} from '../../shared/protocol';
import { committedRange } from '../../shared/linePatch';
import { BridgeError, createVsCodeBridge, type GitBridge, type SnapshotNotice } from '../bridge/vscodeBridge';
import { pruneMergeProgress } from '../lib/mergeProgress';
import { changedPreferences, readPreferences } from '../lib/preferences';

export type DiffViewMode = 'sideBySide' | 'unified';
export type WebviewSurface = 'sidebar' | 'diff';
export type MainWorkspaceTab = 'diff' | 'log' | 'stash' | 'recovery';
export type ThemePreference = 'auto' | 'dark' | 'light';

export interface UndoOffer {
  repoRoot: string;
  id: string;
  /** Put back into the commit box when a commit is undone */
  commitMessage?: string;
}

export interface ToastMessage {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
  detail?: string;
  undo?: UndoOffer;
}

interface RepoStoreState {
  surface: WebviewSurface;
  activeTab: MainWorkspaceTab;
  repos: RepoInfo[];
  activeRepoRoot: string | null;
  status: RepoStatus | null;
  selectedPath: string | null;
  diffDoc: DiffDocument | null;
  mergeDoc: MergeDocument | null;
  resolvingConflict: boolean;
  savedRightContent: string;
  draftRightContent: string;
  hasUnsavedChanges: boolean;
  viewMode: DiffViewMode;
  whitespaceMode: WhitespaceMode;
  flatMode: boolean;
  filter: string;
  commitMessage: string;
  amend: boolean;
  commitError: string | null;
  committing: boolean;
  suggestingCommit: boolean;
  activeHunkIndex: number;
  hunkNavSeq: number;
  pendingSwitchPath: string | null;
  /** Set when switching repo waits for the user to save or discard unsaved edits */
  pendingSwitchRepo: string | null;
  /** What to do once the user saved or discarded the Compare with Local draft */
  pendingCompareLeave: { target: string; run: () => Promise<void> } | null;
  /** Set when saving was refused because the file changed on disk after it was opened */
  saveConflictPath: string | null;
  saveConflictSource: 'diff' | 'compareLocal';
  toast: ToastMessage | null;
  loadingRepos: boolean;
  loadingDiff: boolean;
  savingFile: boolean;
  error: string | null;

  branches: BranchListItem[];
  loadingBranches: boolean;
  recentCommitMessages: string[];
  remoteBusy: 'fetch' | 'pull' | 'push' | null;
  collapseUnchanged: boolean;
  expandedFoldIds: string[];
  codeFontSize: number;
  themePreference: ThemePreference;
  compareBranch: string | null;
  annotateEnabled: boolean;
  blameLines: BlameLineInfo[];
  blameLoading: boolean;
  operationBusy: boolean;

  // Git Log & Branch Graph state
  logCommits: GitLogCommit[];
  logHasMore: boolean;
  logLoading: boolean;
  logQuery: GitLogQuery;
  selectedCommitHash: string | null;
  commitDetail: CommitDetail | null;
  commitDetailLoading: boolean;
  selectedCommitFile: CommitFileChange | null;
  commitDiffMode: 'commit' | 'compareLocal';
  commitDiffDoc: DiffDocument | null;
  /** Unsaved text in Compare with Local, and the disk content it started from */
  compareDraft: string | null;
  compareSavedContent: string;
  compareDirty: boolean;
  commitDiffLoading: boolean;
  logActionBusy: boolean;

  // Stash / Shelf state
  stashes: GitStashEntry[];
  stashesLoading: boolean;
  selectedStashRef: string | null;
  stashFiles: CommitFileChange[];
  selectedStashFile: CommitFileChange | null;
  stashDiffDoc: DiffDocument | null;
  stashDiffLoading: boolean;
  stashBusy: boolean;

  init: () => Promise<void>;
  selectRepo: (repoRoot: string) => Promise<void>;
  refreshStatus: (preserveSelection?: boolean, background?: boolean) => Promise<void>;
  requestSelectFile: (relPath: string) => Promise<void>;
  confirmSwitchFile: (action: 'save' | 'discard' | 'cancel') => Promise<void>;
  updateDraftContent: (nextRight: string) => void;
  markDraftDirty: () => void;
  saveDraft: (overwrite?: boolean) => Promise<boolean>;
  resolveSaveConflict: (action: 'overwrite' | 'reload' | 'cancel') => Promise<void>;
  toggleStagePaths: (paths: string[], stage: boolean) => Promise<void>;
  toggleHunkStage: (hunkIndex: number, stage: boolean) => Promise<void>;
  applySelectedLines: (action: 'stage' | 'unstage', selection: LineSelection) => Promise<void>;
  discardActiveFile: () => Promise<void>;
  discardFiles: (items: DiscardTarget[], label?: string) => Promise<void>;
  addToGitignore: (pattern: string) => Promise<void>;
  resolveMergeConflict: (content: string, deleteFile?: boolean) => Promise<boolean>;
  resolveConflictUsingSide: (relPath: string, side: 'ours' | 'theirs') => Promise<void>;
  submitCommit: () => Promise<void>;
  submitCommitAndPush: () => Promise<void>;
  toggleAmend: (checked: boolean) => Promise<void>;
  setCommitMessage: (msg: string) => void;
  setFilter: (filter: string) => void;
  setFlatMode: (flat: boolean) => void;
  setViewMode: (mode: DiffViewMode) => void;
  setWhitespaceMode: (mode: WhitespaceMode) => Promise<void>;
  setActiveHunkIndex: (idx: number) => void;
  stepHunk: (delta: 1 | -1, autoAdvanceFile?: boolean) => void;
  setCompareBranch: (branch: string | null) => Promise<void>;
  setThemePreference: (pref: ThemePreference) => void;
  loadBranches: () => Promise<void>;
  loadRecentCommitMessages: () => Promise<void>;
  suggestCommitMessage: () => Promise<void>;
  createBranch: (name: string) => Promise<boolean>;
  runFetch: () => Promise<void>;
  setCollapseUnchanged: (val: boolean) => void;
  expandFoldRegion: (id: string) => void;
  adjustCodeFontSize: (delta: number) => void;
  setSurface: (surface: WebviewSurface) => void;
  setActiveTab: (tab: MainWorkspaceTab, pathFilter?: string) => void;
  openGitLogPanel: (pathFilter?: string) => Promise<void>;
  openStashPanel: () => Promise<void>;
  openRecoveryPanel: () => Promise<void>;
  /** With `keepPages`, as many commits as are shown now are loaded again */
  loadGitLog: (reset?: boolean, keepPages?: boolean) => Promise<void>;
  setLogQuery: (patch: Partial<GitLogQuery>) => void;
  /** Shows the commits that changed the selected lines of the open file */
  showLineHistory: (selection: LineSelection) => void;
  selectCommit: (hash: string) => Promise<void>;
  selectCommitFile: (file: CommitFileChange, mode?: 'commit' | 'compareLocal') => Promise<void>;
  closeCommitDiff: () => void;
  runCommitAction: (
    action: 'cherryPick' | 'revert' | 'checkout' | 'resetSoft' | 'resetMixed' | 'resetHard',
    hash: string,
  ) => Promise<void>;
  createBranchAtCommit: (name: string, hash: string) => Promise<boolean>;
  setCompareDraft: (content: string) => void;
  markCompareDirty: () => void;
  saveCompareLocalContent: (overwrite?: boolean) => Promise<boolean>;
  loadStashes: () => Promise<void>;
  createStash: (message: string, includeUntracked: boolean, paths?: string[]) => Promise<boolean>;
  selectStash: (stashRef: string) => Promise<void>;
  selectStashFile: (file: CommitFileChange) => Promise<void>;
  applyStash: (stashRef: string) => Promise<void>;
  popStash: (stashRef: string) => Promise<void>;
  dropStash: (stashRef: string) => Promise<void>;
  getRebasePlan: (ontoHash: string) => Promise<RebasePlanItem[]>;
  runInteractiveRebase: (ontoHash: string, items: RebasePlanItem[]) => Promise<RebaseRunResult | null>;
  continueRebase: () => Promise<void>;
  abortRebase: () => Promise<void>;
  toggleAnnotate: () => Promise<void>;
  loadBlameForActiveFile: () => Promise<void>;
  openCommitInLog: (hash: string) => Promise<void>;
  continueOperation: () => Promise<void>;
  skipOperation: () => Promise<void>;
  abortOperation: () => Promise<void>;
  openActiveInEditor: (line?: number) => Promise<void>;
  openFileInEditor: (relPath: string, line?: number) => Promise<void>;
  revealInOS: (relPath: string) => Promise<void>;
  revealSidebar: () => Promise<void>;
  openFolder: () => Promise<void>;
  showToast: (kind: ToastMessage['kind'], text: string, detail?: string) => void;
  dismissToast: () => void;
}

let bridgeInstance: GitBridge | null = null;
export function getBridge(): GitBridge {
  if (!bridgeInstance) {
    bridgeInstance = createVsCodeBridge();
  }
  return bridgeInstance;
}

let toastCounter = 1;
/** Set just before the action it belongs to reports its result */
let latestSnapshot: (SnapshotNotice & { at: number }) | null = null;

function makeToast(kind: ToastMessage['kind'], text: string, detail?: string): ToastMessage {
  const toast: ToastMessage = { id: toastCounter++, kind, text, detail };
  if (latestSnapshot && kind !== 'error') {
    const { repoRoot, id, at } = latestSnapshot;
    latestSnapshot = null;
    if (Date.now() - at < 5000) {
      if (id) {
        toast.undo = { repoRoot, id };
      } else {
        toast.detail = 'DiffLoom could not store a recovery point, so there is no Undo for this.';
      }
    }
  }
  return toast;
}

function withCommitMessage(toast: ToastMessage, commitMessage: string): ToastMessage {
  return toast.undo ? { ...toast, undo: { ...toast.undo, commitMessage } } : toast;
}

export function formatError(err: unknown): { text: string; detail?: string } {
  if (err instanceof BridgeError) {
    return { text: err.message, detail: err.stderr };
  }
  return { text: err instanceof Error ? err.message : String(err) };
}

function isFileChangedError(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 'FILE_CHANGED';
}

function isMergeDocEqual(a: MergeDocument, b: MergeDocument): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const NO_COMMIT_DIFF = {
  selectedCommitFile: null,
  commitDiffDoc: null,
  compareDraft: null,
  compareSavedContent: '',
  compareDirty: false,
};

/** Recomputes a diff after its right side was edited */
function withRightContent(
  doc: DiffDocument,
  right: string,
  whitespaceMode: WhitespaceMode,
): DiffDocument {
  const next = computeDiff(doc.leftContent, right, {
    path: doc.path,
    origPath: doc.origPath,
    whitespaceMode,
    editable: doc.editable,
    leftSize: doc.leftSize,
    rightSize: right.length,
  });
  next.lineEnding = doc.lineEnding;
  next.indexContent = doc.indexContent;
  if (doc.indexContent !== undefined) {
    next.hunks = annotateHunkStageStates(
      next.leftContent,
      doc.indexContent,
      next.rightContent,
      next.hunks,
      whitespaceMode,
    );
  }
  return next;
}

/** A file opened on purpose (e.g. from the editor) although git lists no change for it */
let openCleanPath: string | null = null;

function cleanFile(path: string): FileChange {
  return {
    path,
    indexStatus: ' ',
    worktreeStatus: ' ',
    stageState: 'unstaged',
    displayStatus: 'modified',
  };
}

let hostEventsBound = false;
let preferencesLoaded = false;
let initializingRepos = false;
let pendingFocusDuringInit: { repoRoot: string; path: string } | null = null;
let pendingTabDuringInit: { tab: MainWorkspaceTab; repoRoot?: string; pathFilter?: string } | null =
  null;
let refreshInFlight = false;
let refreshQueued: { preserveSelection: boolean; background: boolean } | null = null;

function isDiffDocEqual(a: DiffDocument | null, b: DiffDocument): boolean {
  if (!a || a.kind !== b.kind || a.path !== b.path || a.origPath !== b.origPath) {
    return false;
  }
  if (
    a.leftContent !== b.leftContent ||
    a.rightContent !== b.rightContent ||
    a.indexContent !== b.indexContent ||
    a.editable !== b.editable ||
    a.hunks.length !== b.hunks.length
  ) {
    return false;
  }
  for (let i = 0; i < a.hunks.length; i++) {
    if (a.hunks[i].stageState !== b.hunks[i].stageState) {
      return false;
    }
  }
  return true;
}

export function setBridgeForTest(bridge: GitBridge | null): void {
  bridgeInstance = bridge;
  hostEventsBound = false;
}

export function resetRepoStoreForTest(): void {
  bridgeInstance = null;
  hostEventsBound = false;
  preferencesLoaded = false;
  latestSnapshot = null;
  initializingRepos = false;
  pendingFocusDuringInit = null;
  pendingTabDuringInit = null;
  refreshInFlight = false;
  refreshQueued = null;
  openCleanPath = null;
  useRepoStore.setState({
    surface: 'diff',
    activeTab: 'diff',
    repos: [],
    activeRepoRoot: null,
    status: null,
    selectedPath: null,
    diffDoc: null,
    mergeDoc: null,
    resolvingConflict: false,
    savedRightContent: '',
    draftRightContent: '',
    hasUnsavedChanges: false,
    viewMode: 'sideBySide',
    whitespaceMode: 'none',
    flatMode: false,
    filter: '',
    commitMessage: '',
    amend: false,
    commitError: null,
    committing: false,
    suggestingCommit: false,
    activeHunkIndex: 0,
    hunkNavSeq: 0,
    pendingSwitchPath: null,
    pendingSwitchRepo: null,
    pendingCompareLeave: null,
    saveConflictPath: null,
    saveConflictSource: 'diff',
    toast: null,
    loadingRepos: true,
    loadingDiff: false,
    savingFile: false,
    error: null,
    branches: [],
    loadingBranches: false,
    recentCommitMessages: [],
    remoteBusy: null,
    collapseUnchanged: false,
    expandedFoldIds: [],
    codeFontSize: 13,
    themePreference: 'auto',
    compareBranch: null,
    annotateEnabled: false,
    blameLines: [],
    blameLoading: false,
    operationBusy: false,
    logCommits: [],
    logHasMore: false,
    logLoading: false,
    logQuery: { search: '', branch: '--all', author: '', path: '', limit: 200 },
    selectedCommitHash: null,
    commitDetail: null,
    commitDetailLoading: false,
    selectedCommitFile: null,
    commitDiffMode: 'commit',
    commitDiffDoc: null,
    compareDraft: null,
    compareSavedContent: '',
    compareDirty: false,
    commitDiffLoading: false,
    logActionBusy: false,
    stashes: [],
    stashesLoading: false,
    selectedStashRef: null,
    stashFiles: [],
    selectedStashFile: null,
    stashDiffDoc: null,
    stashDiffLoading: false,
    stashBusy: false,
  });
}

export const useRepoStore = create<RepoStoreState>((set, get) => {
  function fetchFileDiff(repoRoot: string, file: FileChange): Promise<DiffDocument> {
    const { compareBranch, whitespaceMode } = get();
    return compareBranch
      ? getBridge().loadCompareWithBranchDiff(repoRoot, compareBranch, file.path, whitespaceMode)
      : getBridge().loadFileDiff(repoRoot, file.path, {
          origPath: file.origPath,
          whitespaceMode,
          isUntracked: file.stageState === 'untracked',
        });
  }

  async function loadSelectedFileDiff(
    repoRoot: string,
    file: FileChange | undefined,
    background = false,
    initialHunkPosition: 'first' | 'last' = 'first',
  ): Promise<void> {
    if (!file) {
      set({
        selectedPath: null,
        diffDoc: null,
        mergeDoc: null,
        savedRightContent: '',
        draftRightContent: '',
        hasUnsavedChanges: false,
        activeHunkIndex: 0,
        expandedFoldIds: [],
        loadingDiff: false,
      });
      return;
    }

    if (file.stageState === 'conflicted') {
      const prevMerge = get().mergeDoc;
      const isSameMerge = prevMerge?.path === file.path;
      if (background && isSameMerge) {
        return;
      }
      set({ selectedPath: file.path, loadingDiff: true });
      try {
        const mergeDoc = await getBridge().loadMergeConflict(repoRoot, file.path);
        if (get().activeRepoRoot !== repoRoot || get().selectedPath !== file.path) {
          return;
        }
        // ThreeWayMergeView resets its choices when mergeDoc is replaced, so keep it if nothing changed
        const openMerge = get().mergeDoc;
        if (openMerge && isMergeDocEqual(openMerge, mergeDoc)) {
          set({ loadingDiff: false });
          return;
        }
        set({
          diffDoc: null,
          mergeDoc,
          savedRightContent: '',
          draftRightContent: '',
          hasUnsavedChanges: false,
          activeHunkIndex: 0,
          loadingDiff: false,
        });
      } catch (err) {
        const formatted = formatError(err);
        if (get().activeRepoRoot === repoRoot && get().selectedPath === file.path) {
          set({
            loadingDiff: false,
            toast: makeToast('error', `Failed to load merge conflict: ${formatted.text}`, formatted.detail),
          });
        }
      }
      return;
    }

    const prevDoc = get().diffDoc;
    const isSameFile = prevDoc?.path === file.path;
    const wasUnsaved = get().hasUnsavedChanges;
    if (!background || !isSameFile) {
      set({ selectedPath: file.path, loadingDiff: true });
    }
    try {
      const doc = await fetchFileDiff(repoRoot, file);
      if (get().activeRepoRoot !== repoRoot || get().selectedPath !== file.path) {
        return;
      }
      // The user started typing while this was loading: their draft wins
      if (isSameFile && !wasUnsaved && get().hasUnsavedChanges) {
        set({ loadingDiff: false });
        return;
      }
      if (background && isSameFile && isDiffDocEqual(get().diffDoc, doc)) {
        set({ loadingDiff: false });
        return;
      }
      const nextHunkIdx = isSameFile
        ? doc.hunks.length === 0
          ? 0
          : Math.min(get().activeHunkIndex, doc.hunks.length - 1)
        : initialHunkPosition === 'last' && doc.hunks.length > 0
          ? doc.hunks.length - 1
          : 0;
      set({
        diffDoc: doc,
        mergeDoc: null,
        savedRightContent: doc.rightContent,
        draftRightContent: doc.rightContent,
        hasUnsavedChanges: false,
        activeHunkIndex: nextHunkIdx,
        hunkNavSeq: isSameFile && background ? get().hunkNavSeq : get().hunkNavSeq + 1,
        expandedFoldIds: !isSameFile ? [] : get().expandedFoldIds,
        blameLines: !isSameFile ? [] : get().blameLines,
        loadingDiff: false,
      });
      if (get().annotateEnabled && (!isSameFile || !background)) {
        void get().loadBlameForActiveFile();
      }
    } catch (err) {
      const formatted = formatError(err);
      if (get().activeRepoRoot === repoRoot && get().selectedPath === file.path) {
        set({
          selectedPath: get().diffDoc?.path ?? null,
          loadingDiff: false,
          toast: makeToast('error', `Failed to load diff: ${formatted.text}`, formatted.detail),
        });
      }
    }
  }

  function findFile(path: string): FileChange | undefined {
    const listed = get().status?.files.find((f) => f.path === path);
    return listed ?? (path === openCleanPath ? cleanFile(path) : undefined);
  }

  async function openFile(repoRoot: string, path: string): Promise<void> {
    const isListed = get().status?.files.some((f) => f.path === path);
    openCleanPath = isListed ? null : path;
    await loadSelectedFileDiff(repoRoot, findFile(path));
  }

  async function loadCommitDiff(
    file: CommitFileChange,
    mode: 'commit' | 'compareLocal',
    background: boolean,
  ): Promise<void> {
    const { activeRepoRoot, commitDetail, whitespaceMode } = get();
    if (!activeRepoRoot || !commitDetail) {
      return;
    }
    const isStale = () =>
      get().activeRepoRoot !== activeRepoRoot ||
      get().commitDetail?.hash !== commitDetail.hash ||
      get().selectedCommitFile?.path !== file.path ||
      get().commitDiffMode !== mode;
    try {
      const doc =
        mode === 'compareLocal'
          ? await getBridge().loadCompareWithLocalDiff(
              activeRepoRoot,
              commitDetail.hash,
              file.path,
              whitespaceMode,
            )
          : await getBridge().loadCommitFileDiff(
              activeRepoRoot,
              commitDetail.hash,
              commitDetail.parents[0],
              file.path,
              file.origPath,
              whitespaceMode,
            );
      if (isStale()) {
        return;
      }
      if (background && (get().compareDirty || isDiffDocEqual(get().commitDiffDoc, doc))) {
        return;
      }
      set({
        commitDiffDoc: doc,
        commitDiffLoading: false,
        compareDraft: null,
        compareSavedContent: doc.rightContent,
        compareDirty: false,
      });
    } catch (err) {
      if (isStale()) {
        return;
      }
      const formatted = formatError(err);
      set({
        commitDiffLoading: false,
        toast: makeToast('error', `Failed to load file diff: ${formatted.text}`, formatted.detail),
      });
    }
  }

  /** Asks before an unsaved Compare with Local draft is left behind. True if the caller must stop. */
  function askBeforeLeavingDraft(target: string, run: () => Promise<void>): boolean {
    if (!get().compareDirty) {
      return false;
    }
    set({ pendingCompareLeave: { target, run } });
    return true;
  }

  /** Stages or unstages part of the open diff, which must still match what is on disk. */
  async function changeIndex(
    run: (repoRoot: string, doc: DiffDocument, expected?: HunkBaseline) => Promise<unknown>,
  ): Promise<void> {
    const { activeRepoRoot, diffDoc, hasUnsavedChanges } = get();
    if (hasUnsavedChanges) {
      set({ toast: makeToast('info', `Save the file (${describeShortcut('Mod+S')}) before staging parts of it.`) });
      return;
    }
    if (!activeRepoRoot || !diffDoc) {
      return;
    }
    const expected =
      diffDoc.indexContent === undefined
        ? undefined
        : {
            head: diffDoc.leftContent,
            index: diffDoc.indexContent,
            working: diffDoc.rightContent,
          };
    try {
      await run(activeRepoRoot, diffDoc, expected);
      await get().refreshStatus(true);
    } catch (err) {
      if (isFileChangedError(err)) {
        await get().refreshStatus(true);
        set({
          toast: makeToast(
            'info',
            `${diffDoc.path} changed since this diff was shown. The diff is now up to date, please pick the change again.`,
          ),
        });
        return;
      }
      const formatted = formatError(err);
      set({ toast: makeToast('error', `Could not change the commit: ${formatted.text}`, formatted.detail) });
    }
  }

  async function changeStash(
    type: 'applyStash' | 'popStash' | 'dropStash',
    stashRef: string,
  ): Promise<void> {
    const repoRoot = get().activeRepoRoot;
    if (!repoRoot || get().stashBusy) {
      return;
    }
    set({ stashBusy: true });
    try {
      const result = await getBridge().request<RebaseRunResult | null>({
        type,
        repoRoot,
        stashRef,
        expectedHash: get().stashes.find((s) => s.ref === stashRef)?.hash,
      });
      const isConflict = result?.status === 'conflict';
      set({
        toast: makeToast(isConflict ? 'info' : 'success', result?.message ?? `Dropped ${stashRef}`),
        ...(isConflict ? { activeTab: 'diff' as const } : {}),
      });
    } catch (err) {
      const formatted = formatError(err);
      set({ toast: makeToast('error', `Stash action failed: ${formatted.text}`, formatted.detail) });
    }
    set({ stashBusy: false });
    await get().refreshStatus(true);
    await get().loadStashes();
  }

  return {
    surface: 'diff',
    activeTab: 'diff',
    repos: [],
    activeRepoRoot: null,
    status: null,
    selectedPath: null,
    diffDoc: null,
    mergeDoc: null,
    resolvingConflict: false,
    savedRightContent: '',
    draftRightContent: '',
    hasUnsavedChanges: false,
    viewMode: 'sideBySide',
    whitespaceMode: 'none',
    flatMode: false,
    filter: '',
    commitMessage: '',
    amend: false,
    commitError: null,
    committing: false,
    suggestingCommit: false,
    activeHunkIndex: 0,
    hunkNavSeq: 0,
    pendingSwitchPath: null,
    pendingSwitchRepo: null,
    pendingCompareLeave: null,
    saveConflictPath: null,
    saveConflictSource: 'diff',
    toast: null,
    loadingRepos: true,
    loadingDiff: false,
    savingFile: false,
    error: null,

    branches: [],
    loadingBranches: false,
    recentCommitMessages: [],
    remoteBusy: null,
    collapseUnchanged: false,
    expandedFoldIds: [],
    codeFontSize: 13,
    themePreference: 'auto',
    compareBranch: null,
    annotateEnabled: false,
    blameLines: [],
    blameLoading: false,
    operationBusy: false,

    logCommits: [],
    logHasMore: false,
    logLoading: false,
    logQuery: { search: '', branch: '--all', author: '', path: '', limit: 200 },
    selectedCommitHash: null,
    commitDetail: null,
    commitDetailLoading: false,
    selectedCommitFile: null,
    commitDiffMode: 'commit',
    commitDiffDoc: null,
    compareDraft: null,
    compareSavedContent: '',
    compareDirty: false,
    commitDiffLoading: false,
    logActionBusy: false,

    stashes: [],
    stashesLoading: false,
    selectedStashRef: null,
    stashFiles: [],
    selectedStashFile: null,
    stashDiffDoc: null,
    stashDiffLoading: false,
    stashBusy: false,

    init: async () => {
      const bridge = getBridge();
      if (!hostEventsBound) {
        hostEventsBound = true;
        bridge.onSnapshot((notice) => {
          latestSnapshot = { ...notice, at: Date.now() };
        });
        bridge.onHostEvent((evt) => {
          if (evt.event === 'focusFile') {
            if (initializingRepos) {
              pendingFocusDuringInit = { repoRoot: evt.repoRoot, path: evt.path };
              return;
            }
            void (async () => {
              set({ activeTab: 'diff' });
              const state = get();
              if (state.activeRepoRoot !== evt.repoRoot) {
                await state.selectRepo(evt.repoRoot);
              } else {
                set({ pendingSwitchRepo: null });
                await state.refreshStatus(true);
              }
              await get().requestSelectFile(evt.path);
            })();
          } else if (evt.event === 'openTab') {
            if (initializingRepos) {
              pendingTabDuringInit = {
                tab: evt.tab,
                repoRoot: evt.repoRoot,
                pathFilter: evt.pathFilter,
              };
              return;
            }
            void (async () => {
              if (evt.repoRoot && get().activeRepoRoot !== evt.repoRoot) {
                await get().selectRepo(evt.repoRoot);
              }
              get().setActiveTab(evt.tab, evt.pathFilter);
            })();
          } else if (evt.event === 'refreshRequested') {
            void get().refreshStatus(true, true);
            if (evt.filesOnly) {
              const { commitDiffMode, selectedCommitFile, compareDirty } = get();
              if (selectedCommitFile && commitDiffMode === 'compareLocal' && !compareDirty) {
                void loadCommitDiff(selectedCommitFile, 'compareLocal', true);
              }
            } else if (get().activeTab === 'log') {
              void get().loadGitLog(true, true);
            } else if (get().activeTab === 'stash') {
              void get().loadStashes();
            }
          }
        });
      }

      initializingRepos = true;
      set({ loadingRepos: true, error: null });
      try {
        const [repos, stored] = await Promise.all([
          bridge.listRepos(),
          preferencesLoaded
            ? null
            : bridge.request({ type: 'loadPreferences' }).catch(() => null),
        ]);
        set(readPreferences(stored));
        preferencesLoaded = true;
        const focusTarget = pendingFocusDuringInit;
        const tabTarget = pendingTabDuringInit;
        pendingFocusDuringInit = null;
        pendingTabDuringInit = null;
        initializingRepos = false;

        if (focusTarget) {
          const hasFocusRepo = repos.some((r) => r.repoRoot === focusTarget.repoRoot);
          const mergedRepos = hasFocusRepo
            ? repos
            : [
                ...repos,
                {
                  repoRoot: focusTarget.repoRoot,
                  repoName: focusTarget.repoRoot.split(/[\\/]/).pop() ?? focusTarget.repoRoot,
                },
              ];
          set({ repos: mergedRepos, activeTab: 'diff', loadingRepos: false });
          await get().selectRepo(focusTarget.repoRoot);
          await get().requestSelectFile(focusTarget.path);
          return;
        }

        if (repos.length === 0) {
          set({ repos: [], activeRepoRoot: null, status: null, loadingRepos: false });
          return;
        }
        set({ repos, loadingRepos: false });
        const initialRepo =
          (tabTarget?.repoRoot
            ? repos.find((r) => r.repoRoot === tabTarget.repoRoot)?.repoRoot
            : undefined) ?? repos[0].repoRoot;
        await get().selectRepo(initialRepo);
        if (tabTarget) {
          get().setActiveTab(tabTarget.tab, tabTarget.pathFilter);
        }
      } catch (err) {
        initializingRepos = false;
        const formatted = formatError(err);
        set({ loadingRepos: false, error: formatted.text });
      }
    },

    selectRepo: async (repoRoot) => {
      if (get().hasUnsavedChanges || get().compareDirty) {
        if (repoRoot !== get().activeRepoRoot) {
          set({ pendingSwitchRepo: repoRoot, pendingSwitchPath: null });
        }
        return;
      }
      openCleanPath = null;
      set({
        activeRepoRoot: repoRoot,
        selectedPath: null,
        diffDoc: null,
        mergeDoc: null,
        resolvingConflict: false,
        hasUnsavedChanges: false,
        commitError: null,
        amend: false,
        branches: [],
        recentCommitMessages: [],
        expandedFoldIds: [],
        compareBranch: null,
        logCommits: [],
        logHasMore: false,
        selectedCommitHash: null,
        commitDetail: null,
        ...NO_COMMIT_DIFF,
        stashes: [],
        selectedStashRef: null,
        stashFiles: [],
        selectedStashFile: null,
        stashDiffDoc: null,
      });
      await get().refreshStatus(false);
      void get().loadRecentCommitMessages();
      if (get().activeTab === 'log') {
        void get().loadGitLog(true);
        void get().loadBranches();
      } else if (get().activeTab === 'stash') {
        void get().loadStashes();
      }
    },

    refreshStatus: async (preserveSelection = true, background = false) => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot) {
        return;
      }
      if (refreshInFlight) {
        refreshQueued = {
          preserveSelection: refreshQueued
            ? refreshQueued.preserveSelection && preserveSelection
            : preserveSelection,
          background: refreshQueued ? refreshQueued.background && background : background,
        };
        return;
      }
      refreshInFlight = true;
      try {
        const status = await getBridge().getRepoStatus(repoRoot);
        if (get().activeRepoRoot !== repoRoot) {
          return;
        }
        const prevPath = preserveSelection ? get().selectedPath : null;
        const nextFile =
          (prevPath ? status.files.find((f) => f.path === prevPath) : undefined) ??
          (prevPath && prevPath === openCleanPath ? cleanFile(prevPath) : undefined) ??
          status.files[0];
        pruneMergeProgress(
          repoRoot,
          status.files.filter((f) => f.stageState === 'conflicted').map((f) => f.path),
        );

        set({
          status,
          error: null,
          amend: status.branch.unborn ? false : get().amend,
        });

        // Sidebar surface does not render DiffWorkspace, so skip loading file diff
        if (get().surface === 'sidebar') {
          set({ selectedPath: nextFile ? nextFile.path : null });
          return;
        }

        // Do not clobber unsaved edits, even if the open file is no longer listed as changed
        if (prevPath && get().hasUnsavedChanges) {
          return;
        }
        await loadSelectedFileDiff(repoRoot, nextFile, background);
      } catch (err) {
        const formatted = formatError(err);
        set({
          error: formatted.text,
          toast: makeToast('error', formatted.text, formatted.detail),
        });
      } finally {
        refreshInFlight = false;
        if (refreshQueued) {
          const next = refreshQueued;
          refreshQueued = null;
          void get().refreshStatus(next.preserveSelection, next.background);
        }
      }
    },

    requestSelectFile: async (relPath) => {
      const state = get();
      if (state.surface === 'sidebar') {
        set({ selectedPath: relPath });
        if (state.activeRepoRoot) {
          await getBridge().openFileDiff(state.activeRepoRoot, relPath);
        }
        return;
      }
      // A repo switch is waiting for the user: open this file once it goes through
      if (state.pendingSwitchRepo) {
        set({ pendingSwitchPath: relPath });
        return;
      }
      if (state.selectedPath === relPath) {
        return;
      }
      if (state.hasUnsavedChanges) {
        set({ pendingSwitchPath: relPath });
        return;
      }
      if (state.activeRepoRoot) {
        await openFile(state.activeRepoRoot, relPath);
      }
    },

    confirmSwitchFile: async (action) => {
      const leave = get().pendingCompareLeave;
      if (leave) {
        if (action === 'save' && !(await get().saveCompareLocalContent())) {
          return;
        }
        set({ pendingCompareLeave: null });
        if (action !== 'cancel') {
          set({ compareDirty: false });
          await leave.run();
        }
        return;
      }
      const { pendingSwitchPath: target, pendingSwitchRepo: targetRepo } = get();
      if (action === 'cancel' || (!target && !targetRepo)) {
        set({ pendingSwitchPath: null, pendingSwitchRepo: null });
        return;
      }
      if (action === 'save') {
        if (get().hasUnsavedChanges && !(await get().saveDraft())) {
          return;
        }
        if (targetRepo && get().compareDirty && !(await get().saveCompareLocalContent())) {
          return;
        }
      }
      set({ pendingSwitchPath: null, pendingSwitchRepo: null, hasUnsavedChanges: false });
      if (targetRepo) {
        set({ compareDirty: false });
        await get().selectRepo(targetRepo);
      }
      const repoRoot = get().activeRepoRoot;
      if (repoRoot && target) {
        await openFile(repoRoot, target);
      }
    },

    updateDraftContent: (nextRight) => {
      const state = get();
      const doc = state.diffDoc;
      if (!doc || doc.kind !== 'text') {
        return;
      }
      const recomputed = withRightContent(doc, nextRight, state.whitespaceMode);
      const clampedHunk =
        recomputed.hunks.length === 0
          ? 0
          : Math.min(state.activeHunkIndex, recomputed.hunks.length - 1);

      set({
        diffDoc: recomputed,
        draftRightContent: nextRight,
        hasUnsavedChanges: nextRight !== state.savedRightContent,
        activeHunkIndex: clampedHunk,
      });
    },

    markDraftDirty: () => {
      if (get().diffDoc?.editable && !get().hasUnsavedChanges) {
        set({ hasUnsavedChanges: true });
      }
    },

    saveDraft: async (overwrite = false) => {
      const state = get();
      const { activeRepoRoot, diffDoc, draftRightContent, savedRightContent } = state;
      if (!activeRepoRoot || !diffDoc || !diffDoc.editable) {
        return false;
      }
      set({ savingFile: true });
      try {
        await getBridge().writeWorkingFile(
          activeRepoRoot,
          diffDoc.path,
          draftRightContent,
          diffDoc.lineEnding,
          overwrite ? undefined : savedRightContent,
        );
        set({
          savingFile: false,
          savedRightContent: draftRightContent,
          hasUnsavedChanges: get().draftRightContent !== draftRightContent,
          toast: makeToast('success', `Saved ${diffDoc.path}`),
        });
        await get().refreshStatus(true);
        return true;
      } catch (err) {
        if (isFileChangedError(err)) {
          set({
            savingFile: false,
            pendingSwitchPath: null,
            pendingSwitchRepo: null,
            saveConflictPath: diffDoc.path,
            saveConflictSource: 'diff',
          });
          return false;
        }
        const formatted = formatError(err);
        set({
          savingFile: false,
          toast: makeToast('error', `Failed to save: ${formatted.text}`, formatted.detail),
        });
        return false;
      }
    },

    resolveSaveConflict: async (action) => {
      const { saveConflictPath, saveConflictSource, selectedCommitFile } = get();
      set({ saveConflictPath: null });
      if (saveConflictSource === 'compareLocal') {
        if (action === 'overwrite') {
          await get().saveCompareLocalContent(true);
        } else if (action === 'reload' && selectedCommitFile) {
          set({ compareDirty: false });
          await loadCommitDiff(selectedCommitFile, 'compareLocal', false);
        }
        return;
      }
      const isOpenFile = saveConflictPath === get().diffDoc?.path;
      if (action === 'cancel' || !isOpenFile) {
        return;
      }
      if (action === 'overwrite') {
        await get().saveDraft(true);
        return;
      }
      set({ hasUnsavedChanges: false });
      await get().refreshStatus(true);
    },

    toggleStagePaths: async (paths, stage) => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot || paths.length === 0) {
        return;
      }
      try {
        if (stage) {
          await getBridge().stageFiles(repoRoot, paths);
        } else {
          await getBridge().unstageFiles(repoRoot, paths);
        }
        await get().refreshStatus(true);
        void get().loadRecentCommitMessages();
      } catch (err) {
        const formatted = formatError(err);
        set({ toast: makeToast('error', formatted.text, formatted.detail) });
      }
    },

    toggleHunkStage: (hunkIndex, stage) =>
      changeIndex((repoRoot, doc, expected) => {
        const bridge = getBridge();
        const apply = stage ? bridge.stageHunk : bridge.unstageHunk;
        return apply(repoRoot, doc.path, hunkIndex, get().whitespaceMode, doc.origPath, expected);
      }),

    applySelectedLines: (action, selection) =>
      changeIndex((repoRoot, doc, expected) =>
        getBridge().request({
          type: 'applyLines',
          repoRoot,
          path: doc.path,
          origPath: doc.origPath,
          action,
          selection,
          whitespaceMode: get().whitespaceMode,
          expected,
        }),
      ),

    discardActiveFile: async () => {
      const state = get();
      const repoRoot = state.activeRepoRoot;
      const file = state.status?.files.find((f) => f.path === state.selectedPath);
      if (!repoRoot) {
        return;
      }
      if (!file) {
        // Already identical to HEAD on disk, so the only thing left to revert is the draft
        if (state.hasUnsavedChanges) {
          set({ hasUnsavedChanges: false });
          await get().refreshStatus(true);
        }
        return;
      }
      try {
        await getBridge().discardFile(
          repoRoot,
          file.path,
          file.stageState === 'untracked',
          file.origPath,
        );
        set({
          hasUnsavedChanges: false,
          toast: makeToast('info', `Reverted ${file.path}`),
        });
        await get().refreshStatus(true);
        void get().loadRecentCommitMessages();
      } catch (err) {
        const formatted = formatError(err);
        set({ toast: makeToast('error', `Revert failed: ${formatted.text}`, formatted.detail) });
      }
    },

    submitCommit: async () => {
      const state = get();
      const { activeRepoRoot, commitMessage, amend } = state;
      if (!activeRepoRoot || !commitMessage.trim()) {
        return;
      }
      set({ committing: true, commitError: null });
      try {
        const { hash } = await getBridge().commit(activeRepoRoot, commitMessage, amend);
        set({
          committing: false,
          commitMessage: '',
          amend: false,
          commitError: null,
          toast: withCommitMessage(makeToast('success', `Committed ${hash}`), commitMessage),
        });
        await get().refreshStatus(true);
        void get().loadRecentCommitMessages();
      } catch (err) {
        const formatted = formatError(err);
        set({
          committing: false,
          commitError: formatted.detail || formatted.text,
          toast: makeToast('error', 'Commit failed', formatted.detail || formatted.text),
        });
      }
    },

    submitCommitAndPush: async () => {
      const state = get();
      const { activeRepoRoot, commitMessage, amend } = state;
      if (!activeRepoRoot || !commitMessage.trim()) {
        return;
      }
      set({ committing: true, remoteBusy: 'push', commitError: null });
      try {
        const { hash, pushError } = await getBridge().commitAndPush(
          activeRepoRoot,
          commitMessage,
          amend,
        );
        set({
          committing: false,
          remoteBusy: null,
          commitMessage: '',
          amend: false,
          commitError: null,
          toast: pushError
            ? makeToast('error', `Committed ${hash}, but the push failed: ${pushError.message}`)
            : makeToast('success', `Committed ${hash} & pushed`),
        });
        await get().refreshStatus(true);
        void get().loadRecentCommitMessages();
      } catch (err) {
        const formatted = formatError(err);
        set({
          committing: false,
          remoteBusy: null,
          commitError: formatted.detail || formatted.text,
          toast: makeToast('error', 'Commit & Push failed', formatted.detail || formatted.text),
        });
        await get().refreshStatus(true);
      }
    },

    toggleAmend: async (checked) => {
      const state = get();
      if (state.status?.branch.unborn) {
        return;
      }
      set({ amend: checked, commitError: null });
      if (checked && !state.commitMessage.trim() && state.activeRepoRoot) {
        try {
          const lastMsg = await getBridge().getLastCommitMessage(state.activeRepoRoot);
          if (get().amend && !get().commitMessage.trim()) {
            set({ commitMessage: lastMsg });
          }
        } catch {
          // Ignore if no commit exists
        }
      }
    },

    setCommitMessage: (commitMessage) => set({ commitMessage, commitError: null }),
    setFilter: (filter) => set({ filter }),
    setFlatMode: (flatMode) => set({ flatMode }),
    setViewMode: (viewMode) => set({ viewMode }),

    setWhitespaceMode: async (whitespaceMode) => {
      set({ whitespaceMode });
      const state = get();
      if (state.hasUnsavedChanges && state.diffDoc) {
        state.updateDraftContent(state.draftRightContent);
        return;
      }
      if (state.activeRepoRoot && state.selectedPath) {
        await loadSelectedFileDiff(state.activeRepoRoot, findFile(state.selectedPath));
      }
    },

    setActiveHunkIndex: (idx) => {
      const total = get().diffDoc?.hunks.length ?? 0;
      if (total === 0) {
        set({ activeHunkIndex: 0 });
        return;
      }
      set({
        activeHunkIndex: Math.max(0, Math.min(total - 1, idx)),
        hunkNavSeq: get().hunkNavSeq + 1,
      });
    },

    stepHunk: (delta, autoAdvanceFile = false) => {
      const state = get();
      const total = state.diffDoc?.hunks.length ?? 0;

      if (autoAdvanceFile && !state.hasUnsavedChanges && state.status && state.status.files.length > 1) {
        const files = state.status.files;
        const curIdx = files.findIndex((f) => f.path === state.selectedPath);
        const atEnd = delta === 1 && (total === 0 || state.activeHunkIndex >= total - 1);
        const atStart = delta === -1 && (total === 0 || state.activeHunkIndex <= 0);
        if (curIdx !== -1 && (atEnd || atStart)) {
          const nextFile = files[(curIdx + delta + files.length) % files.length];
          if (nextFile && state.activeRepoRoot) {
            set({
              toast: makeToast(
                'info',
                `${delta === 1 ? 'Next' : 'Previous'} file: ${nextFile.path}`,
              ),
            });
            void loadSelectedFileDiff(
              state.activeRepoRoot,
              nextFile,
              false,
              delta === 1 ? 'first' : 'last',
            );
            return;
          }
        }
      }

      if (total === 0) {
        return;
      }
      const next = (state.activeHunkIndex + delta + total) % total;
      set({ activeHunkIndex: next, hunkNavSeq: state.hunkNavSeq + 1 });
    },

    setCompareBranch: async (compareBranch) => {
      const previousBranch = get().compareBranch;
      set({ compareBranch });
      const state = get();
      if (!state.activeRepoRoot || !state.selectedPath) {
        return;
      }
      const file = findFile(state.selectedPath) ?? cleanFile(state.selectedPath);
      if (!state.hasUnsavedChanges) {
        await loadSelectedFileDiff(state.activeRepoRoot, file);
        return;
      }

      // Only the left side changes: put the draft back on the right
      const isStale = () =>
        get().activeRepoRoot !== state.activeRepoRoot ||
        get().selectedPath !== file.path ||
        get().compareBranch !== compareBranch;
      try {
        const doc = await fetchFileDiff(state.activeRepoRoot, file);
        if (isStale()) {
          return;
        }
        if (doc.kind !== 'text' || !doc.editable) {
          set({
            compareBranch: previousBranch,
            toast: makeToast('info', 'Save or revert your edits before comparing with this branch.'),
          });
          return;
        }
        const nextDoc = withRightContent(doc, get().draftRightContent, get().whitespaceMode);
        set({
          diffDoc: nextDoc,
          activeHunkIndex: Math.max(0, Math.min(get().activeHunkIndex, nextDoc.hunks.length - 1)),
        });
      } catch (err) {
        if (isStale()) {
          return;
        }
        const formatted = formatError(err);
        set({
          compareBranch: previousBranch,
          toast: makeToast('error', `Failed to load diff: ${formatted.text}`, formatted.detail),
        });
      }
    },

    setThemePreference: (themePreference) => set({ themePreference }),

    loadBranches: async () => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot) {
        return;
      }
      set({ loadingBranches: true });
      try {
        const branches = await getBridge().listBranches(repoRoot);
        if (get().activeRepoRoot === repoRoot) {
          set({ branches, loadingBranches: false });
        }
      } catch (err) {
        const formatted = formatError(err);
        set({
          loadingBranches: false,
          toast: makeToast('error', `Failed to list branches: ${formatted.text}`, formatted.detail),
        });
      }
    },

    loadRecentCommitMessages: async () => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot) {
        return;
      }
      try {
        const recentCommitMessages = await getBridge().getRecentCommitMessages(repoRoot, 15);
        if (get().activeRepoRoot === repoRoot) {
          set({ recentCommitMessages });
        }
      } catch {
        // Ignore on unborn/empty repos
      }
    },

    suggestCommitMessage: async () => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot || get().suggestingCommit) {
        return;
      }
      set({ suggestingCommit: true });
      try {
        const res = await getBridge().suggestCommitMessage(repoRoot);
        if (get().activeRepoRoot !== repoRoot) {
          set({ suggestingCommit: false });
          return;
        }
        const sourceLabel = res.source === 'ai' ? 'AI' : 'Smart Diff';
        const scopeLabel = res.scope === 'staged' ? 'staged' : 'changed';
        const fileWord = res.fileCount === 1 ? 'file' : 'files';
        set({
          suggestingCommit: false,
          commitMessage: res.message,
          commitError: null,
          toast: makeToast(
            'info',
            `Suggested commit message (${sourceLabel} • ${res.fileCount} ${scopeLabel} ${fileWord})`,
          ),
        });
      } catch (err) {
        const formatted = formatError(err);
        set({
          suggestingCommit: false,
          toast: makeToast('error', `Could not suggest commit: ${formatted.text}`, formatted.detail),
        });
      }
    },

    createBranch: async (name) => {
      const repoRoot = get().activeRepoRoot;
      const trimmed = name.trim();
      if (!repoRoot || !trimmed) {
        return false;
      }
      try {
        await getBridge().createBranch(repoRoot, trimmed, true);
        set({ toast: makeToast('success', `Created & switched to ${trimmed}`) });
        await get().refreshStatus(true);
        await get().loadBranches();
        return true;
      } catch (err) {
        const formatted = formatError(err);
        set({
          toast: makeToast('error', `Create branch failed: ${formatted.text}`, formatted.detail),
        });
        return false;
      }
    },

    runFetch: async () => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot) {
        return;
      }
      set({ remoteBusy: 'fetch' });
      try {
        await getBridge().fetch(repoRoot);
        set({ remoteBusy: null, toast: makeToast('success', 'Fetched remote updates') });
        await get().refreshStatus(true);
        void get().loadRecentCommitMessages();
      } catch (err) {
        const formatted = formatError(err);
        set({
          remoteBusy: null,
          toast: makeToast('error', `Fetch failed: ${formatted.text}`, formatted.detail),
        });
      }
    },

    setCollapseUnchanged: (collapseUnchanged) =>
      set({ collapseUnchanged, expandedFoldIds: [] }),

    expandFoldRegion: (id) =>
      set((state) => ({
        expandedFoldIds: state.expandedFoldIds.includes(id)
          ? state.expandedFoldIds
          : [...state.expandedFoldIds, id],
      })),

    adjustCodeFontSize: (delta) =>
      set((state) => ({
        codeFontSize: Math.max(11, Math.min(18, state.codeFontSize + delta)),
      })),

    setSurface: (surface) => set({ surface }),

    setActiveTab: (activeTab, pathFilter) => {
      if (activeTab === 'log' && pathFilter !== undefined) {
        set((state) => ({
          activeTab,
          logQuery: {
            ...state.logQuery,
            lines: undefined,
            path: pathFilter,
            search: '',
            author: '',
          },
        }));
      } else {
        set({ activeTab });
      }
      if (activeTab === 'log') {
        void get().loadGitLog(true);
        if (get().branches.length === 0) {
          void get().loadBranches();
        }
      } else if (activeTab === 'stash') {
        void get().loadStashes();
      }
    },

    openGitLogPanel: async (pathFilter) => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot) {
        return;
      }
      if (get().surface === 'diff') {
        get().setActiveTab('log', pathFilter);
        return;
      }
      await getBridge().openGitLogPanel(repoRoot, pathFilter);
    },

    openStashPanel: async () => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot) {
        return;
      }
      if (get().surface === 'diff') {
        get().setActiveTab('stash');
        return;
      }
      await getBridge().openStashPanel(repoRoot);
    },

    openRecoveryPanel: async () => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot) {
        return;
      }
      if (get().surface === 'diff') {
        get().setActiveTab('recovery');
        return;
      }
      await getBridge().request({ type: 'openRecoveryPanel', repoRoot });
    },

    loadGitLog: async (reset = true, keepPages = false) => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot) {
        return;
      }
      const prevCommits = reset ? [] : get().logCommits;
      const query: GitLogQuery = {
        ...get().logQuery,
        skip: reset ? 0 : prevCommits.length,
        limit: Math.max(get().logQuery.limit ?? 200, keepPages ? get().logCommits.length : 0),
      };
      set({ logLoading: true });
      try {
        const page = await getBridge().getGitLog(repoRoot, query);
        if (get().activeRepoRoot !== repoRoot) {
          return;
        }
        const merged = reset ? page.commits : [...prevCommits, ...page.commits];
        set({
          logCommits: merged,
          logHasMore: page.hasMore,
          logLoading: false,
        });
        const currentSelected = get().selectedCommitHash;
        if (get().compareDirty) {
          // Never replace an unsaved Compare with Local draft on a refresh
          return;
        }
        if (reset && merged.length > 0) {
          const keep = currentSelected && merged.some((c) => c.hash === currentSelected);
          if (!keep || get().commitDetail?.hash !== currentSelected) {
            await get().selectCommit(keep ? currentSelected! : merged[0].hash);
            return;
          }
          // Commits never change, but the local side of the open diff can
          const openFile = get().selectedCommitFile;
          if (openFile && get().commitDiffMode === 'compareLocal') {
            await loadCommitDiff(openFile, 'compareLocal', true);
          }
        } else if (merged.length === 0) {
          set({
            selectedCommitHash: null,
            commitDetail: null,
            ...NO_COMMIT_DIFF,
          });
        }
      } catch (err) {
        const formatted = formatError(err);
        set({
          logLoading: false,
          toast: makeToast('error', `Failed to load Git Log: ${formatted.text}`, formatted.detail),
        });
      }
    },

    setLogQuery: (patch) => {
      set((state) => ({ logQuery: { ...state.logQuery, ...patch } }));
      void get().loadGitLog(true);
    },

    showLineHistory: (selection) => {
      const { diffDoc, status } = get();
      if (!diffDoc) {
        return;
      }
      const range = committedRange(diffDoc, selection);
      const rev = status?.branch.oid;
      if (!range || !rev) {
        set({ toast: makeToast('info', 'These lines are not in a commit yet, so they have no history.') });
        return;
      }
      const lines = {
        path: diffDoc.origPath ?? diffDoc.path,
        start: range.start + 1,
        end: range.end,
        rev,
      };
      const open = async () => {
        set((state) => ({
          logQuery: { ...state.logQuery, lines, search: '', author: '', sinceDays: 0 },
          // Starts with the newest commit of this history, even if another one of it was open
          selectedCommitHash: null,
          ...NO_COMMIT_DIFF,
        }));
        get().setActiveTab('log');
      };
      if (!askBeforeLeavingDraft('the history of these lines', open)) {
        void open();
      }
    },

    selectCommit: async (hash) => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot) {
        return;
      }
      if (get().compareDirty && get().commitDetail?.hash === hash) {
        return;
      }
      if (askBeforeLeavingDraft(hash.slice(0, 7), () => get().selectCommit(hash))) {
        return;
      }
      set({
        selectedCommitHash: hash,
        commitDetailLoading: true,
        ...NO_COMMIT_DIFF,
      });
      try {
        const detail = await getBridge().getCommitDetail(repoRoot, hash);
        if (get().activeRepoRoot !== repoRoot || get().selectedCommitHash !== hash) {
          return;
        }
        set({ commitDetail: detail, commitDetailLoading: false });
        const { linePath } = get().logCommits.find((c) => c.hash === hash) ?? {};
        const file = detail.files.find((f) => f.path === linePath);
        if (file) {
          await get().selectCommitFile(file);
        }
      } catch (err) {
        const formatted = formatError(err);
        if (get().selectedCommitHash === hash) {
          set({
            commitDetailLoading: false,
            toast: makeToast('error', `Failed to load commit: ${formatted.text}`, formatted.detail),
          });
        }
      }
    },

    selectCommitFile: async (file, mode = 'commit') => {
      const { activeRepoRoot, commitDetail, selectedCommitFile, commitDiffMode, compareDirty } = get();
      if (!activeRepoRoot || !commitDetail) {
        return;
      }
      const isAlreadyOpen = selectedCommitFile?.path === file.path && commitDiffMode === mode;
      if (compareDirty && isAlreadyOpen) {
        return;
      }
      if (askBeforeLeavingDraft(file.path, () => get().selectCommitFile(file, mode))) {
        return;
      }
      set({
        selectedCommitFile: file,
        commitDiffMode: mode,
        commitDiffLoading: true,
        compareDraft: null,
        compareDirty: false,
      });
      await loadCommitDiff(file, mode, false);
    },

    closeCommitDiff: () => {
      const close = async () => set(NO_COMMIT_DIFF);
      if (!askBeforeLeavingDraft('the commit list', close)) {
        void close();
      }
    },

    runCommitAction: async (action, hash) => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot || get().logActionBusy) {
        return;
      }
      set({ logActionBusy: true });
      const shortHash = hash.slice(0, 7);
      try {
        if (action === 'cherryPick' || action === 'revert') {
          const result = await getBridge().request<RebaseRunResult>({
            type: action === 'cherryPick' ? 'cherryPickCommit' : 'revertCommit',
            repoRoot,
            hash,
          });
          const isConflict = result.status === 'conflict';
          set({
            toast: makeToast(isConflict ? 'info' : 'success', result.message),
            ...(isConflict ? { activeTab: 'diff' as const } : {}),
          });
        } else if (action === 'checkout') {
          await getBridge().checkoutCommit(repoRoot, hash);
          set({ toast: makeToast('success', `Checked out ${shortHash}`) });
        } else {
          const mode =
            action === 'resetSoft' ? 'soft' : action === 'resetMixed' ? 'mixed' : 'hard';
          await getBridge().resetToCommit(repoRoot, hash, mode);
          set({ toast: makeToast('success', `Reset (${mode}) to ${shortHash}`) });
        }
        set({ logActionBusy: false });
        await get().refreshStatus(true);
        await get().loadGitLog(true);
        void get().loadBranches();
      } catch (err) {
        const formatted = formatError(err);
        set({
          logActionBusy: false,
          toast: makeToast('error', `Git action failed: ${formatted.text}`, formatted.detail),
        });
        await get().refreshStatus(true);
        await get().loadGitLog(true);
      }
    },

    createBranchAtCommit: async (name, hash) => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot) {
        return false;
      }
      try {
        await getBridge().createBranchAtCommit(repoRoot, name, hash);
        set({ toast: makeToast('success', `Created & switched to ${name}`) });
        await get().refreshStatus(true);
        await get().loadGitLog(true);
        void get().loadBranches();
        return true;
      } catch (err) {
        const formatted = formatError(err);
        set({ toast: makeToast('error', `Branch failed: ${formatted.text}`, formatted.detail) });
        return false;
      }
    },

    setCompareDraft: (content) => {
      const { commitDiffDoc, commitDiffMode, compareSavedContent, whitespaceMode } = get();
      if (!commitDiffDoc?.editable || commitDiffMode !== 'compareLocal') {
        return;
      }
      set({
        commitDiffDoc: withRightContent(commitDiffDoc, content, whitespaceMode),
        compareDraft: content,
        compareDirty: content !== compareSavedContent,
      });
    },

    markCompareDirty: () => {
      if (get().commitDiffDoc?.editable && !get().compareDirty) {
        set({ compareDirty: true });
      }
    },

    saveCompareLocalContent: async (overwrite = false) => {
      const { activeRepoRoot, commitDiffDoc, compareDraft, compareSavedContent } = get();
      if (!activeRepoRoot || !commitDiffDoc?.editable || compareDraft === null) {
        return false;
      }
      try {
        await getBridge().writeWorkingFile(
          activeRepoRoot,
          commitDiffDoc.path,
          compareDraft,
          commitDiffDoc.lineEnding,
          overwrite ? undefined : compareSavedContent,
        );
        set({
          compareSavedContent: compareDraft,
          compareDirty: get().compareDraft !== compareDraft,
          toast: makeToast('success', `Saved ${commitDiffDoc.path}`),
        });
        await get().refreshStatus(true);
        return true;
      } catch (err) {
        if (isFileChangedError(err)) {
          set({
            pendingSwitchPath: null,
            pendingSwitchRepo: null,
            pendingCompareLeave: null,
            saveConflictPath: commitDiffDoc.path,
            saveConflictSource: 'compareLocal',
          });
          return false;
        }
        const formatted = formatError(err);
        set({ toast: makeToast('error', `Save failed: ${formatted.text}`, formatted.detail) });
        return false;
      }
    },

    loadStashes: async () => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot) {
        return;
      }
      set({ stashesLoading: true });
      try {
        const stashes = await getBridge().listStashes(repoRoot);
        if (get().activeRepoRoot !== repoRoot) {
          return;
        }
        set({ stashes, stashesLoading: false });
        if (stashes.length === 0) {
          set({
            selectedStashRef: null,
            stashFiles: [],
            selectedStashFile: null,
            stashDiffDoc: null,
          });
          return;
        }
        const cur = get().selectedStashRef;
        const keep = cur && stashes.some((s) => s.ref === cur);
        await get().selectStash(keep ? cur! : stashes[0].ref);
      } catch (err) {
        const formatted = formatError(err);
        set({
          stashesLoading: false,
          toast: makeToast('error', `Failed to load stashes: ${formatted.text}`, formatted.detail),
        });
      }
    },

    createStash: async (message, includeUntracked, paths) => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot || get().stashBusy) {
        return false;
      }
      set({ stashBusy: true });
      try {
        await getBridge().createStash(repoRoot, message, includeUntracked, paths);
        set({
          stashBusy: false,
          toast: makeToast('success', message.trim() ? `Stashed: ${message.trim()}` : 'Stashed working changes'),
        });
        await get().refreshStatus(true);
        await get().loadStashes();
        return true;
      } catch (err) {
        const formatted = formatError(err);
        set({
          stashBusy: false,
          toast: makeToast('error', `Stash failed: ${formatted.text}`, formatted.detail),
        });
        return false;
      }
    },

    selectStash: async (stashRef) => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot) {
        return;
      }
      set({
        selectedStashRef: stashRef,
        selectedStashFile: null,
        stashDiffDoc: null,
      });
      try {
        const stashFiles = await getBridge().getStashFiles(repoRoot, stashRef);
        if (get().activeRepoRoot !== repoRoot || get().selectedStashRef !== stashRef) {
          return;
        }
        set({ stashFiles });
        if (stashFiles.length > 0) {
          await get().selectStashFile(stashFiles[0]);
        }
      } catch (err) {
        const formatted = formatError(err);
        set({
          toast: makeToast('error', `Failed to read stash files: ${formatted.text}`, formatted.detail),
        });
      }
    },

    selectStashFile: async (file) => {
      const { activeRepoRoot, selectedStashRef, whitespaceMode } = get();
      if (!activeRepoRoot || !selectedStashRef) {
        return;
      }
      set({ selectedStashFile: file, stashDiffLoading: true });
      try {
        const doc = await getBridge().loadStashFileDiff(
          activeRepoRoot,
          selectedStashRef,
          file.path,
          file.origPath,
          whitespaceMode,
        );
        if (
          get().activeRepoRoot !== activeRepoRoot ||
          get().selectedStashRef !== selectedStashRef ||
          get().selectedStashFile?.path !== file.path
        ) {
          return;
        }
        set({ stashDiffDoc: doc, stashDiffLoading: false });
      } catch (err) {
        const formatted = formatError(err);
        set({
          stashDiffLoading: false,
          toast: makeToast('error', `Failed to load stash diff: ${formatted.text}`, formatted.detail),
        });
      }
    },

    applyStash: (stashRef) => changeStash('applyStash', stashRef),
    popStash: (stashRef) => changeStash('popStash', stashRef),
    dropStash: (stashRef) => changeStash('dropStash', stashRef),

    getRebasePlan: async (ontoHash) => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot) {
        return [];
      }
      return getBridge().getRebasePlan(repoRoot, ontoHash);
    },

    runInteractiveRebase: async (ontoHash, items) => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot || get().logActionBusy) {
        return null;
      }
      set({ logActionBusy: true });
      try {
        const res = await getBridge().runInteractiveRebase(repoRoot, ontoHash, items);
        set({
          logActionBusy: false,
          toast: makeToast(res.status === 'completed' ? 'success' : 'info', res.message),
        });
        await get().refreshStatus(true);
        await get().loadGitLog(true);
        if (res.status === 'conflict') {
          set({ activeTab: 'diff' });
        }
        return res;
      } catch (err) {
        const formatted = formatError(err);
        set({
          logActionBusy: false,
          toast: makeToast('error', `Rebase failed: ${formatted.text}`, formatted.detail),
        });
        await get().refreshStatus(true);
        return null;
      }
    },

    continueRebase: async () => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot || get().logActionBusy) {
        return;
      }
      set({ logActionBusy: true });
      try {
        const res = await getBridge().continueRebase(repoRoot);
        set({
          logActionBusy: false,
          toast: makeToast(res.status === 'completed' ? 'success' : 'info', res.message),
        });
        await get().refreshStatus(true);
        await get().loadGitLog(true);
      } catch (err) {
        const formatted = formatError(err);
        set({
          logActionBusy: false,
          toast: makeToast('error', `Continue rebase failed: ${formatted.text}`, formatted.detail),
        });
      }
    },

    abortRebase: async () => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot || get().logActionBusy) {
        return;
      }
      set({ logActionBusy: true });
      try {
        await getBridge().abortRebase(repoRoot);
        set({ logActionBusy: false, toast: makeToast('info', 'Rebase aborted') });
        await get().refreshStatus(true);
        await get().loadGitLog(true);
      } catch (err) {
        const formatted = formatError(err);
        set({
          logActionBusy: false,
          toast: makeToast('error', `Abort rebase failed: ${formatted.text}`, formatted.detail),
        });
      }
    },

    toggleAnnotate: async () => {
      const next = !get().annotateEnabled;
      set({ annotateEnabled: next, ...(next ? {} : { blameLines: [] }) });
      if (next) {
        await get().loadBlameForActiveFile();
      }
    },

    loadBlameForActiveFile: async () => {
      const { activeRepoRoot, selectedPath } = get();
      if (!activeRepoRoot || !selectedPath) {
        set({ blameLines: [], blameLoading: false });
        return;
      }
      set({ blameLoading: true });
      try {
        const lines = await getBridge().getFileBlame(activeRepoRoot, selectedPath);
        if (get().activeRepoRoot === activeRepoRoot && get().selectedPath === selectedPath) {
          set({ blameLines: lines, blameLoading: false });
        }
      } catch {
        if (get().selectedPath === selectedPath) {
          set({ blameLines: [], blameLoading: false });
        }
      }
    },

    openCommitInLog: async (hash) => {
      if (!hash || hash === '0000000000000000000000000000000000000000') {
        return;
      }
      set({ activeTab: 'log' });
      if (get().logCommits.length === 0) {
        await get().loadGitLog(true);
      }
      if (get().branches.length === 0) {
        void get().loadBranches();
      }
      await get().selectCommit(hash);
    },

    continueOperation: async () => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot || get().operationBusy) {
        return;
      }
      set({ operationBusy: true });
      try {
        const res = await getBridge().continueGitOperation(repoRoot);
        set({
          operationBusy: false,
          toast: makeToast(res.status === 'completed' ? 'success' : 'info', res.message),
        });
        await get().refreshStatus(true);
        if (get().activeTab === 'log') {
          void get().loadGitLog(true);
        }
      } catch (err) {
        const formatted = formatError(err);
        set({
          operationBusy: false,
          toast: makeToast('error', `Continue failed: ${formatted.text}`, formatted.detail),
        });
        await get().refreshStatus(true);
      }
    },

    skipOperation: async () => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot || get().operationBusy) {
        return;
      }
      set({ operationBusy: true });
      try {
        const res = await getBridge().skipGitOperation(repoRoot);
        set({
          operationBusy: false,
          toast: makeToast(res.status === 'completed' ? 'success' : 'info', res.message),
        });
        await get().refreshStatus(true);
        if (get().activeTab === 'log') {
          void get().loadGitLog(true);
        }
      } catch (err) {
        const formatted = formatError(err);
        set({
          operationBusy: false,
          toast: makeToast('error', `Skip failed: ${formatted.text}`, formatted.detail),
        });
        await get().refreshStatus(true);
      }
    },

    abortOperation: async () => {
      const repoRoot = get().activeRepoRoot;
      if (!repoRoot || get().operationBusy) {
        return;
      }
      set({ operationBusy: true });
      try {
        await getBridge().abortGitOperation(repoRoot);
        set({
          operationBusy: false,
          mergeDoc: null,
          toast: makeToast('info', 'Operation aborted cleanly'),
        });
        await get().refreshStatus(true);
        if (get().activeTab === 'log') {
          void get().loadGitLog(true);
        }
      } catch (err) {
        const formatted = formatError(err);
        set({
          operationBusy: false,
          toast: makeToast('error', `Abort failed: ${formatted.text}`, formatted.detail),
        });
      }
    },

    openActiveInEditor: async (line = 0) => {
      const { activeRepoRoot, selectedPath } = get();
      if (!activeRepoRoot || !selectedPath) {
        return;
      }
      try {
        await getBridge().openInEditor(activeRepoRoot, selectedPath, line);
      } catch (err) {
        const formatted = formatError(err);
        set({ toast: makeToast('error', formatted.text) });
      }
    },

    discardFiles: async (items, label) => {
      const { activeRepoRoot, selectedPath } = get();
      if (!activeRepoRoot || items.length === 0) {
        return;
      }
      try {
        await getBridge().discardFiles(activeRepoRoot, items);
        if (selectedPath && items.some((i) => i.path === selectedPath || i.origPath === selectedPath)) {
          set({ hasUnsavedChanges: false });
        }
        const summary =
          label ??
          (items.length === 1
            ? `${items[0].isUntracked ? 'Deleted' : 'Reverted'} ${items[0].path}`
            : `Reverted ${items.length} files`);
        set({ toast: makeToast('success', summary) });
        await get().refreshStatus(true);
      } catch (err) {
        const formatted = formatError(err);
        set({ toast: makeToast('error', `Revert failed: ${formatted.text}`, formatted.detail) });
      }
    },

    addToGitignore: async (pattern) => {
      const { activeRepoRoot } = get();
      if (!activeRepoRoot) {
        return;
      }
      try {
        const res = await getBridge().addToGitignore(activeRepoRoot, pattern);
        set({
          toast: makeToast(
            'info',
            res.added
              ? `Added ${res.pattern} to .gitignore`
              : `${res.pattern} is already in .gitignore`,
          ),
        });
        await get().refreshStatus(true);
      } catch (err) {
        const formatted = formatError(err);
        set({ toast: makeToast('error', `Failed to update .gitignore: ${formatted.text}`, formatted.detail) });
      }
    },

    resolveMergeConflict: async (content, deleteFile = false) => {
      const { activeRepoRoot, mergeDoc } = get();
      if (!activeRepoRoot || !mergeDoc) {
        return false;
      }
      set({ resolvingConflict: true });
      try {
        await getBridge().resolveMergeConflict(
          activeRepoRoot,
          mergeDoc.path,
          content,
          mergeDoc.lineEnding,
          deleteFile,
        );
        const resolvedPath = mergeDoc.path;
        set({
          resolvingConflict: false,
          mergeDoc: null,
          hasUnsavedChanges: false,
          toast: makeToast('success', `Resolved ${resolvedPath} & marked staged`),
        });
        await get().refreshStatus(true);
        // Automatically jump to the next remaining conflicted file if any
        const nextConflict = get().status?.files.find((f) => f.stageState === 'conflicted');
        if (nextConflict && get().surface === 'diff') {
          await get().requestSelectFile(nextConflict.path);
        }
        return true;
      } catch (err) {
        const formatted = formatError(err);
        set({
          resolvingConflict: false,
          toast: makeToast('error', `Failed to resolve conflict: ${formatted.text}`, formatted.detail),
        });
        return false;
      }
    },

    resolveConflictUsingSide: async (relPath, side) => {
      const { activeRepoRoot, mergeDoc } = get();
      if (!activeRepoRoot) {
        return;
      }
      set({ resolvingConflict: true });
      try {
        await getBridge().resolveConflictUsingSide(activeRepoRoot, relPath, side);
        set({
          resolvingConflict: false,
          ...(mergeDoc?.path === relPath ? { mergeDoc: null } : {}),
          toast: makeToast(
            'success',
            `Resolved ${relPath} using ${side === 'ours' ? 'Yours' : 'Theirs'}`,
          ),
        });
        await get().refreshStatus(true);
      } catch (err) {
        const formatted = formatError(err);
        set({
          resolvingConflict: false,
          toast: makeToast('error', `Failed to resolve conflict: ${formatted.text}`, formatted.detail),
        });
      }
    },

    openFileInEditor: async (relPath, line = 0) => {
      const { activeRepoRoot } = get();
      if (!activeRepoRoot) {
        return;
      }
      try {
        await getBridge().openInEditor(activeRepoRoot, relPath, line);
      } catch (err) {
        const formatted = formatError(err);
        set({ toast: makeToast('error', formatted.text) });
      }
    },

    revealInOS: async (relPath) => {
      const { activeRepoRoot } = get();
      if (!activeRepoRoot) {
        return;
      }
      try {
        await getBridge().revealInOS(activeRepoRoot, relPath);
      } catch (err) {
        const formatted = formatError(err);
        set({ toast: makeToast('error', `Reveal failed: ${formatted.text}`) });
      }
    },

    revealSidebar: async () => {
      try {
        await getBridge().revealSidebar();
      } catch {
        // Ignore
      }
    },

    openFolder: async () => {
      await getBridge().openFolder();
    },

    showToast: (kind, text, detail) => set({ toast: makeToast(kind, text, detail) }),

    dismissToast: () => set({ toast: null }),
  };
});

useRepoStore.subscribe((state, previous) => {
  const preferences = preferencesLoaded ? changedPreferences(state, previous) : null;
  if (preferences) {
    void getBridge().request({ type: 'savePreferences', preferences }).catch(() => undefined);
  }
});
