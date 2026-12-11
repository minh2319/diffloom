import type { Changelist, FileChange } from '../../shared/protocol';
import { changelistLookup, DEFAULT_CHANGELIST, namedChangelists } from './changelists';

export type CheckState = 'checked' | 'unchecked' | 'indeterminate';

export interface TreeNode {
  id: string;
  name: string;
  fullPath: string;
  kind: 'group' | 'dir' | 'file';
  checkState: CheckState;
  file?: FileChange;
  fileCount: number;
  children: TreeNode[];
  /** Name of the changelist this group shows */
  changelist?: string;
}

function fileCheckState(file: FileChange): CheckState {
  if (file.stageState === 'staged') {
    return 'checked';
  }
  if (file.stageState === 'partial') {
    return 'indeterminate';
  }
  return 'unchecked';
}

function aggregateCheckState(children: TreeNode[]): CheckState {
  if (children.length === 0) {
    return 'unchecked';
  }
  let hasChecked = false;
  let hasUnchecked = false;
  for (const child of children) {
    if (child.checkState === 'indeterminate') {
      return 'indeterminate';
    }
    if (child.checkState === 'checked') {
      hasChecked = true;
    } else {
      hasUnchecked = true;
    }
  }
  if (hasChecked && hasUnchecked) {
    return 'indeterminate';
  }
  return hasChecked ? 'checked' : 'unchecked';
}

function sortNodes(nodes: TreeNode[]): TreeNode[] {
  return nodes.sort((a, b) => {
    if (a.kind !== b.kind) {
      return a.kind === 'dir' ? -1 : 1;
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });
}

function compactDir(node: TreeNode): TreeNode {
  if (node.kind !== 'dir') {
    return node;
  }
  const compactedChildren = sortNodes(node.children.map(compactDir));
  if (compactedChildren.length === 1 && compactedChildren[0].kind === 'dir') {
    const onlyChild = compactedChildren[0];
    return {
      ...onlyChild,
      id: `${node.id}/${onlyChild.name}`,
      name: `${node.name}/${onlyChild.name}`,
    };
  }
  return {
    ...node,
    children: compactedChildren,
    checkState: aggregateCheckState(compactedChildren),
    fileCount: compactedChildren.reduce((sum, c) => sum + c.fileCount, 0),
  };
}

// Recursive directory trie for exact tree construction
interface TrieDir {
  name: string;
  fullPath: string;
  dirs: Map<string, TrieDir>;
  files: FileChange[];
}

function insertIntoTrie(root: TrieDir, file: FileChange): void {
  const parts = file.path.split('/');
  let node = root;
  let acc = '';
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i];
    acc = acc ? `${acc}/${seg}` : seg;
    let next = node.dirs.get(seg);
    if (!next) {
      next = { name: seg, fullPath: acc, dirs: new Map(), files: [] };
      node.dirs.set(seg, next);
    }
    node = next;
  }
  node.files.push(file);
}

function trieToNodes(dir: TrieDir, groupId: string): TreeNode[] {
  const nodes: TreeNode[] = [];

  for (const sub of dir.dirs.values()) {
    const children = trieToNodes(sub, groupId);
    const dirNode: TreeNode = {
      id: `${groupId}:dir:${sub.fullPath}`,
      name: sub.name,
      fullPath: sub.fullPath,
      kind: 'dir',
      checkState: aggregateCheckState(children),
      fileCount: children.reduce((sum, c) => sum + c.fileCount, 0),
      children,
    };
    nodes.push(compactDir(dirNode));
  }

  for (const file of dir.files) {
    const parts = file.path.split('/');
    nodes.push({
      id: `${groupId}:file:${file.path}`,
      name: parts[parts.length - 1],
      fullPath: file.path,
      kind: 'file',
      checkState: fileCheckState(file),
      file,
      fileCount: 1,
      children: [],
    });
  }

  return sortNodes(nodes);
}

