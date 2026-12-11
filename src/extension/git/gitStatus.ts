import { isUtf8 } from 'node:buffer';
import fs from 'node:fs/promises';
import path from 'node:path';
import { computeDiff, normalizeLineEndings } from '../../shared/diffEngine';
import { annotateHunkStageStates } from '../../shared/hunkPatch';
import { computeThreeWayMerge } from '../../shared/mergeEngine';
import type {
  BranchInfo,
  DiffDocument,
  DisplayStatus,
  FileChange,
  GitOperationState,
  MergeDocument,
  RepoStatus,
  StageState,
  WhitespaceMode,
} from '../../shared/protocol';
import { resolveSafeRepoEntryPath, resolveSafeRepoPath, runGit } from './gitRunner';

const BINARY_PROBE_BYTES = 8192;

export function isBinaryBuffer(buf: Buffer): boolean {
  const len = Math.min(buf.length, BINARY_PROBE_BYTES);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) {
      return true;
    }
  }
  return false;
}

/** Text we cannot decode losslessly (Shift-JIS, Latin-1, ...). Writing it back would corrupt it. */
export function hasUnsupportedEncoding(...bufs: Buffer[]): boolean {
  return bufs.some((buf) => !isUtf8(buf));
}

function deriveStageState(indexStatus: string, worktreeStatus: string): StageState {
  const hasIndex = indexStatus !== '.' && indexStatus !== ' ' && indexStatus !== '?';
  const hasWorktree = worktreeStatus !== '.' && worktreeStatus !== ' ' && worktreeStatus !== '?';
  if (hasIndex && hasWorktree) {
    return 'partial';
  }
  if (hasIndex) {
    return 'staged';
  }
  return 'unstaged';
}

function deriveDisplayStatus(indexStatus: string, worktreeStatus: string): DisplayStatus {
  if (indexStatus === 'R' || worktreeStatus === 'R' || indexStatus === 'C' || worktreeStatus === 'C') {
    return 'renamed';
  }
  if (indexStatus === 'D' || worktreeStatus === 'D') {
    return 'deleted';
  }
  if (indexStatus === 'A' || worktreeStatus === 'A') {
    return 'added';
  }
  return 'modified';
}

export function parsePorcelainV2Status(raw: string, repoRoot: string): RepoStatus {
  const branch: BranchInfo = {
    name: 'HEAD',
    oid: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    detached: false,
    unborn: false,
  };

  const files: FileChange[] = [];
  const tokens = raw.split('\0');

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) {
      continue;
    }

    if (token.startsWith('# ')) {
      if (token.startsWith('# branch.oid ')) {
        const oid = token.slice('# branch.oid '.length).trim();
        if (oid === '(initial)') {
          branch.unborn = true;
          branch.oid = null;
        } else {
          branch.oid = oid;
        }
      } else if (token.startsWith('# branch.head ')) {
        const head = token.slice('# branch.head '.length).trim();
        if (head === '(detached)') {
          branch.detached = true;
        } else {
          branch.name = head;
        }
      } else if (token.startsWith('# branch.upstream ')) {
        branch.upstream = token.slice('# branch.upstream '.length).trim();
      } else if (token.startsWith('# branch.ab ')) {
        const ab = token.slice('# branch.ab '.length).trim();
        const match = ab.match(/\+(\d+)\s+-(\d+)/);
        if (match) {
          branch.ahead = Number.parseInt(match[1], 10);
          branch.behind = Number.parseInt(match[2], 10);
        }
      }
      continue;
    }

    if (token.startsWith('? ')) {
      const filePath = token.slice(2);
      files.push({
        path: filePath,
        indexStatus: '?',
        worktreeStatus: '?',
        stageState: 'untracked',
        displayStatus: 'untracked',
      });
      continue;
    }

    if (token.startsWith('1 ')) {
      // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
      const match = token.match(/^1 (.)(.) \S+ \S+ \S+ \S+ \S+ \S+ (.+)$/);
      if (match) {
        const [, indexStatus, worktreeStatus, filePath] = match;
        files.push({
          path: filePath,
          indexStatus,
          worktreeStatus,
          stageState: deriveStageState(indexStatus, worktreeStatus),
          displayStatus: deriveDisplayStatus(indexStatus, worktreeStatus),
        });
      }
      continue;
    }

    if (token.startsWith('2 ')) {
      // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>
      const match = token.match(/^2 (.)(.) \S+ \S+ \S+ \S+ \S+ \S+ \S+ (.+)$/);
      const origPath = tokens[i + 1] ?? undefined;
      i += 1;
      if (match) {
        const [, indexStatus, worktreeStatus, filePath] = match;
        files.push({
          path: filePath,
          origPath,
          indexStatus,
          worktreeStatus,
          stageState: deriveStageState(indexStatus, worktreeStatus),
          displayStatus: deriveDisplayStatus(indexStatus, worktreeStatus),
        });
      }
      continue;
    }

    if (token.startsWith('u ')) {
      // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
      const match = token.match(/^u (.)(.) \S+ \S+ \S+ \S+ \S+ \S+ \S+ \S+ (.+)$/);
      if (match) {
        const [, indexStatus, worktreeStatus, filePath] = match;
        files.push({
          path: filePath,
          indexStatus,
          worktreeStatus,
          stageState: 'conflicted',
          displayStatus: 'conflicted',
          conflictCode: `${indexStatus}${worktreeStatus}`,
        });
      }
    }
  }

  if (branch.detached) {
    const shortSha = branch.oid ? branch.oid.slice(0, 7) : 'unknown';
    branch.name = `HEAD @ ${shortSha}`;
  }

  return {
    repoRoot,
    repoName: path.basename(repoRoot),
    branch,
    files,
  };
}

