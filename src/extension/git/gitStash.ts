import { computeDiff } from '../../shared/diffEngine';
import type {
  CommitFileChange,
  DiffDocument,
  GitStashEntry,
  RebaseRunResult,
  WhitespaceMode,
} from '../../shared/protocol';
import { GitError, LITERAL_PATHS, resolveSafeRepoPath, runGit } from './gitRunner';
import { parseNameStatusZ, parseNumstatZ } from './gitLog';
import { hasUnsupportedEncoding, isBinaryBuffer } from './gitStatus';

const STASH_REF_RE = /^stash@\{\d+\}$/;

function assertSafeStashRef(ref: string): string {
  const trimmed = ref.trim();
  if (!STASH_REF_RE.test(trimmed)) {
    throw new GitError('INVALID_STASH_REF', `Invalid stash reference: ${ref}`);
  }
  return trimmed;
}

function extractBranchFromStashMessage(msg: string): { branch: string; cleanMessage: string } {
  const wipMatch = /^WIP on ([^:]+):\s*(.*)$/.exec(msg);
  if (wipMatch) {
    return { branch: wipMatch[1], cleanMessage: wipMatch[2] || msg };
  }
  const onMatch = /^On ([^:]+):\s*(.*)$/.exec(msg);
  if (onMatch) {
    return { branch: onMatch[1], cleanMessage: onMatch[2] || msg };
  }
  return { branch: '', cleanMessage: msg };
}

export async function listStashes(repoRoot: string): Promise<GitStashEntry[]> {
  const format = '%gd%x1f%H%x1f%h%x1f%ar%x1f%gs%x1e';
  const res = await runGit(repoRoot, ['stash', 'list', `--pretty=format:${format}`], {
    allowExitCodes: [0, 128],
  });
  if (res.exitCode !== 0) {
    return [];
  }

  const entries: GitStashEntry[] = [];
  for (const rawRec of String(res.stdout).split('\x1e')) {
    const trimmed = rawRec.replace(/^\r?\n/, '');
    if (!trimmed) {
      continue;
    }
    const [ref, hash, shortHash, relativeDate, rawMsg = ''] = trimmed.split('\x1f');
    if (!ref || !hash) {
      continue;
    }
    const idxMatch = /^stash@\{(\d+)\}$/.exec(ref.trim());
    const index = idxMatch ? Number.parseInt(idxMatch[1], 10) : entries.length;
    const { branch, cleanMessage } = extractBranchFromStashMessage(rawMsg.trim());
    entries.push({
      ref: ref.trim(),
      index,
      hash: hash.trim(),
      shortHash: shortHash.trim(),
      relativeDate: relativeDate.trim(),
      message: cleanMessage || ref.trim(),
      branch,
    });
  }
  return entries;
}

export async function createStash(
  repoRoot: string,
  message: string,
  includeUntracked: boolean,
  paths?: string[],
): Promise<void> {
  // Without paths, literal mode would make git leave the untracked files behind
  const args = [...(paths?.length ? [LITERAL_PATHS] : []), 'stash', 'push'];
  if (includeUntracked) {
    args.push('--include-untracked');
  }
  const trimmed = message.trim();
  if (trimmed) {
    args.push('-m', trimmed);
  }
  if (paths?.length) {
    args.push('--', ...paths);
  }
  const res = await runGit(repoRoot, args);
  const out = `${String(res.stdout)} ${String(res.stderr)}`;
  if (/No local changes to save/i.test(out)) {
    throw new GitError('NO_CHANGES', 'No local changes to stash.');
  }
}

export async function getStashFiles(
  repoRoot: string,
  rawStashRef: string,
): Promise<CommitFileChange[]> {
  const stashRef = assertSafeStashRef(rawStashRef);

  const [nameStatusRes, numstatRes, untrackedCheck] = await Promise.all([
    runGit(repoRoot, ['diff', '--name-status', '-M', '-z', `${stashRef}^1`, stashRef], {
      allowExitCodes: [0, 128],
    }),
    runGit(repoRoot, ['diff', '--numstat', '-M', '-z', `${stashRef}^1`, stashRef], {
      allowExitCodes: [0, 128],
    }),
    runGit(repoRoot, ['rev-parse', '--verify', `${stashRef}^3`], {
      allowExitCodes: [0, 128],
    }),
  ]);

  const statsMap = parseNumstatZ(String(numstatRes.stdout ?? ''));
  const files: CommitFileChange[] = parseNameStatusZ(String(nameStatusRes.stdout ?? '')).map((f) => {
    const st = statsMap.get(f.path);
    return {
      path: f.path,
      origPath: f.origPath,
      status: f.status,
      additions: st?.additions ?? 0,
      deletions: st?.deletions ?? 0,
    };
  });

  if (untrackedCheck.exitCode === 0) {
    const lsRes = await runGit(
      repoRoot,
      ['ls-tree', '-r', '--name-only', '-z', `${stashRef}^3`],
      { allowExitCodes: [0, 128] },
    );
    if (lsRes.exitCode === 0) {
      const seen = new Set(files.map((f) => f.path));
      for (const p of String(lsRes.stdout ?? '').split('\0')) {
        if (p && !seen.has(p)) {
          seen.add(p);
          files.push({ path: p, status: 'added', additions: 0, deletions: 0 });
        }
      }
    }
  }

  return files;
}

