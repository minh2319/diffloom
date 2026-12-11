export type WhitespaceMode = 'none' | 'trim' | 'all';

export type StageState = 'staged' | 'unstaged' | 'partial' | 'untracked' | 'conflicted';

export type HunkStageState = 'staged' | 'unstaged' | 'partial';

export type DisplayStatus = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted';

export interface BranchInfo {
  name: string;
  oid: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  detached: boolean;
  unborn: boolean;
}

export interface BranchListItem {
  name: string;
  current: boolean;
  remote: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  /** The upstream branch was deleted on the remote */
  upstreamGone?: boolean;
  lastCommitDate?: string;
  lastCommitSubject?: string;
}

/** View settings kept between sessions */
export interface Preferences {
  themePreference?: 'auto' | 'dark' | 'light';
  codeFontSize?: number;
  viewMode?: 'sideBySide' | 'unified';
  whitespaceMode?: WhitespaceMode;
  flatMode?: boolean;
  collapseUnchanged?: boolean;
}

/** A named group of changed files. A file is in one list at most. */
export interface Changelist {
  name: string;
  paths: string[];
  /** Files that are in no list yet belong to this one */
  active?: boolean;
  /** Commit message kept for when this list is committed */
  message?: string;
}

export type PullStrategy = 'merge' | 'rebase';

export interface PlannedCommit {
  hash: string;
  shortHash: string;
  authorName: string;
  subject: string;
}

export interface PushPlan {
  branch: string;
  remote: string | null;
  remotes: string[];
  remoteBranch: string;
  /** Last known commit of the remote branch, or null when it does not exist there yet */
  remoteHash: string | null;
  commits: PlannedCommit[];
  totalCommits: number;
  /** Commits on the remote that a force push would remove */
  behind: number;
}

export interface PushTarget {
  remote: string;
  remoteBranch: string;
  /** Force push, but only if the remote branch is still at this commit (empty: must not exist) */
  forceFrom?: string;
}

/** Recovery point stored automatically before an action that can lose work */
export interface SnapshotEntry {
  id: string;
  label: string;
  dateMs: number;
  branch: string | null;
  shortHead: string | null;
  /** Set when the action touched only these files */
  paths?: string[];
  canRestoreAll: boolean;
  /** Untracked files too large to keep */
  skippedFiles: number;
}

/** 0-based half-open line range on one side of a diff */
export interface LineSelection {
  side: 'left' | 'right';
  start: number;
  end: number;
}

export interface CommitWarning {
  kind: 'secret' | 'conflict-marker' | 'leftover' | 'large-file';
  path: string;
  line?: number;
  message: string;
}

export interface CommitResult {
  hash: string;
  /** The commit was made, but pushing it failed */
  pushError?: RpcErrorPayload;
}

export interface FileChange {
  path: string;
  origPath?: string;
  indexStatus: string;
  worktreeStatus: string;
  stageState: StageState;
  displayStatus: DisplayStatus;
  conflictCode?: string;
}

export interface RepoInfo {
  repoRoot: string;
  repoName: string;
}

export interface RepoStatus {
  repoRoot: string;
  repoName: string;
  branch: BranchInfo;
  files: FileChange[];
  operation?: GitOperationState | null;
}

export type GitOperationKind = 'merge' | 'rebase' | 'cherry-pick' | 'revert';

export interface GitOperationState {
  kind: GitOperationKind;
  label: string;
  step?: string;
}

export interface BlameLineInfo {
  /** 1-based line number */
  line: number;
  hash: string;
  shortHash: string;
  author: string;
  dateIso: string;
  dateShort: string;
  summary: string;
  uncommitted: boolean;
  /** Heat bucket 0 (oldest) .. 4 (newest) for subtle JetBrains age shading */
  heat: number;
}

export interface InlineSpan {
  /** 0-based line index within the document */
  line: number;
  /** UTF-16 start column (matches CodeMirror 6 string indexing) */
  startCol: number;
  /** UTF-16 exclusive end column */
  endCol: number;
}

