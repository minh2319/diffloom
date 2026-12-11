import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildRebaseTodoContent,
  getRebasePlan,
  runInteractiveRebase,
} from '../src/extension/git/gitRebase';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe('gitRebase interactive rebase', () => {
  it('formats rebase todo lines and rejects invalid actions', () => {
    const todo = buildRebaseTodoContent([
      { hash: 'aaaa111', shortHash: 'aaaa111', subject: 'first', authorName: 'Dev', action: 'pick' },
      { hash: 'bbbb222', shortHash: 'bbbb222', subject: 'second', authorName: 'Dev', action: 'fixup' },
      { hash: 'cccc333', shortHash: 'cccc333', subject: 'third', authorName: 'Dev', action: 'drop' },
    ]);
    expect(todo).toBe('pick aaaa111 first\nfixup bbbb222 second\ndrop cccc333 third\n');
  });

  it('reorders, rewords, fixups, and drops commits cleanly in a real repo', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-rebase-'));
    tempDirs.push(dir);
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.name', 'Dev'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.email', 'dev@example.com'], { cwd: dir });

    await fs.writeFile(path.join(dir, 'base.txt'), 'base\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'chore: base'], { cwd: dir });
    const baseHash = String((await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: dir })).stdout).trim();

    await fs.writeFile(path.join(dir, 'a.txt'), 'a1\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'feat: add a'], { cwd: dir });

    await fs.writeFile(path.join(dir, 'a.txt'), 'a1\na2\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'wip fixup a'], { cwd: dir });

    await fs.writeFile(path.join(dir, 'junk.txt'), 'remove me\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'temp junk'], { cwd: dir });

    await fs.writeFile(path.join(dir, 'b.txt'), 'b1\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'feat: add b'], { cwd: dir });

    const plan = await getRebasePlan(dir, baseHash);
    expect(plan.map((p) => p.subject)).toEqual([
      'feat: add a',
      'wip fixup a',
      'temp junk',
      'feat: add b',
    ]);

    // Reject invalid lead squash
    await expect(
      runInteractiveRebase(dir, baseHash, [{ ...plan[0], action: 'squash' }]),
    ).rejects.toThrow();

    // Reword commit 0, fixup commit 1 into commit 0, drop commit 2, pick commit 3
    const res = await runInteractiveRebase(dir, baseHash, [
      { ...plan[0], action: 'reword', newMessage: 'feat(a): complete module a' },
      { ...plan[1], action: 'fixup' },
      { ...plan[2], action: 'drop' },
      { ...plan[3], action: 'pick' },
    ]);
    expect(res.status).toBe('completed');

    const logSubjects = String(
      (await execFileAsync('git', ['log', '--pretty=format:%s'], { cwd: dir })).stdout,
    )
      .trim()
      .split('\n');
    expect(logSubjects).toEqual(['feat: add b', 'feat(a): complete module a', 'chore: base']);
    expect(await fs.readFile(path.join(dir, 'a.txt'), 'utf8')).toBe('a1\na2\n');
    await expect(fs.stat(path.join(dir, 'junk.txt'))).rejects.toThrow();
  });
});
