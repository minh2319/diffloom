import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { watchGitRepo } from '../src/extension/git/repoWatcher';

function waitUntil(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        reject(new Error(`Condition not met within ${timeoutMs}ms`));
        return;
      }
      setTimeout(check, 25);
    };
    check();
  });
}

describe('watchGitRepo', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-watch-'));
    execFileSync('git', ['init'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it('fires callback on git stage/commit and stops cleanly after dispose()', async () => {
    let calls = 0;
    const watcher = watchGitRepo(
      dir,
      () => {
        calls += 1;
      },
      40,
    );

    try {
      await fs.writeFile(path.join(dir, 'a.txt'), 'v1\n');
      execFileSync('git', ['add', 'a.txt'], { cwd: dir });
      await waitUntil(() => calls >= 1, 2000);

      const beforeCommit = calls;
      execFileSync('git', ['commit', '-m', 'init'], { cwd: dir });
      await waitUntil(() => calls > beforeCommit, 2000);

      watcher.dispose();
      const afterDispose = calls;
      await fs.writeFile(path.join(dir, 'b.txt'), 'v2\n');
      execFileSync('git', ['add', 'b.txt'], { cwd: dir });
      await new Promise((r) => setTimeout(r, 150));
      expect(calls).toBe(afterDispose);
    } finally {
      watcher.dispose();
    }
  });

  it('detects branch creation and commits on nested slash branches (feat/nested-watch)', async () => {
    await fs.writeFile(path.join(dir, 'init.txt'), '0\n');
    execFileSync('git', ['add', 'init.txt'], { cwd: dir });
    execFileSync('git', ['commit', '-m', 'root'], { cwd: dir });

    let calls = 0;
    const watcher = watchGitRepo(
      dir,
      () => {
        calls += 1;
      },
      40,
    );

    try {
      execFileSync('git', ['checkout', '-b', 'feat/nested-watch'], { cwd: dir });
      await waitUntil(() => calls >= 1, 2000);

      const beforeNestedCommit = calls;
      await fs.writeFile(path.join(dir, 'nested.txt'), '1\n');
      execFileSync('git', ['add', 'nested.txt'], { cwd: dir });
      await waitUntil(() => calls > beforeNestedCommit, 2000);

      const beforeCommit = calls;
      execFileSync('git', ['commit', '-m', 'nested commit'], { cwd: dir });
      await waitUntil(() => calls > beforeCommit, 2000);
    } finally {
      watcher.dispose();
    }
  });
});
