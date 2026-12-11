import fs from 'node:fs/promises';
import { computeDiff } from '../../shared/diffEngine';
import type {
  CommitDetail,
  CommitFileChange,
  DiffDocument,
  DisplayStatus,
  GitLogCommit,
  GitLogPage,
  GitLogQuery,
  GitRefBadge,
  LineRange,
  ResetMode,
  WhitespaceMode,
  RebaseRunResult,
} from '../../shared/protocol';
import { GitError, LITERAL_PATHS, resolveSafeRepoPath, runGit } from './gitRunner';
import { hasUnsupportedEncoding, isBinaryBuffer } from './gitStatus';

const HEX_HASH_RE = /^[0-9a-f]{4,40}$/i;

function assertSafeHash(hash: string): string {
  const trimmed = hash.trim();
  if (!HEX_HASH_RE.test(trimmed)) {
    throw new GitError('INVALID_HASH', `Invalid commit hash: ${hash}`);
  }
  return trimmed;
}

export function parseDecorateFullRefs(raw: string): GitRefBadge[] {
  const trimmed = raw.trim();
  if (!trimmed) {
    return [];
  }
  const refs: GitRefBadge[] = [];
  for (const part of trimmed.split(',')) {
    const token = part.trim();
    if (!token) {
      continue;
    }
    if (token.startsWith('HEAD -> ')) {
      const target = token.slice('HEAD -> '.length).trim();
      const name = target.startsWith('refs/heads/') ? target.slice('refs/heads/'.length) : target;
      refs.push({ name, kind: 'local', isHead: true });
      continue;
    }
    if (token === 'HEAD') {
      refs.push({ name: 'HEAD', kind: 'head', isHead: true });
      continue;
    }
    if (token.startsWith('tag: ')) {
      const target = token.slice('tag: '.length).trim();
      const name = target.startsWith('refs/tags/') ? target.slice('refs/tags/'.length) : target;
      refs.push({ name, kind: 'tag' });
      continue;
    }
    if (token.startsWith('refs/heads/')) {
      refs.push({ name: token.slice('refs/heads/'.length), kind: 'local' });
      continue;
    }
    if (token.startsWith('refs/remotes/')) {
      const remoteName = token.slice('refs/remotes/'.length);
      if (remoteName.endsWith('/HEAD')) {
        continue;
      }
      refs.push({ name: remoteName, kind: 'remote' });
      continue;
    }
    if (token.startsWith('refs/tags/')) {
      refs.push({ name: token.slice('refs/tags/'.length), kind: 'tag' });
      continue;
    }
    refs.push({ name: token, kind: 'local' });
  }
  return refs;
}

const LOG_FIELDS = '%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%ar%x1f%D%x1f%s';

function parseLogRecords(raw: string): GitLogCommit[] {
  const commits: GitLogCommit[] = [];
  const records = raw.split('\x1e');
  for (const rec of records) {
    const trimmed = rec.replace(/^\r?\n/, '');
    if (!trimmed) {
      continue;
    }
    const fields = trimmed.split('\x1f');
    if (fields.length < 9) {
      continue;
    }
    const [hash, shortHash, parentsRaw, authorName, authorEmail, dateIso, relativeDate, refsRaw, subject] =
      fields;
    if (!hash) {
      continue;
    }
    commits.push({
      hash,
      shortHash,
      parents: parentsRaw ? parentsRaw.split(' ').filter(Boolean) : [],
      authorName,
      authorEmail,
      dateIso,
      relativeDate,
      subject: subject.replace(/\r?\n$/, ''),
      refs: parseDecorateFullRefs(refsRaw),
    });
  }
  return commits;
}

/** The name of the file after the commit, taken from the header of its patch */
function pathInPatch(patch: string): string | undefined {
  return /^\+\+\+ b\/(.+?)\t?$/m.exec(patch)?.[1] ?? /^--- a\/(.+?)\t?$/m.exec(patch)?.[1];
}