async function gitPathExists(repoRoot: string, name: string): Promise<string | null> {
  const pathRes = await runGit(repoRoot, ['rev-parse', '--git-path', name], {
    allowExitCodes: [0, 128],
  });
  if (pathRes.exitCode !== 0) {
    return null;
  }
  const rawPath = String(pathRes.stdout).trim();
  const fullPath = path.isAbsolute(rawPath) ? rawPath : path.join(repoRoot, rawPath);
  try {
    await fs.stat(fullPath);
    return fullPath;
  } catch {
    return null;
  }
}

export async function detectGitOperation(repoRoot: string): Promise<GitOperationState | null> {
  const rebaseMergeDir = await gitPathExists(repoRoot, 'rebase-merge');
  if (rebaseMergeDir) {
    let step: string | undefined;
    try {
      const [msgnum, end] = await Promise.all([
        fs.readFile(path.join(rebaseMergeDir, 'msgnum'), 'utf8'),
        fs.readFile(path.join(rebaseMergeDir, 'end'), 'utf8'),
      ]);
      const cur = msgnum.trim();
      const total = end.trim();
      if (cur && total) {
        step = `${cur}/${total}`;
      }
    } catch {
      // Optional step metadata
    }
    return {
      kind: 'rebase',
      label: step ? `Rebase in progress (${step})` : 'Rebase in progress',
      step,
    };
  }

  const rebaseApplyDir = await gitPathExists(repoRoot, 'rebase-apply');
  if (rebaseApplyDir) {
    return { kind: 'rebase', label: 'Rebase in progress' };
  }

  if (await gitPathExists(repoRoot, 'MERGE_HEAD')) {
    return { kind: 'merge', label: 'Merge in progress' };
  }

  if (await gitPathExists(repoRoot, 'CHERRY_PICK_HEAD')) {
    return { kind: 'cherry-pick', label: 'Cherry-pick in progress' };
  }

  if (await gitPathExists(repoRoot, 'REVERT_HEAD')) {
    return { kind: 'revert', label: 'Revert in progress' };
  }

  return null;
}

/** The status bar and both views refresh within a few milliseconds of each other */
const STATUS_SHARE_MS = 15;
const upcomingStatus = new Map<string, Promise<RepoStatus>>();

/**
 * Callers that ask at almost the same time get the same result. Git only starts after they asked,
 * so nobody is given a status from before their own change.
 */
export function getRepoStatus(repoRoot: string): Promise<RepoStatus> {
  let status = upcomingStatus.get(repoRoot);
  if (!status) {
    status = new Promise((resolve) => setTimeout(resolve, STATUS_SHARE_MS)).then(() => {
      upcomingStatus.delete(repoRoot);
      return readRepoStatus(repoRoot);
    });
    upcomingStatus.set(repoRoot, status);
  }
  return status;
}

async function readRepoStatus(repoRoot: string): Promise<RepoStatus> {
  const [res, operation] = await Promise.all([
    runGit(repoRoot, [
      'status',
      '--porcelain=v2',
      '--branch',
      '--untracked-files=all',
      '-z',
    ]),
    detectGitOperation(repoRoot),
  ]);
  const parsed = parsePorcelainV2Status(String(res.stdout), repoRoot);
  parsed.operation = operation;
  return parsed;
}

async function readHeadBuffer(repoRoot: string, gitPath: string): Promise<Buffer> {
  const res = await runGit(repoRoot, ['show', `HEAD:${gitPath}`], {
    encoding: 'buffer',
    allowExitCodes: [0, 128],
  });
  if (res.exitCode !== 0) {
    return Buffer.alloc(0);
  }
  return Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout);
}

