import type { DiffHunk } from '../../shared/protocol';

export interface FoldRegion {
  id: string;
  leftStart: number;
  leftEnd: number;
  rightStart: number;
  rightEnd: number;
  lineCount: number;
}

export function computeUnchangedRegions(
  leftLineCount: number,
  rightLineCount: number,
  hunks: DiffHunk[],
  contextLines = 3,
  minFoldLines = 8,
): FoldRegion[] {
  const regions: FoldRegion[] = [];
  let leftCursor = 0;
  let rightCursor = 0;

  const pushGap = (
    rawLeftStart: number,
    rawLeftEnd: number,
    rawRightStart: number,
    rawRightEnd: number,
    hasPrevHunk: boolean,
    hasNextHunk: boolean,
  ) => {
    const trimTop = hasPrevHunk ? contextLines : 0;
    const trimBottom = hasNextHunk ? contextLines : 0;

    const leftStart = rawLeftStart + trimTop;
    const leftEnd = rawLeftEnd - trimBottom;
    const rightStart = rawRightStart + trimTop;
    const rightEnd = rawRightEnd - trimBottom;

    const leftLen = leftEnd - leftStart;
    const rightLen = rightEnd - rightStart;
    const count = Math.min(leftLen, rightLen);

    if (count >= minFoldLines) {
      regions.push({
        id: `fold-${leftStart}-${rightStart}`,
        leftStart,
        leftEnd: leftStart + count,
        rightStart,
        rightEnd: rightStart + count,
        lineCount: count,
      });
    }
  };

  for (let i = 0; i < hunks.length; i++) {
    const h = hunks[i];
    pushGap(leftCursor, h.leftStart, rightCursor, h.rightStart, i > 0, true);
    leftCursor = h.leftEnd;
    rightCursor = h.rightEnd;
  }

  pushGap(leftCursor, leftLineCount, rightCursor, rightLineCount, hunks.length > 0, false);

  return regions;
}
