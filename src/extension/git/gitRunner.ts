import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

export class GitError extends Error {
  readonly code: string;
  readonly stderr: string;

  constructor(code: string, message: string, stderr = '') {
    super(message);
    this.name = 'GitError';
    this.code = code;
    this.stderr = stderr;
  }
}

export interface RunGitOptions {
  encoding?: 'utf8' | 'buffer';
  /** 'any' resolves whenever git itself ran, whatever it returned */
  allowExitCodes?: number[] | 'any';
  maxBuffer?: number;
  stdin?: Buffer | string;
  env?: Record<string, string>;
}

export interface RunGitResult {
  stdout: string | Buffer;
  stderr: string;
  exitCode: number;
}

/**
 * Put first in the args of any command that takes file paths from us. Without it git treats
 * "app/[slug]/page.tsx" as a wildcard and also touches "app/s/page.tsx".
 */
export const LITERAL_PATHS = '--literal-pathspecs';

let gitPath: Promise<string> = Promise.resolve('git');

/** Uses the git the editor found (its git.path setting, or a search), or else the one on PATH */
export function useGitPath(found: Promise<string | undefined>): void {
  gitPath = found.then(
    (file) => file || 'git',
    () => 'git',
  );
}

export async function runGit(
  repoRoot: string,
  args: string[],
  options: RunGitOptions = {},
): Promise<RunGitResult> {
  const { encoding = 'utf8', allowExitCodes = [0], maxBuffer = 20 * 1024 * 1024, stdin, env } = options;

  const git = await gitPath;

  return new Promise((resolve, reject) => {
    const child = execFile(
      git,
      args,
      {
        cwd: repoRoot,
        encoding: encoding === 'buffer' ? 'buffer' : 'utf8',
        maxBuffer,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          // A refresh in the background must not lock the index while the user runs Git in a terminal
          GIT_OPTIONAL_LOCKS: '0',
          LC_ALL: 'C',
          ...env,
        },
      },
      (error, stdout, stderr) => {
        const stderrText = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr ?? '');

        if (!error) {
          resolve({
            stdout: encoding === 'buffer' ? (Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout)) : String(stdout ?? ''),
            stderr: stderrText,
            exitCode: 0,
          });
          return;
        }

        const exitCode = typeof error.code === 'number' ? error.code : 1;
        // A string code means git did not run to completion (not found, output too large)
        const ran = typeof error.code !== 'string';
        if (ran && (allowExitCodes === 'any' || allowExitCodes.includes(exitCode))) {
          resolve({
            stdout: encoding === 'buffer' ? (Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? '')) : String(stdout ?? ''),
            stderr: stderrText,
            exitCode,
          });
          return;
        }

        const errCode = typeof error.code === 'string' ? error.code : `GIT_EXIT_${exitCode}`;
        if (error.code === 'ENOENT' && existsSync(repoRoot)) {
          reject(
            new GitError(
              'GIT_NOT_FOUND',
              'Git was not found. Install it, or set "git.path" in the settings, then reload the window.',
            ),
          );
          return;
        }
        const msg = stderrText.trim() || error.message || `git ${args[0] ?? ''} failed`;
        reject(new GitError(errCode, msg, stderrText));
      },
    );
    if (stdin !== undefined) {
      // Git may exit before reading everything; its exit code already says what went wrong
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(stdin);
    }
  });
}

export async function findRepoRoot(cwd: string): Promise<string | null> {
  try {
    const res = await runGit(cwd, ['rev-parse', '--show-toplevel']);
    const root = String(res.stdout).trim();
    // Git writes C:/repo on Windows where Node writes C:\repo
    return root.length > 0 ? path.normalize(root) : null;
  } catch (err) {
    if ((err as GitError).code === 'GIT_NOT_FOUND') {
      throw err;
    }
    return null;
  }
}

const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'venv', 'vendor']);

/** Repositories inside a workspace folder: submodules, monorepo checkouts, folders of projects. */
export async function findNestedRepos(folder: string, maxDepth = 3): Promise<string[]> {
  const found: string[] = [];
  const visit = async (dir: string, depth: number): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    if (depth > 0 && entries.some((e) => e.name === '.git')) {
      found.push(await fs.realpath(dir));
    }
    if (depth >= maxDepth) {
      return;
    }
    await Promise.all(
      entries
        .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIPPED_FOLDERS.has(e.name))
        .map((e) => visit(path.join(dir, e.name), depth + 1)),
    );
  };
  await visit(folder, 0);
  return found.sort();
}

async function resolvePathFollowingDanglingSymlinks(targetPath: string, depth = 0): Promise<string> {
  if (depth > 16) {
    throw new GitError('PATH_TRAVERSAL', `Symlink resolution exceeded max depth: ${targetPath}`);
  }
  try {
    return await fs.realpath(targetPath);
  } catch {
    // Check if targetPath itself is a dangling symlink
    try {
      const stat = await fs.lstat(targetPath);
      if (stat.isSymbolicLink()) {
        const linkTarget = await fs.readlink(targetPath);
        const resolvedTarget = path.resolve(path.dirname(targetPath), linkTarget);
        return resolvePathFollowingDanglingSymlinks(resolvedTarget, depth + 1);
      }
    } catch {
      // Not a symlink; walk parent
    }

    const parent = path.dirname(targetPath);
    if (parent === targetPath) {
      return targetPath;
    }
    const resolvedParent = await resolvePathFollowingDanglingSymlinks(parent, depth + 1);
    return path.join(resolvedParent, path.basename(targetPath));
  }
}

/**
 * Like resolveSafeRepoPath, but does not follow the last path segment, so a symlink resolves to the
 * link itself. Use this for deletions: unlinking the followed path would remove the link's target.
 */
export async function resolveSafeRepoEntryPath(repoRoot: string, relPath: string): Promise<string> {
  if (!relPath || relPath.includes('\0')) {
    throw new GitError('PATH_TRAVERSAL', `Invalid path: ${relPath}`);
  }
  const realRoot = await fs.realpath(repoRoot);
  const candidate = path.resolve(realRoot, relPath);
  if (candidate === realRoot) {
    throw new GitError('PATH_TRAVERSAL', `Path escapes or equals repository root: ${relPath}`);
  }
  const parentRel = path.relative(realRoot, path.dirname(candidate));
  const realParent = parentRel === '' ? realRoot : await resolveSafeRepoPath(repoRoot, parentRel);
  return path.join(realParent, path.basename(candidate));
}

function isOutside(rel: string): boolean {
  return rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
}

export async function resolveSafeRepoPath(repoRoot: string, relPath: string): Promise<string> {
  if (!relPath || relPath.includes('\0')) {
    throw new GitError('PATH_TRAVERSAL', `Invalid path: ${relPath}`);
  }
  const realRoot = await fs.realpath(repoRoot);
  const candidate = path.resolve(realRoot, relPath);

  const initialRel = path.relative(realRoot, candidate);
  if (isOutside(initialRel)) {
    throw new GitError('PATH_TRAVERSAL', `Path escapes or equals repository root: ${relPath}`);
  }

  const resolvedFinal = await resolvePathFollowingDanglingSymlinks(candidate);
  const finalRel = path.relative(realRoot, resolvedFinal);
  if (isOutside(finalRel)) {
    throw new GitError('PATH_TRAVERSAL', `Resolved path escapes repository root: ${relPath}`);
  }

  return resolvedFinal;
}