export type HunkKind = 'insert' | 'delete' | 'modify';

export interface DiffHunk {
  id: number;
  kind: HunkKind;
  /** 0-based half-open line range [leftStart, leftEnd) */
  leftStart: number;
  leftEnd: number;
  /** 0-based half-open line range [rightStart, rightEnd) */
  rightStart: number;
  rightEnd: number;
  leftWordSpans: InlineSpan[];
  rightWordSpans: InlineSpan[];
  stageState: HunkStageState;
}

export interface DiffDocument {
  path: string;
  origPath?: string;
  kind: 'text' | 'binary';
  leftContent: string;
  rightContent: string;
  indexContent?: string;
  leftSize: number;
  rightSize: number;
  hunks: DiffHunk[];
  wordDiffSkipped: boolean;
  lineEnding: '\n' | '\r\n';
  editable: boolean;
  /** Not valid UTF-8: shown read-only, because saving or staging hunks would corrupt it */
  unsupportedEncoding?: boolean;
  isSubmodule?: boolean;
}

/** An earlier commit that uncommitted lines could be moved into */
export interface FixupTarget {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  dateShort: string;
  /** How many of the selected lines it wrote */
  lines: number;
  /** Commits that get a new hash: this one and all after it */
  rewrites: number;
  isPushed: boolean;
  /** Signatures that would be lost */
  signed: number;
  blocked?: 'merge' | 'renamed';
}

export interface FixupResult {
  /** The new hash of the changed commit */
  hash: string;
  rewritten: number;
}

/** The texts a diff was computed from. Hunk numbers are only meaningful against these. */
export interface HunkBaseline {
  head: string;
  index: string;
  working: string;
}

export interface RpcErrorPayload {
  code: string;
  message: string;
  stderr?: string;
}

export interface CommitSuggestionResult {
  message: string;
  source: 'ai' | 'heuristic';
  scope: 'staged' | 'workingTree';
  fileCount: number;
}

export interface DiscardTarget {
  path: string;
  isUntracked: boolean;
  origPath?: string;
}

export type MergeChangeKind = 'left' | 'right' | 'both-same' | 'conflict';
export type MergeSideState = 'pending' | 'applied' | 'ignored';

export interface MergeHunk {
  id: number;
  kind: MergeChangeKind;
  /** 0-based half-open line ranges */
  leftStart: number;
  leftEnd: number;
  baseStart: number;
  baseEnd: number;
  rightStart: number;
  rightEnd: number;
  resultStart: number;
  resultEnd: number;
  leftState: MergeSideState;
  rightState: MergeSideState;
}

export interface MergeDocument {
  path: string;
  conflictCode: string;
  kind: 'text' | 'binary';
  baseContent: string;
  leftContent: string;
  rightContent: string;
  initialResultContent: string;
  leftLabel: string;
  rightLabel: string;
  leftExists: boolean;
  rightExists: boolean;
  leftSize: number;
  rightSize: number;
  lineEnding: '\n' | '\r\n';
  hunks: MergeHunk[];
}

export interface GitRefBadge {
  name: string;
  kind: 'head' | 'local' | 'remote' | 'tag';
  isHead?: boolean;
}

export interface GitLogCommit {
  hash: string;
  shortHash: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  dateIso: string;
  relativeDate: string;
  subject: string;
  refs: GitRefBadge[];
  /** In the history of some lines: the name the file had in this commit */
  linePath?: string;
}

/** Lines of a file, 1-based and inclusive, as they are in one commit */
export interface LineRange {
  path: string;
  start: number;
  end: number;
  rev: string;
}

export interface GitLogQuery {
  /** Only commits that changed these lines. Branch, path and content do not count then. */
  lines?: LineRange;
  search?: string;
  branch?: string;
  author?: string;
  path?: string;
  /** Only commits that add or remove this text */
  content?: string;
  sinceDays?: number;
  limit?: number;
  skip?: number;
}

