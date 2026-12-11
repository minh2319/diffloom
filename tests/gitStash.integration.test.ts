import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyStash,
  createStash,
  dropStash,
  getStashFiles,
  listStashes,
  loadStashFileDiff,
  popStash,
} from '../src/extension/git/gitStash';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe('gitStash integration', () => {
  it('creates, lists, inspects tracked & untracked files, diffs, applies, pops, and drops stashes', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-stash-'));
    tempDirs.push(dir);
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.name', 'Dev'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.email', 'dev@example.com'], { cwd: dir });

    await fs.writeFile(path.join(dir, 'main.ts'), 'export const a = 1;\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'chore: init'], { cwd: dir });

    // Edit tracked file + add untracked file, then stash with includeUntracked=true
    await fs.writeFile(path.join(dir, 'main.ts'), 'export const a = 42;\n', 'utf8');
    await fs.writeFile(path.join(dir, 'draft.txt'), 'draft notes\n', 'utf8');
    await createStash(dir, 'wip feature draft', true);

    expect(await fs.readFile(path.join(dir, 'main.ts'), 'utf8')).toBe('export const a = 1;\n');
    await expect(fs.stat(path.join(dir, 'draft.txt'))).rejects.toThrow();

    const list = await listStashes(dir);
    expect(list).toHaveLength(1);
    expect(list[0].ref).toBe('stash@{0}');
    expect(list[0].branch).toBe('main');
    expect(list[0].message).toContain('wip feature draft');

    const files = await getStashFiles(dir, 'stash@{0}');
    expect(files.map((f) => f.path).sort()).toEqual(['draft.txt', 'main.ts']);

    const trackedDiff = await loadStashFileDiff(dir, 'stash@{0}', 'main.ts', undefined, 'none');
    expect(trackedDiff.leftContent).toBe('export const a = 1;\n');
    expect(trackedDiff.rightContent).toBe('export const a = 42;\n');

    const untrackedDiff = await loadStashFileDiff(dir, 'stash@{0}', 'draft.txt', undefined, 'none');
    expect(untrackedDiff.leftContent).toBe('');
    expect(untrackedDiff.rightContent).toBe('draft notes\n');

    // Apply stash (keeps it in stash list)
    await applyStash(dir, 'stash@{0}');
    expect(await fs.readFile(path.join(dir, 'main.ts'), 'utf8')).toBe('export const a = 42;\n');
    expect(await fs.readFile(path.join(dir, 'draft.txt'), 'utf8')).toBe('draft notes\n');
    expect(await listStashes(dir)).toHaveLength(1);

    // Reset & Pop stash (removes it from list)
    await execFileAsync('git', ['checkout', '--', 'main.ts'], { cwd: dir });
    await fs.unlink(path.join(dir, 'draft.txt'));
    await popStash(dir, 'stash@{0}');
    expect(await fs.readFile(path.join(dir, 'main.ts'), 'utf8')).toBe('export const a = 42;\n');
    expect(await listStashes(dir)).toHaveLength(0);

    // Create another stash and Drop it
    await createStash(dir, 'drop me', true);
    expect(await listStashes(dir)).toHaveLength(1);
    await dropStash(dir, 'stash@{0}');
    expect(await listStashes(dir)).toHaveLength(0);

    // Reject invalid stash refs
    await expect(dropStash(dir, '--bad')).rejects.toThrow();
  });
});
