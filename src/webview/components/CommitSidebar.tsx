import {
  Archive,
  CheckSquare,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Copy,
  ExternalLink,
  EyeOff,
  FileCode2,
  FileDiff,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  GitMerge,
  History,
  Inbox,
  List,
  ListChecks,
  Loader2,
  Minus,
  MinusCircle,
  MoreHorizontal,
  Network,
  Pencil,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { describeShortcut, fileManagerLabel } from '../lib/platform';
import type { DiscardTarget, DisplayStatus, FileChange } from '../../shared/protocol';
import {
  buildChangesTree,
  collectNodeFilePaths,
  collectNodeFiles,
  flattenTree,
  type TreeNode,
  type TreeRow,
} from '../lib/changesTree';
import { useActionStore } from '../store/actionStore';
import { useChangelistStore } from '../store/changelistStore';
import { useRepoStore } from '../store/repoStore';
import {
  activeChangelist,
  changelistLookup,
  DEFAULT_CHANGELIST,
  namedChangelists,
} from '../lib/changelists';
import { useVisibleRange } from '../lib/virtualRows';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import { TriCheckbox } from './TriCheckbox';

/** Height of a row with the gap below it, as in .dl-tree-row */
const TREE_ROW_HEIGHT = 26;

const STATUS_LETTER: Record<DisplayStatus, string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  untracked: '?',
  conflicted: '!',
};

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const el = document.createElement('textarea');
    el.value = text;
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    document.body.removeChild(el);
  }
}

interface ConfirmDiscardState {
  title: string;
  description: string;
  confirmLabel: string;
  paths: string[];
  items: DiscardTarget[];
  successLabel: string;
}