/** Commits that changed some lines, following them when they move or the file is renamed */
async function getLineHistory(
  repoRoot: string,
  { path, start, end, rev }: LineRange,
  args: string[],
  limit: number,
): Promise<GitLogPage> {
  // Git always adds the patch here, so it is told apart from the fields by a character of its own
  const res = await runGit(
    repoRoot,
    [
      '-c',
      'core.quotepath=false',
      'log',
      `-L${Math.max(1, Math.floor(start))},${Math.max(1, Math.floor(end))}:${path}`,
      `--pretty=format:%x1e${LOG_FIELDS}%x1d`,
      '--no-color',
      '--no-ext-diff',
      '--no-textconv',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      ...args,
      assertSafeHash(rev),
    ],
    { allowExitCodes: [0, 128] },
  );
  if (res.exitCode !== 0) {
    return { commits: [], hasMore: false };
  }
  const all = String(res.stdout)
    .split('\x1e')
    .flatMap((record) => {
      const [fields, patch = ''] = record.split('\x1d');
      return parseLogRecords(fields).map((c) => ({ ...c, linePath: pathInPatch(patch) }));
    });
  return { commits: all.slice(0, limit), hasMore: all.length > limit };
}

/** Everything except refs that are not part of the project's history */
const ALL_REFS = ['--exclude=refs/stash', '--exclude=refs/diffloom/*', '--all'];

async function isFileInHead(repoRoot: string, relPath: string): Promise<boolean> {
  const res = await runGit(repoRoot, ['cat-file', '-t', `HEAD:${relPath}`], {
    allowExitCodes: [0, 128],
  });
  return res.exitCode === 0 && String(res.stdout).trim() === 'blob';
}

export async function getGitLog(repoRoot: string, query: GitLogQuery = {}): Promise<GitLogPage> {
  const limit = Math.max(10, Math.min(2000, query.limit ?? 200));
  const skip = Math.max(0, query.skip ?? 0);
  const search = query.search?.trim() ?? '';
  const author = query.author?.trim() ?? '';
  const pathFilter = query.path?.trim() ?? '';
  const branch = query.branch?.trim() ?? '';
  const content = query.content ?? '';
  const sinceDays = Math.floor(query.sinceDays ?? 0);

  const format = `${LOG_FIELDS}%x1e`;

  if (query.lines) {
    return getLineHistory(
      repoRoot,
      query.lines,
      [
        '--topo-order',
        '--decorate=full',
        `--max-count=${limit + 1}`,
        `--skip=${skip}`,
        ...(search ? ['--regexp-ignore-case', `--grep=${search}`] : []),
        ...(author ? ['--regexp-ignore-case', `--author=${author}`] : []),
        ...(sinceDays > 0 ? [`--since=${sinceDays} days ago`] : []),
      ],
      limit,
    );
  }

  // Fast direct commit lookup when search looks like a commit SHA prefix and no other filters are set
  if (search && HEX_HASH_RE.test(search) && !author && !pathFilter && !content && sinceDays <= 0 && skip === 0) {
    const verify = await runGit(repoRoot, ['rev-parse', '--verify', `${search}^{commit}`], {
      allowExitCodes: [0, 128],
    });
    if (verify.exitCode === 0) {
      const exactHash = String(verify.stdout).trim();
      const oneRes = await runGit(
        repoRoot,
        ['log', '-n', '1', '--decorate=full', `--pretty=format:${format}`, exactHash],
        { allowExitCodes: [0, 128] },
      );
      if (oneRes.exitCode === 0) {
        return { commits: parseLogRecords(String(oneRes.stdout)), hasMore: false };
      }
    }
  }

  const isWildcard = /[*?]/.test(pathFilter);
  const args: string[] = [
    ...(pathFilter && !isWildcard ? [LITERAL_PATHS] : []),
    'log',
    '--topo-order',
    '--decorate=full',
    `--max-count=${limit + 1}`,
    `--skip=${skip}`,
    `--pretty=format:${format}`,
  ];

  if (search) {
    args.push('--regexp-ignore-case', `--grep=${search}`);
  }
  if (author) {
    args.push('--regexp-ignore-case', `--author=${author}`);
  }

  if (content) {
    args.push(`-S${content}`);
  }
  if (sinceDays > 0) {
    args.push(`--since=${sinceDays} days ago`);
  }

  if (!branch || branch === '--all') {
    args.push(...ALL_REFS);
  } else if (!branch.startsWith('-')) {
    args.push(branch);
  } else {
    args.push(...ALL_REFS);
  }

  if (pathFilter) {
    if (!isWildcard && (await isFileInHead(repoRoot, pathFilter))) {
      args.push('--follow');
    }
    args.push('--', pathFilter);
  }

  const res = await runGit(repoRoot, args, { allowExitCodes: [0, 128] });
  if (res.exitCode !== 0) {
    return { commits: [], hasMore: false };
  }

  const all = parseLogRecords(String(res.stdout));
  const hasMore = all.length > limit;
  return {
    commits: hasMore ? all.slice(0, limit) : all,
    hasMore,
  };
}

