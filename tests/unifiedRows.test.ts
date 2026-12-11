import { describe, expect, it } from 'vitest';
import { computeDiff } from '../src/shared/diffEngine';
import { revertHunk } from '../src/shared/linePatch';
import { highlightLines, splitLine } from '../src/webview/lib/highlightLines';
import { buildUnifiedRows, rowOfHunk, textColumns } from '../src/webview/lib/unifiedRows';

const buildDiffDocument = (left: string, right: string) =>
  computeDiff(left, right, { path: 'f.ts', whitespaceMode: 'none', editable: true });
const numbered = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`);

describe('unified view', () => {
  it('lists removed lines before added ones and marks where each change starts', () => {
    const left = numbered(6);
    const right = [...left];
    right[1] = 'changed';
    right.push('added');
    const rows = buildUnifiedRows(buildDiffDocument(left.join('\n'), right.join('\n')), null);
    expect(rows.map((r) => (r.kind === 'fold' ? 'fold' : `${r.sign}${r.text}`))).toEqual([
      ' line 0', '-line 1', '+changed', ' line 2', ' line 3', ' line 4', ' line 5', '+added',
    ]);
    expect(rows.flatMap((r, i) => (r.kind === 'line' && r.startsHunk !== null ? [[i, r.startsHunk]] : []))).toEqual([[1, 0], [7, 1]]);
  });

  it('folds long unchanged parts until they are opened', () => {
    const left = numbered(60);
    const right = [...left];
    right[30] = 'changed';
    const doc = buildDiffDocument(left.join('\n'), right.join('\n'));
    const rows = buildUnifiedRows(doc, []);
    const folds = rows.filter((r) => r.kind === 'fold');
    expect(folds).toHaveLength(2);
    expect(rows.length).toBeLessThan(15);
    const opened = buildUnifiedRows(doc, [folds[0].key]);
    expect(opened.filter((r) => r.kind === 'fold')).toHaveLength(1);
    expect(buildUnifiedRows(doc, null)).toHaveLength(61);
  });
});

describe('syntax colors outside the editor', () => {
  it('colors every line, also inside a comment that spans lines', () => {
    const lines = highlightLines('const a = "x";\n/* one\ntwo */\n', 'f.ts')!;
    const colored = (line: number, text: string, code: string) =>
      lines[line].find((t) => code.slice(t.from, t.to) === text)?.style.color;
    expect(colored(0, 'const', 'const a = "x";')).toMatch(/keyword/);
    expect(colored(0, '"x"', 'const a = "x";')).toMatch(/string/);
    expect(colored(2, 'two */', 'two */')).toMatch(/comment/);
  });

  it('leaves unknown and huge files plain', () => {
    expect(highlightLines('a', 'f.unknown')).toBeNull();
    expect(highlightLines('a;\n'.repeat(400_000), 'f.ts')).toBeNull();
  });

  it('combines syntax colors and changed words without losing text', () => {
    const keyword = { color: 'k' };
    const parts = splitLine('const abc', [{ from: 0, to: 5, style: keyword }], [{ line: 0, startCol: 3, endCol: 7 }]);
    expect(parts).toEqual([
      { text: 'con', style: keyword, changed: false },
      { text: 'st', style: keyword, changed: true },
      { text: ' a', style: undefined, changed: true },
      { text: 'bc', style: undefined, changed: false },
    ]);
    expect(splitLine('', [], [])).toEqual([]);
  });
});

describe('a long unified view', () => {
  it('knows the widest line, with tabs and wide characters', () => {
    expect(textColumns('abc')).toBe(3);
    expect(textColumns('\tx')).toBe(5);
    expect(textColumns('ab\tx')).toBe(5);
    expect(textColumns('差分')).toBe(4);
  });

  it('finds the first row of a change', () => {
    const doc = buildDiffDocument('a\nb\nc\nd\n', 'a\nB\nc\nD\n');
    const rows = buildUnifiedRows(doc, null);
    expect(rowOfHunk(rows, 0)).toBe(1);
    expect(rowOfHunk(rows, 1)).toBe(4);
    expect(rowOfHunk(rows, 9)).toBe(-1);
  });
});

describe('reverting one change', () => {
  const revert = (left: string, right: string, index: number) =>
    revertHunk(buildDiffDocument(left, right), index);

  it('restores only that change', () => {
    expect(revert('a\nb\nc\nd\n', 'a\nB\nc\nD\n', 1)).toBe('a\nB\nc\nd\n');
    expect(revert('a\nb\nc\n', 'a\nc\n', 0)).toBe('a\nb\nc\n');
    expect(revert('a\nc\n', 'a\nb1\nb2\nc\n', 0)).toBe('a\nc\n');
    expect(revert('a\n', 'a\n', 0)).toBeNull();
  });

  it('gives back the old file when every change is reverted, also around the last line', () => {
    const texts = ['', 'a', 'a\n', 'a\nb', 'a\nb\n', '\n', 'x\na\nb\n\n', 'x\ny\nb'];
    for (const left of texts) {
      for (const right of texts) {
        let current = right;
        for (let guard = 0; guard < 10; guard++) {
          const next = revertHunk(buildDiffDocument(left, current), 0);
          if (next === null) {
            break;
          }
          current = next;
        }
        expect([left, right, current]).toEqual([left, right, left]);
      }
    }
  });
});
