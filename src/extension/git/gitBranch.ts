import type {
  BranchListItem,
  PullStrategy,
  PushPlan,
  PushTarget,
  RebaseRunResult,
} from '../../shared/protocol';
import { GitError, runGit } from './gitRunner';
import { runRebaseStep } from './gitRebase';
import { detectGitOperation } from './gitStatus';

const MAX_PLANNED_COMMITS = 200;

async function assertBranchName(repoRoot: string, rawName: string): Promise<string> {
  const name = rawName.trim();
  const res = await runGit(repoRoot, ['check-ref-format', `refs/heads/${name}`], {
    allowExitCodes: [0, 1],
  });
  if (!name || name.startsWith('-') || res.exitCode !== 0) {
    throw new GitError('INVALID_BRANCH_NAME', `Invalid branch name: ${rawName}`);
  }
  return name;
}

async function readLine(repoRoot: string, args: string[]): Promise<string | null> {
  const res = await runGit(repoRoot, args, { allowExitCodes: [0, 1, 128] });
  return res.exitCode === 0 ? String(res.stdout).trim() || null : null;
}

export async function listBranches(repoRoot: string): Promise<BranchListItem[]> {
  const res = await runGit(repoRoot, [
    'for-each-ref',
    '--format=%(HEAD)%00%(refname:short)%00%(refname)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(committerdate:relative)%00%(contents:subject)',
    'refs/heads',
    'refs/remotes',
  ]);
  const items: BranchListItem[] = [];
  for (const line of String(res.stdout).split('\n').filter(Boolean)) {
    const [headMark, shortName, fullRef, upstream, track = '', date, subject] = line.split('\0');
    if (!shortName || !fullRef || fullRef.endsWith('/HEAD')) {
      continue;
    }
    items.push({
      name: shortName,
      current: headMark === '*',
      remote: fullRef.startsWith('refs/remotes/'),
      upstream: upstream || undefined,
      ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
      behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
      upstreamGone: track === 'gone',
      lastCommitDate: date,
      lastCommitSubject: subject,
    });
  }
  return items.sort((a, b) => {
    if (a.current !== b.current) {
      return a.current ? -1 : 1;
    }
    if (a.remote !== b.remote) {
      return a.remote ? 1 : -1;
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });
}

/** A command that stopped on conflicts is a state for the user to resolve, not a failure. */
async function conflictOr(repoRoot: string, what: string, err: unknown): Promise<RebaseRunResult> {
  if (await detectGitOperation(repoRoot)) {
    return { status: 'conflict', message: `${what} stopped on conflicts. Resolve them, then continue.` };
  }
  throw err;
}

/**
 * `--autostash` puts uncommitted edits back as not staged. This stages again what was staged before,
 * all of it or, when it no longer fits the new files, nothing.
 */
async function keepStaged(
  repoRoot: string,
  run: () => Promise<RebaseRunResult>,
): Promise<RebaseRunResult> {
  const staged = await runGit(
    repoRoot,
    ['diff', '--cached', '--binary', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color',
      '--src-prefix=a/', '--dst-prefix=b/'],
    { encoding: 'buffer', maxBuffer: 200 * 1024 * 1024 },
  );
  const lastStash = () => readLine(repoRoot, ['rev-parse', '--verify', '--quiet', 'refs/stash']);
  const stashBefore = await lastStash();
  let result = await run();
  // Git reports success even when it could not put the edits back. It then keeps them in the stash,
  // which is a safer sign than its messages: those differ between versions.
  if (result.status === 'completed' && (await lastStash()) !== stashBefore) {
    result = {
      status: 'conflict',
      message: `${result.message}, but your uncommitted edits conflict with it. They are safe in the stash.`,
    };
  }
  if (staged.stdout.length === 0 || result.status !== 'completed') {
    return result;
  }
  const after = await readLine(repoRoot, ['write-tree']);
  if (after) {
    // Added files are still staged here, so start from HEAD or the patch would add them twice
    await runGit(repoRoot, ['read-tree', 'HEAD']);
    const applied = await runGit(repoRoot, ['apply', '--cached', '--whitespace=nowarn', '-'], {
      stdin: staged.stdout,
      allowExitCodes: 'any',
    });
    if (applied.exitCode !== 0) {
      await runGit(repoRoot, ['read-tree', after]);
    }
    await runGit(repoRoot, ['update-index', '-q', '--refresh'], { allowExitCodes: 'any' });
  }
  return result;
}

export async function mergeBranch(repoRoot: string, rawBranch: string): Promise<RebaseRunResult> {
  const branch = await assertBranchName(repoRoot, rawBranch);
  try {
    return await keepStaged(repoRoot, async () => {
      const res = await runGit(repoRoot, ['merge', '--no-edit', '--autostash', branch]);
      return {
        status: 'completed',
        message: /already up to date/i.test(String(res.stdout))
          ? `Already up to date with ${branch}`
          : `Merged ${branch}`,
      };
    });
  } catch (err) {
    return conflictOr(repoRoot, 'Merge', err);
  }
}

export async function rebaseBranch(repoRoot: string, rawOnto: string): Promise<RebaseRunResult> {
  const onto = await assertBranchName(repoRoot, rawOnto);
  return keepStaged(repoRoot, async () => {
    const res = await runRebaseStep(repoRoot, ['rebase', '--autostash', onto]);
    if (res.exitCode === 0) {
      return { status: 'completed', message: `Rebased onto ${onto}` };
    }
    const text = res.stderr.trim() || res.stdout.trim() || 'Rebase failed.';
    return conflictOr(repoRoot, 'Rebase', new GitError('REBASE_FAILED', text, res.stderr));
  });
}

export async function deleteBranch(repoRoot: string, rawName: string, force: boolean): Promise<void> {
  const name = await assertBranchName(repoRoot, rawName);
  try {
    await runGit(repoRoot, ['branch', force ? '-D' : '-d', name]);
  } catch (err) {
    if (err instanceof GitError && /not fully merged/i.test(err.stderr)) {
      throw new GitError(
        'BRANCH_NOT_MERGED',
        `${name} has commits that are not merged anywhere else.`,
        err.stderr,
      );
    }
    throw err;
  }
}

export async function renameBranch(repoRoot: string, rawName: string, rawNew: string): Promise<void> {
  const name = await assertBranchName(repoRoot, rawName);
  const newName = await assertBranchName(repoRoot, rawNew);
  await runGit(repoRoot, ['branch', '-m', name, newName]);
}

export async function pullRemote(repoRoot: string, strategy?: PullStrategy): Promise<RebaseRunResult> {
  const args = ['pull', '--no-edit'];
  if (strategy) {
    // Uncommitted edits are set aside and put back, as JetBrains does with its smart pull
    args.push(strategy === 'rebase' ? '--rebase' : '--no-rebase', '--autostash');
    if (strategy === 'merge') {
      args.push('--ff');
    }
  }
  const pull = async (): Promise<RebaseRunResult> => {
    const res = await runGit(repoRoot, args);
    return {
      status: 'completed',
      message: /already up to date/i.test(String(res.stdout)) ? 'Already up to date' : 'Pulled latest changes',
    };
  };
  try {
    return await (strategy ? keepStaged(repoRoot, pull) : pull());
  } catch (err) {
    if (err instanceof GitError) {
      if (/divergent branches|Not possible to fast-forward/i.test(err.stderr)) {
        throw new GitError('PULL_DIVERGED', 'You and the remote both have new commits.', err.stderr);
      }
      if (/would be overwritten by merge|You have unstaged changes|index contains uncommitted/i.test(err.stderr)) {
        throw new GitError('PULL_LOCAL_CHANGES', 'Your uncommitted changes are in the way.', err.stderr);
      }
      if (/no tracking information/i.test(err.stderr)) {
        throw new GitError('NO_UPSTREAM', 'This branch does not exist on the remote yet. Push it first.', err.stderr);
      }
    }
    return conflictOr(repoRoot, 'Pull', err);
  }
}

export async function getPushPlan(repoRoot: string, chosenRemote?: string): Promise<PushPlan> {
  const branch = await readLine(repoRoot, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (!branch) {
    throw new GitError('DETACHED_HEAD', 'You are not on a branch, so there is nothing to push.');
  }
  const remotes = String((await runGit(repoRoot, ['remote'])).stdout).split('\n').filter(Boolean);
  const config = (key: string) => readLine(repoRoot, ['config', '--get', key]);
  const configured =
    chosenRemote ??
    (await config(`branch.${branch}.pushRemote`)) ??
    (await config('remote.pushDefault')) ??
    (await config(`branch.${branch}.remote`));
  const remote =
    remotes.find((r) => r === configured) ?? remotes.find((r) => r === 'origin') ?? remotes[0] ?? null;

  // A branch started from origin/main tracks main, but pushing it there would surprise everyone
  const upstreamName = (await config(`branch.${branch}.merge`))?.replace('refs/heads/', '');
  const followsUpstream = (await config('push.default')) === 'upstream' && upstreamName;
  const remoteBranch = followsUpstream ? upstreamName : branch;

  const tracking = `refs/remotes/${remote}/${remoteBranch}`;
  const remoteHash = remote
    ? await readLine(repoRoot, ['rev-parse', '--verify', '--quiet', tracking])
    : null;
  const range = remoteHash ? [`${tracking}..HEAD`] : ['HEAD', '--not', `--remotes=${remote ?? '*'}`];
  const [log, total, behind] = await Promise.all([
    runGit(repoRoot, [
      'log',
      `--max-count=${MAX_PLANNED_COMMITS}`,
      '--format=%H%x1f%h%x1f%an%x1f%s%x1e',
      ...range,
    ]),
    readLine(repoRoot, ['rev-list', '--count', ...range]),
    remoteHash ? readLine(repoRoot, ['rev-list', '--count', `HEAD..${tracking}`]) : null,
  ]);
  return {
    branch,
    remote,
    remotes,
    remoteBranch,
    remoteHash,
    commits: String(log.stdout)
      .split('\x1e')
      .map((r) => r.trim())
      .filter(Boolean)
      .map((r) => {
        const [hash, shortHash, authorName, subject = ''] = r.split('\x1f');
        return { hash, shortHash, authorName, subject };
      }),
    totalCommits: Number(total ?? 0),
    behind: Number(behind ?? 0),
  };
}

export async function pushRemote(repoRoot: string, target?: PushTarget): Promise<void> {
  const plan = await getPushPlan(repoRoot, target?.remote);
  const remote = target?.remote ?? plan.remote;
  if (!remote || !plan.remotes.includes(remote)) {
    throw new GitError('NO_REMOTE', 'This repository has no remote to push to.');
  }
  const remoteBranch = await assertBranchName(repoRoot, target?.remoteBranch ?? plan.remoteBranch);
  const args = ['push'];
  if (target?.forceFrom !== undefined) {
    if (!/^([0-9a-f]{40,64})?$/.test(target.forceFrom)) {
      throw new GitError('INVALID_HASH', 'Invalid commit to force push over.');
    }
    // Naming the exact commit the user saw is safer than a bare --force-with-lease, which any
    // background fetch silently defeats
    args.push(`--force-with-lease=refs/heads/${remoteBranch}:${target.forceFrom}`);
  }
  const upstream = await readLine(repoRoot, ['rev-parse', '--abbrev-ref', '@{u}']);
  if (upstream !== `${remote}/${remoteBranch}`) {
    args.push('--set-upstream');
  }
  try {
    await runGit(repoRoot, [
      ...args,
      remote,
      `refs/heads/${plan.branch}:refs/heads/${remoteBranch}`,
    ]);
  } catch (err) {
    if (err instanceof GitError) {
      if (/stale info/i.test(err.stderr)) {
        throw new GitError(
          'PUSH_LEASE_STALE',
          'Someone pushed new commits that you have not seen. Nothing was overwritten.',
          err.stderr,
        );
      }
      if (/non-fast-forward|fetch first/i.test(err.stderr)) {
        throw new GitError('PUSH_REJECTED', 'The remote has commits you do not have yet.', err.stderr);
      }
    }
    throw err;
  }
}