function mapGitStatusLetter(code: string): DisplayStatus {
  const lead = code[0] ?? 'M';
  switch (lead) {
    case 'A':
      return 'added';
    case 'D':
      return 'deleted';
    case 'R':
    case 'C':
      return 'renamed';
    default:
      return 'modified';
  }
}

export function parseNameStatusZ(raw: string): Array<{ status: DisplayStatus; path: string; origPath?: string }> {
  const tokens = raw.split('\0');
  const results: Array<{ status: DisplayStatus; path: string; origPath?: string }> = [];
  let i = 0;
  while (i < tokens.length) {
    const code = tokens[i];
    if (!code) {
      i += 1;
      continue;
    }
    const lead = code[0];
    if (lead === 'R' || lead === 'C') {
      const origPath = tokens[i + 1];
      const newPath = tokens[i + 2];
      if (newPath) {
        results.push({ status: 'renamed', origPath, path: newPath });
      }
      i += 3;
    } else {
      const filePath = tokens[i + 1];
      if (filePath) {
        results.push({ status: mapGitStatusLetter(code), path: filePath });
      }
      i += 2;
    }
  }
  return results;
}

export function parseNumstatZ(raw: string): Map<string, { additions: number; deletions: number }> {
  const stats = new Map<string, { additions: number; deletions: number }>();
  const tokens = raw.split('\0');
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i];
    if (!token) {
      i += 1;
      continue;
    }
    const tabParts = token.split('\t');
    if (tabParts.length < 3) {
      i += 1;
      continue;
    }
    const additions = tabParts[0] === '-' ? 0 : Number.parseInt(tabParts[0], 10) || 0;
    const deletions = tabParts[1] === '-' ? 0 : Number.parseInt(tabParts[1], 10) || 0;
    const inlinePath = tabParts.slice(2).join('\t');
    if (inlinePath === '') {
      // Rename entry in -z numstat: "<add>\t<del>\t\0<origPath>\0<newPath>\0"
      const newPath = tokens[i + 2];
      if (newPath) {
        stats.set(newPath, { additions, deletions });
      }
      i += 3;
    } else {
      stats.set(inlinePath, { additions, deletions });
      i += 1;
    }
  }
  return stats;
}

