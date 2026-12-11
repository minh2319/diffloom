import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { computeDiff, normalizeLineEndings } from '../../shared/diffEngine';
import { blamedLines, computeNextIndexForLines } from '../../shared/linePatch';
import type { FixupResult, FixupTarget, HunkBaseline, LineSelection, WhitespaceMode } from '../../shared/protocol';
import { getFileBlame } from './gitBlame';
import { applyLines } from './gitOps';
import { GitError, resolveSafeRepoPath, runGit } from './gitRunner';
import { detectGitOperation, hasUnsupportedEncoding } from './gitStatus';

export interface FixupChange {
  path: string;
  origPath?: string;
  selection: LineSelection;
  whitespaceMode: WhitespaceMode;
  /** The texts the selection was made on */
  expected?: HunkBaseline;
}

interface FileEntry {
  mode: string;
  oid: string;
}

async function gitText(repoRoot: string, args: string[], stdin?: Buffer): Promise<string> {
  return String((await runGit(repoRoot, args, { stdin })).stdout).trim();
}

async function readObject(repoRoot: string, type: 'blob' | 'commit', name: string): Promise<Buffer> {
  return (await runGit(repoRoot, ['cat-file', type, name], { encoding: 'buffer' })).stdout as Buffer;
}

async function findEntry(repoRoot: string, rev: string, file: string): Promise<FileEntry | null> {
  const listed = await gitText(repoRoot, ['--literal-pathspecs', 'ls-tree', '--full-tree', '-z', rev, '--', file]);
  const match = /^(\d{6}) blob ([0-9a-f]+)\t/.exec(listed);
  return match ? { mode: match[1], oid: match[2] } : null;
}

/** Reads both versions of the file and checks that they are still what the user was looking at */
async function readVersions(
  repoRoot: string,
  change: FixupChange,
): Promise<{ headPath: string; head: string; working: string }> {
  const headPath = change.origPath ?? change.path;
  const safePath = await resolveSafeRepoPath(repoRoot, change.path);
  const entry = await findEntry(repoRoot, 'HEAD', headPath).catch(() => null);
  if (!entry) {
    throw new GitError('NOT_COMMITTED', `${change.path} is not in any commit yet.`);
  }
  const head = await readObject(repoRoot, 'blob', entry.oid);
  const working = await fs.readFile(safePath).catch(() => null);
  if (!working || !entry.mode.startsWith('100') || hasUnsupportedEncoding(head, working)) {
    throw new GitError('UNSUPPORTED_FILE', 'Only lines of existing UTF-8 text files can be moved.');
  }
  const { expected } = change;
  if (
    expected &&
    (normalizeLineEndings(head.toString('utf8')) !== expected.head ||
      normalizeLineEndings(working.toString('utf8')) !== expected.working)
  ) {
    throw new GitError('FILE_CHANGED', `${change.path} changed since this diff was loaded.`);
  }
  return { headPath, head: head.toString('utf8'), working: working.toString('utf8') };
}

/** Arguments that select a commit and everything after it on the current branch */
const fromCommit = (hash: string) => ['HEAD', '--not', `${hash}^@`];

async function describeTarget(
  repoRoot: string,
  hash: string,
  headPath: string,
): Promise<Pick<FixupTarget, 'rewrites' | 'isPushed' | 'signed' | 'blocked'>> {
  const [headers, merges, remotes, entry] = await Promise.all([
    gitText(repoRoot, ['rev-list', '--header', ...fromCommit(hash)]),
    gitText(repoRoot, ['rev-list', '--merges', '--count', ...fromCommit(hash)]),
    gitText(repoRoot, [
      'for-each-ref',
      '--count=1',
      `--contains=${hash}`,
      '--format=%(refname)',
      'refs/remotes',
    ]),
    findEntry(repoRoot, hash, headPath),
  ]);
  const blocked = merges !== '0' ? 'merge' : entry ? undefined : 'renamed';
  return {
    rewrites: headers.split('\0').filter((h) => h.trim()).length,
    isPushed: remotes !== '',
    signed: headers.match(/^gpgsig/gm)?.length ?? 0,
    ...(blocked ? { blocked } : {}),
  };
}

