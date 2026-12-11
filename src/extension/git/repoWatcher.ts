import fs from 'node:fs';
import path from 'node:path';

export interface RepoGitWatcher {
  dispose: () => void;
}

const RELEVANT_GIT_FILES = new Set([
  'HEAD',
  'index',
  'packed-refs',
  'FETCH_HEAD',
  'ORIG_HEAD',
  'MERGE_HEAD',
  'CHERRY_PICK_HEAD',
  'REVERT_HEAD',
  'REBASE_HEAD',
  'rebase-merge',
  'rebase-apply',
  'COMMIT_EDITMSG',
]);

function resolveGitDir(repoRoot: string): string | null {
  let realRoot = repoRoot;
  try {
    realRoot = fs.realpathSync(repoRoot);
  } catch {
    // keep repoRoot
  }
  const dotGit = path.join(realRoot, '.git');
  try {
    const stat = fs.statSync(dotGit);
    if (stat.isDirectory()) {
      return dotGit;
    }
    if (stat.isFile()) {
      const content = fs.readFileSync(dotGit, 'utf8');
      const match = content.match(/^gitdir:\s*(.+)$/m);
      if (match) {
        return path.resolve(realRoot, match[1].trim());
      }
    }
  } catch {
    return null;
  }
  return null;
}

function resolveCommonDir(gitDir: string): string {
  try {
    return path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim());
  } catch {
    return gitDir;
  }
}

export function watchGitRepo(
  repoRoot: string,
  onChange: () => void,
  debounceMs = 100,
): RepoGitWatcher {
  const watchers: fs.FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const trigger = () => {
    if (disposed) {
      return;
    }
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      if (!disposed) {
        onChange();
      }
    }, debounceMs);
  };

  const watch = (
    dir: string,
    recursive: boolean,
    isRelevant: (name: string) => boolean = () => true,
  ) => {
    const start = (deep: boolean) => {
      const watcher = fs.watch(dir, { recursive: deep }, (_eventType, filename) => {
        const name = String(filename ?? '');
        if (!name || (!name.endsWith('.lock') && isRelevant(name))) {
          trigger();
        }
      });
      // The folder may be removed while we watch it
      watcher.on('error', () => undefined);
      watchers.push(watcher);
    };
    if (!fs.existsSync(dir)) {
      return;
    }
    try {
      start(recursive);
    } catch {
      try {
        start(false);
      } catch {
        // Not supported here; saving files and focusing the window still refresh
      }
    }
  };

  const gitDir = resolveGitDir(repoRoot);
  if (gitDir) {
    const commonDir = resolveCommonDir(gitDir);
    const isGitFile = (name: string) => RELEVANT_GIT_FILES.has(name);
    watch(gitDir, false, isGitFile);
    if (commonDir !== gitDir) {
      // A linked worktree keeps its own HEAD and index, but shares all branches
      watch(commonDir, false, isGitFile);
    }
    watch(path.join(commonDir, 'refs'), true, (name) => !name.startsWith('diffloom'));
  }

  return {
    dispose: () => {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      while (watchers.length > 0) {
        try {
          watchers.pop()?.close();
        } catch {
          // Ignore
        }
      }
    },
  };
}
