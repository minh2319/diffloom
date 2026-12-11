import { describe, expect, it } from 'vitest';
import { computeDiff } from '../src/shared/diffEngine';
import { annotateHunkStageStates, computeNextIndexForHunk } from '../src/shared/hunkPatch';

describe('hunkPatch', () => {
  const head = [
    'line 1',
    'line 2',
    'line 3',
    'line 4',
    'line 5',
    'line 6',
    'line 7',
    'line 8',
  ].join('\n') + '\n';

  const working = [
    'line 1',
    'LINE TWO',
    'line 3',
    'line 4',
    'line 5',
    'line 6',
    'LINE SEVEN',
    'line 8',
  ].join('\n') + '\n';

  it('stages and unstages individual hunks and annotates hunk stageStates accurately', () => {
    const baseDiff = computeDiff(head, working, {
      path: 'demo.ts',
      whitespaceMode: 'none',
      editable: true,
    });
    expect(baseDiff.hunks).toHaveLength(2);

    // Initially index === head → both unstaged
    let annotated = annotateHunkStageStates(head, head, working, baseDiff.hunks, 'none');
    expect(annotated.map((h) => h.stageState)).toEqual(['unstaged', 'unstaged']);

    // Stage hunk 0 only
    const afterStage0 = computeNextIndexForHunk(head, head, working, 0, 'stage', 'none');
    expect(afterStage0).toContain('LINE TWO');
    expect(afterStage0).toContain('line 7');
    expect(afterStage0).not.toContain('LINE SEVEN');

    annotated = annotateHunkStageStates(head, afterStage0, working, baseDiff.hunks, 'none');
    expect(annotated.map((h) => h.stageState)).toEqual(['staged', 'unstaged']);

    // Stage hunk 1 → index matches working → both staged
    const afterStage1 = computeNextIndexForHunk(head, afterStage0, working, 1, 'stage', 'none');
    expect(afterStage1).toBe(working);
    annotated = annotateHunkStageStates(head, afterStage1, working, baseDiff.hunks, 'none');
    expect(annotated.map((h) => h.stageState)).toEqual(['staged', 'staged']);

    // Unstage hunk 0 → hunk 0 unstaged, hunk 1 staged
    const afterUnstage0 = computeNextIndexForHunk(head, afterStage1, working, 0, 'unstage', 'none');
    expect(afterUnstage0).toContain('line 2');
    expect(afterUnstage0).toContain('LINE SEVEN');
    annotated = annotateHunkStageStates(head, afterUnstage0, working, baseDiff.hunks, 'none');
    expect(annotated.map((h) => h.stageState)).toEqual(['unstaged', 'staged']);
  });

  it('handles pure insertion and pure deletion hunks cleanly', () => {
    const h = 'a\nb\nc\nd\ne\n';
    const w = 'a\nINSERTED\nb\nc\ne\n';
    const diff = computeDiff(h, w, { path: 'x.ts', whitespaceMode: 'none', editable: true });
    expect(diff.hunks).toHaveLength(2); // hunk 0 = insert after 'a', hunk 1 = delete 'd'

    const stagedInsert = computeNextIndexForHunk(h, h, w, 0, 'stage', 'none');
    expect(stagedInsert).toBe('a\nINSERTED\nb\nc\nd\ne\n');
    expect(annotateHunkStageStates(h, stagedInsert, w, diff.hunks, 'none').map((x) => x.stageState)).toEqual([
      'staged',
      'unstaged',
    ]);

    const stagedBoth = computeNextIndexForHunk(h, stagedInsert, w, 1, 'stage', 'none');
    expect(stagedBoth).toBe(w);

    const unstagedInsert = computeNextIndexForHunk(h, stagedBoth, w, 0, 'unstage', 'none');
    expect(unstagedInsert).toBe('a\nb\nc\ne\n');
    expect(annotateHunkStageStates(h, unstagedInsert, w, diff.hunks, 'none').map((x) => x.stageState)).toEqual([
      'unstaged',
      'staged',
    ]);
  });

  it('marks a hunk as partial when index differs from both HEAD and working inside that hunk', () => {
    const h = 'a\nold line\nc\n';
    const idx = 'a\nindex line\nc\n';
    const w = 'a\nworking line\nc\n';
    const diff = computeDiff(h, w, { path: 'p.ts', whitespaceMode: 'none', editable: true });
    const annotated = annotateHunkStageStates(h, idx, w, diff.hunks, 'none');
    expect(annotated[0].stageState).toBe('partial');
  });
});