export interface GitLogPage {
  commits: GitLogCommit[];
  hasMore: boolean;
}

export interface CommitFileChange {
  path: string;
  origPath?: string;
  status: DisplayStatus;
  additions: number;
  deletions: number;
}

export interface CommitDetail {
  hash: string;
  shortHash: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  dateIso: string;
  subject: string;
  body: string;
  refs: GitRefBadge[];
  files: CommitFileChange[];
}

export type ResetMode = 'soft' | 'mixed' | 'hard';

export interface GitStashEntry {
  ref: string;
  index: number;
  hash: string;
  shortHash: string;
  relativeDate: string;
  message: string;
  branch: string;
}

export type RebaseAction = 'pick' | 'reword' | 'squash' | 'fixup' | 'drop';

export interface RebasePlanItem {
  hash: string;
  shortHash: string;
  subject: string;
  authorName: string;
  action: RebaseAction;
  /** Full commit message, subject and body */
  message?: string;
  newMessage?: string;
}

export interface RebaseRunResult {
  status: 'completed' | 'conflict';
  message: string;
}

export type WebviewRequest =
  | { type: 'listRepos' }
  | { type: 'getRepoStatus'; repoRoot: string }
  | {
      type: 'loadFileDiff';
      repoRoot: string;
      path: string;
      origPath?: string;
      whitespaceMode: WhitespaceMode;
      isUntracked?: boolean;
    }
  | { type: 'loadMergeConflict'; repoRoot: string; path: string }
  | {
      type: 'resolveMergeConflict';
      repoRoot: string;
      path: string;
      content: string;
      lineEnding: '\n' | '\r\n';
      deleteFile?: boolean;
    }
  | {
      type: 'resolveConflictUsingSide';
      repoRoot: string;
      path: string;
      side: 'ours' | 'theirs';
    }
  | { type: 'stageFiles'; repoRoot: string; paths: string[] }
  | { type: 'unstageFiles'; repoRoot: string; paths: string[] }
  | {
      type: 'stageHunk';
      repoRoot: string;
      path: string;
      origPath?: string;
      hunkIndex: number;
      whitespaceMode: WhitespaceMode;
      expected?: HunkBaseline;
    }
  | {
      type: 'unstageHunk';
      repoRoot: string;
      path: string;
      origPath?: string;
      hunkIndex: number;
      whitespaceMode: WhitespaceMode;
      expected?: HunkBaseline;
    }
  | {
      type: 'discardFile';
      repoRoot: string;
      path: string;
      isUntracked: boolean;
      origPath?: string;
    }
  | { type: 'discardFiles'; repoRoot: string; items: DiscardTarget[] }
  | { type: 'addToGitignore'; repoRoot: string; pattern: string }
  | { type: 'commit'; repoRoot: string; message: string; amend: boolean }
  | { type: 'commitAndPush'; repoRoot: string; message: string; amend: boolean }
  | { type: 'getLastCommitMessage'; repoRoot: string }
  | { type: 'getRecentCommitMessages'; repoRoot: string; limit?: number }
  | { type: 'suggestCommitMessage'; repoRoot: string }
  | {
      type: 'writeWorkingFile';
      repoRoot: string;
      path: string;
      content: string;
      lineEnding: '\n' | '\r\n';
      expectedContent?: string;
    }
  | { type: 'listBranches'; repoRoot: string }
  | {
      type: 'switchBranch';
      repoRoot: string;
      branch: string;
      isRemote?: boolean;
      /** Set uncommitted changes aside and put them back after switching */
      carryChanges?: boolean;
    }
  | { type: 'mergeBranch'; repoRoot: string; branch: string }
  | { type: 'rebaseBranch'; repoRoot: string; onto: string }
  | { type: 'renameBranch'; repoRoot: string; name: string; newName: string }
  | { type: 'deleteBranch'; repoRoot: string; name: string; force: boolean }
  | { type: 'createBranch'; repoRoot: string; name: string; checkout: boolean }
  | { type: 'fetch'; repoRoot: string }
  | { type: 'pull'; repoRoot: string; strategy?: PullStrategy }
  | { type: 'getPushPlan'; repoRoot: string; remote?: string }
  | { type: 'push'; repoRoot: string; target?: PushTarget }
  | { type: 'checkCommit'; repoRoot: string }
  | {
      type: 'applyLines';
      repoRoot: string;
      path: string;
      origPath?: string;
      action: 'stage' | 'unstage';
      selection: LineSelection;
      whitespaceMode: WhitespaceMode;
      expected?: HunkBaseline;
    }
  | {
      type: 'findFixupTargets';
      repoRoot: string;
      path: string;
      origPath?: string;
      selection: LineSelection;
      whitespaceMode: WhitespaceMode;
      expected?: HunkBaseline;
    }
  | {
      type: 'fixupCommit';
      repoRoot: string;
      path: string;
      origPath?: string;
      selection: LineSelection;
      whitespaceMode: WhitespaceMode;
      expected?: HunkBaseline;
      hash: string;
    }
  | { type: 'createSnapshot'; repoRoot: string; label: string }
  | { type: 'listSnapshots'; repoRoot: string }
  | { type: 'getSnapshotFiles'; repoRoot: string; id: string }
  | {
      type: 'loadSnapshotFileDiff';
      repoRoot: string;
      id: string;
      path: string;
      whitespaceMode: WhitespaceMode;
    }
  | { type: 'restoreSnapshot'; repoRoot: string; id: string; paths?: string[] }
  | { type: 'getGitLog'; repoRoot: string; query: GitLogQuery }
  | { type: 'getCommitDetail'; repoRoot: string; hash: string }
  | {
      type: 'loadCommitFileDiff';
      repoRoot: string;
      hash: string;
      parentHash?: string;
      path: string;
      origPath?: string;
      whitespaceMode: WhitespaceMode;
    }
  | {
      type: 'loadCompareWithLocalDiff';
      repoRoot: string;
      hash: string;
      path: string;
      whitespaceMode: WhitespaceMode;
    }
  | {
      type: 'loadCompareWithBranchDiff';
      repoRoot: string;
      branch: string;
      path: string;
      whitespaceMode: WhitespaceMode;
    }
  | { type: 'listStashes'; repoRoot: string }
  | {
      type: 'createStash';
      repoRoot: string;
      message: string;
      includeUntracked: boolean;
      /** Stash only these files */
      paths?: string[];
    }
  | { type: 'getStashFiles'; repoRoot: string; stashRef: string }
  | {
      type: 'loadStashFileDiff';
      repoRoot: string;
      stashRef: string;
      path: string;
      origPath?: string;
      whitespaceMode: WhitespaceMode;
    }
  | { type: 'applyStash'; repoRoot: string; stashRef: string; expectedHash?: string }
  | { type: 'popStash'; repoRoot: string; stashRef: string; expectedHash?: string }
  | { type: 'dropStash'; repoRoot: string; stashRef: string; expectedHash?: string }
  | { type: 'getRebasePlan'; repoRoot: string; ontoHash: string }
  | {
      type: 'runInteractiveRebase';
      repoRoot: string;
      ontoHash: string;
      items: RebasePlanItem[];
    }
  | { type: 'continueRebase'; repoRoot: string }
  | { type: 'abortRebase'; repoRoot: string }
  | { type: 'getFileBlame'; repoRoot: string; path: string }
  | { type: 'continueGitOperation'; repoRoot: string }
  | { type: 'skipGitOperation'; repoRoot: string }
  | { type: 'abortGitOperation'; repoRoot: string }
  | { type: 'cherryPickCommit'; repoRoot: string; hash: string }
  | { type: 'revertCommit'; repoRoot: string; hash: string }
  | { type: 'resetToCommit'; repoRoot: string; hash: string; mode: ResetMode }
  | { type: 'checkoutCommit'; repoRoot: string; hash: string }
  | { type: 'createBranchAtCommit'; repoRoot: string; name: string; hash: string }
  | { type: 'openGitLogPanel'; repoRoot: string; pathFilter?: string }
  | { type: 'openStashPanel'; repoRoot: string }
  | { type: 'openRecoveryPanel'; repoRoot: string }
  | { type: 'loadPreferences' }
  | { type: 'loadChangelists'; repoRoot: string }
  | { type: 'saveChangelists'; repoRoot: string; changelists: Changelist[] }
  | { type: 'savePreferences'; preferences: Preferences }
  | { type: 'openInEditor'; repoRoot: string; path: string; line: number }
  | { type: 'openFileDiff'; repoRoot: string; path: string }
  | { type: 'revealInOS'; repoRoot: string; path: string }
  | { type: 'revealSidebar' }
  | { type: 'openFolder' };