/** The commits that wrote the lines a change replaces, the one with most of them first */
export async function findFixupTargets(repoRoot: string, change: FixupChange): Promise<FixupTarget[]> {
  const { headPath, head, working } = await readVersions(repoRoot, change);
  const doc = computeDiff(head, working, {
    path: change.path,
    whitespaceMode: change.whitespaceMode,
    editable: false,
  });
  const byLine = new Map((await getFileBlame(repoRoot, headPath, 'HEAD')).map((b) => [b.line, b]));
  const found = new Map<string, Omit<FixupTarget, 'rewrites' | 'isPushed' | 'signed'>>();
  for (const line of blamedLines(doc, change.selection)) {
    const info = byLine.get(line + 1);
    if (!info) {
      continue;
    }
    const { hash, shortHash, author, dateShort, summary: subject } = info;
    const lines = (found.get(hash)?.lines ?? 0) + 1;
    found.set(hash, { hash, shortHash, author, dateShort, subject, lines });
  }
  const targets: FixupTarget[] = [];
  for (const target of found.values()) {
    targets.push({ ...target, ...(await describeTarget(repoRoot, target.hash, headPath)) });
  }
  // Between equals the newer commit is the safer guess: fewer commits have to change
  return targets.sort((a, b) => b.lines - a.lines || a.rewrites - b.rewrites);
}

/** Merges three versions of a file, or returns null when they do not fit together */
async function mergeText(
  repoRoot: string,
  dir: string,
  versions: { ours: Buffer; base: Buffer; theirs: Buffer },
): Promise<Buffer | null> {
  const files = (['ours', 'base', 'theirs'] as const).map((name) => ({
    file: path.join(dir, name),
    content: versions[name],
  }));
  await Promise.all(files.map(({ file, content }) => fs.writeFile(file, content)));
  const res = await runGit(repoRoot, ['merge-file', '-p', '-q', ...files.map((f) => f.file)], {
    encoding: 'buffer',
    allowExitCodes: 'any',
  });
  return res.exitCode === 0 ? (res.stdout as Buffer) : null;
}

/** The same commit with another tree and parent. Author, dates and message stay byte for byte. */
async function rewriteCommit(
  repoRoot: string,
  hash: string,
  tree: string,
  parent: string | null,
  committer: string,
): Promise<string> {
  const raw = (await readObject(repoRoot, 'commit', hash)).toString('latin1');
  const end = raw.indexOf('\n\n');
  // A header goes on over the lines that start with a space
  const headers = raw.slice(0, end).split(/\n(?! )/).flatMap((header) => {
    switch (header.slice(0, header.indexOf(' '))) {
      case 'tree':
        return [`tree ${tree}`];
      case 'parent':
        return parent ? [`parent ${parent}`] : [header];
      case 'committer':
        return [`committer ${committer}`];
      case 'gpgsig':
      case 'gpgsig-sha256':
        return []; // It was made for the old content
      default:
        return [header];
    }
  });
  const next = Buffer.from(headers.join('\n') + raw.slice(end), 'latin1');
  return gitText(repoRoot, ['hash-object', '-t', 'commit', '-w', '--stdin'], next);
}

/**
 * Moves selected uncommitted lines into an earlier commit and rebuilds the commits after it. All of
 * that happens in new objects: the branch only moves once every commit fits, and the files in the
 * working tree are never touched, so there is no half-finished state to clean up.
 */