export async function readIndexBuffer(repoRoot: string, gitPath: string): Promise<Buffer> {
  const res = await runGit(repoRoot, ['show', `:${gitPath}`], {
    encoding: 'buffer',
    allowExitCodes: [0, 128],
  });
  if (res.exitCode !== 0) {
    return Buffer.alloc(0);
  }
  return Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout);
}

export interface LoadFileDiffOptions {
  origPath?: string;
  whitespaceMode: WhitespaceMode;
  isUntracked?: boolean;
}

/** A folder listed as one changed entry is a submodule (or nested repo): compare its commits. */
async function loadSubmoduleDiff(
  repoRoot: string,
  relPath: string,
  absPath: string,
  options: LoadFileDiffOptions,
): Promise<DiffDocument> {
  const describe = async (cwd: string, rev: string): Promise<string> => {
    const res = await runGit(cwd, ['rev-parse', '--verify', '--quiet', rev], {
      allowExitCodes: [0, 1, 128],
    });
    return res.exitCode === 0 ? `Subproject commit ${String(res.stdout).trim()}` : '';
  };
  const [head, index, working, dirty] = await Promise.all([
    options.isUntracked ? '' : describe(repoRoot, `HEAD:${options.origPath ?? relPath}`),
    options.isUntracked ? '' : describe(repoRoot, `:${relPath}`),
    describe(absPath, 'HEAD'),
    runGit(absPath, ['status', '--porcelain'], { allowExitCodes: [0, 128] }),
  ]);
  const line = (text: string) => (text ? `${text}\n` : '');
  const isDirty = String(dirty.stdout).trim().length > 0;
  const doc = computeDiff(line(head), line(working && isDirty ? `${working}-dirty` : working), {
    path: relPath,
    origPath: options.origPath,
    whitespaceMode: options.whitespaceMode,
    editable: false,
  });
  const indexContent = line(index);
  return {
    ...doc,
    isSubmodule: true,
    indexContent,
    hunks: annotateHunkStageStates(
      doc.leftContent,
      indexContent,
      doc.rightContent,
      doc.hunks,
      options.whitespaceMode,
    ),
  };
}

export async function loadFileDiff(
  repoRoot: string,
  relPath: string,
  options: LoadFileDiffOptions,
): Promise<DiffDocument> {
  const safePath = await resolveSafeRepoPath(repoRoot, relPath);

  const entryPath = await resolveSafeRepoEntryPath(repoRoot, relPath);
  const entry = await fs.lstat(entryPath).catch(() => null);
  if (entry?.isDirectory()) {
    return loadSubmoduleDiff(repoRoot, relPath, entryPath, options);
  }

  const readWorking = async (): Promise<{ buf: Buffer; exists: boolean }> => {
    try {
      const buf = await fs.readFile(safePath);
      return { buf, exists: true };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        return { buf: Buffer.alloc(0), exists: false };
      }
      throw err;
    }
  };

  const [leftBuf, indexBuf, working] = await Promise.all([
    options.isUntracked
      ? Promise.resolve(Buffer.alloc(0))
      : readHeadBuffer(repoRoot, options.origPath ?? relPath),
    options.isUntracked ? Promise.resolve(Buffer.alloc(0)) : readIndexBuffer(repoRoot, relPath),
    readWorking(),
  ]);

  const rightBuf = working.buf;
  const workingExists = working.exists;

  if (isBinaryBuffer(leftBuf) || isBinaryBuffer(rightBuf)) {
    return {
      path: relPath,
      origPath: options.origPath,
      kind: 'binary',
      leftContent: '',
      rightContent: '',
      leftSize: leftBuf.length,
      rightSize: rightBuf.length,
      hunks: [],
      wordDiffSkipped: true,
      lineEnding: '\n',
      editable: false,
    };
  }

  const unsupportedEncoding = hasUnsupportedEncoding(leftBuf, indexBuf, rightBuf);
  const doc = computeDiff(leftBuf.toString('utf8'), rightBuf.toString('utf8'), {
    path: relPath,
    origPath: options.origPath,
    whitespaceMode: options.whitespaceMode,
    editable: workingExists && !unsupportedEncoding,
    leftSize: leftBuf.length,
    rightSize: rightBuf.length,
  });

  const indexText = normalizeLineEndings(indexBuf.toString('utf8'));
  doc.indexContent = indexText;
  doc.unsupportedEncoding = unsupportedEncoding;
  doc.hunks = annotateHunkStageStates(
    doc.leftContent,
    indexText,
    doc.rightContent,
    doc.hunks,
    options.whitespaceMode,
  );
  return doc;
}

