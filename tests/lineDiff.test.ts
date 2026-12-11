import { diffArrays } from 'diff';
import { describe, expect, it } from 'vitest';
import { computeDiff } from '../src/shared/diffEngine';
import { diffLines } from '../src/shared/lineDiff';
import { revertSelectedLines } from '../src/shared/linePatch';

function apply(a: string[], parts: ReturnType<typeof diffLines>): string[] {
  const out: string[] = [];
  let i = 0;
  for (const p of parts) {
    if (p.removed) {
      i += p.count;
    } else {
      out.push(...p.value);
      if (!p.added) {
        expect(a.slice(i, i + p.count)).toEqual(p.value);
        i += p.count;
      }
    }
  }
  expect(i).toBe(a.length);
  return out;
}

describe('diffLines', () => {
  it('gives the same result as the reference diff on ordinary edits', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let round = 0; round < 200; round++) {
      const a = Array.from({ length: rnd(40) }, () => `${rnd(8)}`);
      const b = a.filter(() => rnd(5) > 0).flatMap((l) => (rnd(6) === 0 ? [l, `${rnd(8)}`] : [l]));
      const parts = diffLines(a, b);
      expect(apply(a, parts)).toEqual(b);
      const edits = (ps: Array<{ added?: boolean; removed?: boolean; count?: number; value: string[] }>) =>
        ps.reduce((n, p) => n + (p.added || p.removed ? p.value.length : 0), 0);
      expect(edits(parts)).toBe(edits(diffArrays(a, b)));
    }
  });

  it('stays fast and correct when a large file is rewritten', () => {
    const a = Array.from({ length: 20000 }, (_, i) => (i % 50 === 0 ? `keep ${i}` : `old ${i}`));
    const b = Array.from({ length: 20000 }, (_, i) => (i % 50 === 0 ? `keep ${i}` : `new ${i}`));
    const start = performance.now();
    const parts = diffLines(a, b);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(apply(a, parts)).toEqual(b);
    // The lines both versions share are still matched up
    expect(parts.filter((p) => !p.added && !p.removed)).toHaveLength(400);
  });

  it('handles a large rewrite without any shared unique line', () => {
    const a = Array.from({ length: 8000 }, (_, i) => `a${i % 97}`);
    const b = Array.from({ length: 8000 }, (_, i) => `b${i % 89}`);
    const start = performance.now();
    expect(apply(a, diffLines(a, b))).toEqual(b);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('revertSelectedLines', () => {
  const revert = (left: string, right: string, side: 'left' | 'right', start: number, end: number) => {
    const doc = computeDiff(left, right, { path: 'f', whitespaceMode: 'none', editable: true });
    return revertSelectedLines(doc, { side, start, end });
  };

  it('reverts only the selected lines of a block', () => {
    expect(revert('a\nb\nc\n', 'A\nB\nC\n', 'right', 1, 2)).toBe('A\nb\nC\n');
    expect(revert('a\n', 'a\n1\n2\n3\n', 'right', 2, 3)).toBe('a\n1\n3\n');
    expect(revert('1\n2\n3\n4\n', '1\n4\n', 'left', 1, 2)).toBe('1\n2\n4\n');
  });

  it('returns null when the selection has no changed line', () => {
    expect(revert('a\nb\n', 'a\nB\n', 'right', 0, 1)).toBeNull();
  });
});
