import { diffArrays, diffWordsWithSpace } from 'diff';
import { diffLines } from './lineDiff';
import type { DiffDocument, DiffHunk, InlineSpan, WhitespaceMode } from './protocol';

export const LARGE_FILE_BYTE_LIMIT = 1_048_576;
export const LARGE_FILE_LINE_LIMIT = 20_000;
export const WORD_DIFF_MAX_HUNK_LINES = 40;

export function detectLineEnding(text: string): '\n' | '\r\n' {
  const crlfIndex = text.indexOf('\r\n');
  return crlfIndex !== -1 ? '\r\n' : '\n';
}

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, '\n');
}

function splitLines(normalized: string): string[] {
  if (normalized.length === 0) {
    return [];
  }
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function normalizeForComparison(line: string, mode: WhitespaceMode): string {
  if (mode === 'none') {
    return line;
  }
  if (mode === 'trim') {
    return line.trim();
  }
  return line.replace(/\s+/g, '');
}

function refineModifiedPair(
  removedVal: string,
  addedVal: string,
): Array<{ value: string; added?: boolean; removed?: boolean }> | null {
  if (
    removedVal.includes('\n') ||
    addedVal.includes('\n') ||
    removedVal.length === 0 ||
    addedVal.length === 0 ||
    removedVal.length > 240 ||
    addedVal.length > 240
  ) {
    return null;
  }

  const leftChars = Array.from(removedVal);
  const rightChars = Array.from(addedVal);
  const charParts = diffArrays(leftChars, rightChars);

  let unchangedLen = 0;
  for (const cp of charParts) {
    if (!cp.added && !cp.removed) {
      unchangedLen += cp.value.length;
    }
  }
  const minLen = Math.min(leftChars.length, rightChars.length);
  if (unchangedLen < 2 || unchangedLen / minLen < 0.35) {
    return null;
  }

  return charParts.map((cp) => ({
    value: cp.value.join(''),
    added: cp.added,
    removed: cp.removed,
  }));
}

function computeWordSpans(
  leftLines: string[],
  rightLines: string[],
  leftStart: number,
  rightStart: number,
): { leftWordSpans: InlineSpan[]; rightWordSpans: InlineSpan[] } {
  const leftBlock = leftLines.join('\n');
  const rightBlock = rightLines.join('\n');
  const rawParts = diffWordsWithSpace(leftBlock, rightBlock);
  const parts: Array<{ value: string; added?: boolean; removed?: boolean }> = [];

  for (let i = 0; i < rawParts.length; i++) {
    const cur = rawParts[i];
    const next = rawParts[i + 1];
    if (cur.removed && next?.added) {
      const refined = refineModifiedPair(cur.value, next.value);
      if (refined) {
        parts.push(...refined);
        i += 1;
        continue;
      }
    }
    parts.push(cur);
  }

  const leftWordSpans: InlineSpan[] = [];
  const rightWordSpans: InlineSpan[] = [];

  let leftLine = 0;
  let leftCol = 0;
  let rightLine = 0;
  let rightCol = 0;

  const advance = (
    text: string,
    baseLine: number,
    curLine: number,
    curCol: number,
    recordTo: InlineSpan[] | null,
  ): { line: number; col: number } => {
    const segments = text.split('\n');
    let line = curLine;
    let col = curCol;

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.length > 0) {
        if (recordTo) {
          recordTo.push({
            line: baseLine + line,
            startCol: col,
            endCol: col + seg.length,
          });
        }
        col += seg.length;
      }
      if (i < segments.length - 1) {
        line += 1;
        col = 0;
      }
    }
    return { line, col };
  };

  for (const part of parts) {
    if (part.removed) {
      const next = advance(part.value, leftStart, leftLine, leftCol, leftWordSpans);
      leftLine = next.line;
      leftCol = next.col;
    } else if (part.added) {
      const next = advance(part.value, rightStart, rightLine, rightCol, rightWordSpans);
      rightLine = next.line;
      rightCol = next.col;
    } else {
      const nextLeft = advance(part.value, leftStart, leftLine, leftCol, null);
      leftLine = nextLeft.line;
      leftCol = nextLeft.col;

      const nextRight = advance(part.value, rightStart, rightLine, rightCol, null);
      rightLine = nextRight.line;
      rightCol = nextRight.col;
    }
  }

  return { leftWordSpans, rightWordSpans };
}

