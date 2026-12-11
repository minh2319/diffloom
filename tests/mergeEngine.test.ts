import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveConflictUsingSide, resolveMergeConflict } from '../src/extension/git/gitOps';
import { getRepoStatus, loadMergeConflict } from '../src/extension/git/gitStatus';
import {
  acceptAllFromSide,
  applyAllNonConflicting,
  applyMergeHunkSide,
  computeThreeWayMerge,
  hasConflictMarkers,
  isMergeHunkTrueConflictRemaining,
  remapMergeHunksForLineEdit,
} from '../src/shared/mergeEngine';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe('mergeEngine 3-way logic', () => {
  const baseOpts = {
    path: 'demo.ts',
    conflictCode: 'UU',
    leftLabel: 'Yours (main)',
    rightLabel: 'Theirs (feat)',
    leftExists: true,
    rightExists: true,
  };

  it('classifies left, right, both-same, and conflict hunks and applies non-conflicting changes cleanly', () => {
    const base =
      ['line 1', 'line 2', 'line 3', 'line 4', 'line 5', 'line 6', 'line 7', 'line 8'].join('\n') + '\n';
    const left =
      ['line 1 LEFT', 'line 2', 'line 3 BOTH', 'line 4', 'line 5', 'line 6', 'line 7 CONFLICT-L', 'line 8'].join('\n') +
      '\n';
    const right =
      ['line 1', 'line 2', 'line 3 BOTH', 'line 4', 'line 5 RIGHT', 'line 6', 'line 7 CONFLICT-R', 'line 8'].join('\n') +
      '\n';

    const doc = computeThreeWayMerge(base, left, right, baseOpts);
    expect(doc.hunks.map((h) => h.kind)).toEqual(['left', 'both-same', 'right', 'conflict']);
    expect(doc.initialResultContent).toBe(base);

    const { next, appliedCount } = applyAllNonConflicting(doc, {
      resultContent: doc.initialResultContent,
      hunks: doc.hunks,
    });
    expect(appliedCount).toBe(3);
    expect(next.hunks.filter(isMergeHunkTrueConflictRemaining)).toHaveLength(1);
    expect(next.resultContent).toBe(
      ['line 1 LEFT', 'line 2', 'line 3 BOTH', 'line 4', 'line 5 RIGHT', 'line 6', 'line 7', 'line 8'].join('\n') + '\n',
    );

    // Accept Left then Accept Right on the conflict -> Accept Both!
    const conflictHunk = next.hunks.find((h) => h.kind === 'conflict')!;
    const afterLeft = applyMergeHunkSide(doc, next, conflictHunk.id, 'left', 'accept');
    expect(afterLeft.hunks.filter(isMergeHunkTrueConflictRemaining)).toHaveLength(0);
    const afterBoth = applyMergeHunkSide(doc, afterLeft, conflictHunk.id, 'right', 'accept');
    expect(afterBoth.resultContent).toBe(
      [
        'line 1 LEFT',
        'line 2',
        'line 3 BOTH',
        'line 4',
        'line 5 RIGHT',
        'line 6',
        'line 7 CONFLICT-L',
        'line 7 CONFLICT-R',
        'line 8',
      ].join('\n') + '\n',
    );
  });

  it('handles Add/Add (empty base) conflicts and acceptAllFromSide cleanly', () => {
    const left = 'header\nleft only\nfooter\n';
    const right = 'header\nright only\nfooter\n';
    const doc = computeThreeWayMerge('', left, right, { ...baseOpts, conflictCode: 'AA' });
    expect(doc.initialResultContent).toBe('header\nfooter\n');
    expect(doc.hunks).toHaveLength(1);
    expect(doc.hunks[0].kind).toBe('conflict');

    const acceptedRight = acceptAllFromSide(
      doc,
      { resultContent: doc.initialResultContent, hunks: doc.hunks },
      'right',
    );
    expect(acceptedRight.resultContent).toBe(right);
    expect(acceptedRight.hunks.filter(isMergeHunkTrueConflictRemaining)).toHaveLength(0);
  });

  it('remaps downstream hunk ranges on manual line edits and detects conflict markers', () => {
    const doc = computeThreeWayMerge('a\nb\nc\nd\n', 'A\nb\nc\nD\n', 'a\nb\nc\nE\n', baseOpts);
    const shifted = remapMergeHunksForLineEdit(doc.hunks, 1, 1, 3);
    expect(shifted[0].resultStart).toBe(0);
    expect(shifted[1].resultStart).toBe(5);
    expect(shifted[1].resultEnd).toBe(6);

    expect(hasConflictMarkers('ok\n<<<<<<< HEAD\nfoo\n=======\nbar\n>>>>>>> feat\n')).toBe(true);
    expect(hasConflictMarkers('clean merged code\n')).toBe(false);
  });
});

