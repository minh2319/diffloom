import { computeDiff, normalizeLineEndings } from './diffEngine';
import type { DiffHunk, HunkStageState, WhitespaceMode } from './protocol';

/** Splits into lines that keep their own terminator, so joining them restores the exact text. */
export function splitRawLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

export function joinRawLines(lines: string[]): string {
  return lines
    .map((line, i) => (i < lines.length - 1 && !line.endsWith('\n') ? `${line}\n` : line))
    .join('');
}

export function rangesOverlap(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): boolean {
  const aEmpty = aStart === aEnd;
  const bEmpty = bStart === bEnd;
  if (!aEmpty && !bEmpty) {
    return aStart < bEnd && bStart < aEnd;
  }
  if (aEmpty && bEmpty) {
    return aStart === bStart;
  }
  if (aEmpty) {
    return aStart >= bStart && aStart <= bEnd;
  }
  return bStart >= aStart && bStart <= aEnd;
}

export function annotateHunkStageStates(
  headRaw: string,
  indexRaw: string,
  workingRaw: string,
  hunks: DiffHunk[],
  whitespaceMode: WhitespaceMode,
): DiffHunk[] {
  if (hunks.length === 0) {
    return hunks;
  }
  const headText = normalizeLineEndings(headRaw);
  const indexText = normalizeLineEndings(indexRaw);
  const workingText = normalizeLineEndings(workingRaw);

  if (indexText === workingText) {
    return hunks.map((h) => ({ ...h, stageState: 'staged' }));
  }
  if (indexText === headText) {
    return hunks.map((h) => ({ ...h, stageState: 'unstaged' }));
  }

  const headToIndex = computeDiff(headText, indexText, {
    path: 'index',
    whitespaceMode,
    editable: false,
  });
  const indexToWorking = computeDiff(indexText, workingText, {
    path: 'working',
    whitespaceMode,
    editable: false,
  });

  return hunks.map((h) => {
    const hasStaged = headToIndex.hunks.some((hi) =>
      rangesOverlap(h.leftStart, h.leftEnd, hi.leftStart, hi.leftEnd),
    );
    const hasUnstaged = indexToWorking.hunks.some((iw) =>
      rangesOverlap(h.rightStart, h.rightEnd, iw.rightStart, iw.rightEnd),
    );
    const stageState: HunkStageState =
      hasStaged && hasUnstaged ? 'partial' : hasStaged ? 'staged' : 'unstaged';
    return { ...h, stageState };
  });
}

export function computeNextIndexForHunk(
  headRaw: string,
  indexRaw: string,
  workingRaw: string,
  hunkIndex: number,
  action: 'stage' | 'unstage',
  whitespaceMode: WhitespaceMode,
): string {
  const headText = normalizeLineEndings(headRaw);
  const indexText = normalizeLineEndings(indexRaw);
  const workingText = normalizeLineEndings(workingRaw);

  const targetDiff = computeDiff(headText, workingText, {
    path: 'target',
    whitespaceMode,
    editable: false,
  });
  if (hunkIndex < 0 || hunkIndex >= targetDiff.hunks.length) {
    throw new Error(`Hunk index ${hunkIndex} out of range (0..${targetDiff.hunks.length - 1})`);
  }
  const target = targetDiff.hunks[hunkIndex];

  const headLines = splitRawLines(headRaw);
  const indexLines = splitRawLines(indexRaw);
  const workingLines = splitRawLines(workingRaw);

  if (action === 'stage') {
    const iw = computeDiff(indexText, workingText, {
      path: 'iw',
      whitespaceMode,
      editable: false,
    });
    const matching = iw.hunks.filter((u) =>
      rangesOverlap(target.rightStart, target.rightEnd, u.rightStart, u.rightEnd),
    );
    const nextLines = [...indexLines];
    for (let i = matching.length - 1; i >= 0; i--) {
      const u = matching[i];
      const replacement = workingLines.slice(u.rightStart, u.rightEnd);
      nextLines.splice(u.leftStart, u.leftEnd - u.leftStart, ...replacement);
    }
    return joinRawLines(nextLines);
  }

  const hi = computeDiff(headText, indexText, {
    path: 'hi',
    whitespaceMode,
    editable: false,
  });
  const matching = hi.hunks.filter((s) =>
    rangesOverlap(target.leftStart, target.leftEnd, s.leftStart, s.leftEnd),
  );
  const nextLines = [...indexLines];
  for (let i = matching.length - 1; i >= 0; i--) {
    const s = matching[i];
    const replacement = headLines.slice(s.leftStart, s.leftEnd);
    nextLines.splice(s.rightStart, s.rightEnd - s.rightStart, ...replacement);
  }
  return joinRawLines(nextLines);
}