async function readStageBuffer(
  repoRoot: string,
  stage: 1 | 2 | 3,
  gitPath: string,
): Promise<{ buf: Buffer; exists: boolean }> {
  const res = await runGit(repoRoot, ['show', `:${stage}:${gitPath}`], {
    encoding: 'buffer',
    allowExitCodes: [0, 128],
  });
  if (res.exitCode !== 0) {
    return { buf: Buffer.alloc(0), exists: false };
  }
  const buf = Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout);
  return { buf, exists: true };
}

async function readGitMetaFile(repoRoot: string, name: string): Promise<string | null> {
  const pathRes = await runGit(repoRoot, ['rev-parse', '--git-path', name], {
    allowExitCodes: [0, 128],
  });
  if (pathRes.exitCode !== 0) {
    return null;
  }
  const rawPath = String(pathRes.stdout).trim();
  const fullPath = path.isAbsolute(rawPath) ? rawPath : path.join(repoRoot, rawPath);
  try {
    return (await fs.readFile(fullPath, 'utf8')).trim();
  } catch {
    return null;
  }
}

async function resolveMergeLabels(repoRoot: string): Promise<{ leftLabel: string; rightLabel: string }> {
  const headRes = await runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'], {
    allowExitCodes: [0, 128],
  });
  const headName = headRes.exitCode === 0 ? String(headRes.stdout).trim() : '';
  const leftLabel = headName && headName !== 'HEAD' ? `Yours (${headName})` : 'Yours (HEAD)';

  const mergeMsg = await readGitMetaFile(repoRoot, 'MERGE_MSG');
  if (mergeMsg) {
    const firstLine = mergeMsg.split('\n')[0] ?? '';
    const branchMatch =
      /Merge (?:remote-tracking )?branch '([^']+)'/i.exec(firstLine) ??
      /Merge (?:pull request|tag) '?([^'\s]+)'?/i.exec(firstLine);
    if (branchMatch?.[1]) {
      return { leftLabel, rightLabel: `Theirs (${branchMatch[1]})` };
    }
  }

  const rebaseHead = await readGitMetaFile(repoRoot, 'REBASE_HEAD');
  if (rebaseHead) {
    return { leftLabel, rightLabel: `Theirs (Rebase ${rebaseHead.slice(0, 7)})` };
  }

  const cherryHead = await readGitMetaFile(repoRoot, 'CHERRY_PICK_HEAD');
  if (cherryHead) {
    return { leftLabel, rightLabel: `Theirs (Cherry-Pick ${cherryHead.slice(0, 7)})` };
  }

  const mergeHead = await readGitMetaFile(repoRoot, 'MERGE_HEAD');
  if (mergeHead) {
    return { leftLabel, rightLabel: `Theirs (${mergeHead.slice(0, 7)})` };
  }

  return { leftLabel, rightLabel: 'Theirs (Incoming)' };
}

export async function loadMergeConflict(repoRoot: string, relPath: string): Promise<MergeDocument> {
  await resolveSafeRepoPath(repoRoot, relPath);

  const [status, baseStage, leftStage, rightStage, labels] = await Promise.all([
    getRepoStatus(repoRoot),
    readStageBuffer(repoRoot, 1, relPath),
    readStageBuffer(repoRoot, 2, relPath),
    readStageBuffer(repoRoot, 3, relPath),
    resolveMergeLabels(repoRoot),
  ]);

  const entry = status.files.find((f) => f.path === relPath);
  const conflictCode = entry?.conflictCode ?? 'UU';

  if (
    isBinaryBuffer(baseStage.buf) ||
    isBinaryBuffer(leftStage.buf) ||
    isBinaryBuffer(rightStage.buf) ||
    hasUnsupportedEncoding(baseStage.buf, leftStage.buf, rightStage.buf)
  ) {
    return {
      path: relPath,
      conflictCode,
      kind: 'binary',
      baseContent: '',
      leftContent: '',
      rightContent: '',
      initialResultContent: '',
      leftLabel: labels.leftLabel,
      rightLabel: labels.rightLabel,
      leftExists: leftStage.exists,
      rightExists: rightStage.exists,
      leftSize: leftStage.buf.length,
      rightSize: rightStage.buf.length,
      lineEnding: '\n',
      hunks: [],
    };
  }

  return computeThreeWayMerge(
    baseStage.buf.toString('utf8'),
    leftStage.buf.toString('utf8'),
    rightStage.buf.toString('utf8'),
    {
      path: relPath,
      conflictCode,
      leftLabel: labels.leftLabel,
      rightLabel: labels.rightLabel,
      leftExists: leftStage.exists,
      rightExists: rightStage.exists,
      leftSize: leftStage.buf.length,
      rightSize: rightStage.buf.length,
    },
  );
}
