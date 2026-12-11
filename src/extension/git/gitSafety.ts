import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { computeDiff } from '../../shared/diffEngine';
import type {
  CommitFileChange,
  DiffDocument,
  SnapshotEntry,
  WebviewRequest,
  WhitespaceMode,
} from '../../shared/protocol';
import { GitError, LITERAL_PATHS, resolveSafeRepoEntryPath, runGit } from './gitRunner';
import { detectGitOperation, isBinaryBuffer } from './gitStatus';
import { parseNameStatusZ } from './gitLog';

/**
 * Safety net: before an action that can lose work, the whole state (branch position, staged content,
 * working tree including untracked files) is stored as a commit under refs/diffloom/snapshots.
 * Nothing the user sees in git changes: the index, stash list and branches are left alone.
 */
const REF_PREFIX = 'refs/diffloom/snapshots/';
const SNAPSHOT_ID_RE = /^\d{13}-[0-9a-f]{4}$/;
const MAX_SNAPSHOTS = 100;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_UNTRACKED_BYTES = 20 * 1024 * 1024;

interface SnapshotMeta {
  label: string;
  /** Branch that was checked out, or null when detached */
  branch: string | null;
  head: string | null;
  /** Staged content, or null when the index had unresolved conflicts */
  indexTree: string | null;
  /** Set when the action only touched these files: undo then restores just them */
  paths?: string[];
  /** Files can be recovered, but the moment itself cannot be returned to (e.g. inside a merge) */
  filesOnly?: boolean;
  stash?: { hash: string; message: string };
  /** The action was only about the stash entry, so undo leaves the files alone */
  stashOnly?: boolean;
  deletedBranch?: { name: string; hash: string };
  /** Untracked files that were too large to keep */
  skipped?: number;
}

interface SnapshotPlan {
  label: string;
  paths?: string[];
  filesOnly?: boolean;
  stashRef?: string;
  stashOnly?: boolean;
  deletedBranch?: string;
}

const IDENTITY = {
  GIT_AUTHOR_NAME: 'DiffLoom',
  GIT_AUTHOR_EMAIL: 'diffloom@localhost',
  GIT_COMMITTER_NAME: 'DiffLoom',
  GIT_COMMITTER_EMAIL: 'diffloom@localhost',
};

async function gitLine(repoRoot: string, args: string[]): Promise<string | null> {
  const res = await runGit(repoRoot, args, { allowExitCodes: [0, 1, 128] });
  return res.exitCode === 0 ? String(res.stdout).trim() || null : null;
}

