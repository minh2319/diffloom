import { describe, expect, it } from 'vitest';
import type { FileChange } from '../src/shared/protocol';
import { buildChangesTree, flattenTree } from '../src/webview/lib/changesTree';
import { scrollTopFor, visibleRange } from '../src/webview/lib/virtualRows';

const file = (path: string): FileChange => ({
  path,
  indexStatus: '.',
  worktreeStatus: 'M',
  stageState: 'unstaged',
  displayStatus: 'modified',
});

describe('drawing only the rows in view', () => {
  it('covers the view plus a margin, inside the list', () => {
    expect(visibleRange({ count: 1000, rowHeight: 20, scrollTop: 2000, viewHeight: 200, margin: 5 })).toEqual([95, 116]);
    expect(visibleRange({ count: 1000, rowHeight: 20, scrollTop: 0, viewHeight: 200, margin: 5 })).toEqual([0, 16]);
    expect(visibleRange({ count: 3, rowHeight: 20, scrollTop: 0, viewHeight: 200, margin: 5 })).toEqual([0, 3]);
    expect(visibleRange({ count: 0, rowHeight: 20, scrollTop: 0, viewHeight: 200, margin: 5 })).toEqual([0, 0]);
  });

  it('still shows the end when the list got shorter than the scroll position', () => {
    const [first, last] = visibleRange({ count: 30, rowHeight: 20, scrollTop: 9000, viewHeight: 200, margin: 5 });
    expect(last).toBe(30);
    expect(first).toBeLessThanOrEqual(20);
  });

  it('scrolls only when a row is out of view', () => {
    const view = { rowHeight: 20, scrollTop: 100, viewHeight: 200 };
    expect(scrollTopFor({ ...view, index: 6 })).toBe(100);
    expect(scrollTopFor({ ...view, index: 2 })).toBe(40);
    expect(scrollTopFor({ ...view, index: 20 })).toBe(220);
  });
});

describe('rows of the changes tree', () => {
  it('lists open folders in order with their depth and skips closed ones', () => {
    const groups = buildChangesTree([file('src/a.ts'), file('src/lib/b.ts'), file('z')], '', false);
    const rows = (closed: string[]) =>
      flattenTree(groups, new Set(closed)).map((r) => `${r.depth}${r.node.name}`);
    expect(rows([])).toEqual(['0Changes', '1src', '2lib', '3b.ts', '2a.ts', '1z']);
    const src = groups[0].children[0].id;
    expect(rows([src])).toEqual(['0Changes', '1src', '1z']);
  });
});
