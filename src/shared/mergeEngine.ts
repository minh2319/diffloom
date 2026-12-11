import { diffLines } from './lineDiff';
import { detectLineEnding, normalizeLineEndings } from './diffEngine';
import type { MergeChangeKind, MergeDocument, MergeHunk } from './protocol';

interface TwoWayEdit {
  baseStart: number;
  baseEnd: number;
  targetStart: number;
  targetEnd: number;
}

export function splitLogicalLines(normalized: string): string[] {
  if (normalized.length === 0) {
    return [];
  }
  const parts = normalized.split('\n');
  if (parts.length > 0 && parts[parts.length - 1] === '') {
    parts.pop();
  }
  return parts;
}

export function joinLogicalLines(lines: string[], trailingNewline: boolean): string {
  if (lines.length === 0) {
    return '';
  }
  return trailingNewline ? `${lines.join('\n')}\n` : lines.join('\n');
}

function diffBaseToTarget(baseLines: string[], targetLines: string[]): TwoWayEdit[] {
  const parts = diffLines(baseLines, targetLines);
  const edits: TwoWayEdit[] = [];

  let bIdx = 0;
  let tIdx = 0;
  let i = 0;

  while (i < parts.length) {
    const part = parts[i];
    const count = part.count ?? part.value.length;
    if (!part.added && !part.removed) {
      bIdx += count;
      tIdx += count;
      i += 1;
      continue;
    }

    let bLen = 0;
    let tLen = 0;
    while (i < parts.length && (parts[i].removed || parts[i].added)) {
      const p = parts[i];
      const len = p.count ?? p.value.length;
      if (p.removed) {
        bLen += len;
      } else {
        tLen += len;
      }
      i += 1;
    }

    edits.push({
      baseStart: bIdx,
      baseEnd: bIdx + bLen,
      targetStart: tIdx,
      targetEnd: tIdx + tLen,
    });
    bIdx += bLen;
    tIdx += tLen;
  }

  return edits;
}

function mapBaseCoordToTarget(basePos: number, edits: TwoWayEdit[], isEnd: boolean): number {
  let offset = 0;
  for (const e of edits) {
    if (e.baseEnd < basePos) {
      offset += e.targetEnd - e.targetStart - (e.baseEnd - e.baseStart);
      continue;
    }
    if (e.baseStart > basePos) {
      break;
    }
    // basePos is inside or at the boundary of edit e
    if (e.baseStart === e.baseEnd && e.baseStart === basePos) {
      // Pure insertion at basePos
      return isEnd ? e.targetEnd : e.targetStart;
    }
    if (basePos === e.baseStart && !isEnd) {
      return e.targetStart;
    }
    if (basePos === e.baseEnd && isEnd) {
      return e.targetEnd;
    }
    // Strictly inside edit e
    return isEnd ? e.targetEnd : e.targetStart;
  }
  return basePos + offset;
}

function arraysEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

export interface ComputeThreeWayOptions {
  path: string;
  conflictCode: string;
  leftLabel: string;
  rightLabel: string;
  leftExists: boolean;
  rightExists: boolean;
  leftSize?: number;
  rightSize?: number;
}