async function withTempIndex<T>(run: (env: Record<string, string>, file: string) => Promise<T>): Promise<T> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-index-'));
  try {
    const file = path.join(dir, 'index');
    return await run({ GIT_INDEX_FILE: file }, file);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Writes the working tree, untracked files included, as a git tree without touching the index. */
async function writeWorkingTree(
  repoRoot: string,
  mustInclude: string[] = [],
): Promise<{ tree: string; skipped: number }> {
  return withTempIndex(async (env, file) => {
    const indexPath = await gitLine(repoRoot, ['rev-parse', '--git-path', 'index']);
    if (indexPath) {
      // Starting from the real index keeps its file timestamps, so unchanged files are not reread
      const source = path.resolve(repoRoot, indexPath);
      const stat = await fs.stat(source).catch(() => null);
      if (stat) {
        await fs.copyFile(source, file);
        // Git compares file times with the time of the index to notice edits made within the same
        // second. A copy that looks newer would hide those edits from it.
        const mtime = Math.floor(stat.mtimeMs / 1000);
        await fs.utimes(file, mtime, mtime);
      }
    }
    const quiet = ['-c', 'core.safecrlf=false', '-c', 'advice.addEmbeddedRepo=false'];
    await runGit(repoRoot, [...quiet, 'add', '-u'], { env });

    const listed = await runGit(repoRoot, ['ls-files', '-o', '--exclude-standard', '-z'], { env });
    const keep: string[] = [];
    let skipped = 0;
    for (const rel of String(listed.stdout).split('\0').filter(Boolean)) {
      if (rel.endsWith('/')) {
        continue; // A separate repository: not ours to keep or restore
      }
      const stat = await fs.lstat(path.join(repoRoot, rel)).catch(() => null);
      if (stat && stat.size > MAX_UNTRACKED_BYTES && !mustInclude.includes(rel)) {
        skipped += 1;
      } else if (stat) {
        keep.push(rel);
      }
    }
    if (keep.length > 0) {
      await runGit(
        repoRoot,
        [LITERAL_PATHS, ...quiet, 'add', '--pathspec-from-file=-', '--pathspec-file-nul'],
        { env, stdin: `${keep.join('\0')}\0` },
      );
    }
    const res = await runGit(repoRoot, ['write-tree'], { env });
    return { tree: String(res.stdout).trim(), skipped };
  });
}

export async function createSnapshot(repoRoot: string, plan: SnapshotPlan): Promise<string> {
  const [head, branch, indexTree, worktree] = await Promise.all([
    gitLine(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD']),
    gitLine(repoRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
    gitLine(repoRoot, ['write-tree']),
    writeWorkingTree(repoRoot, plan.paths),
  ]);
  const meta: SnapshotMeta = {
    label: plan.label,
    branch,
    head,
    indexTree,
    paths: plan.paths,
    filesOnly: plan.filesOnly || undefined,
    stashOnly: plan.stashOnly,
    skipped: worktree.skipped || undefined,
  };
  // Everything the snapshot needs is reachable from its commit, so git never garbage-collects it
  const parents = head ? [head] : [];

  if (indexTree && indexTree !== worktree.tree) {
    const res = await runGit(repoRoot, ['commit-tree', indexTree, '-m', 'index'], { env: IDENTITY });
    parents.push(String(res.stdout).trim());
  }
  if (plan.stashRef) {
    const info = await gitLine(repoRoot, ['log', '-g', '-1', '--format=%H%x1f%gs', plan.stashRef]);
    const [hash, message = ''] = (info ?? '').split('\x1f');
    if (hash) {
      meta.stash = { hash, message };
      parents.push(hash);
    }
  }
  if (plan.deletedBranch) {
    const hash = await gitLine(repoRoot, [
      'rev-parse',
      '--verify',
      '--quiet',
      `refs/heads/${plan.deletedBranch}`,
    ]);
    if (hash) {
      meta.deletedBranch = { name: plan.deletedBranch, hash };
      parents.push(hash);
    }
  }

  const commit = await runGit(
    repoRoot,
    ['commit-tree', worktree.tree, ...[...new Set(parents)].flatMap((p) => ['-p', p])],
    { env: IDENTITY, stdin: JSON.stringify(meta) },
  );
  const id = `${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
  await runGit(repoRoot, ['update-ref', REF_PREFIX + id, String(commit.stdout).trim()]);
  return id;
}

function snapshotRef(id: string): string {
  if (!SNAPSHOT_ID_RE.test(id)) {
    throw new GitError('INVALID_SNAPSHOT', `Invalid snapshot: ${id}`);
  }
  return REF_PREFIX + id;
}

async function readMeta(repoRoot: string, id: string): Promise<SnapshotMeta> {
  const raw = await gitLine(repoRoot, ['log', '-1', '--format=%B', snapshotRef(id)]);
  if (!raw) {
    throw new GitError('INVALID_SNAPSHOT', 'This recovery point no longer exists.');
  }
  return JSON.parse(raw) as SnapshotMeta;
}

export async function deleteSnapshot(repoRoot: string, id: string): Promise<void> {
  await runGit(repoRoot, ['update-ref', '-d', snapshotRef(id)]);
}

export async function listSnapshots(repoRoot: string): Promise<SnapshotEntry[]> {
  const res = await runGit(repoRoot, [
    'for-each-ref',
    '--sort=-refname',
    '--format=%(refname)%00%(contents)%01',
    REF_PREFIX,
  ]);
  const entries: SnapshotEntry[] = [];
  for (const record of String(res.stdout).split('\x01')) {
    const [ref, body] = record.trim().split('\0');
    const id = ref?.slice(REF_PREFIX.length) ?? '';
    if (!SNAPSHOT_ID_RE.test(id) || !body) {
      continue;
    }
    try {
      const meta = JSON.parse(body) as SnapshotMeta;
      entries.push({
        id,
        label: meta.label,
        dateMs: Number(id.slice(0, 13)),
        branch: meta.branch,
        shortHead: meta.head?.slice(0, 7) ?? null,
        paths: meta.paths,
        canRestoreAll: !meta.filesOnly,
        skippedFiles: meta.skipped ?? 0,
      });
    } catch {
      // Not written by us
    }
  }
  return entries;
}

export async function pruneSnapshots(repoRoot: string): Promise<void> {
  const oldest = Date.now() - MAX_AGE_MS;
  const stale = (await listSnapshots(repoRoot)).filter(
    (s, i) => i >= MAX_SNAPSHOTS || s.dateMs < oldest,
  );
  for (const s of stale) {
    await deleteSnapshot(repoRoot, s.id);
  }
}

/** Files that differ between the snapshot and the working tree now */
export async function getSnapshotFiles(repoRoot: string, id: string): Promise<CommitFileChange[]> {
  const ref = snapshotRef(id);
  const { paths } = await readMeta(repoRoot, id);
  const now = await writeWorkingTree(repoRoot, paths);
  const res = await runGit(repoRoot, ['diff', '--name-status', '--no-renames', '-z', ref, now.tree]);
  return parseNameStatusZ(String(res.stdout)).map((f) => ({
    path: f.path,
    status: f.status,
    additions: 0,
    deletions: 0,
  }));
}

export async function loadSnapshotFileDiff(
  repoRoot: string,
  id: string,
  relPath: string,
  whitespaceMode: WhitespaceMode,
): Promise<DiffDocument> {
  const ref = snapshotRef(id);
  const absPath = await resolveSafeRepoEntryPath(repoRoot, relPath);
  const [saved, stat] = await Promise.all([
    runGit(repoRoot, ['show', `${ref}:${relPath}`], { encoding: 'buffer', allowExitCodes: [0, 128] }),
    fs.lstat(absPath).catch(() => null),
  ]);
  const left = saved.exitCode === 0 ? Buffer.from(saved.stdout as Buffer) : Buffer.alloc(0);
  const right = stat?.isFile()
    ? await fs.readFile(absPath)
    : Buffer.from(stat?.isSymbolicLink() ? await fs.readlink(absPath) : '');
  const isBinary = isBinaryBuffer(left) || isBinaryBuffer(right);
  const doc = computeDiff(isBinary ? '' : left.toString('utf8'), isBinary ? '' : right.toString('utf8'), {
    path: relPath,
    whitespaceMode,
    editable: false,
    leftSize: left.length,
    rightSize: right.length,
  });
  return { ...doc, kind: isBinary ? 'binary' : 'text' };
}

async function restoreFiles(
  repoRoot: string,
  id: string,
  meta: SnapshotMeta,
  paths: string[],
): Promise<void> {
  const ref = snapshotRef(id);
  const inTree = async (tree: string): Promise<Map<string, string>> => {
    const res = await runGit(repoRoot, [LITERAL_PATHS, 'ls-tree', '-r', '-z', tree, '--', ...paths]);
    const entries = new Map<string, string>();
    for (const line of String(res.stdout).split('\0').filter(Boolean)) {
      const tab = line.indexOf('\t');
      const [mode, , oid] = line.slice(0, tab).split(' ');
      entries.set(line.slice(tab + 1), `${mode} ${oid}`);
    }
    return entries;
  };

  const saved = await inTree(ref);
  for (const p of paths) {
    if (!saved.has(p)) {
      await fs.rm(await resolveSafeRepoEntryPath(repoRoot, p), { force: true });
    }
  }
  if (saved.size > 0) {
    await withTempIndex(async (env) => {
      await runGit(repoRoot, ['read-tree', ref], { env });
      await runGit(repoRoot, ['checkout-index', '-f', '-z', '--stdin'], {
        env,
        stdin: `${[...saved.keys()].join('\0')}\0`,
      });
    });
  }

  if (meta.indexTree) {
    const staged = await inTree(meta.indexTree);
    const info = paths
      .map((p) => `${staged.get(p) ?? `0 ${'0'.repeat(40)}`}\t${p}\0`)
      .join('');
    await runGit(repoRoot, ['update-index', '-z', '--index-info'], { stdin: info });
  } else {
    // The files were in conflict: bring back both sides, as far as git still knows them
    await runGit(repoRoot, ['update-index', '--unresolve', ...paths.map((p) => `./${p}`)], { allowExitCodes: 'any' });
  }
}

async function restoreEverything(repoRoot: string, id: string, meta: SnapshotMeta): Promise<void> {
  if (!meta.head) {
    throw new GitError('INVALID_SNAPSHOT', 'This recovery point was taken before the first commit.');
  }
  // Describe the working tree to git exactly as it is now, so switching trees also removes files
  // that did not exist in the snapshot. Ignored files are in neither tree and stay untouched.
  const now = await writeWorkingTree(repoRoot);
  await runGit(repoRoot, ['read-tree', now.tree]);
  await runGit(repoRoot, ['update-index', '-q', '--refresh'], { allowExitCodes: [0, 1] });
  await runGit(repoRoot, ['read-tree', '-u', '--reset', snapshotRef(id)]);

  const reason = `diffloom: restore before "${meta.label}"`;
  if (meta.branch) {
    await runGit(repoRoot, ['update-ref', '-m', reason, `refs/heads/${meta.branch}`, meta.head]);
    await runGit(repoRoot, ['symbolic-ref', '-m', reason, 'HEAD', `refs/heads/${meta.branch}`]);
  } else {
    await runGit(repoRoot, ['update-ref', '-m', reason, '--no-deref', 'HEAD', meta.head]);
  }
  await runGit(repoRoot, ['read-tree', meta.indexTree ?? meta.head]);
}

async function storeStash(repoRoot: string, stash: { hash: string; message: string }): Promise<void> {
  const listed = await runGit(repoRoot, ['stash', 'list', '--format=%H']);
  if (!String(listed.stdout).split('\n').includes(stash.hash)) {
    await runGit(repoRoot, ['stash', 'store', '-m', stash.message, stash.hash]);
  }
}

export async function restoreSnapshot(repoRoot: string, id: string, paths?: string[]): Promise<void> {
  const meta = await readMeta(repoRoot, id);
  if (paths?.length) {
    await restoreFiles(repoRoot, id, meta, paths);
  } else if (meta.stash && meta.stashOnly) {
    await storeStash(repoRoot, meta.stash);
    return;
  } else if (meta.deletedBranch) {
    await runGit(repoRoot, ['branch', meta.deletedBranch.name, meta.deletedBranch.hash]);
    return;
  } else if (meta.paths) {
    await restoreFiles(repoRoot, id, meta, meta.paths);
  } else if (meta.filesOnly) {
    throw new GitError('FILES_ONLY', 'Pick the files to bring back from this recovery point.');
  } else {
    if (await detectGitOperation(repoRoot)) {
      throw new GitError(
        'OPERATION_IN_PROGRESS',
        'Finish or abort the running merge, rebase, cherry-pick or revert first.',
      );
    }
    await restoreEverything(repoRoot, id, meta);
    if (meta.stash) {
      await storeStash(repoRoot, meta.stash);
    }
  }
  await runGit(repoRoot, ['update-index', '-q', '--refresh'], { allowExitCodes: [0, 1] });
}

function planSnapshot(request: WebviewRequest): SnapshotPlan | null {
  const short = (hash: string) => hash.slice(0, 7);
  switch (request.type) {
    case 'discardFile':
      return {
        label: `Revert ${request.path}`,
        paths: [request.path, ...(request.origPath ? [request.origPath] : [])],
      };
    case 'discardFiles':
      return {
        label:
          request.items.length === 1
            ? `Revert ${request.items[0].path}`
            : `Revert ${request.items.length} files`,
        paths: request.items.flatMap((i) => (i.origPath ? [i.path, i.origPath] : [i.path])),
      };
    case 'writeWorkingFile':
      // Without expectedContent the user chose to overwrite someone else's changes
      return request.expectedContent === undefined
        ? { label: `Overwrite ${request.path}`, paths: [request.path] }
        : null;
    case 'resolveConflictUsingSide':
      return {
        label: `Accept ${request.side === 'ours' ? 'yours' : 'theirs'} in ${request.path}`,
        paths: [request.path],
      };
    case 'resolveMergeConflict':
      return { label: `Resolve ${request.path}`, paths: [request.path] };
    case 'commit':
      return { label: request.amend ? 'Amend commit' : 'Commit' };
    case 'commitAndPush':
      return request.amend ? { label: 'Amend commit' } : null;
    case 'resetToCommit':
      return { label: `Reset (${request.mode})` };
    case 'runInteractiveRebase':
      return { label: 'Interactive rebase' };
    case 'fixupCommit':
      return { label: `Move lines into ${short(request.hash)}` };
    case 'pull':
      return { label: 'Pull' };
    case 'mergeBranch':
      return { label: `Merge ${request.branch}` };
    case 'rebaseBranch':
      return { label: `Rebase onto ${request.onto}` };
    case 'cherryPickCommit':
      return { label: `Cherry-pick ${short(request.hash)}` };
    case 'revertCommit':
      return { label: `Revert commit ${short(request.hash)}` };
    case 'checkoutCommit':
      return { label: `Check out ${short(request.hash)}` };
    case 'abortGitOperation':
    case 'abortRebase':
    case 'skipGitOperation':
      return {
        label: request.type === 'skipGitOperation' ? 'Skip commit' : 'Abort operation',
        filesOnly: true,
      };
    case 'dropStash':
      return { label: `Drop ${request.stashRef}`, stashRef: request.stashRef, stashOnly: true };
    case 'popStash':
      return { label: `Pop ${request.stashRef}`, stashRef: request.stashRef };
    case 'applyStash':
      return { label: `Apply ${request.stashRef}` };
    case 'deleteBranch':
      return { label: `Delete branch ${request.name}`, deletedBranch: request.name };
    case 'restoreSnapshot':
      return { label: 'Undo', paths: request.paths };
    case 'createSnapshot':
      return { label: request.label };
    default:
      return null;
  }
}

/** Runs a request, first storing a snapshot if it can lose work. Returns the id to undo it with. */
export async function runWithSnapshot<T>(
  request: WebviewRequest,
  run: () => Promise<T>,
): Promise<{ data: T; snapshotId?: string; snapshotFailed?: boolean }> {
  const plan = planSnapshot(request);
  if (!plan || !('repoRoot' in request)) {
    return { data: await run() };
  }
  const { repoRoot } = request;
  if (request.type === 'restoreSnapshot' && !request.paths?.length) {
    // Undoing a file-level action must itself be undoable at file level
    plan.paths = (await readMeta(repoRoot, request.id)).paths;
  }
  if (!plan.paths && !plan.stashOnly && !plan.deletedBranch && (await detectGitOperation(repoRoot))) {
    // Moving the branch back would not bring the running merge or rebase back with it
    plan.filesOnly = true;
  }
  let id: string | undefined;
  try {
    id = await createSnapshot(repoRoot, plan);
  } catch (err) {
    if (request.type === 'createSnapshot') {
      throw err;
    }
    // The action itself is still what the user asked for; it just cannot be undone from here
  }

  let data: T;
  try {
    data = await run();
  } catch (err) {
    if (id && !plan.paths && !(await changedSince(repoRoot, id))) {
      await deleteSnapshot(repoRoot, id);
    }
    throw err;
  }
  await pruneSnapshots(repoRoot).catch(() => undefined);
  const canUndo =
    id && !plan.filesOnly && (plan.paths !== undefined || !(await detectGitOperation(repoRoot)));
  return { data, snapshotId: canUndo ? id : undefined, snapshotFailed: id ? undefined : true };
}

async function changedSince(repoRoot: string, id: string): Promise<boolean> {
  if (await detectGitOperation(repoRoot)) {
    return true;
  }
  const meta = await readMeta(repoRoot, id);
  return (await gitLine(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD'])) !== meta.head;
}