export interface RpcRequestEnvelope {
  id: string;
  request: WebviewRequest;
}

export type RpcResponseEnvelope =
  | {
      id: string;
      ok: true;
      data: unknown;
      /** Recovery point that undoes this request */
      snapshotId?: string;
      /** The request ran, but no recovery point could be stored before it */
      snapshotFailed?: boolean;
    }
  | { id: string; ok: false; error: RpcErrorPayload };

export type HostEventEnvelope =
  | { event: 'focusFile'; path: string; repoRoot: string }
  | { event: 'openTab'; tab: 'diff' | 'log' | 'stash' | 'recovery'; repoRoot?: string; pathFilter?: string }
  /** With `filesOnly`, commits, branches and stashes are known to be unchanged */
  | { event: 'refreshRequested'; filesOnly?: boolean };

export function isRpcRequestEnvelope(msg: unknown): msg is RpcRequestEnvelope {
  if (typeof msg !== 'object' || msg === null) {
    return false;
  }
  const candidate = msg as Record<string, unknown>;
  if (typeof candidate.id !== 'string' || candidate.id.length === 0) {
    return false;
  }
  if (typeof candidate.request !== 'object' || candidate.request === null) {
    return false;
  }
  const req = candidate.request as Record<string, unknown>;
  return typeof req.type === 'string' && req.type.length > 0;
}