export function computeThreeWayMerge(
  baseRaw: string,
  leftRaw: string,
  rightRaw: string,
  options: ComputeThreeWayOptions,
): MergeDocument {
  const lineEnding =
    leftRaw.length > 0
      ? detectLineEnding(leftRaw)
      : rightRaw.length > 0
        ? detectLineEnding(rightRaw)
        : detectLineEnding(baseRaw);

  const baseContent = normalizeLineEndings(baseRaw);
  const leftContent = normalizeLineEndings(leftRaw);
  const rightContent = normalizeLineEndings(rightRaw);

  const baseLines = splitLogicalLines(baseContent);
  const leftLines = splitLogicalLines(leftContent);
  const rightLines = splitLogicalLines(rightContent);

  const hunks: MergeHunk[] = [];
  let initialResultContent = baseContent;

  // Special case: Add/Add (empty base) -> diff left vs right directly so common lines stay shared
  if (baseLines.length === 0 && (leftLines.length > 0 || rightLines.length > 0)) {
    const parts = diffLines(leftLines, rightLines);
    const resultLines: string[] = [];
    let lIdx = 0;
    let rIdx = 0;
    let i = 0;
    let id = 0;

    while (i < parts.length) {
      const p = parts[i];
      const count = p.count ?? p.value.length;
      if (!p.added && !p.removed) {
        resultLines.push(...p.value);
        lIdx += count;
        rIdx += count;
        i += 1;
        continue;
      }

      let lLen = 0;
      let rLen = 0;
      while (i < parts.length && (parts[i].removed || parts[i].added)) {
        const cur = parts[i];
        const len = cur.count ?? cur.value.length;
        if (cur.removed) {
          lLen += len;
        } else {
          rLen += len;
        }
        i += 1;
      }

      const kind: MergeChangeKind =
        lLen > 0 && rLen > 0 ? 'conflict' : lLen > 0 ? 'left' : 'right';

      hunks.push({
        id: id++,
        kind,
        leftStart: lIdx,
        leftEnd: lIdx + lLen,
        baseStart: resultLines.length,
        baseEnd: resultLines.length,
        rightStart: rIdx,
        rightEnd: rIdx + rLen,
        resultStart: resultLines.length,
        resultEnd: resultLines.length,
        leftState: lLen > 0 ? 'pending' : 'ignored',
        rightState: rLen > 0 ? 'pending' : 'ignored',
      });

      lIdx += lLen;
      rIdx += rLen;
    }

    const trailingNl = leftContent.endsWith('\n') || rightContent.endsWith('\n');
    initialResultContent = joinLogicalLines(resultLines, trailingNl);
  } else {
    const leftEdits = diffBaseToTarget(baseLines, leftLines);
    const rightEdits = diffBaseToTarget(baseLines, rightLines);

    interface BaseSpan {
      start: number;
      end: number;
      hasLeft: boolean;
      hasRight: boolean;
    }

    const rawSpans: BaseSpan[] = [
      ...leftEdits.map((e) => ({ start: e.baseStart, end: e.baseEnd, hasLeft: true, hasRight: false })),
      ...rightEdits.map((e) => ({ start: e.baseStart, end: e.baseEnd, hasLeft: false, hasRight: true })),
    ].sort((a, b) => a.start - b.start || a.end - b.end);

    const mergedSpans: BaseSpan[] = [];
    for (const sp of rawSpans) {
      const prev = mergedSpans[mergedSpans.length - 1];
      // Merge overlapping intervals, or two pure insertions at the exact same base line
      const overlaps =
        prev &&
        (sp.start < prev.end ||
          (sp.start === prev.end && (sp.start === sp.end || prev.start === prev.end)));
      if (overlaps) {
        prev.end = Math.max(prev.end, sp.end);
        prev.hasLeft = prev.hasLeft || sp.hasLeft;
        prev.hasRight = prev.hasRight || sp.hasRight;
      } else {
        mergedSpans.push({ ...sp });
      }
    }

    let id = 0;
    for (const sp of mergedSpans) {
      const lStart = mapBaseCoordToTarget(sp.start, leftEdits, false);
      const lEnd = mapBaseCoordToTarget(sp.end, leftEdits, true);
      const rStart = mapBaseCoordToTarget(sp.start, rightEdits, false);
      const rEnd = mapBaseCoordToTarget(sp.end, rightEdits, true);

      const leftSlice = leftLines.slice(lStart, lEnd);
      const rightSlice = rightLines.slice(rStart, rEnd);

      let kind: MergeChangeKind;
      if (sp.hasLeft && sp.hasRight) {
        kind = arraysEqual(leftSlice, rightSlice) ? 'both-same' : 'conflict';
      } else if (sp.hasLeft) {
        kind = 'left';
      } else {
        kind = 'right';
      }

      hunks.push({
        id: id++,
        kind,
        leftStart: lStart,
        leftEnd: lEnd,
        baseStart: sp.start,
        baseEnd: sp.end,
        rightStart: rStart,
        rightEnd: rEnd,
        resultStart: sp.start,
        resultEnd: sp.end,
        leftState: sp.hasLeft ? 'pending' : 'ignored',
        rightState: sp.hasRight ? 'pending' : 'ignored',
      });
    }
  }

  return {
    path: options.path,
    conflictCode: options.conflictCode,
    kind: 'text',
    baseContent,
    leftContent,
    rightContent,
    initialResultContent,
    leftLabel: options.leftLabel,
    rightLabel: options.rightLabel,
    leftExists: options.leftExists,
    rightExists: options.rightExists,
    leftSize: options.leftSize ?? leftRaw.length,
    rightSize: options.rightSize ?? rightRaw.length,
    lineEnding,
    hunks,
  };
}