export async function getCommitDetail(repoRoot: string, rawHash: string): Promise<CommitDetail> {
  const hash = assertSafeHash(rawHash);
  const metaFormat = '%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%aI%x1f%D%x1f%s%x1f%b';

  const [metaRes, nameStatusRes, numstatRes] = await Promise.all([
    runGit(repoRoot, ['show', '-s', '--decorate=full', `--pretty=format:${metaFormat}`, hash]),
    runGit(
      repoRoot,
      ['diff-tree', '--no-commit-id', '--name-status', '-r', '--root', '-m', '--first-parent', '-M', '-z', hash],
      { allowExitCodes: [0, 128] },
    ),
    runGit(
      repoRoot,
      ['diff-tree', '--no-commit-id', '--numstat', '-r', '--root', '-m', '--first-parent', '-M', '-z', hash],
      { allowExitCodes: [0, 128] },
    ),
  ]);

  const fields = String(metaRes.stdout).split('\x1f');
  const [
    fullHash = hash,
    shortHash = hash.slice(0, 7),
    parentsRaw = '',
    authorName = '',
    authorEmail = '',
    dateIso = '',
    refsRaw = '',
    subject = '',
    body = '',
  ] = fields;

  const parsedFiles = parseNameStatusZ(String(nameStatusRes.stdout ?? ''));
  const statsMap = parseNumstatZ(String(numstatRes.stdout ?? ''));

  const files: CommitFileChange[] = parsedFiles.map((f) => {
    const st = statsMap.get(f.path);
    return {
      path: f.path,
      origPath: f.origPath,
      status: f.status,
      additions: st?.additions ?? 0,
      deletions: st?.deletions ?? 0,
    };
  });

  return {
    hash: fullHash,
    shortHash,
    parents: parentsRaw ? parentsRaw.split(' ').filter(Boolean) : [],
    authorName,
    authorEmail,
    dateIso,
    subject: subject.trim(),
    body: body.trim(),
    refs: parseDecorateFullRefs(refsRaw),
    files,
  };
}

async function readCommitFileBuffer(
  repoRoot: string,
  ref: string,
  relPath: string,
): Promise<Buffer> {
  const res = await runGit(repoRoot, ['show', `${ref}:${relPath}`], {
    encoding: 'buffer',
    allowExitCodes: [0, 128],
  });
  if (res.exitCode !== 0) {
    return Buffer.alloc(0);
  }
  return Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout);
}

export async function loadCommitFileDiff(
  repoRoot: string,
  rawHash: string,
  parentHash: string | undefined,
  relPath: string,
  origPath: string | undefined,
  whitespaceMode: WhitespaceMode,
): Promise<DiffDocument> {
  const hash = assertSafeHash(rawHash);
  const safeParent = parentHash ? assertSafeHash(parentHash) : undefined;
  await resolveSafeRepoPath(repoRoot, relPath);

  const [leftBuf, rightBuf] = await Promise.all([
    safeParent
      ? readCommitFileBuffer(repoRoot, safeParent, origPath ?? relPath)
      : Promise.resolve(Buffer.alloc(0)),
    readCommitFileBuffer(repoRoot, hash, relPath),
  ]);

  if (isBinaryBuffer(leftBuf) || isBinaryBuffer(rightBuf)) {
    return {
      path: relPath,
      origPath,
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

  return computeDiff(leftBuf.toString('utf8'), rightBuf.toString('utf8'), {
    path: relPath,
    origPath,
    whitespaceMode,
    editable: false,
    leftSize: leftBuf.length,
    rightSize: rightBuf.length,
  });
}

export async function loadCompareWithLocalDiff(
  repoRoot: string,
  rawHash: string,
  relPath: string,
  whitespaceMode: WhitespaceMode,
): Promise<DiffDocument> {
  const hash = assertSafeHash(rawHash);
  const safePath = await resolveSafeRepoPath(repoRoot, relPath);

  const [leftBuf, working] = await Promise.all([
    readCommitFileBuffer(repoRoot, hash, relPath),
    fs
      .readFile(safePath)
      .then((buf) => ({ buf, exists: true }))
      .catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') {
          return { buf: Buffer.alloc(0), exists: false };
        }
        throw err;
      }),
  ]);

  if (isBinaryBuffer(leftBuf) || isBinaryBuffer(working.buf)) {
    return {
      path: relPath,
      kind: 'binary',
      leftContent: '',
      rightContent: '',
      leftSize: leftBuf.length,
      rightSize: working.buf.length,
      hunks: [],
      wordDiffSkipped: true,
      lineEnding: '\n',
      editable: false,
    };
  }

  const unsupportedEncoding = hasUnsupportedEncoding(leftBuf, working.buf);
  const doc = computeDiff(leftBuf.toString('utf8'), working.buf.toString('utf8'), {
    path: relPath,
    whitespaceMode,
    editable: working.exists && !unsupportedEncoding,
    leftSize: leftBuf.length,
    rightSize: working.buf.length,
  });
  return { ...doc, unsupportedEncoding };
}

