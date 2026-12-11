import { diffArrays } from 'diff';

export interface LineDiffPart {
  value: string[];
  count: number;
  added?: boolean;
  removed?: boolean;
}

/**
 * The exact algorithm is quadratic in the number of edits. Past this many it is abandoned for
 * anchors. This is a fixed count, not a time limit, because the extension and the webview must get
 * the same hunks from the same text.
 */
const MAX_EXACT_EDITS = 1500;

export function diffLines(a: string[], b: string[]): LineDiffPart[] {
  const raw: LineDiffPart[] = [];
  diffRange(a, b, raw);
  return mergeParts(raw);
}

function diffRange(a: string[], b: string[], out: LineDiffPart[]): void {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start += 1;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }

  push(out, a.slice(0, start));
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  if (midA.length === 0 || midB.length === 0) {
    push(out, midA, 'removed');
    push(out, midB, 'added');
  } else {
    const exact = diffArrays(midA, midB, { maxEditLength: MAX_EXACT_EDITS }) as
      | Array<{ value: string[]; added?: boolean; removed?: boolean }>
      | undefined;
    if (exact) {
      for (const p of exact) {
        push(out, p.value, p.added ? 'added' : p.removed ? 'removed' : undefined);
      }
    } else {
      diffAroundAnchors(midA, midB, out);
    }
  }
  push(out, a.slice(endA));
}

/** Patience diff: lines that occur once on both sides are matched first, then the gaps between. */
function diffAroundAnchors(a: string[], b: string[], out: LineDiffPart[]): void {
  const anchors = longestIncreasing(uniqueCommonLines(a, b));
  if (anchors.length === 0) {
    push(out, a, 'removed');
    push(out, b, 'added');
    return;
  }
  let fromA = 0;
  let fromB = 0;
  for (const [ai, bi] of anchors) {
    // An anchor may already be covered by a run matched after the previous one
    if (ai < fromA || bi < fromB) {
      continue;
    }
    diffRange(a.slice(fromA, ai), b.slice(fromB, bi), out);
    push(out, [a[ai]]);
    fromA = ai + 1;
    fromB = bi + 1;
  }
  diffRange(a.slice(fromA), b.slice(fromB), out);
}

function uniqueCommonLines(a: string[], b: string[]): Array<[number, number]> {
  const uniqueIndex = (lines: string[]) => {
    const seen = new Map<string, number>();
    lines.forEach((line, i) => seen.set(line, seen.has(line) ? -1 : i));
    return seen;
  };
  const inB = uniqueIndex(b);
  const pairs: Array<[number, number]> = [];
  for (const [line, ai] of uniqueIndex(a)) {
    const bi = inB.get(line);
    if (ai >= 0 && bi !== undefined && bi >= 0) {
      pairs.push([ai, bi]);
    }
  }
  return pairs.sort((x, y) => x[0] - y[0]);
}

/** Largest subset of pairs whose second index keeps growing */
function longestIncreasing(pairs: Array<[number, number]>): Array<[number, number]> {
  const tails: number[] = [];
  const previous: number[] = [];
  pairs.forEach(([, bi], i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]][1] < bi) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    previous[i] = lo > 0 ? tails[lo - 1] : -1;
    tails[lo] = i;
  });
  const result: Array<[number, number]> = [];
  for (let i = tails[tails.length - 1] ?? -1; i >= 0; i = previous[i]) {
    result.push(pairs[i]);
  }
  return result.reverse();
}

function push(out: LineDiffPart[], value: string[], kind?: 'added' | 'removed'): void {
  if (value.length > 0) {
    out.push({ value, count: value.length, ...(kind ? { [kind]: true } : {}) });
  }
}

/** Joins neighbouring parts of the same kind, with removals before additions in each change. */
function mergeParts(parts: LineDiffPart[]): LineDiffPart[] {
  const merged: LineDiffPart[] = [];
  let i = 0;
  while (i < parts.length) {
    const isChange = Boolean(parts[i].added || parts[i].removed);
    const same: string[] = [];
    const removed: string[] = [];
    const added: string[] = [];
    while (i < parts.length && Boolean(parts[i].added || parts[i].removed) === isChange) {
      const target = parts[i].removed ? removed : parts[i].added ? added : same;
      for (const line of parts[i].value) {
        target.push(line);
      }
      i += 1;
    }
    push(merged, same);
    push(merged, removed, 'removed');
    push(merged, added, 'added');
  }
  return merged;
}
