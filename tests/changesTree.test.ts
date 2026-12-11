import { describe, expect, it } from 'vitest';
import type { FileChange } from '../src/shared/protocol';
import { buildChangesTree, collectNodeFilePaths, collectNodeFiles } from '../src/webview/lib/changesTree';

const sampleFiles: FileChange[] = [
  { path: 'src/components/diff/Bridge.tsx', indexStatus: 'M', worktreeStatus: '.', stageState: 'staged', displayStatus: 'modified' },
  { path: 'src/components/diff/Editor.tsx', indexStatus: '.', worktreeStatus: 'M', stageState: 'unstaged', displayStatus: 'modified' },
  { path: 'README.md', indexStatus: 'M', worktreeStatus: 'M', stageState: 'partial', displayStatus: 'modified' },
  { path: 'notes/todo.txt', indexStatus: '?', worktreeStatus: '?', stageState: 'untracked', displayStatus: 'untracked' },
];

describe('buildChangesTree', () => {
  it('separates Changes and Unversioned Files, compacts single-child directories, and computes tri-state', () => {
    const groups = buildChangesTree(sampleFiles, '', false);
    expect(groups.map((g) => g.name)).toEqual(['Changes', 'Unversioned Files']);
    expect(groups[0].checkState).toBe('indeterminate');
    expect(groups[0].children[0].kind).toBe('dir');
    expect(groups[0].children[0].name).toBe('src/components/diff');
    expect(groups[0].children[0].checkState).toBe('indeterminate');
    expect(groups[0].children[1].name).toBe('README.md');
    expect(groups[0].children[1].checkState).toBe('indeterminate');
    expect(collectNodeFilePaths(groups[0].children[0])).toEqual([
      'src/components/diff/Bridge.tsx',
      'src/components/diff/Editor.tsx',
    ]);
    expect(groups[1].checkState).toBe('unchecked');
  });

  it('supports flat mode and case-insensitive substring filtering', () => {
    const groups = buildChangesTree(sampleFiles, 'bridge', true);
    expect(groups).toHaveLength(1);
    expect(groups[0].children).toHaveLength(1);
    expect(groups[0].children[0].kind).toBe('file');
    expect(groups[0].children[0].checkState).toBe('checked');
  });

  it('includes origPath for renamed files when collecting paths to unstage', () => {
    const renamed: FileChange[] = [
      {
        path: 'src/new.ts',
        origPath: 'src/old.ts',
        indexStatus: 'R',
        worktreeStatus: '.',
        stageState: 'staged',
        displayStatus: 'renamed',
      },
    ];
    const groups = buildChangesTree(renamed, '', false);
    expect(collectNodeFilePaths(groups[0], true)).toEqual(['src/new.ts', 'src/old.ts']);
  });

  it('collectNodeFiles returns unique FileChange entries for a subtree', () => {
    const groups = buildChangesTree(sampleFiles, '', false);
    expect(collectNodeFiles(groups[0]).map((f) => f.path)).toEqual([
      'src/components/diff/Bridge.tsx',
      'src/components/diff/Editor.tsx',
      'README.md',
    ]);
    expect(collectNodeFiles(groups[0].children[0]).map((f) => f.path)).toEqual([
      'src/components/diff/Bridge.tsx',
      'src/components/diff/Editor.tsx',
    ]);
  });

  it('places Merge Conflicts in a dedicated top group ahead of Changes and Unversioned Files', () => {
    const withConflict: FileChange[] = [
      ...sampleFiles,
      {
        path: 'src/conflict.ts',
        indexStatus: 'U',
        worktreeStatus: 'U',
        stageState: 'conflicted',
        displayStatus: 'conflicted',
        conflictCode: 'UU',
      },
    ];
    const groups = buildChangesTree(withConflict, '', false);
    expect(groups.map((g) => g.name)).toEqual(['Merge Conflicts', 'Changes', 'Unversioned Files']);
    expect(groups[0].id).toBe('group:conflicts');
    expect(groups[0].fileCount).toBe(1);
  });
});