const MUTATING_REQUEST_TYPES = new Set<WebviewRequest['type']>([
  'stageFiles',
  'unstageFiles',
  'stageHunk',
  'unstageHunk',
  'discardFile',
  'discardFiles',
  'addToGitignore',
  'resolveMergeConflict',
  'resolveConflictUsingSide',
  'commit',
  'commitAndPush',
  'writeWorkingFile',
  'switchBranch',
  'createBranch',
  'mergeBranch',
  'rebaseBranch',
  'renameBranch',
  'deleteBranch',
  'applyLines',
  'fixupCommit',
  'createSnapshot',
  'restoreSnapshot',
  'fetch',
  'pull',
  'push',
  'cherryPickCommit',
  'revertCommit',
  'resetToCommit',
  'checkoutCommit',
  'createBranchAtCommit',
  'createStash',
  'applyStash',
  'popStash',
  'dropStash',
  'runInteractiveRebase',
  'continueRebase',
  'abortRebase',
  'continueGitOperation',
  'skipGitOperation',
  'abortGitOperation',
]);

export function isMutatingGitRequest(type: WebviewRequest['type']): boolean {
  return MUTATING_REQUEST_TYPES.has(type);
}

const READ_TIMEOUT_MS = 30_000;
// Commit hooks, large pushes and long rebases are slow, and git keeps going even if we stop waiting
const MUTATION_TIMEOUT_MS = 15 * 60_000;

export function requestTimeoutMs(type: WebviewRequest['type']): number {
  return isMutatingGitRequest(type) ? MUTATION_TIMEOUT_MS : READ_TIMEOUT_MS;
}
