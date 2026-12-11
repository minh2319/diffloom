import type { DiffDocument, InlineSpan } from '../../shared/protocol';
import { computeUnchangedRegions } from './foldRegions';

export interface UnifiedLine {
  kind: 'line';
  key: string;
  sign: ' ' | '-' | '+';
  leftNum: number | null;
  rightNum: number | null;
  text: string;
  spans: InlineSpan[];
  /** Index of the change this line belongs to, or null */
  hunk: number | null;
  /** Set on the first line of a change */
  startsHunk: number | null;
}

export interface UnifiedFold {
  kind: 'fold';
  key: string;
  lineCount: number;
}

export type UnifiedRow = UnifiedLine | UnifiedFold;

export function splitForUnified(content: string): string[] {
  const lines = content.split('\n');
  if (lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function spansByLine(spans: InlineSpan[]): Map<number, InlineSpan[]> {
  const result = new Map<number, InlineSpan[]>();
  for (const s of spans) {
    result.set(s.line, [...(result.get(s.line) ?? []), s]);
  }
  return result;
}

/** `openFolds` lists the unchanged parts to show anyway; with null nothing is folded */
export function buildUnifiedRows(doc: DiffDocument, openFolds: string[] | null): UnifiedRow[] {
  const left = splitForUnified(doc.leftContent);
  const right = splitForUnified(doc.rightContent);
  const folds = new Map(
    (openFolds ? computeUnchangedRegions(left.length, right.length, doc.hunks) : [])
      .filter((r) => !openFolds?.includes(r.id))
      .map((r) => [r.rightStart, r]),
  );
  const rows: UnifiedRow[] = [];
  let l = 0;
  let r = 0;

  const addUnchanged = (leftEnd: number, rightEnd: number) => {
    while (l < leftEnd || r < rightEnd) {
      const fold = folds.get(r);
      if (fold && fold.leftStart === l) {
        rows.push({ kind: 'fold', key: fold.id, lineCount: fold.lineCount });
        l = fold.leftEnd;
        r = fold.rightEnd;
        continue;
      }
      rows.push({
        kind: 'line',
        key: `c${l}-${r}`,
        sign: ' ',
        leftNum: l < leftEnd ? l + 1 : null,
        rightNum: r < rightEnd ? r + 1 : null,
        text: right[r] ?? left[l] ?? '',
        spans: [],
        hunk: null,
        startsHunk: null,
      });
      l += 1;
      r += 1;
    }
  };

  doc.hunks.forEach((hunk, index) => {
    addUnchanged(hunk.leftStart, hunk.rightStart);
    const first = rows.length;
    const leftSpans = spansByLine(hunk.leftWordSpans);
    const rightSpans = spansByLine(hunk.rightWordSpans);
    for (let n = hunk.leftStart; n < hunk.leftEnd; n++) {
      rows.push({
        kind: 'line',
        key: `d${n}`,
        sign: '-',
        leftNum: n + 1,
        rightNum: null,
        text: left[n] ?? '',
        spans: leftSpans.get(n) ?? [],
        hunk: index,
        startsHunk: rows.length === first ? index : null,
      });
    }
    for (let n = hunk.rightStart; n < hunk.rightEnd; n++) {
      rows.push({
        kind: 'line',
        key: `i${n}`,
        sign: '+',
        leftNum: null,
        rightNum: n + 1,
        text: right[n] ?? '',
        spans: rightSpans.get(n) ?? [],
        hunk: index,
        startsHunk: rows.length === first ? index : null,
      });
    }
    l = hunk.leftEnd;
    r = hunk.rightEnd;
  });
  addUnchanged(left.length, right.length);
  return rows;
}

/** Index of the first row of a change, or -1 */
export function rowOfHunk(rows: UnifiedRow[], hunkIndex: number): number {
  return rows.findIndex((r) => r.kind === 'line' && r.startsHunk === hunkIndex);
}

export const TAB_SIZE = 4;
// Scripts and emoji that take about two columns in a monospace font
const WIDE = /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦]|[\ud83c-\ud83e][\udc00-\udfff]/g;

/** How many columns a line takes */
export function textColumns(text: string): number {
  let columns = text.length;
  if (text.includes('\t')) {
    columns = 0;
    for (const part of text.split('\t')) {
      columns += part.length;
      columns += TAB_SIZE - (columns % TAB_SIZE);
    }
    // No tab follows the last part
    const last = text.length - text.lastIndexOf('\t') - 1;
    columns -= TAB_SIZE - (last % TAB_SIZE);
  }
  for (const [wide] of text.matchAll(WIDE)) {
    columns += 2 - wide.length;
  }
  return columns;
}
