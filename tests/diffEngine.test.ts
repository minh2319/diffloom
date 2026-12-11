import { describe, expect, it } from 'vitest';
import { computeDiff, LARGE_FILE_LINE_LIMIT } from '../src/shared/diffEngine';

describe('computeDiff', () => {
  const baseOpts = { path: 'demo.ts', whitespaceMode: 'none' as const, editable: true };

  it('produces insert, delete, and modify hunks with 0-based half-open ranges', () => {
    const left = 'a\nb\nc\nd\n';
    const right = 'a\nB\nc\ne\nf\n';
    const doc = computeDiff(left, right, baseOpts);
    expect(doc.kind).toBe('text');
    expect(doc.hunks.map((h) => [h.kind, h.leftStart, h.leftEnd, h.rightStart, h.rightEnd])).toEqual([
      ['modify', 1, 2, 1, 2],
      ['modify', 3, 4, 3, 5],
    ]);
  });

  it('handles pure insertion and pure deletion with exact gap boundaries', () => {
    const ins = computeDiff('a\nc\n', 'a\nb\nc\n', baseOpts);
    expect(ins.hunks[0]).toMatchObject({ kind: 'insert', leftStart: 1, leftEnd: 1, rightStart: 1, rightEnd: 2 });

    const del = computeDiff('a\nb\nc\n', 'a\nc\n', baseOpts);
    expect(del.hunks[0]).toMatchObject({ kind: 'delete', leftStart: 1, leftEnd: 2, rightStart: 1, rightEnd: 1 });
  });

  it('computes exact UTF-16 word spans including Vietnamese and emoji', () => {
    const left = 'const msg = "Xin chào 👋 thế giới";\n';
    const right = 'const msg = "Xin chào 🚀 vũ trụ";\n';
    const doc = computeDiff(left, right, baseOpts);
    expect(doc.hunks).toHaveLength(1);
    const h = doc.hunks[0];
    expect(h.leftWordSpans.length).toBeGreaterThan(0);
    expect(h.rightWordSpans.length).toBeGreaterThan(0);
    const leftLine = doc.leftContent.split('\n')[0];
    const rightLine = doc.rightContent.split('\n')[0];
    const leftSlice = h.leftWordSpans.map((s) => leftLine.slice(s.startCol, s.endCol)).join('');
    const rightSlice = h.rightWordSpans.map((s) => rightLine.slice(s.startCol, s.endCol)).join('');
    expect(leftSlice).toContain('👋');
    expect(rightSlice).toContain('🚀');
  });

  it('pinpoints exact intra-word character edits instead of highlighting the whole word', () => {
    const left = '<title>Agent Workspace</title>\n';
    const right = '<title>Agent Workswwpace</title>\n';
    const doc = computeDiff(left, right, baseOpts);
    expect(doc.hunks).toHaveLength(1);
    const h = doc.hunks[0];
    expect(h.leftWordSpans).toEqual([]);
    expect(h.rightWordSpans).toHaveLength(1);
    const rightLine = doc.rightContent.split('\n')[0];
    const span = h.rightWordSpans[0];
    expect(rightLine.slice(span.startCol, span.endCol)).toBe('ww');
  });

  it('respects whitespace ignore modes (trim and all)', () => {
    const left = '  const x = 1;\n';
    const right = '    const  x = 1;  \n';
    expect(computeDiff(left, right, { ...baseOpts, whitespaceMode: 'none' }).hunks).toHaveLength(1);
    expect(computeDiff('  foo  \n', 'foo\n', { ...baseOpts, whitespaceMode: 'trim' }).hunks).toHaveLength(0);
    expect(computeDiff(left, right, { ...baseOpts, whitespaceMode: 'all' }).hunks).toHaveLength(0);
  });

  it('normalizes CRLF while preserving detected lineEnding and handles empty/no-trailing-newline boundaries', () => {
    const crlf = computeDiff('a\r\nb\r\n', 'a\r\nb\r\n', baseOpts);
    expect(crlf.lineEnding).toBe('\r\n');
    expect(crlf.hunks).toHaveLength(0);

    const fromEmpty = computeDiff('', 'hello\nworld', baseOpts);
    expect(fromEmpty.hunks).toHaveLength(1);
    expect(fromEmpty.hunks[0]).toMatchObject({ kind: 'insert', leftStart: 0, leftEnd: 0, rightStart: 0, rightEnd: 2 });

    const trailingNl = computeDiff('alpha', 'alpha\n', baseOpts);
    expect(trailingNl.leftContent).toBe('alpha');
    expect(trailingNl.rightContent).toBe('alpha\n');
    for (const h of trailingNl.hunks) {
      expect(h.leftStart).toBeLessThanOrEqual(h.leftEnd);
      expect(h.rightStart).toBeLessThanOrEqual(h.rightEnd);
    }
  });

  it('skips word diff when file exceeds large-file threshold', () => {
    const bigLeft = Array.from({ length: LARGE_FILE_LINE_LIMIT + 5 }, (_, i) => `line ${i}`).join('\n');
    const bigRight = bigLeft.replace('line 10', 'line TEN');
    const doc = computeDiff(bigLeft, bigRight, baseOpts);
    expect(doc.wordDiffSkipped).toBe(true);
    expect(doc.hunks).toHaveLength(1);
    expect(doc.hunks[0].leftWordSpans).toEqual([]);
    expect(doc.hunks[0].rightWordSpans).toEqual([]);
  });
});