export async function loadCompareWithBranchDiff(
  repoRoot: string,
  rawBranch: string,
  relPath: string,
  whitespaceMode: WhitespaceMode,
): Promise<DiffDocument> {
  const branch = rawBranch.trim();
  if (!branch || branch.startsWith('-') || /\s/.test(branch) || branch.includes('..')) {
    throw new GitError('INVALID_BRANCH', `Invalid branch reference: ${rawBranch}`);
  }
  const safePath = await resolveSafeRepoPath(repoRoot, relPath);

  const [leftBuf, working] = await Promise.all([
    readCommitFileBuffer(repoRoot, branch, relPath),
    fs
      .readFile(safePath)
      .then((buf) => ({ buf, exists: true }))
      .catch((err: NodeJS.ErrnoException) => {
        if (err.code === 'ENOENT') {
          return { buf: Buffer.alloc(0), exists: false };
        }
        throw err;
      }),
  ]);

  if (isBinaryBuffer(leftBuf) || isBinaryBuffer(working.buf)) {
    return {
      path: relPath,
      kind: 'binary',
      leftContent: '',
      rightContent: '',
      leftSize: leftBuf.length,
      rightSize: working.buf.length,
      hunks: [],
      wordDiffSkipped: true,
      lineEnding: '\n',
      editable: false,
    };
  }

  const unsupportedEncoding = hasUnsupportedEncoding(leftBuf, working.buf);
  const doc = computeDiff(leftBuf.toString('utf8'), working.buf.toString('utf8'), {
    path: relPath,
    whitespaceMode,
    editable: working.exists && !unsupportedEncoding,
    leftSize: leftBuf.length,
    rightSize: working.buf.length,
  });
  return { ...doc, unsupportedEncoding };
}

/** Stopping on conflicts leaves the user something to resolve; it is not a failure. */
async function runOrConflict(
  repoRoot: string,
  what: string,
  args: string[],
): Promise<RebaseRunResult> {
  const res = await runGit(repoRoot, args, { allowExitCodes: 'any' });
  if (res.exitCode === 0) {
    return { status: 'completed', message: `${what} completed` };
  }
  const unmerged = await runGit(repoRoot, ['ls-files', '--unmerged']);
  if (String(unmerged.stdout).trim()) {
    return {
      status: 'conflict',
      message: `${what} stopped on conflicts. Resolve them, then continue.`,
    };
  }
  throw new GitError('GIT_FAILED', res.stderr.trim() || `${what} failed.`, res.stderr);
}

export async function cherryPickCommit(repoRoot: string, rawHash: string): Promise<RebaseRunResult> {
  const hash = assertSafeHash(rawHash);
  return runOrConflict(repoRoot, 'Cherry-pick', ['cherry-pick', hash]);
}

export async function revertCommit(repoRoot: string, rawHash: string): Promise<RebaseRunResult> {
  const hash = assertSafeHash(rawHash);
  return runOrConflict(repoRoot, 'Revert', ['revert', '--no-edit', hash]);
}

export async function resetToCommit(
  repoRoot: string,
  rawHash: string,
  mode: ResetMode,
): Promise<void> {
  const hash = assertSafeHash(rawHash);
  await runGit(repoRoot, ['reset', `--${mode}`, hash]);
}

export async function checkoutCommit(repoRoot: string, rawHash: string): Promise<void> {
  const hash = assertSafeHash(rawHash);
  await runGit(repoRoot, ['checkout', hash]);
}

export async function createBranchAtCommit(
  repoRoot: string,
  branchName: string,
  rawHash: string,
): Promise<void> {
  const hash = assertSafeHash(rawHash);
  const trimmed = branchName.trim();
  if (!trimmed || trimmed.startsWith('-') || /\s/.test(trimmed) || trimmed.includes('..')) {
    throw new GitError('INVALID_BRANCH', `Invalid branch name: ${branchName}`);
  }
  await runGit(repoRoot, ['checkout', '-b', trimmed, hash]);
}
