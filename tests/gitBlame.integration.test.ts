import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { getFileBlame } from '../src/extension/git/gitBlame';
import {
  abortGitOperation,
  continueGitOperation,
  resolveMergeConflict,
} from '../src/extension/git/gitOps';
import { getRepoStatus } from '../src/extension/git/gitStatus';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe('gitBlame & Git operation state integration', () => {
  it('annotates committed lines by different authors and local uncommitted edits', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-blame-'));
    tempDirs.push(dir);
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.name', 'Alice'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.email', 'alice@example.com'], { cwd: dir });

    await fs.writeFile(path.join(dir, 'file.ts'), 'const line1 = 1;\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'feat: add line1'], { cwd: dir });

    await execFileAsync('git', ['config', 'user.name', 'Bob'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.email', 'bob@example.com'], { cwd: dir });
    await fs.writeFile(path.join(dir, 'file.ts'), 'const line1 = 1;\nconst line2 = 2;\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'feat: add line2'], { cwd: dir });

    // Local uncommitted line 3
    await fs.writeFile(
      path.join(dir, 'file.ts'),
      'const line1 = 1;\nconst line2 = 2;\nconst line3 = 3;\n',
      'utf8',
    );

    const blame = await getFileBlame(dir, 'file.ts');
    expect(blame).toHaveLength(3);
    expect(blame[0]).toMatchObject({
      line: 1,
      author: 'Alice',
      summary: 'feat: add line1',
      uncommitted: false,
    });
    expect(blame[1]).toMatchObject({
      line: 2,
      author: 'Bob',
      summary: 'feat: add line2',
      uncommitted: false,
    });
    expect(blame[2]).toMatchObject({
      line: 3,
      author: 'Uncommitted',
      uncommitted: true,
    });
  });

  it('detects merge-in-progress state and supports aborting and continuing after resolution', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-op-'));
    tempDirs.push(dir);
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.name', 'Dev'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.email', 'dev@example.com'], { cwd: dir });

    await fs.writeFile(path.join(dir, 'x.txt'), 'base\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'chore: base'], { cwd: dir });

    await execFileAsync('git', ['checkout', '-b', 'feat'], { cwd: dir });
    await fs.writeFile(path.join(dir, 'x.txt'), 'feat\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'feat: update'], { cwd: dir });

    await execFileAsync('git', ['checkout', 'main'], { cwd: dir });
    await fs.writeFile(path.join(dir, 'x.txt'), 'main\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'main: update'], { cwd: dir });

    // 1. Trigger merge conflict -> verify detected -> Abort restores cleanly
    await execFileAsync('git', ['merge', 'feat'], { cwd: dir }).catch(() => {});
    const duringConflict = await getRepoStatus(dir);
    expect(duringConflict.operation?.kind).toBe('merge');

    await abortGitOperation(dir);
    const afterAbort = await getRepoStatus(dir);
    expect(afterAbort.operation).toBeNull();
    expect(await fs.readFile(path.join(dir, 'x.txt'), 'utf8')).toBe('main\n');

    // 2. Trigger again -> resolve conflict -> Continue completes merge cleanly
    await execFileAsync('git', ['merge', 'feat'], { cwd: dir }).catch(() => {});
    await resolveMergeConflict(dir, 'x.txt', 'merged\n', '\n');
    const contRes = await continueGitOperation(dir);
    expect(contRes.status).toBe('completed');

    const afterContinue = await getRepoStatus(dir);
    expect(afterContinue.operation).toBeNull();
    expect(afterContinue.files).toHaveLength(0);
  });
});