export function isMergeHunkUnresolved(hunk: MergeHunk): boolean {
  if (hunk.kind === 'conflict') {
    return hunk.leftState === 'pending' && hunk.rightState === 'pending';
  }
  return hunk.leftState === 'pending' || hunk.rightState === 'pending';
}

export function isMergeHunkTrueConflictRemaining(hunk: MergeHunk): boolean {
  return hunk.kind === 'conflict' && hunk.leftState === 'pending' && hunk.rightState === 'pending';
}

export function hasConflictMarkers(content: string): boolean {
  return /^(<{7}|={7}|>{7})(\s|$)/m.test(content);
}

export interface MergeResolutionState {
  resultContent: string;
  hunks: MergeHunk[];
}

function replaceResultRange(
  state: MergeResolutionState,
  hunkId: number,
  replacementLines: string[],
  mode: 'replace' | 'append' | 'prepend',
  nextSidePatch: Partial<Pick<MergeHunk, 'leftState' | 'rightState'>>,
): MergeResolutionState {
  const idx = state.hunks.findIndex((h) => h.id === hunkId);
  if (idx === -1) {
    return state;
  }
  const target = state.hunks[idx];
  const trailingNl = state.resultContent.endsWith('\n') || state.resultContent.length === 0;
  const lines = splitLogicalLines(state.resultContent);

  const start = Math.max(0, Math.min(target.resultStart, lines.length));
  const end = Math.max(start, Math.min(target.resultEnd, lines.length));
  const existingSlice = lines.slice(start, end);

  let nextSlice: string[];
  if (mode === 'append') {
    nextSlice = [...existingSlice, ...replacementLines];
  } else if (mode === 'prepend') {
    nextSlice = [...replacementLines, ...existingSlice];
  } else {
    nextSlice = replacementLines;
  }

  const nextLines = [...lines.slice(0, start), ...nextSlice, ...lines.slice(end)];
  const delta = nextSlice.length - (end - start);

  const nextHunks = state.hunks.map((h, i) => {
    if (i < idx) {
      return h;
    }
    if (i === idx) {
      return {
        ...h,
        ...nextSidePatch,
        resultStart: start,
        resultEnd: start + nextSlice.length,
      };
    }
    return {
      ...h,
      resultStart: h.resultStart + delta,
      resultEnd: h.resultEnd + delta,
    };
  });

  return {
    resultContent: joinLogicalLines(nextLines, trailingNl),
    hunks: nextHunks,
  };
}

