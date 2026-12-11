import { describe, expect, it } from 'vitest';
import { computeDiff } from '../src/shared/diffEngine';
import { computeUnchangedRegions } from '../src/webview/lib/foldRegions';

describe('computeUnchangedRegions', () => {
  it('computes top, middle, and bottom fold regions while keeping 3 context lines around hunks', () => {
    const lines = Array.from({ length: 60 }, (_, i) => `line ${i}`);
    const left = lines.join('\n') + '\n';
    const mod = [...lines];
    mod[15] = 'CHANGED 15';
    mod[45] = 'CHANGED 45';
    const right = mod.join('\n') + '\n';

    const doc = computeDiff(left, right, { path: 'big.ts', whitespaceMode: 'none', editable: true });
    const regions = computeUnchangedRegions(60, 60, doc.hunks, 3, 8);

    expect(regions).toHaveLength(3);
    // Top gap [0, 15) trimmed at bottom by 3 → [0, 12) (12 lines)
    expect(regions[0]).toMatchObject({ leftStart: 0, leftEnd: 12, rightStart: 0, rightEnd: 12, lineCount: 12 });
    // Middle gap [16, 45) trimmed 3 at top and 3 at bottom → [19, 42) (23 lines)
    expect(regions[1]).toMatchObject({ leftStart: 19, leftEnd: 42, rightStart: 19, rightEnd: 42, lineCount: 23 });
    // Bottom gap [46, 60) trimmed 3 at top → [49, 60) (11 lines)
    expect(regions[2]).toMatchObject({ leftStart: 49, leftEnd: 60, rightStart: 49, rightEnd: 60, lineCount: 11 });
  });

  it('skips small gaps below minFoldLines and handles 0-hunk files cleanly', () => {
    const lines = Array.from({ length: 12 }, (_, i) => `l${i}`);
    const left = lines.join('\n') + '\n';
    const mod = [...lines];
    mod[6] = 'MOD';
    const right = mod.join('\n') + '\n';

    const doc = computeDiff(left, right, { path: 'small.ts', whitespaceMode: 'none', editable: true });
    expect(computeUnchangedRegions(12, 12, doc.hunks, 3, 8)).toEqual([]);

    const noHunkRegions = computeUnchangedRegions(12, 12, [], 3, 8);
    expect(noHunkRegions).toEqual([
      { id: 'fold-0-0', leftStart: 0, leftEnd: 12, rightStart: 0, rightEnd: 12, lineCount: 12 },
    ]);
  });
});