export function CommitSidebar({
  width = 300,
  fullWidth = false,
}: {
  width?: number;
  fullWidth?: boolean;
}) {
  const status = useRepoStore((s) => s.status);
  const selectedPath = useRepoStore((s) => s.selectedPath);
  const filter = useRepoStore((s) => s.filter);
  const flatMode = useRepoStore((s) => s.flatMode);
  const commitMessage = useRepoStore((s) => s.commitMessage);
  const amend = useRepoStore((s) => s.amend);
  const commitError = useRepoStore((s) => s.commitError);
  const committing = useRepoStore((s) => s.committing);
  const suggestingCommit = useRepoStore((s) => s.suggestingCommit);
  const remoteBusy = useRepoStore((s) => s.remoteBusy);
  const recentCommitMessages = useRepoStore((s) => s.recentCommitMessages);

  const setFilter = useRepoStore((s) => s.setFilter);
  const setFlatMode = useRepoStore((s) => s.setFlatMode);
  const requestSelectFile = useRepoStore((s) => s.requestSelectFile);
  const toggleStagePaths = useRepoStore((s) => s.toggleStagePaths);
  const setCommitMessage = useRepoStore((s) => s.setCommitMessage);
  const toggleAmend = useRepoStore((s) => s.toggleAmend);
  const commit = useActionStore((s) => s.commit);
  const createStash = useRepoStore((s) => s.createStash);
  const loadRecentCommitMessages = useRepoStore((s) => s.loadRecentCommitMessages);
  const suggestCommitMessage = useRepoStore((s) => s.suggestCommitMessage);
  const discardFiles = useRepoStore((s) => s.discardFiles);
  const addToGitignore = useRepoStore((s) => s.addToGitignore);
  const resolveConflictUsingSide = useRepoStore((s) => s.resolveConflictUsingSide);
  const openFileInEditor = useRepoStore((s) => s.openFileInEditor);
  const openGitLogPanel = useRepoStore((s) => s.openGitLogPanel);
  const revealInOS = useRepoStore((s) => s.revealInOS);
  const showToast = useRepoStore((s) => s.showToast);

  const changelists = useChangelistStore((s) => s.lists);
  const listNames = useMemo(() => namedChangelists(changelists).map((l) => l.name), [changelists]);
  const activeList = activeChangelist(changelists);
  const { move: moveToList, remove: removeList, includeOnly, setActive } = useChangelistStore.getState();
  const openDialog = useActionStore((s) => s.openDialog);

  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const draggedPathsRef = useRef<string[]>([]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const autoCollapsedUntrackedRef = useRef(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const historyWrapRef = useRef<HTMLDivElement | null>(null);
  const [multiSelected, setMultiSelected] = useState<string[]>([]);
  const lastClickedPathRef = useRef<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    nodeId: string;
    items: ContextMenuItem[];
  } | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState<ConfirmDiscardState | null>(null);

  useEffect(() => {
    if (!historyOpen) {
      return;
    }
    const onDown = (e: MouseEvent) => {
      if (historyWrapRef.current && !historyWrapRef.current.contains(e.target as Node)) {
        setHistoryOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [historyOpen]);

  const files = status?.files ?? [];
  const groups = useMemo(
    () => buildChangesTree(files, filter, flatMode, changelists),
    [files, filter, flatMode, changelists],
  );

  useEffect(() => {
    if (autoCollapsedUntrackedRef.current) {
      return;
    }
    const untrackedCount = files.filter((f) => f.stageState === 'untracked').length;
    if (untrackedCount > 50) {
      autoCollapsedUntrackedRef.current = true;
      setCollapsed((prev) => {
        const next = new Set(prev);
        next.add('group:unversioned');
        return next;
      });
    }
  }, [files]);

  const stagedCount = useMemo(
    () => files.filter((f) => f.stageState === 'staged' || f.stageState === 'partial').length,
    [files],
  );
  const conflictCount = useMemo(
    () => files.filter((f) => f.stageState === 'conflicted').length,
    [files],
  );

  const allContainerIds = useMemo(() => {
    const ids: string[] = [];
    const walk = (nodes: TreeNode[]) => {
      for (const n of nodes) {
        if (n.kind !== 'file') {
          ids.push(n.id);
          walk(n.children);
        }
      }
    };
    walk(groups);
    return ids;
  }, [groups]);

  const rows = useMemo(() => flattenTree(groups, collapsed), [groups, collapsed]);
  const visibleFileOrder = useMemo(
    () => rows.flatMap(({ node }) => (node.file ? [node.file.path] : [])),
    [rows],
  );
  const selectedSet = useMemo(() => new Set(multiSelected), [multiSelected]);

  const treeRef = useRef<HTMLDivElement | null>(null);
  const { first: firstRow, last: lastRow, reveal } = useVisibleRange(
    treeRef,
    rows.length,
    TREE_ROW_HEIGHT,
  );
  const drawnRows = rows.slice(firstRow, lastRow);
  // The one row that Tab reaches: the open file, or the top row while that is out of view
  const tabStop =
    drawnRows.find(({ node }) => node.file && node.file.path === selectedPath)?.node.id ??
    drawnRows[0]?.node.id;

  const rowToFocusRef = useRef<string | null>(null);
  const focusDrawnRow = () => {
    const row = rowToFocusRef.current
      ? treeRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(rowToFocusRef.current)}"]`)
      : null;
    if (row) {
      rowToFocusRef.current = null;
      row.focus({ preventScroll: true });
    }
  };
  // A row that was out of view only exists after scrolling to it
  useLayoutEffect(focusDrawnRow);

  const focusRow = (index: number) => {
    const row = rows[index];
    if (!row) {
      return;
    }
    reveal(index);
    rowToFocusRef.current = row.node.id;
    focusDrawnRow();
  };

  // Prune stale multi-selection entries when files change
  useEffect(() => {
    if (multiSelected.length === 0) {
      return;
    }
    const valid = new Set(files.map((f) => f.path));
    setMultiSelected((prev) => {
      const next = prev.filter((p) => valid.has(p));
      return next.length === prev.length ? prev : next;
    });
  }, [files, multiSelected.length]);

  const toggleCollapse = (id: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleToggleCheck = (node: TreeNode) => {
    const shouldStage = node.checkState !== 'checked';
    const paths = collectNodeFilePaths(node, !shouldStage);
    void toggleStagePaths(paths, shouldStage);
  };

  const stashItem = (targets: FileChange[], label: string): ContextMenuItem => ({
    type: 'item',
    id: 'stash',
    label,
    icon: <Archive size={13} />,
    disabled: conflictCount > 0,
    onSelect: () =>
      void createStash(
        '',
        true,
        targets.flatMap((f) => (f.origPath ? [f.path, f.origPath] : [f.path])),
      ),
  });

  const moveItems = (targets: FileChange[]): ContextMenuItem[] => {
    const paths = targets.map((f) => f.path);
    const listOf = changelistLookup(changelists);
    const current = new Set(targets.map(listOf));
    const moveTo = (name: string | null): ContextMenuItem => ({
      type: 'item',
      id: `move-${name}`,
      label: `Move to ${name ?? DEFAULT_CHANGELIST}`,
      icon: <FolderInput size={13} />,
      onSelect: () => void moveToList(paths, name),
    });
    return [
      { type: 'separator', id: 'sep-move' },
      ...[null, ...listNames]
        .filter((name) => current.size > 1 || !current.has(name))
        .map(moveTo),
      {
        type: 'item',
        id: 'move-new',
        label: 'Move to New Changelist…',
        icon: <FolderPlus size={13} />,
        onSelect: () => openDialog({ kind: 'changelist', name: null, paths }),
      },
    ];
  };

  const listItems = (node: TreeNode): ContextMenuItem[] => {
    const name = node.changelist ?? null;
    const items: ContextMenuItem[] = [
      {
        type: 'item',
        id: 'include-only',
        label: 'Commit Only This Changelist',
        icon: <ListChecks size={13} />,
        disabled: conflictCount > 0 || node.fileCount === 0,
        onSelect: () => void includeOnly(name),
      },
      {
        type: 'item',
        id: 'set-active',
        label: 'Put New Changes Here',
        icon: <Inbox size={13} />,
        disabled: name === activeList,
        onSelect: () => void setActive(name),
      },
    ];
    if (name !== null) {
      items.push(
        {
          type: 'item',
          id: 'rename-list',
          label: 'Edit Changelist…',
          icon: <Pencil size={13} />,
          onSelect: () => openDialog({ kind: 'changelist', name, paths: [] }),
        },
        {
          type: 'item',
          id: 'delete-list',
          label: `Delete Changelist${node.fileCount > 0 ? ', Keep Files' : ''}`,
          icon: <Trash2 size={13} />,
          onSelect: () => void removeList(name),
        },
      );
    }
    return [...items, { type: 'separator', id: 'sep-list' }];
  };

  const canDropOn = (node: TreeNode) =>
    draggedPathsRef.current.length > 0 &&
    (node.changelist !== undefined || node.id === 'group:changes');

  /** Arrow keys move between rows, Space includes or excludes, Enter opens */
  const handleTreeKey = (e: KeyboardEvent<HTMLElement>, node: TreeNode, at: number) => {
    if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) {
      return;
    }
    const isOpen = node.kind !== 'file' && !collapsed.has(node.id);
    switch (e.key) {
      case 'ArrowDown':
        focusRow(at + 1);
        break;
      case 'ArrowUp':
        focusRow(at - 1);
        break;
      case 'Home':
        focusRow(0);
        break;
      case 'End':
        focusRow(rows.length - 1);
        break;
      case 'ArrowRight':
        if (node.kind !== 'file' && !isOpen) {
          toggleCollapse(node.id);
        } else {
          focusRow(at + 1);
        }
        break;
      case 'ArrowLeft':
        if (isOpen) {
          toggleCollapse(node.id);
        } else {
          let parent = at - 1;
          while (parent >= 0 && rows[parent].depth >= rows[at].depth) {
            parent -= 1;
          }
          focusRow(parent);
        }
        break;
      case ' ':
        if (node.file?.stageState !== 'conflicted' && node.id !== 'group:conflicts') {
          handleToggleCheck(node);
        }
        break;
      case 'Enter':
        if (node.file) {
          void requestSelectFile(node.file.path);
        } else {
          toggleCollapse(node.id);
        }
        break;
      default:
        return;
    }
    e.preventDefault();
  };

  const openContextMenuForNode = (node: TreeNode, x: number, y: number) => {
    const items: ContextMenuItem[] = [];

    if (node.kind === 'file' && node.file) {
      const file = node.file;

      // Batch context menu when right-clicking within a multi-selection
      if (multiSelected.length > 1 && multiSelected.includes(file.path)) {
        const batchFiles = files.filter((f) => selectedSet.has(f.path));
        const nonConflicted = batchFiles.filter((f) => f.stageState !== 'conflicted');
        const unstagedPaths = nonConflicted
          .filter((f) => f.stageState !== 'staged')
          .map((f) => f.path);
        const stagedFiles = nonConflicted.filter(
          (f) => f.stageState === 'staged' || f.stageState === 'partial',
        );
        const stagedPaths: string[] = [];
        for (const f of stagedFiles) {
          stagedPaths.push(f.path);
          if (f.origPath) {
            stagedPaths.push(f.origPath);
          }
        }
        const trackedFiles = nonConflicted.filter((f) => f.stageState !== 'untracked');
        const untrackedFiles = nonConflicted.filter((f) => f.stageState === 'untracked');

        if (unstagedPaths.length > 0) {
          items.push({
            type: 'item',
            id: 'batch-stage',
            label: `Add Selected to Commit (${unstagedPaths.length})`,
            icon: <CheckSquare size={13} style={{ color: 'var(--jb-status-added)' }} />,
            onSelect: () => void toggleStagePaths(unstagedPaths, true),
          });
        }
        if (stagedPaths.length > 0) {
          items.push({
            type: 'item',
            id: 'batch-unstage',
            label: `Remove Selected from Commit (${stagedFiles.length})`,
            icon: <MinusCircle size={13} />,
            onSelect: () => void toggleStagePaths(stagedPaths, false),
          });
        }
        items.push(stashItem(nonConflicted, `Stash Selected (${nonConflicted.length})`));
        items.push(...moveItems(nonConflicted), { type: 'separator', id: 'sep-batch-danger' });
        if (trackedFiles.length > 0) {
          items.push({
            type: 'item',
            id: 'batch-rollback',
            label: `Rollback Selected (${trackedFiles.length})…`,
            icon: <RotateCcw size={13} />,
            danger: true,
            onSelect: () =>
              setConfirmDiscard({
                title: `Rollback ${trackedFiles.length} selected files?`,
                description: 'Restores all selected tracked files back to HEAD. You can undo this.',
                confirmLabel: 'Rollback Selected',
                paths: trackedFiles.map((f) => f.path),
                items: trackedFiles.map((f) => ({
                  path: f.path,
                  isUntracked: false,
                  origPath: f.origPath,
                })),
                successLabel: `Reverted ${trackedFiles.length} files`,
              }),
          });
        }
        if (untrackedFiles.length > 0) {
          items.push({
            type: 'item',
            id: 'batch-delete',
            label: `Delete Selected Untracked (${untrackedFiles.length})…`,
            icon: <Trash2 size={13} />,
            danger: true,
            onSelect: () =>
              setConfirmDiscard({
                title: `Delete ${untrackedFiles.length} untracked files?`,
                description: 'Removes the selected untracked files from disk. You can undo this.',
                confirmLabel: 'Delete Selected',
                paths: untrackedFiles.map((f) => f.path),
                items: untrackedFiles.map((f) => ({ path: f.path, isUntracked: true })),
                successLabel: `Deleted ${untrackedFiles.length} untracked files`,
              }),
          });
        }
        items.push(
          { type: 'separator', id: 'sep-batch' },
          {
            type: 'item',
            id: 'batch-copy',
            label: `Copy Selected Paths (${batchFiles.length})`,
            icon: <Copy size={13} />,
            onSelect: () => {
              void copyText(batchFiles.map((f) => f.path).join('\n')).then(() =>
                showToast('info', `Copied ${batchFiles.length} file paths`),
              );
            },
          },
          {
            type: 'item',
            id: 'batch-clear',
            label: 'Clear Selection',
            icon: <Minus size={13} />,
            onSelect: () => setMultiSelected([]),
          },
        );
        setContextMenu({ x, y, nodeId: node.id, items });
        return;
      }

      const baseName = file.path.split('/').pop() ?? file.path;
      const isDeleted = file.displayStatus === 'deleted';
      const isUntracked = file.stageState === 'untracked';
      const isConflicted = file.stageState === 'conflicted';
      const isStaged = file.stageState === 'staged';
      const isPartial = file.stageState === 'partial';

      if (isConflicted) {
        items.push(
          {
            type: 'item',
            id: 'resolve-3way',
            label: 'Resolve Conflicts (3-Way Merge)',
            icon: <GitMerge size={13} style={{ color: 'var(--jb-danger)' }} />,
            onSelect: () => void requestSelectFile(file.path),
          },
          {
            type: 'item',
            id: 'accept-ours',
            label: 'Accept Yours (Current)',
            icon: <CheckSquare size={13} style={{ color: 'var(--jb-status-modified)' }} />,
            onSelect: () => void resolveConflictUsingSide(file.path, 'ours'),
          },
          {
            type: 'item',
            id: 'accept-theirs',
            label: 'Accept Theirs (Incoming)',
            icon: <CheckSquare size={13} style={{ color: 'var(--jb-status-added)' }} />,
            onSelect: () => void resolveConflictUsingSide(file.path, 'theirs'),
          },
          { type: 'separator', id: 'sep-conflict-utils' },
          {
            type: 'item',
            id: 'open-source',
            label: 'Jump to Source',
            icon: <ExternalLink size={13} />,
            onSelect: () => void openFileInEditor(file.path, 0),
          },
          {
            type: 'item',
            id: 'copy-rel-path',
            label: 'Copy Relative Path',
            icon: <Copy size={13} />,
            onSelect: () => {
              void copyText(file.path).then(() => showToast('info', 'Copied relative path'));
            },
          },
          {
            type: 'item',
            id: 'copy-file-name',
            label: 'Copy File Name',
            icon: <Copy size={13} />,
            onSelect: () => {
              void copyText(baseName).then(() => showToast('info', 'Copied file name'));
            },
          },
          {
            type: 'item',
            id: 'reveal-os',
            label: fileManagerLabel(),
            icon: <FolderOpen size={13} />,
            onSelect: () => void revealInOS(file.path),
          },
        );
        setContextMenu({ x, y, nodeId: node.id, items });
        return;
      }

      items.push(
        {
          type: 'item',
          id: 'show-diff',
          label: 'Show Diff',
          icon: <FileDiff size={13} />,
          onSelect: () => void requestSelectFile(file.path),
        },
        {
          type: 'item',
          id: 'open-source',
          label: 'Jump to Source',
          icon: <ExternalLink size={13} />,
          disabled: isDeleted,
          onSelect: () => void openFileInEditor(file.path, 0),
        },
        ...(!isUntracked
          ? [
              {
                type: 'item' as const,
                id: 'file-history',
                label: 'Show File History',
                icon: <History size={13} style={{ color: 'var(--jb-status-modified)' }} />,
                onSelect: () => void openGitLogPanel(file.path),
              },
            ]
          : []),
        { type: 'separator', id: 'sep-stage' },
      );

      if (!isStaged) {
        items.push({
          type: 'item',
          id: 'stage-file',
          label: 'Add to Commit (Stage)',
          icon: <CheckSquare size={13} style={{ color: 'var(--jb-status-added)' }} />,
          onSelect: () => void toggleStagePaths([file.path], true),
        });
      }

      if (isStaged || isPartial) {
        items.push({
          type: 'item',
          id: 'unstage-file',
          label: 'Remove from Commit (Unstage)',
          icon: <MinusCircle size={13} />,
          onSelect: () =>
            void toggleStagePaths(
              file.origPath ? [file.path, file.origPath] : [file.path],
              false,
            ),
        });
      }

      items.push(stashItem([file], 'Stash This File'), ...moveItems([file]), {
        type: 'separator',
        id: 'sep-danger',
      });

      if (isUntracked) {
        items.push({
          type: 'item',
          id: 'delete-untracked',
          label: 'Delete File…',
          icon: <Trash2 size={13} />,
          danger: true,
          onSelect: () =>
            setConfirmDiscard({
              title: 'Delete untracked file?',
              description: 'Removes the untracked file from disk. You can undo this.',
              confirmLabel: 'Delete File',
              paths: [file.path],
              items: [{ path: file.path, isUntracked: true }],
              successLabel: `Deleted ${file.path}`,
            }),
        });
      } else {
        items.push({
          type: 'item',
          id: 'rollback-file',
          label: isDeleted ? 'Restore File from HEAD…' : 'Rollback Changes…',
          icon: <RotateCcw size={13} />,
          danger: true,
          onSelect: () =>
            setConfirmDiscard({
              title: isDeleted ? 'Restore deleted file?' : 'Rollback changes?',
              description: isDeleted
                ? 'Restores the file back to HEAD (both index and working tree).'
                : 'Discards local and staged changes in this file, restoring HEAD. You can undo this.',
              confirmLabel: isDeleted ? 'Restore' : 'Rollback',
              paths: [file.path],
              items: [{ path: file.path, isUntracked: false, origPath: file.origPath }],
              successLabel: `${isDeleted ? 'Restored' : 'Reverted'} ${file.path}`,
            }),
        });
      }

      items.push({ type: 'separator', id: 'sep-utils' });

      if (baseName !== '.gitignore') {
        items.push({
          type: 'item',
          id: 'gitignore-file',
          label: 'Add to .gitignore',
          icon: <EyeOff size={13} />,
          onSelect: () => void addToGitignore(file.path),
        });
      }

      items.push(
        {
          type: 'item',
          id: 'copy-rel-path',
          label: 'Copy Relative Path',
          icon: <Copy size={13} />,
          onSelect: () => {
            void copyText(file.path).then(() => showToast('info', 'Copied relative path'));
          },
        },
        {
          type: 'item',
          id: 'copy-file-name',
          label: 'Copy File Name',
          icon: <Copy size={13} />,
          onSelect: () => {
            void copyText(baseName).then(() => showToast('info', 'Copied file name'));
          },
        },
        {
          type: 'item',
          id: 'reveal-os',
          label: fileManagerLabel(),
          icon: <FolderOpen size={13} />,
          disabled: isDeleted,
          onSelect: () => void revealInOS(file.path),
        },
      );
    } else {
      const nodeFiles = collectNodeFiles(node);
      const conflictedFiles = nodeFiles.filter((f) => f.stageState === 'conflicted');
      const nonConflictedFiles = nodeFiles.filter((f) => f.stageState !== 'conflicted');
      const unstagedPaths = nonConflictedFiles
        .filter((f) => f.stageState !== 'staged')
        .map((f) => f.path);
      const stagedFiles = nonConflictedFiles.filter(
        (f) => f.stageState === 'staged' || f.stageState === 'partial',
      );
      const stagedPaths: string[] = [];
      for (const f of stagedFiles) {
        stagedPaths.push(f.path);
        if (f.origPath) {
          stagedPaths.push(f.origPath);
        }
      }
      const trackedFiles = nonConflictedFiles.filter((f) => f.stageState !== 'untracked');
      const untrackedFiles = nonConflictedFiles.filter((f) => f.stageState === 'untracked');

      if (node.changelist !== undefined || (node.id === 'group:changes' && listNames.length > 0)) {
        items.push(...listItems(node));
      }

      if (conflictedFiles.length > 0 && nonConflictedFiles.length === 0) {
        items.push(
          {
            type: 'item',
            id: 'accept-all-ours',
            label: `Accept All Yours (${conflictedFiles.length})`,
            icon: <CheckSquare size={13} style={{ color: 'var(--jb-status-modified)' }} />,
            onSelect: () => {
              void (async () => {
                for (const f of conflictedFiles) {
                  await resolveConflictUsingSide(f.path, 'ours');
                }
              })();
            },
          },
          {
            type: 'item',
            id: 'accept-all-theirs',
            label: `Accept All Theirs (${conflictedFiles.length})`,
            icon: <CheckSquare size={13} style={{ color: 'var(--jb-status-added)' }} />,
            onSelect: () => {
              void (async () => {
                for (const f of conflictedFiles) {
                  await resolveConflictUsingSide(f.path, 'theirs');
                }
              })();
            },
          },
        );
      }

      if (unstagedPaths.length > 0) {
        items.push({
          type: 'item',
          id: 'stage-all',
          label: `Add All to Commit (${unstagedPaths.length})`,
          icon: <CheckSquare size={13} style={{ color: 'var(--jb-status-added)' }} />,
          onSelect: () => void toggleStagePaths(unstagedPaths, true),
        });
      }

      if (stagedPaths.length > 0) {
        items.push({
          type: 'item',
          id: 'unstage-all',
          label: `Remove All from Commit (${stagedFiles.length})`,
          icon: <MinusCircle size={13} />,
          onSelect: () => void toggleStagePaths(stagedPaths, false),
        });
      }

      if (nonConflictedFiles.length > 0) {
        items.push(stashItem(nonConflictedFiles, `Stash All (${nonConflictedFiles.length})`));
        items.push(...moveItems(nonConflictedFiles), { type: 'separator', id: 'sep-danger' });
      }

      if (trackedFiles.length > 0) {
        items.push({
          type: 'item',
          id: 'rollback-all',
          label: `Rollback All (${trackedFiles.length} ${trackedFiles.length === 1 ? 'file' : 'files'})…`,
          icon: <RotateCcw size={13} />,
          danger: true,
          onSelect: () =>
            setConfirmDiscard({
              title: `Rollback ${trackedFiles.length} ${trackedFiles.length === 1 ? 'file' : 'files'}?`,
              description: 'Restores the tracked files in this selection to HEAD. You can undo this.',
              confirmLabel: 'Rollback All',
              paths: trackedFiles.map((f) => f.path),
              items: trackedFiles.map((f) => ({
                path: f.path,
                isUntracked: false,
                origPath: f.origPath,
              })),
              successLabel: `Reverted ${trackedFiles.length} ${trackedFiles.length === 1 ? 'file' : 'files'}`,
            }),
        });
      }

      if (untrackedFiles.length > 0) {
        items.push({
          type: 'item',
          id: 'delete-all-untracked',
          label: `Delete All Untracked (${untrackedFiles.length} ${untrackedFiles.length === 1 ? 'file' : 'files'})…`,
          icon: <Trash2 size={13} />,
          danger: true,
          onSelect: () =>
            setConfirmDiscard({
              title: `Delete ${untrackedFiles.length} untracked ${untrackedFiles.length === 1 ? 'file' : 'files'}?`,
              description: 'Removes the unversioned files in this selection from disk. You can undo this.',
              confirmLabel: 'Delete All',
              paths: untrackedFiles.map((f) => f.path),
              items: untrackedFiles.map((f) => ({ path: f.path, isUntracked: true })),
              successLabel: `Deleted ${untrackedFiles.length} untracked ${untrackedFiles.length === 1 ? 'file' : 'files'}`,
            }),
        });
      }

      if (node.kind === 'dir' && node.fullPath) {
        items.push(
          { type: 'separator', id: 'sep-dir' },
          {
            type: 'item',
            id: 'gitignore-dir',
            label: 'Add Folder to .gitignore',
            icon: <EyeOff size={13} />,
            onSelect: () => void addToGitignore(`${node.fullPath}/`),
          },
          {
            type: 'item',
            id: 'copy-dir-path',
            label: 'Copy Folder Path',
            icon: <Copy size={13} />,
            onSelect: () => {
              void copyText(node.fullPath).then(() => showToast('info', 'Copied folder path'));
            },
          },
          {
            type: 'item',
            id: 'reveal-dir-os',
            label: fileManagerLabel(),
            icon: <FolderOpen size={13} />,
            onSelect: () => void revealInOS(node.fullPath),
          },
        );
      }

      const isCollapsed = collapsed.has(node.id);
      items.push(
        { type: 'separator', id: 'sep-collapse' },
        {
          type: 'item',
          id: 'toggle-expand',
          label: isCollapsed ? 'Expand' : 'Collapse',
          icon: isCollapsed ? <ChevronsUpDown size={13} /> : <ChevronsDownUp size={13} />,
          onSelect: () => toggleCollapse(node.id),
        },
      );
    }

    setContextMenu({ x, y, nodeId: node.id, items });
  };

  const renderRow = ({ node, depth }: TreeRow, index: number) => {
    const isCollapsed = collapsed.has(node.id);
    const isSelected =
      node.kind === 'file' &&
      Boolean(
        node.file &&
          (node.file.path === selectedPath || selectedSet.has(node.file.path)),
      );
    const isMenuOpen = contextMenu?.nodeId === node.id;
    const indentPx = 8 + depth * 14;

    return (
      <div
        key={node.id}
        data-id={node.id}
        className={`dl-tree-row ${isSelected ? 'selected' : ''} ${isMenuOpen ? 'menu-open' : ''} ${
          dropTarget === node.id ? 'drop-target' : ''
        }`}
        role="treeitem"
        aria-level={depth + 1}
        aria-selected={isSelected}
        aria-expanded={node.kind === 'file' ? undefined : !isCollapsed}
        tabIndex={node.id === tabStop ? 0 : -1}
        onKeyDown={(e) => handleTreeKey(e, node, index)}
        draggable={node.kind !== 'group' && node.file?.stageState !== 'conflicted'}
        onDragStart={(e) => {
          const path = node.file?.path;
          draggedPathsRef.current =
            path && multiSelected.includes(path) ? multiSelected : collectNodeFilePaths(node);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', draggedPathsRef.current.join('\n'));
        }}
        onDragEnd={() => {
          draggedPathsRef.current = [];
          setDropTarget(null);
        }}
        onDragOver={(e) => {
          if (canDropOn(node)) {
            e.preventDefault();
            setDropTarget(node.id);
          }
        }}
        onDragLeave={() => setDropTarget((id) => (id === node.id ? null : id))}
        onDrop={(e) => {
          if (canDropOn(node)) {
            e.preventDefault();
            void moveToList(draggedPathsRef.current, node.changelist ?? null);
          }
          setDropTarget(null);
        }}
        style={{ paddingLeft: indentPx }}
        title={
          node.file?.origPath
            ? `${node.file.origPath} → ${node.file.path}`
            : node.fullPath || node.name
        }
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          openContextMenuForNode(node, e.clientX, e.clientY);
        }}
        onClick={(e) => {
          if (node.kind === 'file' && node.file) {
            const clickedPath = node.file.path;
            if (e.shiftKey && lastClickedPathRef.current) {
              const startIdx = visibleFileOrder.indexOf(lastClickedPathRef.current);
              const endIdx = visibleFileOrder.indexOf(clickedPath);
              if (startIdx !== -1 && endIdx !== -1) {
                const [lo, hi] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
                setMultiSelected(visibleFileOrder.slice(lo, hi + 1));
                return;
              }
            }
            if (e.metaKey || e.ctrlKey) {
              setMultiSelected((prev) => {
                const base =
                  prev.length > 0 ? prev : selectedPath ? [selectedPath] : [];
                return base.includes(clickedPath)
                  ? base.filter((p) => p !== clickedPath)
                  : [...base, clickedPath];
              });
              lastClickedPathRef.current = clickedPath;
              return;
            }
            setMultiSelected([]);
            lastClickedPathRef.current = clickedPath;
            void requestSelectFile(clickedPath);
          } else {
            toggleCollapse(node.id);
          }
        }}
      >
        <span className={`dl-chevron ${isCollapsed ? '' : 'open'}`}>
          {node.kind !== 'file' && <ChevronRight size={13} />}
        </span>

        {node.id === 'group:conflicts' ||
        node.id.startsWith('group:conflicts:') ||
        node.file?.stageState === 'conflicted' ? (
          <GitMerge size={14} style={{ color: 'var(--jb-danger)', flexShrink: 0 }} />
        ) : (
          <TriCheckbox
            state={node.checkState}
            onClick={() => handleToggleCheck(node)}
            ariaLabel={`Stage ${node.name}`}
          />
        )}

        {node.kind === 'dir' && <Folder size={13} style={{ color: 'var(--jb-text-muted)', flexShrink: 0 }} />}
        {node.kind === 'file' && node.file?.stageState !== 'conflicted' && (
          <FileCode2 size={13} style={{ color: 'var(--jb-text-muted)', flexShrink: 0 }} />
        )}

        <span
          className={`dl-node-name ${node.kind} ${
            node.id === 'group:conflicts' ? 'status-conflicted' : ''
          } ${node.file ? `status-${node.file.displayStatus}` : ''}`}
        >
          {node.name}
          {node.kind !== 'file' && (
            <span className="dl-count-badge">
              {' '}
              ({node.fileCount} {node.fileCount === 1 ? 'file' : 'files'})
            </span>
          )}
        </span>
        {listNames.length > 0 &&
          node.kind === 'group' &&
          (node.changelist ?? (node.id === 'group:changes' ? null : undefined)) === activeList && (
            <span className="dl-active-list" title="New changes go to this list">
              Active
            </span>
          )}

        {node.file && (
          <span className={`dl-status-letter status-${node.file.displayStatus}`}>
            {STATUS_LETTER[node.file.displayStatus]}
          </span>
        )}

        <button
          type="button"
          className="dl-row-menu-btn"
          title="More actions (Right-click)"
          aria-label={`Actions for ${node.name}`}
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            openContextMenuForNode(node, rect.right, rect.bottom + 2);
          }}
        >
          <MoreHorizontal size={13} />
        </button>
      </div>
    );
  };

  const canCommit =
    !committing &&
    conflictCount === 0 &&
    commitMessage.trim().length > 0 &&
    (stagedCount > 0 || (amend && !status?.branch.unborn));

  return (
    <aside
      className={`dl-sidebar ${fullWidth ? 'full' : ''}`}
      style={fullWidth ? { width: '100%' } : { width }}
    >
      <div className="dl-sidebar-header">
        <div className="dl-filter-wrap">
          <Search size={12} style={{ color: 'var(--jb-text-dim)', flexShrink: 0 }} />
          <input
            className="dl-filter-input"
            placeholder="Filter changed files..."
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          {multiSelected.length > 1 && (
            <span
              className="dl-multi-badge"
              title="Right-click for batch actions · click to clear"
              onClick={() => setMultiSelected([])}
            >
              {multiSelected.length} selected
            </span>
          )}
        </div>

        <button
          type="button"
          className={`dl-icon-btn ${!flatMode ? 'active' : ''}`}
          style={{ padding: '0 5px' }}
          title={flatMode ? 'Switch to Directory Tree' : 'Switch to Flat List'}
          onClick={() => setFlatMode(!flatMode)}
        >
          {flatMode ? <List size={13} /> : <Network size={13} />}
        </button>
        <button
          type="button"
          className="dl-icon-btn"
          style={{ padding: '0 5px' }}
          title="New Changelist"
          onClick={() => openDialog({ kind: 'changelist', name: null, paths: multiSelected })}
        >
          <FolderPlus size={13} />
        </button>
        <button
          type="button"
          className="dl-icon-btn"
          style={{ padding: '0 5px' }}
          title="Expand All"
          onClick={() => setCollapsed(new Set())}
        >
          <ChevronsUpDown size={13} />
        </button>
        <button
          type="button"
          className="dl-icon-btn"
          style={{ padding: '0 5px' }}
          title="Collapse All"
          onClick={() => setCollapsed(new Set(allContainerIds))}
        >
          <ChevronsDownUp size={13} />
        </button>
      </div>

      <div className="dl-tree-scroll" ref={treeRef} role="tree" aria-label="Changed files">
        {groups.length === 0 ? (
          <div className="dl-center-state" style={{ padding: 18 }}>
            <p style={{ fontSize: 12 }}>
              {files.length === 0 ? 'Working tree clean — no changes.' : 'No matching files.'}
            </p>
          </div>
        ) : (
          <div
            className="dl-tree-rows"
            role="presentation"
            style={{ height: rows.length * TREE_ROW_HEIGHT, paddingTop: firstRow * TREE_ROW_HEIGHT }}
          >
            {drawnRows.map((row, i) => renderRow(row, firstRow + i))}
          </div>
        )}
      </div>

      <div className="dl-commit-box">
        <div className="dl-commit-header-row" ref={historyWrapRef}>
          <span style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--jb-text-muted)' }}>
            Commit Message
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
            <button
              type="button"
              className="dl-icon-btn"
              style={{ height: 22, padding: '0 6px', fontSize: 11.5 }}
              disabled={suggestingCommit || committing || files.length === 0}
              title={
                files.length === 0
                  ? 'No changed files to suggest a commit message from'
                  : stagedCount > 0
                    ? 'Suggest commit message from staged changes'
                    : 'Suggest commit message from working tree changes'
              }
              onClick={() => void suggestCommitMessage()}
            >
              {suggestingCommit ? (
                <Loader2 size={12} className="dl-spin" />
              ) : (
                <Sparkles size={12} style={{ color: 'var(--jb-amber)' }} />
              )}
              <span>{suggestingCommit ? 'Suggesting…' : 'Suggest'}</span>
            </button>
            <button
              type="button"
              className={`dl-icon-btn ${historyOpen ? 'active' : ''}`}
              style={{ height: 22, padding: '0 6px', fontSize: 11.5 }}
              title="Recent commit messages"
              onClick={() => {
                const next = !historyOpen;
                setHistoryOpen(next);
                if (next) {
                  void loadRecentCommitMessages();
                }
              }}
            >
              <History size={12} />
              <span>History</span>
            </button>
          </div>

          {historyOpen && (
            <div className="dl-history-popover" role="listbox" aria-label="Commit message history">
              <div className="dl-popover-heading">Recent Commit Messages</div>
              {recentCommitMessages.length === 0 ? (
                <div style={{ padding: '10px 12px', color: 'var(--jb-text-muted)', fontSize: 12 }}>
                  No recent commits yet.
                </div>
              ) : (
                <div className="dl-history-list">
                  {recentCommitMessages.map((msg, idx) => (
                    <button
                      key={`${idx}-${msg}`}
                      type="button"
                      className="dl-branch-row"
                      title={msg}
                      onClick={() => {
                        setCommitMessage(msg);
                        setHistoryOpen(false);
                      }}
                    >
                      <span
                        style={{
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          width: '100%',
                        }}
                      >
                        {msg}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <textarea
          className="dl-commit-textarea"
          placeholder={`Commit message (${describeShortcut('Mod+Enter')} to commit, ${describeShortcut('Mod+Shift+Enter')} to commit and push)`}
          value={commitMessage}
          onChange={(e) => setCommitMessage(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canCommit) {
              e.preventDefault();
              if (e.shiftKey && remoteBusy === null) {
                void commit(true);
              } else if (!e.shiftKey) {
                void commit(false);
              }
            }
          }}
        />

        {commitError && <div className="dl-commit-error">{commitError}</div>}

        <div className="dl-commit-actions">
          <label
            className={`dl-amend-label ${status?.branch.unborn ? 'disabled' : ''}`}
            title={
              status?.branch.unborn
                ? 'Cannot amend before the first commit'
                : 'Amend previous commit'
            }
          >
            <input
              type="checkbox"
              checked={amend}
              disabled={Boolean(status?.branch.unborn)}
              onChange={(e) => void toggleAmend(e.target.checked)}
            />
            <span>Amend</span>
          </label>

          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="dl-icon-btn secondary"
              disabled={!canCommit || remoteBusy !== null}
              title={`Commit staged changes and push to remote (${describeShortcut('Mod+Shift+Enter')})`}
              onClick={() => void commit(true)}
            >
              Commit &amp; Push
            </button>
            <button
              type="button"
              className="dl-icon-btn primary"
              disabled={!canCommit}
              title={
                conflictCount > 0
                  ? `Resolve ${conflictCount} merge conflict(s) before committing`
                  : stagedCount === 0 && !amend
                    ? 'Select at least one file checkbox to stage before committing'
                    : !commitMessage.trim()
                      ? 'Enter a commit message'
                      : `Commit staged changes (${describeShortcut('Mod+Enter')})`
              }
              onClick={() => void commit(false)}
            >
              {committing ? 'Committing…' : amend ? 'Amend Commit' : `Commit (${stagedCount})`}
            </button>
          </div>
        </div>
      </div>

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextMenu.items}
          onClose={() => setContextMenu(null)}
        />
      )}

      {confirmDiscard && (
        <div className="dl-modal-backdrop" onClick={() => setConfirmDiscard(null)}>
          <div
            className="dl-modal"
            role="dialog"
            aria-modal="true"
            aria-label={confirmDiscard.title}
            onClick={(e) => e.stopPropagation()}
          >
            <h4>{confirmDiscard.title}</h4>
            <p>{confirmDiscard.description}</p>
            <div className="dl-confirm-file-list">
              {confirmDiscard.paths.slice(0, 5).map((p) => (
                <div key={p} className="dl-confirm-file-item" title={p}>
                  {p}
                </div>
              ))}
              {confirmDiscard.paths.length > 5 && (
                <div className="dl-confirm-file-item" style={{ color: 'var(--jb-text-dim)' }}>
                  ...and {confirmDiscard.paths.length - 5} more files
                </div>
              )}
            </div>
            <div className="dl-modal-actions">
              <button
                type="button"
                className="dl-icon-btn secondary"
                onClick={() => setConfirmDiscard(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="dl-icon-btn danger active"
                onClick={() => {
                  const action = confirmDiscard;
                  setConfirmDiscard(null);
                  void discardFiles(action.items, action.successLabel);
                }}
              >
                {confirmDiscard.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