async function readGitObjectBuffer(repoRoot: string, spec: string): Promise<{ buf: Buffer; exists: boolean }> {
  const res = await runGit(repoRoot, ['show', spec], {
    encoding: 'buffer',
    allowExitCodes: [0, 128],
  });
  if (res.exitCode !== 0) {
    return { buf: Buffer.alloc(0), exists: false };
  }
  return {
    buf: Buffer.isBuffer(res.stdout) ? res.stdout : Buffer.from(res.stdout),
    exists: true,
  };
}

export async function loadStashFileDiff(
  repoRoot: string,
  rawStashRef: string,
  relPath: string,
  origPath: string | undefined,
  whitespaceMode: WhitespaceMode,
): Promise<DiffDocument> {
  const stashRef = assertSafeStashRef(rawStashRef);
  await resolveSafeRepoPath(repoRoot, relPath);

  const [leftObj, rightTrackedObj] = await Promise.all([
    readGitObjectBuffer(repoRoot, `${stashRef}^1:${origPath ?? relPath}`),
    readGitObjectBuffer(repoRoot, `${stashRef}:${relPath}`),
  ]);

  let rightBuf = rightTrackedObj.buf;
  if (!rightTrackedObj.exists) {
    const untrackedObj = await readGitObjectBuffer(repoRoot, `${stashRef}^3:${relPath}`);
    if (untrackedObj.exists) {
      rightBuf = untrackedObj.buf;
    }
  }

  const leftBuf = leftObj.buf;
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

  const doc = computeDiff(leftBuf.toString('utf8'), rightBuf.toString('utf8'), {
    path: relPath,
    origPath,
    whitespaceMode,
    editable: false,
    leftSize: leftBuf.length,
    rightSize: rightBuf.length,
  });
  return { ...doc, unsupportedEncoding: hasUnsupportedEncoding(leftBuf, rightBuf) };
}

async function resolveStash(repoRoot: string, rawRef: string, expectedHash?: string): Promise<string> {
  const stashRef = assertSafeStashRef(rawRef);
  const res = await runGit(repoRoot, ['rev-parse', '--verify', '--quiet', stashRef], {
    allowExitCodes: [0, 1, 128],
  });
  // stash@{0} means a different stash as soon as someone adds or drops one
  if (res.exitCode !== 0 || (expectedHash && String(res.stdout).trim() !== expectedHash)) {
    throw new GitError('STASH_MOVED', 'The stash list changed. Pick the stash again.');
  }
  return stashRef;
}

async function restoreStash(
  repoRoot: string,
  action: 'apply' | 'pop',
  stashRef: string,
): Promise<RebaseRunResult> {
  const run = (...flags: string[]) =>
    runGit(repoRoot, ['stash', action, ...flags, stashRef], { allowExitCodes: 'any' });
  let res = await run('--index');
  if (res.exitCode !== 0 && /without --index/i.test(res.stderr)) {
    res = await run();
  }
  if (res.exitCode === 0) {
    return { status: 'completed', message: action === 'pop' ? 'Popped stash' : 'Applied stash' };
  }
  const unmerged = await runGit(repoRoot, ['ls-files', '--unmerged']);
  if (String(unmerged.stdout).trim()) {
    return {
      status: 'conflict',
      message: 'The stash conflicts with your files. Resolve the conflicts; the stash was kept.',
    };
  }
  throw new GitError('STASH_FAILED', res.stderr.trim() || 'Could not restore the stash.', res.stderr);
}

export async function applyStash(
  repoRoot: string,
  rawStashRef: string,
  expectedHash?: string,
): Promise<RebaseRunResult> {
  return restoreStash(repoRoot, 'apply', await resolveStash(repoRoot, rawStashRef, expectedHash));
}

export async function popStash(
  repoRoot: string,
  rawStashRef: string,
  expectedHash?: string,
): Promise<RebaseRunResult> {
  return restoreStash(repoRoot, 'pop', await resolveStash(repoRoot, rawStashRef, expectedHash));
}

export async function dropStash(
  repoRoot: string,
  rawStashRef: string,
  expectedHash?: string,
): Promise<void> {
  await runGit(repoRoot, ['stash', 'drop', await resolveStash(repoRoot, rawStashRef, expectedHash)]);
}