describe('Git 3-way merge conflict integration', () => {
  it('detects UU and DU conflicts, loads stages 1/2/3 with branch labels, and resolves cleanly', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-merge-'));
    tempDirs.push(dir);
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });

    await fs.writeFile(path.join(dir, 'app.ts'), 'const a = 1;\nconst b = 2;\nconst c = 3;\n', 'utf8');
    await fs.writeFile(path.join(dir, 'drop.txt'), 'keep me\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'chore: base'], { cwd: dir });

    await execFileAsync('git', ['checkout', '-b', 'feat/conflict'], { cwd: dir });
    await fs.writeFile(
      path.join(dir, 'app.ts'),
      'const a = 1;\nconst b = 200;\nconst c = 30;\n',
      'utf8',
    );
    await fs.writeFile(path.join(dir, 'drop.txt'), 'modified on feat\n', 'utf8');
    await execFileAsync('git', ['add', '.'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'feat: branch edits'], { cwd: dir });

    await execFileAsync('git', ['checkout', 'main'], { cwd: dir });
    await fs.writeFile(
      path.join(dir, 'app.ts'),
      'const a = 10;\nconst b = 20;\nconst c = 3;\n',
      'utf8',
    );
    await fs.unlink(path.join(dir, 'drop.txt'));
    await execFileAsync('git', ['add', '-A'], { cwd: dir });
    await execFileAsync('git', ['commit', '-m', 'main: local edits'], { cwd: dir });

    // Trigger real git merge conflict (exit code 1 expected)
    await execFileAsync('git', ['merge', 'feat/conflict'], { cwd: dir }).catch(() => {});

    const status = await getRepoStatus(dir);
    const appFile = status.files.find((f) => f.path === 'app.ts');
    const dropFile = status.files.find((f) => f.path === 'drop.txt');
    expect(appFile?.stageState).toBe('conflicted');
    expect(appFile?.displayStatus).toBe('conflicted');
    expect(appFile?.conflictCode).toBe('UU');
    expect(dropFile?.stageState).toBe('conflicted');
    expect(dropFile?.conflictCode).toBe('DU');

    // Load 3-way merge document for app.ts
    const mergeDoc = await loadMergeConflict(dir, 'app.ts');
    expect(mergeDoc.kind).toBe('text');
    expect(mergeDoc.leftLabel).toBe('Yours (main)');
    expect(mergeDoc.rightLabel).toContain('feat/conflict');
    expect(mergeDoc.leftExists).toBe(true);
    expect(mergeDoc.rightExists).toBe(true);
    expect(mergeDoc.hunks.some((h) => h.kind === 'conflict')).toBe(true);

    // Resolve app.ts cleanly
    const mergedText = 'const a = 10;\nconst b = 220;\nconst c = 30;\n';
    await resolveMergeConflict(dir, 'app.ts', mergedText, '\n');
    expect(await fs.readFile(path.join(dir, 'app.ts'), 'utf8')).toBe(mergedText);

    // Resolve DU conflict drop.txt using 'theirs' (keep modified file)
    await resolveConflictUsingSide(dir, 'drop.txt', 'theirs');
    expect(await fs.readFile(path.join(dir, 'drop.txt'), 'utf8')).toBe('modified on feat\n');

    const afterStatus = await getRepoStatus(dir);
    expect(afterStatus.files.filter((f) => f.stageState === 'conflicted')).toHaveLength(0);
    expect(afterStatus.files.find((f) => f.path === 'app.ts')?.stageState).toBe('staged');
  });
});
