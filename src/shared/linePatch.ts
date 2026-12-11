import { computeDiff, normalizeLineEndings } from './diffEngine';
import { joinRawLines, splitRawLines } from './hunkPatch';
import type { DiffDocument, DiffHunk, LineSelection, WhitespaceMode } from './protocol';

/**
 * Copies selected changed lines from one version into the other. Within a change, the n-th line on
 * one side belongs to the n-th line on the other, so selecting either of them selects both.
 * Returns null when the selection contains no changed line.
 */
function copySelectedLines(
  from: string[],
  to: string[],
  hunks: DiffHunk[],
  isSelected: { from: (line: number) => boolean; to: (line: number) => boolean },
): string | null {
  const out: string[] = [];
  let next = 0;
  let copied = false;
  for (const h of hunks) {
    out.push(...from.slice(next, h.leftStart));
    const fromCount = h.leftEnd - h.leftStart;
    const toCount = h.rightEnd - h.rightStart;
    for (let i = 0; i < Math.max(fromCount, toCount); i++) {
      const hasFrom = i < fromCount;
      const hasTo = i < toCount;
      const selected =
        (hasFrom && isSelected.from(h.leftStart + i)) || (hasTo && isSelected.to(h.rightStart + i));
      if (selected) {
        copied = true;
      }
      if (selected ? hasTo : hasFrom) {
        out.push(selected ? to[h.rightStart + i] : from[h.leftStart + i]);
      }
    }
    next = h.leftEnd;
  }
  out.push(...from.slice(next));
  return copied ? joinRawLines(out) : null;
}

function hunksBetween(left: string, right: string, whitespaceMode: WhitespaceMode): DiffHunk[] {
  return computeDiff(left, right, { path: 'lines', whitespaceMode, editable: false }).hunks;
}

/** Maps lines of the left text to the same, unchanged lines of the right text */
function unchangedLineMap(hunks: DiffHunk[], leftLineCount: number): Map<number, number> {
  const map = new Map<number, number>();
  let left = 0;
  let right = 0;
  for (const h of [...hunks, { leftStart: leftLineCount, leftEnd: 0, rightEnd: 0 }]) {
    for (; left < h.leftStart; left++, right++) {
      map.set(left, right);
    }
    left = h.leftEnd;
    right = h.rightEnd;
  }
  return map;
}

const inRange = (sel: LineSelection) => (line: number) => line >= sel.start && line < sel.end;
const never = () => false;

/** The selection is made on the HEAD (left) vs working tree (right) diff that the user sees. */
export function computeNextIndexForLines(
  headRaw: string,
  indexRaw: string,
  workingRaw: string,
  selection: LineSelection,
  action: 'stage' | 'unstage',
  whitespaceMode: WhitespaceMode,
): string | null {
  const head = normalizeLineEndings(headRaw);
  const index = normalizeLineEndings(indexRaw);
  const working = normalizeLineEndings(workingRaw);
  const picked = inRange(selection);

  const mappedToIndex = (source: string): ((line: number) => boolean) => {
    const map = unchangedLineMap(hunksBetween(source, index, whitespaceMode), splitRawLines(source).length);
    const lines = new Set<number>();
    for (let l = selection.start; l < selection.end; l++) {
      const mapped = map.get(l);
      if (mapped !== undefined) {
        lines.add(mapped);
      }
    }
    return (line) => lines.has(line);
  };

  if (action === 'stage') {
    return copySelectedLines(
      splitRawLines(indexRaw),
      splitRawLines(workingRaw),
      hunksBetween(index, working, whitespaceMode),
      selection.side === 'right'
        ? { from: never, to: picked }
        : { from: mappedToIndex(head), to: never },
    );
  }
  return copySelectedLines(
    splitRawLines(indexRaw),
    splitRawLines(headRaw),
    hunksBetween(index, head, whitespaceMode),
    selection.side === 'left'
      ? { from: never, to: picked }
      : { from: mappedToIndex(working), to: never },
  );
}

/** New right-hand text with the selected lines put back to the left-hand version */
export function revertSelectedLines(doc: DiffDocument, selection: LineSelection): string | null {
  const flipped = doc.hunks.map((h) => ({
    ...h,
    leftStart: h.rightStart,
    leftEnd: h.rightEnd,
    rightStart: h.leftStart,
    rightEnd: h.leftEnd,
  }));
  const picked = inRange(selection);
  return copySelectedLines(
    splitRawLines(doc.rightContent),
    splitRawLines(doc.leftContent),
    flipped,
    selection.side === 'right' ? { from: picked, to: never } : { from: never, to: picked },
  );
}

/** The right text with one change put back to how it is on the left, or null without such a change */
export function revertHunk(doc: DiffDocument, hunkIndex: number): string | null {
  const hunk = doc.hunks[hunkIndex];
  if (!hunk) {
    return null;
  }
  const old = splitRawLines(doc.leftContent).slice(hunk.leftStart, hunk.leftEnd);
  const lines = splitRawLines(doc.rightContent);
  return joinRawLines([...lines.slice(0, hunk.rightStart), ...old, ...lines.slice(hunk.rightEnd)]);
}

/** The lines of the left text that a selection stands for, or null when it only has new lines */
export function committedRange(
  doc: Pick<DiffDocument, 'hunks' | 'leftContent'>,
  selection: LineSelection,
): { start: number; end: number } | null {
  if (selection.side === 'left') {
    return { start: selection.start, end: selection.end };
  }
  const lines: number[] = [];
  const unchanged = unchangedLineMap(doc.hunks, splitRawLines(doc.leftContent).length);
  for (const [left, right] of unchanged) {
    if (inRange(selection)(right)) {
      lines.push(left);
    }
  }
  for (const h of doc.hunks) {
    const isPicked = h.rightStart < selection.end && h.rightEnd > selection.start;
    if (isPicked && h.leftEnd > h.leftStart) {
      lines.push(h.leftStart, h.leftEnd - 1);
    }
  }
  return lines.length > 0 ? { start: Math.min(...lines), end: Math.max(...lines) + 1 } : null;
}

/**
 * The lines of the left text that tell which commit a selected change belongs to: those it replaces,
 * or the ones around it when it only adds lines.
 */
export function blamedLines(
  doc: Pick<DiffDocument, 'hunks' | 'leftContent'>,
  selection: LineSelection,
): number[] {
  const total = splitRawLines(doc.leftContent).length;
  const picked = inRange(selection);
  const lines = new Set<number>();
  for (const h of doc.hunks) {
    const oldCount = h.leftEnd - h.leftStart;
    const newCount = h.rightEnd - h.rightStart;
    for (let i = 0; i < Math.max(oldCount, newCount); i++) {
      const isPicked =
        selection.side === 'left'
          ? i < oldCount && picked(h.leftStart + i)
          : i < newCount && picked(h.rightStart + i);
      if (!isPicked) {
        continue;
      }
      const owners = oldCount > 0 ? [h.leftStart + Math.min(i, oldCount - 1)] : [h.leftStart - 1, h.leftStart];
      owners.filter((l) => l >= 0 && l < total).forEach((l) => lines.add(l));
    }
  }
  return [...lines].sort((a, b) => a - b);
}
