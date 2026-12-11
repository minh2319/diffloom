import type {
  BlameLineInfo,
  BranchListItem,
  CommitDetail,
  CommitFileChange,
  CommitResult,
  CommitSuggestionResult,
  DiffDocument,
  DiscardTarget,
  GitLogPage,
  GitLogQuery,
  GitStashEntry,
  HostEventEnvelope,
  HunkBaseline,
  MergeDocument,
  RebasePlanItem,
  RebaseRunResult,
  RepoInfo,
  RepoStatus,
  ResetMode,
  RpcErrorPayload,
  RpcRequestEnvelope,
  RpcResponseEnvelope,
  WebviewRequest,
  WhitespaceMode,
} from '../../shared/protocol';
import { requestTimeoutMs } from '../../shared/protocol';

export interface SnapshotNotice {
  repoRoot: string;
  /** Recovery point that undoes the request, or undefined when none could be stored */
  id?: string;
}

export interface GitBridge {
  /** Sends any request. The caller states the type of the answer. */
  request<T>(request: WebviewRequest): Promise<T>;
  /** Called before a request resolves, when it can be undone or unexpectedly cannot */
  onSnapshot(listener: (notice: SnapshotNotice) => void): () => void;
  listRepos(): Promise<RepoInfo[]>;
  getRepoStatus(repoRoot: string): Promise<RepoStatus>;
  loadFileDiff(
    repoRoot: string,
    path: string,
    options: { origPath?: string; whitespaceMode: WhitespaceMode; isUntracked?: boolean },
  ): Promise<DiffDocument>;
  loadMergeConflict(repoRoot: string, path: string): Promise<MergeDocument>;
  resolveMergeConflict(
    repoRoot: string,
    path: string,
    content: string,
    lineEnding: '\n' | '\r\n',
    deleteFile?: boolean,
  ): Promise<void>;
  resolveConflictUsingSide(
    repoRoot: string,
    path: string,
    side: 'ours' | 'theirs',
  ): Promise<void>;
  stageFiles(repoRoot: string, paths: string[]): Promise<void>;
  unstageFiles(repoRoot: string, paths: string[]): Promise<void>;
  stageHunk(
    repoRoot: string,
    path: string,
    hunkIndex: number,
    whitespaceMode: WhitespaceMode,
    origPath?: string,
    expected?: HunkBaseline,
  ): Promise<void>;
  unstageHunk(
    repoRoot: string,
    path: string,
    hunkIndex: number,
    whitespaceMode: WhitespaceMode,
    origPath?: string,
    expected?: HunkBaseline,
  ): Promise<void>;
  discardFile(
    repoRoot: string,
    path: string,
    isUntracked: boolean,
    origPath?: string,
  ): Promise<void>;
  discardFiles(repoRoot: string, items: DiscardTarget[]): Promise<void>;
  addToGitignore(repoRoot: string, pattern: string): Promise<{ added: boolean; pattern: string }>;
  commit(repoRoot: string, message: string, amend: boolean): Promise<CommitResult>;
  commitAndPush(repoRoot: string, message: string, amend: boolean): Promise<CommitResult>;
  getLastCommitMessage(repoRoot: string): Promise<string>;
  getRecentCommitMessages(repoRoot: string, limit?: number): Promise<string[]>;
  suggestCommitMessage(repoRoot: string): Promise<CommitSuggestionResult>;
  writeWorkingFile(
    repoRoot: string,
    path: string,
    content: string,
    lineEnding: '\n' | '\r\n',
    expectedContent?: string,
  ): Promise<void>;
  listBranches(repoRoot: string): Promise<BranchListItem[]>;
  createBranch(repoRoot: string, name: string, checkout: boolean): Promise<void>;
  fetch(repoRoot: string): Promise<void>;
  getGitLog(repoRoot: string, query: GitLogQuery): Promise<GitLogPage>;
  getCommitDetail(repoRoot: string, hash: string): Promise<CommitDetail>;
  loadCommitFileDiff(
    repoRoot: string,
    hash: string,
    parentHash: string | undefined,
    path: string,
    origPath: string | undefined,
    whitespaceMode: WhitespaceMode,
  ): Promise<DiffDocument>;
  loadCompareWithLocalDiff(
    repoRoot: string,
    hash: string,
    path: string,
    whitespaceMode: WhitespaceMode,
  ): Promise<DiffDocument>;
  loadCompareWithBranchDiff(
    repoRoot: string,
    branch: string,
    path: string,
    whitespaceMode: WhitespaceMode,
  ): Promise<DiffDocument>;
  listStashes(repoRoot: string): Promise<GitStashEntry[]>;
  createStash(
    repoRoot: string,
    message: string,
    includeUntracked: boolean,
    paths?: string[],
  ): Promise<void>;
  getStashFiles(repoRoot: string, stashRef: string): Promise<CommitFileChange[]>;
  loadStashFileDiff(
    repoRoot: string,
    stashRef: string,
    path: string,
    origPath: string | undefined,
    whitespaceMode: WhitespaceMode,
  ): Promise<DiffDocument>;
  getRebasePlan(repoRoot: string, ontoHash: string): Promise<RebasePlanItem[]>;
  runInteractiveRebase(
    repoRoot: string,
    ontoHash: string,
    items: RebasePlanItem[],
  ): Promise<RebaseRunResult>;
  continueRebase(repoRoot: string): Promise<RebaseRunResult>;
  abortRebase(repoRoot: string): Promise<void>;
  getFileBlame(repoRoot: string, path: string): Promise<BlameLineInfo[]>;
  continueGitOperation(repoRoot: string): Promise<RebaseRunResult>;
  skipGitOperation(repoRoot: string): Promise<RebaseRunResult>;
  abortGitOperation(repoRoot: string): Promise<void>;
  resetToCommit(repoRoot: string, hash: string, mode: ResetMode): Promise<void>;
  checkoutCommit(repoRoot: string, hash: string): Promise<void>;
  createBranchAtCommit(repoRoot: string, name: string, hash: string): Promise<void>;
  openGitLogPanel(repoRoot: string, pathFilter?: string): Promise<void>;
  openStashPanel(repoRoot: string): Promise<void>;
  openInEditor(repoRoot: string, path: string, line: number): Promise<void>;
  openFileDiff(repoRoot: string, path: string): Promise<void>;
  revealInOS(repoRoot: string, path: string): Promise<void>;
  revealSidebar(): Promise<void>;
  openFolder(): Promise<void>;
  onHostEvent(listener: (event: HostEventEnvelope) => void): () => void;
}

