import { describe, expect, it } from 'vitest';
import { computeCommitGraphLayout } from '../src/shared/gitGraph';
import type { GitLogCommit } from '../src/shared/protocol';

function mkCommit(hash: string, parents: string[]): GitLogCommit {
  return {
    hash,
    shortHash: hash.slice(0, 7),
    parents,
    authorName: 'Dev',
    authorEmail: 'dev@example.com',
    dateIso: '2026-12-11T00:00:00Z',
    relativeDate: '1 hour ago',
    subject: `commit ${hash}`,
    refs: [],
  };
}

describe('computeCommitGraphLayout', () => {
  it('keeps linear history on lane 0 with single vertical edges', () => {
    const commits = [mkCommit('c3', ['c2']), mkCommit('c2', ['c1']), mkCommit('c1', [])];
    const rows = computeCommitGraphLayout(commits);
    expect(rows.map((r) => r.lane)).toEqual([0, 0, 0]);
    expect(rows[0].topEdges).toEqual([]);
    expect(rows[0].bottomEdges).toHaveLength(1);
    expect(rows[2].bottomEdges).toEqual([]);
  });

  it('allocates a second swim-lane for a merge commit and rejoins cleanly at the base commit', () => {
    // M (parents: A, B) -> A (parent: Base) -> B (parent: Base) -> Base
    const commits = [
      mkCommit('M', ['A', 'B']),
      mkCommit('A', ['Base']),
      mkCommit('B', ['Base']),
      mkCommit('Base', []),
    ];
    const rows = computeCommitGraphLayout(commits);
    expect(rows[0].lane).toBe(0);
    expect(rows[0].bottomEdges.map((e) => [e.fromLane, e.toLane])).toEqual([
      [0, 0],
      [0, 1],
    ]);
    // A on lane 0, B passes through on lane 1
    expect(rows[1].lane).toBe(0);
    expect(rows[1].passThrough.map((e) => e.fromLane)).toEqual([1]);
    // B on lane 1 merges down to Base on lane 0
    expect(rows[2].lane).toBe(1);
    expect(rows[2].bottomEdges[0]).toMatchObject({ fromLane: 1, toLane: 0 });
    // Base sits back on lane 0 with no leftover pass-through lanes
    expect(rows[3].lane).toBe(0);
    expect(rows[3].passThrough).toEqual([]);
  });
});