export function buildChangesTree(
  files: FileChange[],
  filter: string,
  flatMode: boolean,
  changelists: Changelist[] = [],
): TreeNode[] {
  const query = filter.trim().toLowerCase();
  const filtered = query
    ? files.filter(
        (f) =>
          f.path.toLowerCase().includes(query) ||
          (f.origPath ? f.origPath.toLowerCase().includes(query) : false),
      )
    : files;

  const conflicted = filtered.filter((f) => f.stageState === 'conflicted');
  const named = namedChangelists(changelists);
  const listOf = changelistLookup(changelists);
  const inDefault = filtered.filter((f) => f.stageState !== 'conflicted' && listOf(f) === null);
  const tracked = inDefault.filter((f) => f.stageState !== 'untracked');
  const untracked = inDefault.filter((f) => f.stageState === 'untracked');

  const buildGroup = (
    id: string,
    name: string,
    items: FileChange[],
    showEmpty = false,
  ): TreeNode | null => {
    if (items.length === 0 && !showEmpty) {
      return null;
    }

    let children: TreeNode[];
    if (flatMode) {
      children = items
        .map((file): TreeNode => ({
          id: `${id}:file:${file.path}`,
          name: file.path,
          fullPath: file.path,
          kind: 'file',
          checkState: fileCheckState(file),
          file,
          fileCount: 1,
          children: [],
        }))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    } else {
      const root: TrieDir = { name: '', fullPath: '', dirs: new Map(), files: [] };
      for (const item of items) {
        insertIntoTrie(root, item);
      }
      children = trieToNodes(root, id);
    }

    return {
      id,
      name,
      fullPath: '',
      kind: 'group',
      checkState: aggregateCheckState(children),
      fileCount: items.length,
      children,
    };
  };

  const groups: TreeNode[] = [];
  const conflictsGroup = buildGroup('group:conflicts', 'Merge Conflicts', conflicted);
  if (conflictsGroup) {
    groups.push(conflictsGroup);
  }
  // Shown empty next to other lists, so files can always be dragged back to it
  const changesGroup = buildGroup(
    'group:changes',
    DEFAULT_CHANGELIST,
    tracked,
    named.length > 0 && !query,
  );
  if (changesGroup) {
    groups.push(changesGroup);
  }
  for (const { name } of named) {
    const items = filtered.filter((f) => f.stageState !== 'conflicted' && listOf(f) === name);
    const group = buildGroup(`group:list:${name}`, name, items, !query);
    if (group) {
      groups.push({ ...group, changelist: name });
    }
  }
  const untrackedGroup = buildGroup('group:unversioned', 'Unversioned Files', untracked);
  if (untrackedGroup) {
    groups.push(untrackedGroup);
  }
  return groups;
}

export interface TreeRow {
  node: TreeNode;
  depth: number;
}

/** The rows on screen from top to bottom, without what is inside closed folders */
export function flattenTree(nodes: TreeNode[], collapsed: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (level: TreeNode[], depth: number) => {
    for (const node of level) {
      rows.push({ node, depth });
      if (!collapsed.has(node.id)) {
        walk(node.children, depth + 1);
      }
    }
  };
  walk(nodes, 0);
  return rows;
}

export function collectNodeFilePaths(node: TreeNode, includeOrigPaths = false): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  const walk = (n: TreeNode) => {
    if (n.kind === 'file' && n.file) {
      if (!seen.has(n.file.path)) {
        seen.add(n.file.path);
        result.push(n.file.path);
      }
      if (includeOrigPaths && n.file.origPath && !seen.has(n.file.origPath)) {
        seen.add(n.file.origPath);
        result.push(n.file.origPath);
      }
      return;
    }
    for (const child of n.children) {
      walk(child);
    }
  };

  walk(node);
  return result;
}

export function collectNodeFiles(node: TreeNode): FileChange[] {
  const result: FileChange[] = [];
  const seen = new Set<string>();

  const walk = (n: TreeNode) => {
    if (n.kind === 'file' && n.file) {
      if (!seen.has(n.file.path)) {
        seen.add(n.file.path);
        result.push(n.file);
      }
      return;
    }
    for (const child of n.children) {
      walk(child);
    }
  };

  walk(node);
  return result;
}