interface VsCodeApi {
  postMessage(message: unknown): void;
}

declare global {
  interface Window {
    acquireVsCodeApi?: () => VsCodeApi;
  }
}

export class BridgeError extends Error {
  readonly code: string;
  readonly stderr?: string;

  constructor(payload: RpcErrorPayload) {
    super(payload.message);
    this.name = 'BridgeError';
    this.code = payload.code;
    this.stderr = payload.stderr;
  }
}

let cachedVsCodeApi: VsCodeApi | null = null;
function getVsCodeApi(): VsCodeApi {
  if (!cachedVsCodeApi) {
    if (typeof window.acquireVsCodeApi !== 'function') {
      throw new Error('VS Code Webview API is unavailable in this environment.');
    }
    cachedVsCodeApi = window.acquireVsCodeApi();
  }
  return cachedVsCodeApi;
}

export function createVsCodeBridge(): GitBridge {
  const vscode = getVsCodeApi();
  const pending = new Map<
    string,
    {
      repoRoot: string;
      resolve: (data: unknown) => void;
      reject: (err: Error) => void;
      timer: number;
    }
  >();
  const eventListeners = new Set<(event: HostEventEnvelope) => void>();
  const snapshotListeners = new Set<(notice: SnapshotNotice) => void>();
  let nextId = 1;

  window.addEventListener('message', (ev: MessageEvent<unknown>) => {
    const msg = ev.data;
    if (typeof msg !== 'object' || msg === null) {
      return;
    }
    const record = msg as Record<string, unknown>;
    if (typeof record.event === 'string') {
      const hostEvent = msg as HostEventEnvelope;
      for (const listener of eventListeners) {
        listener(hostEvent);
      }
      return;
    }

    const res = msg as RpcResponseEnvelope;
    if (typeof res.id === 'string' && pending.has(res.id)) {
      const entry = pending.get(res.id)!;
      pending.delete(res.id);
      window.clearTimeout(entry.timer);
      if (res.ok) {
        if (res.snapshotId || res.snapshotFailed) {
          snapshotListeners.forEach((l) => l({ repoRoot: entry.repoRoot, id: res.snapshotId }));
        }
        entry.resolve(res.data);
      } else {
        entry.reject(new BridgeError(res.error));
      }
    }
  });

  function call<T>(request: WebviewRequest): Promise<T> {
    const id = `rpc-${nextId++}`;
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        pending.delete(id);
        reject(new BridgeError({ code: 'TIMEOUT', message: `Request timed out: ${request.type}` }));
      }, requestTimeoutMs(request.type));

      pending.set(id, {
        repoRoot: 'repoRoot' in request ? request.repoRoot : '',
        resolve: (data) => resolve(data as T),
        reject,
        timer,
      });

      const envelope: RpcRequestEnvelope = { id, request };
      vscode.postMessage(envelope);
    });
  }

  // Notify host once listeners are attached so queued focusFile events arrive
  window.setTimeout(() => {
    vscode.postMessage({ type: 'webviewReady' });
  }, 0);

  return {
    request: call,
    onSnapshot: (listener) => {
      snapshotListeners.add(listener);
      return () => snapshotListeners.delete(listener);
    },
    listRepos: () => call<RepoInfo[]>({ type: 'listRepos' }),
    getRepoStatus: (repoRoot) => call<RepoStatus>({ type: 'getRepoStatus', repoRoot }),
    loadFileDiff: (repoRoot, path, options) =>
      call<DiffDocument>({
        type: 'loadFileDiff',
        repoRoot,
        path,
        origPath: options.origPath,
        whitespaceMode: options.whitespaceMode,
        isUntracked: options.isUntracked,
      }),
    loadMergeConflict: (repoRoot, path) =>
      call<MergeDocument>({ type: 'loadMergeConflict', repoRoot, path }),
    resolveMergeConflict: (repoRoot, path, content, lineEnding, deleteFile) =>
      call<void>({
        type: 'resolveMergeConflict',
        repoRoot,
        path,
        content,
        lineEnding,
        deleteFile,
      }),
    resolveConflictUsingSide: (repoRoot, path, side) =>
      call<void>({ type: 'resolveConflictUsingSide', repoRoot, path, side }),
    stageFiles: (repoRoot, paths) => call<void>({ type: 'stageFiles', repoRoot, paths }),
    unstageFiles: (repoRoot, paths) => call<void>({ type: 'unstageFiles', repoRoot, paths }),
    stageHunk: (repoRoot, path, hunkIndex, whitespaceMode, origPath, expected) =>
      call<void>({ type: 'stageHunk', repoRoot, path, hunkIndex, whitespaceMode, origPath, expected }),
    unstageHunk: (repoRoot, path, hunkIndex, whitespaceMode, origPath, expected) =>
      call<void>({ type: 'unstageHunk', repoRoot, path, hunkIndex, whitespaceMode, origPath, expected }),
    discardFile: (repoRoot, path, isUntracked, origPath) =>
      call<void>({ type: 'discardFile', repoRoot, path, isUntracked, origPath }),
    discardFiles: (repoRoot, items) =>
      call<void>({ type: 'discardFiles', repoRoot, items }),
    addToGitignore: (repoRoot, pattern) =>
      call<{ added: boolean; pattern: string }>({ type: 'addToGitignore', repoRoot, pattern }),
    commit: (repoRoot, message, amend) =>
      call<CommitResult>({ type: 'commit', repoRoot, message, amend }),
    commitAndPush: (repoRoot, message, amend) =>
      call<CommitResult>({ type: 'commitAndPush', repoRoot, message, amend }),
    getLastCommitMessage: (repoRoot) =>
      call<string>({ type: 'getLastCommitMessage', repoRoot }),
    getRecentCommitMessages: (repoRoot, limit = 15) =>
      call<string[]>({ type: 'getRecentCommitMessages', repoRoot, limit }),
    suggestCommitMessage: (repoRoot) =>
      call<CommitSuggestionResult>({ type: 'suggestCommitMessage', repoRoot }),
    writeWorkingFile: (repoRoot, path, content, lineEnding, expectedContent) =>
      call<void>({
        type: 'writeWorkingFile',
        repoRoot,
        path,
        content,
        lineEnding,
        expectedContent,
      }),
    listBranches: (repoRoot) => call<BranchListItem[]>({ type: 'listBranches', repoRoot }),
    createBranch: (repoRoot, name, checkout) =>
      call<void>({ type: 'createBranch', repoRoot, name, checkout }),
    fetch: (repoRoot) => call<void>({ type: 'fetch', repoRoot }),
    getGitLog: (repoRoot, query) => call<GitLogPage>({ type: 'getGitLog', repoRoot, query }),
    getCommitDetail: (repoRoot, hash) => call<CommitDetail>({ type: 'getCommitDetail', repoRoot, hash }),
    loadCommitFileDiff: (repoRoot, hash, parentHash, path, origPath, whitespaceMode) =>
      call<DiffDocument>({
        type: 'loadCommitFileDiff',
        repoRoot,
        hash,
        parentHash,
        path,
        origPath,
        whitespaceMode,
      }),
    loadCompareWithLocalDiff: (repoRoot, hash, path, whitespaceMode) =>
      call<DiffDocument>({
        type: 'loadCompareWithLocalDiff',
        repoRoot,
        hash,
        path,
        whitespaceMode,
      }),
    loadCompareWithBranchDiff: (repoRoot, branch, path, whitespaceMode) =>
      call<DiffDocument>({
        type: 'loadCompareWithBranchDiff',
        repoRoot,
        branch,
        path,
        whitespaceMode,
      }),
    listStashes: (repoRoot) => call<GitStashEntry[]>({ type: 'listStashes', repoRoot }),
    createStash: (repoRoot, message, includeUntracked, paths) =>
      call<void>({ type: 'createStash', repoRoot, message, includeUntracked, paths }),
    getStashFiles: (repoRoot, stashRef) =>
      call<CommitFileChange[]>({ type: 'getStashFiles', repoRoot, stashRef }),
    loadStashFileDiff: (repoRoot, stashRef, path, origPath, whitespaceMode) =>
      call<DiffDocument>({
        type: 'loadStashFileDiff',
        repoRoot,
        stashRef,
        path,
        origPath,
        whitespaceMode,
      }),
    getRebasePlan: (repoRoot, ontoHash) =>
      call<RebasePlanItem[]>({ type: 'getRebasePlan', repoRoot, ontoHash }),
    runInteractiveRebase: (repoRoot, ontoHash, items) =>
      call<RebaseRunResult>({ type: 'runInteractiveRebase', repoRoot, ontoHash, items }),
    continueRebase: (repoRoot) => call<RebaseRunResult>({ type: 'continueRebase', repoRoot }),
    abortRebase: (repoRoot) => call<void>({ type: 'abortRebase', repoRoot }),
    getFileBlame: (repoRoot, path) => call<BlameLineInfo[]>({ type: 'getFileBlame', repoRoot, path }),
    continueGitOperation: (repoRoot) =>
      call<RebaseRunResult>({ type: 'continueGitOperation', repoRoot }),
    skipGitOperation: (repoRoot) => call<RebaseRunResult>({ type: 'skipGitOperation', repoRoot }),
    abortGitOperation: (repoRoot) => call<void>({ type: 'abortGitOperation', repoRoot }),
    resetToCommit: (repoRoot, hash, mode) =>
      call<void>({ type: 'resetToCommit', repoRoot, hash, mode }),
    checkoutCommit: (repoRoot, hash) => call<void>({ type: 'checkoutCommit', repoRoot, hash }),
    createBranchAtCommit: (repoRoot, name, hash) =>
      call<void>({ type: 'createBranchAtCommit', repoRoot, name, hash }),
    openGitLogPanel: (repoRoot, pathFilter) =>
      call<void>({ type: 'openGitLogPanel', repoRoot, pathFilter }),
    openStashPanel: (repoRoot) => call<void>({ type: 'openStashPanel', repoRoot }),
    openInEditor: (repoRoot, path, line) =>
      call<void>({ type: 'openInEditor', repoRoot, path, line }),
    openFileDiff: (repoRoot, path) =>
      call<void>({ type: 'openFileDiff', repoRoot, path }),
    revealInOS: (repoRoot, path) =>
      call<void>({ type: 'revealInOS', repoRoot, path }),
    revealSidebar: () => call<void>({ type: 'revealSidebar' }),
    openFolder: () => call<void>({ type: 'openFolder' }),
    onHostEvent: (listener) => {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    },
  };
}
