import { diffArrays } from 'diff';
import fs from 'node:fs/promises';
import path from 'node:path';
import { normalizeLineEndings } from '../../shared/diffEngine';
import { computeNextIndexForHunk, splitRawLines } from '../../shared/hunkPatch';
import { computeNextIndexForLines } from '../../shared/linePatch';
import type {
  CommitResult,
  DiscardTarget,
  HunkBaseline,
  LineSelection,
  RebaseRunResult,
  WhitespaceMode,
} from '../../shared/protocol';
import { GitError, LITERAL_PATHS, resolveSafeRepoEntryPath, resolveSafeRepoPath, runGit } from './gitRunner';
import { pushRemote } from './gitBranch';
import { runRebaseStep } from './gitRebase';
import { createStash, popStash } from './gitStash';
import { detectGitOperation, hasUnsupportedEncoding } from './gitStatus';

export async function stageFiles(repoRoot: string, paths: string[]): Promise<void> {
  if (paths.length === 0) {
    return;
  }
  const stageable = await withoutStagedDeletions(repoRoot, paths);
  if (stageable.length > 0) {
    await runGit(repoRoot, [LITERAL_PATHS, 'add', '--', ...stageable]);
  }
}

/** A deletion that is already staged exists neither on disk nor in the index: `git add` rejects it. */
async function withoutStagedDeletions(repoRoot: string, paths: string[]): Promise<string[]> {
  const missing: string[] = [];
  await Promise.all(
    paths.map(async (p) => {
      try {
        await fs.lstat(path.join(repoRoot, p));
      } catch {
        missing.push(p);
      }
    }),
  );
  if (missing.length === 0) {
    return paths;
  }
  const res = await runGit(repoRoot, [LITERAL_PATHS, 'ls-files', '-z', '--', ...missing]);
  const indexed = new Set(String(res.stdout).split('\0'));
  const alreadyStaged = new Set(missing.filter((p) => !indexed.has(p)));
  return paths.filter((p) => !alreadyStaged.has(p));
}

async function hasHeadCommit(repoRoot: string): Promise<boolean> {
  const res = await runGit(repoRoot, ['rev-parse', '--verify', 'HEAD'], {
    allowExitCodes: [0, 128],
  });
  return res.exitCode === 0;
}

export async function unstageFiles(repoRoot: string, paths: string[]): Promise<void> {
  if (paths.length === 0) {
    return;
  }
  if (await hasHeadCommit(repoRoot)) {
    await runGit(repoRoot, [LITERAL_PATHS, 'restore', '--staged', '--', ...paths]);
  } else {
    await runGit(repoRoot, [LITERAL_PATHS, 'rm', '--cached', '-f', '--', ...paths]);
  }
}

async function existsInHead(repoRoot: string, relPath: string): Promise<boolean> {
  const res = await runGit(repoRoot, ['cat-file', '-e', `HEAD:${relPath}`], {
    allowExitCodes: [0, 128],
  });
  return res.exitCode === 0;
}