export async function fixupCommit(
  repoRoot: string,
  change: FixupChange,
  target: string,
): Promise<FixupResult> {
  if (!/^[0-9a-f]{40,64}$/.test(target)) {
    throw new GitError('INVALID_HASH', `Invalid commit hash: ${target}`);
  }
  if (await detectGitOperation(repoRoot)) {
    throw new GitError('OPERATION_RUNNING', 'Finish or abort the running merge or rebase first.');
  }
  const { headPath, head, working } = await readVersions(repoRoot, change);
  const oldHead = await gitText(repoRoot, ['rev-parse', '--verify', 'HEAD']);
  const isOnBranch = await runGit(repoRoot, ['merge-base', '--is-ancestor', target, oldHead], {
    allowExitCodes: [0, 1, 128],
  });
  if (isOnBranch.exitCode !== 0) {
    throw new GitError('FIXUP_NOT_ON_BRANCH', 'That commit is not part of the current branch.');
  }
  const { blocked } = await describeTarget(repoRoot, target, headPath);
  if (blocked === 'merge') {
    throw new GitError('FIXUP_HAS_MERGES', 'There is a merge after that commit, so it cannot be changed here.');
  }
  const renamed = new GitError('FIXUP_RENAMED', `${headPath} was renamed or deleted since that commit.`);
  if (blocked === 'renamed') {
    throw renamed;
  }

  const nextText = computeNextIndexForLines(
    head,
    head,
    working,
    change.selection,
    'stage',
    change.whitespaceMode,
  );
  if (nextText === null) {
    throw new GitError('NO_CHANGED_LINES', 'There are no changed lines in the selection.');
  }
  // --path applies the same line ending conversion as `git add`
  const finalOid = await gitText(
    repoRoot,
    ['hash-object', '-w', '--stdin', '--path', headPath],
    Buffer.from(nextText, 'utf8'),
  );

  const commits = (await gitText(repoRoot, ['rev-list', '--reverse', '--topo-order', ...fromCommit(target)]))
    .split('\n')
    .filter(Boolean);
  const committer = Buffer.from(
    await gitText(repoRoot, ['var', 'GIT_COMMITTER_IDENT']),
    'utf8',
  ).toString('latin1');

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-fixup-'));
  let newHead: string | null = null;
  let newTarget = '';
  try {
    const env = { GIT_INDEX_FILE: path.join(dir, 'index') };
    // The change is first merged into the target, then every later version of the file on top of it
    let base: Buffer = Buffer.from(head, 'utf8');
    let baseOid = '';
    let ours: Buffer = await readObject(repoRoot, 'blob', finalOid);
    let oursOid = '';
    for (const hash of commits) {
      const entry = await findEntry(repoRoot, hash, headPath);
      if (!entry) {
        throw renamed;
      }
      if (entry.oid !== baseOid) {
        const theirs = await readObject(repoRoot, 'blob', entry.oid);
        const merged = await mergeText(repoRoot, dir, { ours, base, theirs });
        if (!merged) {
          throw new GitError(
            'FIXUP_CONFLICT',
            'Other commits changed the same lines, so the change does not fit there. Nothing was changed.',
          );
        }
        ours = merged;
        oursOid = await gitText(repoRoot, ['hash-object', '-w', '--stdin', '--no-filters'], merged);
        base = theirs;
        baseOid = entry.oid;
      }
      await runGit(repoRoot, ['read-tree', hash], { env });
      await runGit(repoRoot, ['update-index', '--cacheinfo', entry.mode, oursOid, headPath], { env });
      const tree = String((await runGit(repoRoot, ['write-tree'], { env })).stdout).trim();
      newHead = await rewriteCommit(repoRoot, hash, tree, newHead, committer);
      newTarget ||= newHead;
    }
    if (!newHead || oursOid !== finalOid) {
      throw new GitError(
        'FIXUP_CONFLICT',
        'The change would end up in another place there. Nothing was changed.',
      );
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }

  // The lines are in the last commit now, so the index must have them too or it would remove them
  try {
    await applyLines(
      repoRoot,
      change.path,
      'stage',
      change.selection,
      change.whitespaceMode,
      change.origPath,
      change.expected,
    );
  } catch (err) {
    if ((err as GitError).code !== 'NO_CHANGED_LINES') {
      throw err; // Without that code they simply were in the index already
    }
  }
  await runGit(repoRoot, [
    'update-ref',
    '-m',
    `diffloom: fixup ${target.slice(0, 7)}`,
    'HEAD',
    newHead,
    oldHead,
  ]);
  return { hash: newTarget, rewritten: commits.length };
}