export function applyMergeHunkSide(
  doc: MergeDocument,
  state: MergeResolutionState,
  hunkId: number,
  side: 'left' | 'right',
  action: 'accept' | 'ignore',
): MergeResolutionState {
  const hunk = state.hunks.find((h) => h.id === hunkId);
  if (!hunk) {
    return state;
  }

  if (action === 'ignore') {
    return {
      ...state,
      hunks: state.hunks.map((h) =>
        h.id === hunkId
          ? {
              ...h,
              ...(side === 'left' ? { leftState: 'ignored' } : { rightState: 'ignored' }),
            }
          : h,
      ),
    };
  }

  const sourceLines =
    side === 'left'
      ? splitLogicalLines(doc.leftContent).slice(hunk.leftStart, hunk.leftEnd)
      : splitLogicalLines(doc.rightContent).slice(hunk.rightStart, hunk.rightEnd);

  // If both sides made the exact same change, accepting either side resolves both
  if (hunk.kind === 'both-same') {
    return replaceResultRange(state, hunkId, sourceLines, 'replace', {
      leftState: 'applied',
      rightState: 'applied',
    });
  }

  // On a conflict, if the opposite side was already applied, append/prepend so users can easily Accept Both!
  const otherApplied =
    side === 'left' ? hunk.rightState === 'applied' : hunk.leftState === 'applied';
  const mode: 'replace' | 'append' | 'prepend' = otherApplied
    ? side === 'left'
      ? 'prepend'
      : 'append'
    : 'replace';

  return replaceResultRange(
    state,
    hunkId,
    sourceLines,
    mode,
    side === 'left' ? { leftState: 'applied' } : { rightState: 'applied' },
  );
}

export function applyAllNonConflicting(
  doc: MergeDocument,
  state: MergeResolutionState,
): { next: MergeResolutionState; appliedCount: number } {
  let current = state;
  let appliedCount = 0;

  for (const h of state.hunks) {
    const latest = current.hunks.find((item) => item.id === h.id);
    if (!latest || latest.kind === 'conflict') {
      continue;
    }
    if (latest.kind === 'left' && latest.leftState === 'pending') {
      current = applyMergeHunkSide(doc, current, latest.id, 'left', 'accept');
      appliedCount += 1;
    } else if (latest.kind === 'right' && latest.rightState === 'pending') {
      current = applyMergeHunkSide(doc, current, latest.id, 'right', 'accept');
      appliedCount += 1;
    } else if (
      latest.kind === 'both-same' &&
      (latest.leftState === 'pending' || latest.rightState === 'pending')
    ) {
      current = applyMergeHunkSide(doc, current, latest.id, 'left', 'accept');
      appliedCount += 1;
    }
  }

  return { next: current, appliedCount };
}

export function acceptAllFromSide(
  doc: MergeDocument,
  state: MergeResolutionState,
  side: 'left' | 'right',
): MergeResolutionState {
  let current = state;
  for (const h of state.hunks) {
    const latest = current.hunks.find((item) => item.id === h.id);
    if (!latest) {
      continue;
    }
    const sideState = side === 'left' ? latest.leftState : latest.rightState;
    const otherSide: 'left' | 'right' = side === 'left' ? 'right' : 'left';
    if (sideState === 'pending') {
      current = applyMergeHunkSide(doc, current, latest.id, side, 'accept');
    }
    const afterAccept = current.hunks.find((item) => item.id === h.id);
    if (afterAccept && (otherSide === 'left' ? afterAccept.leftState : afterAccept.rightState) === 'pending') {
      current = applyMergeHunkSide(doc, current, afterAccept.id, otherSide, 'ignore');
    }
  }
  return current;
}

/**
 * Keeps hunk resultStart/resultEnd aligned when the user manually edits the Center CodeMirror doc.
 * Pass the 0-based line range [editStartLine, editOldEndLine] replaced by editNewEndLine.
 */
export function remapMergeHunksForLineEdit(
  hunks: MergeHunk[],
  editStartLine: number,
  editOldEndLine: number,
  editNewEndLine: number,
): MergeHunk[] {
  const delta = editNewEndLine - editOldEndLine;
  if (delta === 0) {
    return hunks;
  }
  return hunks.map((h) => {
    // Completely before edit
    if (h.resultEnd < editStartLine) {
      return h;
    }
    // Completely after edit
    if (h.resultStart > editOldEndLine) {
      return {
        ...h,
        resultStart: Math.max(0, h.resultStart + delta),
        resultEnd: Math.max(0, h.resultEnd + delta),
      };
    }
    // Edit overlaps or touches inside hunk -> stretch/shrink resultEnd
    return {
      ...h,
      resultEnd: Math.max(h.resultStart, h.resultEnd + delta),
    };
  });
}