export async function discardFile(
  repoRoot: string,
  relPath: string,
  isUntracked: boolean,
  origPath?: string,
): Promise<void> {
  const safePath = await resolveSafeRepoEntryPath(repoRoot, relPath);
  if (isUntracked) {
    try {
      await fs.unlink(safePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
    return;
  }
  const hasHead = await hasHeadCommit(repoRoot);
  if (hasHead && (await existsInHead(repoRoot, relPath))) {
    await runGit(repoRoot, [LITERAL_PATHS, 'restore', '--source=HEAD', '--staged', '--worktree', '--', relPath]);
    return;
  }
  // Newly staged-added file (A .), renamed file, or unborn HEAD: remove from index & working tree
  await unstageFiles(repoRoot, [relPath]);
  try {
    await fs.unlink(safePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
  if (origPath && origPath !== relPath && hasHead && (await existsInHead(repoRoot, origPath))) {
    // Someone may have recreated the original path since the rename: keep that file, reset only the index
    const origOnDisk = await fs
      .lstat(await resolveSafeRepoEntryPath(repoRoot, origPath))
      .then(() => true, () => false);
    const targets = origOnDisk ? ['--staged'] : ['--staged', '--worktree'];
    await runGit(repoRoot, [LITERAL_PATHS, 'restore', '--source=HEAD', ...targets, '--', origPath]);
  }
}

export async function discardFiles(repoRoot: string, items: DiscardTarget[]): Promise<void> {
  for (const item of items) {
    await discardFile(repoRoot, item.path, item.isUntracked, item.origPath);
  }
}

export async function addToGitignore(
  repoRoot: string,
  rawPattern: string,
): Promise<{ added: boolean; pattern: string }> {
  const normalized = rawPattern.replace(/^\.\//, '');
  if (
    !normalized ||
    normalized.includes('\0') ||
    normalized.includes('\n') ||
    normalized.includes('\r') ||
    normalized.split('/').some((seg) => seg === '..')
  ) {
    throw new GitError('INVALID_PATH', `Invalid .gitignore pattern: ${rawPattern}`);
  }
  const pathCheck = normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
  if (pathCheck) {
    await resolveSafeRepoPath(repoRoot, pathCheck);
  }

  const gitignorePath = path.join(repoRoot, '.gitignore');
  let existing = '';
  try {
    existing = await fs.readFile(gitignorePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }

  // We get a file name, not a pattern: "[id].ts" must not end up ignoring "i.ts"
  const pattern = normalized
    .replace(/[\\*?[]/g, '\\$&')
    .replace(/^[#!]/, '\\$&')
    .replace(/ +$/, (spaces) => '\\ '.repeat(spaces.length));
  const lines = existing.split(/\r?\n/);
  if (lines.includes(pattern)) {
    return { added: false, pattern };
  }

  const eol = existing.includes('\r\n') ? '\r\n' : '\n';
  const needsLeadingNewline = existing.length > 0 && !existing.endsWith('\n');
  const nextContent = `${existing}${needsLeadingNewline ? eol : ''}${pattern}${eol}`;
  await fs.writeFile(gitignorePath, nextContent, 'utf8');
  return { added: true, pattern };
}

export async function commit(
  repoRoot: string,
  message: string,
  amend: boolean,
): Promise<{ hash: string }> {
  const trimmed = message.trim();
  if (!trimmed) {
    throw new GitError('EMPTY_COMMIT_MESSAGE', 'Commit message cannot be empty.');
  }

  const args = ['commit', '-m', trimmed];
  if (amend) {
    args.push('--amend');
  }
  await runGit(repoRoot, args);

  const hashRes = await runGit(repoRoot, ['rev-parse', '--short', 'HEAD']);
  return { hash: String(hashRes.stdout).trim() };
}

export async function getLastCommitMessage(repoRoot: string): Promise<string> {
  const res = await runGit(repoRoot, ['log', '-1', '--pretty=%B']);
  return String(res.stdout).trim();
}

export async function getRecentCommitMessages(repoRoot: string, limit = 15): Promise<string[]> {
  const fetchCount = Math.max(limit * 2, limit);
  const res = await runGit(repoRoot, ['log', '-n', String(fetchCount), '--pretty=%s'], {
    allowExitCodes: [0, 128],
  });
  if (res.exitCode !== 0) {
    return [];
  }
  const seen = new Set<string>();
  const messages: string[] = [];
  for (const line of String(res.stdout).split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    messages.push(trimmed);
    if (messages.length >= limit) {
      break;
    }
  }
  return messages;
}

/** Restores line endings lost in the editor. In mixed files every untouched line keeps its own. */
function applyLineEndings(content: string, previous: string, lineEnding: '\n' | '\r\n'): string {
  const isMixed = previous.includes('\r\n') && /(^|[^\r])\n/.test(previous);
  if (!isMixed) {
    return lineEnding === '\r\n' ? content.replace(/\n/g, '\r\n') : content;
  }

  const oldEols = splitRawLines(previous).map((l) => (l.endsWith('\r\n') ? '\r\n' : '\n'));
  const toKeys = (text: string) => splitRawLines(text).map((l) => l.replace(/\n$/, ''));
  const newLines = splitRawLines(content);
  const eols: string[] = [];
  let oldIdx = 0;
  let replacedEols: string[] = [];
  for (const part of diffArrays(toKeys(normalizeLineEndings(previous)), toKeys(content))) {
    const count = part.value.length;
    if (part.removed) {
      replacedEols = oldEols.slice(oldIdx, oldIdx + count);
      oldIdx += count;
      continue;
    }
    for (let i = 0; i < count; i++) {
      const eol = part.added ? replacedEols[i] : oldEols[oldIdx + i];
      eols.push(eol ?? eols[eols.length - 1] ?? lineEnding);
    }
    if (!part.added) {
      oldIdx += count;
    }
    replacedEols = [];
  }
  return newLines.map((line, i) => line.replace(/\n$/, eols[i])).join('');
}

function unsupportedEncodingError(relPath: string): GitError {
  return new GitError(
    'UNSUPPORTED_ENCODING',
    `${relPath} is not UTF-8. DiffLoom cannot change it without corrupting its text.`,
  );
}

/**
 * Writes editor content to disk. When expectedContent is given (the text the user started editing
 * from), the write is refused with FILE_CHANGED if the file on disk no longer matches it.
 */
export async function writeWorkingFile(
  repoRoot: string,
  relPath: string,
  content: string,
  lineEnding: '\n' | '\r\n',
  expectedContent?: string,
): Promise<void> {
  const safePath = await resolveSafeRepoPath(repoRoot, relPath);
  let current: Buffer | null = null;
  try {
    current = await fs.readFile(safePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
  if (current && hasUnsupportedEncoding(current)) {
    throw unsupportedEncodingError(relPath);
  }
  if (
    expectedContent !== undefined &&
    (current === null ||
      normalizeLineEndings(current.toString('utf8')) !== normalizeLineEndings(expectedContent))
  ) {
    throw new GitError('FILE_CHANGED', `${relPath} changed on disk since it was opened.`);
  }
  const finalContent = applyLineEndings(
    normalizeLineEndings(content),
    current?.toString('utf8') ?? '',
    lineEnding,
  );
  await fs.writeFile(safePath, finalContent, 'utf8');
}

async function readGitObject(repoRoot: string, spec: string): Promise<Buffer> {
  const res = await runGit(repoRoot, ['show', spec], {
    encoding: 'buffer',
    allowExitCodes: [0, 128],
  });
  if (res.exitCode !== 0) {
    return Buffer.alloc(0);
  }
  return Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout);
}

async function detectIndexFileMode(
  repoRoot: string,
  relPath: string,
  isExecutable: boolean,
): Promise<string> {
  const res = await runGit(repoRoot, [LITERAL_PATHS, 'ls-files', '--stage', '--', relPath], {
    allowExitCodes: [0, 128],
  });
  const line = String(res.stdout).trim();
  const match = line.match(/^(\d{6})\s+/);
  return match ? match[1] : isExecutable ? '100755' : '100644';
}

async function updateIndexContent(
  repoRoot: string,
  relPath: string,
  action: 'stage' | 'unstage',
  computeNext: (head: string, index: string, working: string) => string,
  origPath?: string,
  expected?: HunkBaseline,
): Promise<void> {
  const safePath = await resolveSafeRepoPath(repoRoot, relPath);
  const headPath = origPath ?? relPath;
  const headBuf = await readGitObject(repoRoot, `HEAD:${headPath}`);
  const indexBuf = await readGitObject(repoRoot, `:${relPath}`);

  let workingBuf = Buffer.alloc(0);
  let workingExists = true;
  try {
    workingBuf = await fs.readFile(safePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      workingExists = false;
    } else if (code !== 'EISDIR') {
      throw err;
    }
  }

  // Deleted files, submodules and symlinks have no text hunks: act on the whole entry
  const entry = workingExists
    ? await fs.lstat(await resolveSafeRepoEntryPath(repoRoot, relPath))
    : null;
  if (!entry || !entry.isFile()) {
    if (action === 'stage') {
      await stageFiles(repoRoot, [relPath]);
    } else {
      await unstageFiles(repoRoot, [relPath]);
    }
    return;
  }

  if (hasUnsupportedEncoding(headBuf, indexBuf, workingBuf)) {
    throw unsupportedEncodingError(relPath);
  }
  const headText = headBuf.toString('utf8');
  const indexText = indexBuf.toString('utf8');
  const workingText = workingBuf.toString('utf8');

  if (
    expected &&
    (normalizeLineEndings(headText) !== expected.head ||
      normalizeLineEndings(indexText) !== expected.index ||
      normalizeLineEndings(workingText) !== expected.working)
  ) {
    throw new GitError('FILE_CHANGED', `${relPath} changed since this diff was loaded.`);
  }

  const nextIndex = computeNext(headText, indexText, workingText);

  if (action === 'unstage' && nextIndex === '' && !(await existsInHead(repoRoot, headPath))) {
    await unstageFiles(repoRoot, [relPath]);
    return;
  }

  const isExecutable = (entry.mode & 0o100) !== 0;
  const mode = await detectIndexFileMode(repoRoot, relPath, isExecutable);
  // --path applies the same autocrlf / .gitattributes conversion as `git add`
  const hashRes = await runGit(repoRoot, ['hash-object', '-w', '--stdin', '--path', relPath], {
    stdin: Buffer.from(nextIndex, 'utf8'),
  });
  const oid = String(hashRes.stdout).trim();
  await runGit(repoRoot, ['update-index', '--add', '--cacheinfo', mode, oid, relPath]);
}

export async function stageHunk(
  repoRoot: string,
  relPath: string,
  hunkIndex: number,
  whitespaceMode: WhitespaceMode,
  origPath?: string,
  expected?: HunkBaseline,
): Promise<void> {
  await updateIndexContent(
    repoRoot,
    relPath,
    'stage',
    (head, index, working) =>
      computeNextIndexForHunk(head, index, working, hunkIndex, 'stage', whitespaceMode),
    origPath,
    expected,
  );
}

export async function unstageHunk(
  repoRoot: string,
  relPath: string,
  hunkIndex: number,
  whitespaceMode: WhitespaceMode,
  origPath?: string,
  expected?: HunkBaseline,
): Promise<void> {
  await updateIndexContent(
    repoRoot,
    relPath,
    'unstage',
    (head, index, working) =>
      computeNextIndexForHunk(head, index, working, hunkIndex, 'unstage', whitespaceMode),
    origPath,
    expected,
  );
}

/** Stages or unstages only the changed lines inside the selection. */
export async function applyLines(
  repoRoot: string,
  relPath: string,
  action: 'stage' | 'unstage',
  selection: LineSelection,
  whitespaceMode: WhitespaceMode,
  origPath?: string,
  expected?: HunkBaseline,
): Promise<void> {
  await updateIndexContent(
    repoRoot,
    relPath,
    action,
    (head, index, working) => {
      const next = computeNextIndexForLines(head, index, working, selection, action, whitespaceMode);
      if (next === null) {
        throw new GitError('NO_CHANGED_LINES', `There is nothing to ${action} in the selected lines.`);
      }
      return next;
    },
    origPath,
    expected,
  );
}

async function switchTarget(repoRoot: string, branch: string, isRemote: boolean): Promise<string[]> {
  if (!isRemote) {
    return ['switch', branch];
  }
  const remotes = String((await runGit(repoRoot, ['remote'])).stdout).split('\n').filter(Boolean);
  const remote = remotes.find((r) => branch.startsWith(`${r}/`));
  const localName = remote ? branch.slice(remote.length + 1) : branch.replace(/^[^/]+\//, '');
  const local = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', `refs/heads/${localName}`], {
    allowExitCodes: [0, 1],
  });
  return local.exitCode === 0 ? ['switch', localName] : ['switch', '--track', branch];
}

export async function switchBranch(
  repoRoot: string,
  branch: string,
  isRemote = false,
  carryChanges = false,
): Promise<RebaseRunResult> {
  if (!branch || branch.startsWith('-')) {
    throw new GitError('INVALID_BRANCH_NAME', `Invalid branch name: ${branch}`);
  }
  const args = await switchTarget(repoRoot, branch, isRemote);
  const done: RebaseRunResult = { status: 'completed', message: `Switched to ${args[args.length - 1]}` };
  if (!carryChanges) {
    try {
      await runGit(repoRoot, args);
    } catch (err) {
      if (err instanceof GitError && /would be overwritten by checkout/i.test(err.stderr)) {
        throw new GitError('LOCAL_CHANGES', 'Your uncommitted changes are in the way.', err.stderr);
      }
      throw err;
    }
    return done;
  }

  await createStash(repoRoot, `DiffLoom: before switching to ${branch}`, true);
  try {
    await runGit(repoRoot, args);
  } catch (err) {
    await popStash(repoRoot, 'stash@{0}');
    throw err;
  }
  const restored = await popStash(repoRoot, 'stash@{0}');
  return restored.status === 'completed' ? done : restored;
}

export async function createBranch(
  repoRoot: string,
  name: string,
  checkout = true,
): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) {
    throw new GitError('INVALID_BRANCH_NAME', 'Branch name cannot be empty.');
  }
  await runGit(repoRoot, ['check-ref-format', '--branch', trimmed]);
  await runGit(repoRoot, checkout ? ['checkout', '-b', trimmed] : ['branch', trimmed]);
}

export async function fetchRemote(repoRoot: string): Promise<void> {
  await runGit(repoRoot, ['fetch', '--prune']);
}

export async function commitAndPush(
  repoRoot: string,
  message: string,
  amend: boolean,
): Promise<CommitResult> {
  const committed = await commit(repoRoot, message, amend);
  try {
    await pushRemote(repoRoot);
  } catch (err) {
    if (err instanceof GitError) {
      return { ...committed, pushError: { code: err.code, message: err.message, stderr: err.stderr } };
    }
    throw err;
  }
  return committed;
}

export async function resolveMergeConflict(
  repoRoot: string,
  relPath: string,
  content: string,
  lineEnding: '\n' | '\r\n',
  deleteFile = false,
): Promise<void> {
  if (deleteFile) {
    const safePath = await resolveSafeRepoEntryPath(repoRoot, relPath);
    try {
      await fs.unlink(safePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
    const rmRes = await runGit(repoRoot, [LITERAL_PATHS, 'rm', '-f', '--', relPath], {
      allowExitCodes: [0, 128],
    });
    if (rmRes.exitCode !== 0) {
      await runGit(repoRoot, [LITERAL_PATHS, 'add', '-u', '--', relPath]);
    }
    return;
  }

  await writeWorkingFile(repoRoot, relPath, content, lineEnding);
  await runGit(repoRoot, [LITERAL_PATHS, 'add', '--', relPath]);
}

export async function resolveConflictUsingSide(
  repoRoot: string,
  relPath: string,
  side: 'ours' | 'theirs',
): Promise<void> {
  const safePath = await resolveSafeRepoEntryPath(repoRoot, relPath);
  const stage = side === 'ours' ? 2 : 3;
  const check = await runGit(repoRoot, ['cat-file', '-e', `:${stage}:${relPath}`], {
    allowExitCodes: [0, 128],
  });

  if (check.exitCode === 0) {
    await runGit(repoRoot, [LITERAL_PATHS, 'checkout', `--${side}`, '--', relPath]);
    await runGit(repoRoot, [LITERAL_PATHS, 'add', '--', relPath]);
    return;
  }

  // Chosen side deleted the file (DU / UD / DD)
  try {
    await fs.unlink(safePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err;
    }
  }
  await runGit(repoRoot, [LITERAL_PATHS, 'rm', '-f', '--', relPath]);
}

async function runGitNonInteractive(
  cwd: string,
  args: string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  if (args[0] === 'rebase') {
    return runRebaseStep(cwd, args);
  }
  const res = await runGit(cwd, ['-c', 'core.quotepath=false', ...args], {
    env: { GIT_EDITOR: 'true' },
    allowExitCodes: 'any',
  });
  return { ...res, stdout: String(res.stdout) };
}

export async function continueGitOperation(repoRoot: string): Promise<RebaseRunResult> {
  const op = await detectGitOperation(repoRoot);
  if (!op) {
    throw new GitError('NO_OPERATION', 'No merge, rebase, cherry-pick, or revert in progress.');
  }

  const args =
    op.kind === 'rebase'
      ? ['rebase', '--continue']
      : op.kind === 'merge'
        ? ['commit', '--no-edit']
        : op.kind === 'cherry-pick'
          ? ['cherry-pick', '--continue']
          : ['revert', '--continue'];

  const res = await runGitNonInteractive(repoRoot, args);
  if (res.exitCode === 0) {
    return { status: 'completed', message: `${op.kind} completed successfully.` };
  }
  const combined = `${res.stdout}\n${res.stderr}`;
  if (/CONFLICT|Resolve all conflicts|unmerged/i.test(combined)) {
    return { status: 'conflict', message: `More conflicts remain in ${op.kind}.` };
  }
  throw new GitError(
    'CONTINUE_FAILED',
    res.stderr.trim() || res.stdout.trim() || `Failed to continue ${op.kind}.`,
    res.stderr,
  );
}

export async function skipGitOperation(repoRoot: string): Promise<RebaseRunResult> {
  const op = await detectGitOperation(repoRoot);
  if (!op || op.kind === 'merge') {
    throw new GitError('NO_SKIPPABLE_OP', 'Skip is only available during rebase, cherry-pick, or revert.');
  }
  const args =
    op.kind === 'rebase'
      ? ['rebase', '--skip']
      : op.kind === 'cherry-pick'
        ? ['cherry-pick', '--skip']
        : ['revert', '--skip'];

  const res = await runGitNonInteractive(repoRoot, args);
  if (res.exitCode === 0) {
    return { status: 'completed', message: `Skipped commit and completed ${op.kind}.` };
  }
  const combined = `${res.stdout}\n${res.stderr}`;
  if (/CONFLICT|Resolve all conflicts/i.test(combined)) {
    return { status: 'conflict', message: `Skipped commit; more conflicts remain in ${op.kind}.` };
  }
  throw new GitError(
    'SKIP_FAILED',
    res.stderr.trim() || res.stdout.trim() || `Failed to skip ${op.kind}.`,
    res.stderr,
  );
}

export async function abortGitOperation(repoRoot: string): Promise<void> {
  const op = await detectGitOperation(repoRoot);
  if (!op) {
    throw new GitError('NO_OPERATION', 'No merge, rebase, cherry-pick, or revert in progress.');
  }
  const args =
    op.kind === 'rebase'
      ? ['rebase', '--abort']
      : op.kind === 'merge'
        ? ['merge', '--abort']
        : op.kind === 'cherry-pick'
          ? ['cherry-pick', '--abort']
          : ['revert', '--abort'];

  await runGit(repoRoot, args);
}