export interface ComputeDiffOptions {
  path: string;
  origPath?: string;
  whitespaceMode: WhitespaceMode;
  editable: boolean;
  leftSize?: number;
  rightSize?: number;
}

export function computeDiff(
  leftRaw: string,
  rightRaw: string,
  options: ComputeDiffOptions,
): DiffDocument {
  const lineEnding =
    rightRaw.length > 0 ? detectLineEnding(rightRaw) : detectLineEnding(leftRaw);

  const leftContent = normalizeLineEndings(leftRaw);
  const rightContent = normalizeLineEndings(rightRaw);

  const leftSize = options.leftSize ?? leftRaw.length;
  const rightSize = options.rightSize ?? rightRaw.length;

  const leftLines = splitLines(leftContent);
  const rightLines = splitLines(rightContent);

  const wordDiffSkipped =
    leftSize > LARGE_FILE_BYTE_LIMIT ||
    rightSize > LARGE_FILE_BYTE_LIMIT ||
    leftLines.length > LARGE_FILE_LINE_LIMIT ||
    rightLines.length > LARGE_FILE_LINE_LIMIT;

  const leftKeys = leftLines.map((l) => normalizeForComparison(l, options.whitespaceMode));
  const rightKeys = rightLines.map((l) => normalizeForComparison(l, options.whitespaceMode));

  // Like git, treat a last line that gained or lost its final newline as changed
  if (
    options.whitespaceMode === 'none' &&
    leftLines.length > 0 &&
    rightLines.length > 0 &&
    leftContent.endsWith('\n') !== rightContent.endsWith('\n')
  ) {
    const keys = leftContent.endsWith('\n') ? rightKeys : leftKeys;
    keys[keys.length - 1] += '\n';
  }

  const changes = diffLines(leftKeys, rightKeys);
  const hunks: DiffHunk[] = [];

  let leftIdx = 0;
  let rightIdx = 0;
  let hunkId = 0;

  let i = 0;
  while (i < changes.length) {
    const part = changes[i];
    const count = part.count ?? part.value.length;

    if (!part.added && !part.removed) {
      leftIdx += count;
      rightIdx += count;
      i += 1;
      continue;
    }

    let removedCount = 0;
    let addedCount = 0;

    while (i < changes.length && (changes[i].removed || changes[i].added)) {
      const c = changes[i];
      const len = c.count ?? c.value.length;
      if (c.removed) {
        removedCount += len;
      } else if (c.added) {
        addedCount += len;
      }
      i += 1;
    }

    const leftStart = leftIdx;
    const leftEnd = leftIdx + removedCount;
    const rightStart = rightIdx;
    const rightEnd = rightIdx + addedCount;

    const kind =
      removedCount > 0 && addedCount > 0
        ? 'modify'
        : addedCount > 0
          ? 'insert'
          : 'delete';

    let leftWordSpans: InlineSpan[] = [];
    let rightWordSpans: InlineSpan[] = [];

    if (
      kind === 'modify' &&
      !wordDiffSkipped &&
      removedCount <= WORD_DIFF_MAX_HUNK_LINES &&
      addedCount <= WORD_DIFF_MAX_HUNK_LINES
    ) {
      const spans = computeWordSpans(
        leftLines.slice(leftStart, leftEnd),
        rightLines.slice(rightStart, rightEnd),
        leftStart,
        rightStart,
      );
      leftWordSpans = spans.leftWordSpans;
      rightWordSpans = spans.rightWordSpans;
    }

    hunks.push({
      id: hunkId++,
      kind,
      leftStart,
      leftEnd,
      rightStart,
      rightEnd,
      leftWordSpans,
      rightWordSpans,
      stageState: 'unstaged',
    });

    leftIdx = leftEnd;
    rightIdx = rightEnd;
  }

  return {
    path: options.path,
    origPath: options.origPath,
    kind: 'text',
    leftContent,
    rightContent,
    leftSize,
    rightSize,
    hunks,
    wordDiffSkipped,
    lineEnding,
    editable: options.editable,
  };
}
