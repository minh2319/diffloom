import { create } from 'zustand';
import type {
  CommitFileChange,
  CommitWarning,
  DiffDocument,
  FixupResult,
  FixupTarget,
  HunkBaseline,
  LineSelection,
  PullStrategy,
  PushPlan,
  PushTarget,
  RebaseRunResult,
  SnapshotEntry,
  WhitespaceMode,
} from '../../shared/protocol';
import { describeShortcut } from '../lib/platform';
import { formatError, getBridge, useRepoStore, type UndoOffer } from './repoStore';

/** Selected lines of the open diff, and the texts they were selected in */
export interface FixupChange {
  path: string;
  origPath?: string;
  selection: LineSelection;
  whitespaceMode: WhitespaceMode;
  expected?: HunkBaseline;
}

export type ActionDialog =
  | { kind: 'fixup'; change: FixupChange; targets: FixupTarget[] }
  | { kind: 'pull'; reason: 'diverged' | 'localChanges' }
  | { kind: 'push'; plan: PushPlan; notice?: string }
  | { kind: 'switchBlocked'; branch: string; isRemote: boolean }
  | { kind: 'renameBranch'; name: string }
  /** Renames the list, or with null makes a new one out of the paths */
  | { kind: 'changelist'; name: string | null; paths: string[] }
  | { kind: 'deleteUnmerged'; name: string }
  | { kind: 'commitWarnings'; warnings: CommitWarning[]; push: boolean };

const NO_SNAPSHOT = { snapshotFiles: [], snapshotFile: null, snapshotDiff: null };

/** Actions that may need an answer from the user halfway, and the recovery points behind Undo. */
interface ActionStoreState {
  dialog: ActionDialog | null;
  busy: boolean;
  snapshots: SnapshotEntry[];
  snapshotId: string | null;
  snapshotFiles: CommitFileChange[];
  snapshotFile: string | null;
  snapshotDiff: DiffDocument | null;

  openDialog: (dialog: ActionDialog) => void;
  closeDialog: () => void;
  commit: (push: boolean, skipChecks?: boolean) => Promise<void>;
  pull: (strategy?: PullStrategy) => Promise<void>;
  openPushDialog: (remote?: string, notice?: string) => Promise<void>;
  push: (target: PushTarget) => Promise<void>;
  switchBranch: (branch: string, isRemote: boolean, carryChanges?: boolean) => Promise<boolean>;
  mergeBranch: (branch: string) => Promise<void>;
  rebaseBranch: (onto: string) => Promise<void>;
  renameBranch: (name: string, newName: string) => Promise<void>;
  deleteBranch: (name: string, force: boolean) => Promise<void>;
  /** Looks up which commits the selected lines belong to and asks which one to change */
  openFixupDialog: (selection: LineSelection) => Promise<void>;
  fixup: (change: FixupChange, target: FixupTarget) => Promise<void>;
  undo: (offer: UndoOffer) => Promise<void>;
  restore: (id: string, paths?: string[]) => Promise<void>;
  createRecoveryPoint: (label: string) => Promise<void>;
  loadSnapshots: () => Promise<void>;
  selectSnapshot: (id: string) => Promise<void>;
  selectSnapshotFile: (path: string) => Promise<void>;
}

const repo = () => useRepoStore.getState();

export const useActionStore = create<ActionStoreState>((set, get) => {
  /** Shows everything an action may have changed */
  async function refreshAll(): Promise<void> {
    await repo().refreshStatus(true);
    if (repo().branches.length > 0) {
      void repo().loadBranches();
    }
    if (repo().activeTab === 'log') {
      await repo().loadGitLog(true, true);
    } else if (repo().activeTab === 'stash') {
      await repo().loadStashes();
    }
    void repo().loadRecentCommitMessages();
  }

  async function showResult(result: RebaseRunResult): Promise<void> {
    repo().showToast(result.status === 'completed' ? 'success' : 'info', result.message);
    await refreshAll();
    const conflict = repo().status?.files.find((f) => f.stageState === 'conflicted');
    if (result.status === 'conflict' && conflict && repo().surface === 'diff') {
      repo().setActiveTab('diff');
      await repo().requestSelectFile(conflict.path);
    }
  }

  /**
   * Runs one action at a time and reports its outcome. Error codes listed in `questions` open a
   * dialog instead of failing.
   */
  async function run(
    what: string,
    action: (repoRoot: string) => Promise<void>,
    questions: Record<string, () => ActionDialog | Promise<void>> = {},
  ): Promise<boolean> {
    const repoRoot = repo().activeRepoRoot;
    if (!repoRoot || get().busy) {
      return false;
    }
    set({ busy: true });
    try {
      await action(repoRoot);
      return true;
    } catch (err) {
      const question = questions[(err as { code?: string }).code ?? ''];
      if (question) {
        const answer = await question();
        if (answer) {
          set({ dialog: answer });
        }
        return false;
      }
      const { text, detail } = formatError(err);
      await refreshAll();
      repo().showToast('error', `${what} failed: ${text}`, detail === text ? undefined : detail);
      return false;
    } finally {
      set({ busy: false });
      useRepoStore.setState({ remoteBusy: null });
    }
  }

  return {
    dialog: null,
    busy: false,
    snapshots: [],
    snapshotId: null,
    ...NO_SNAPSHOT,

    openDialog: (dialog) => set({ dialog }),
    closeDialog: () => set({ dialog: null }),

    commit: async (push, skipChecks = false) => {
      const repoRoot = repo().activeRepoRoot;
      if (!repoRoot || repo().committing) {
        return;
      }
      set({ dialog: null });
      if (!skipChecks) {
        // A check that cannot run must not stand in the way of committing
        const warnings = await getBridge()
          .request<CommitWarning[]>({ type: 'checkCommit', repoRoot })
          .catch(() => []);
        if (warnings.length > 0) {
          set({ dialog: { kind: 'commitWarnings', warnings, push } });
          return;
        }
      }
      await (push ? repo().submitCommitAndPush() : repo().submitCommit());
    },

    pull: async (strategy) => {
      set({ dialog: null });
      useRepoStore.setState({ remoteBusy: 'pull' });
      await run(
        'Pull',
        async (repoRoot) =>
          showResult(await getBridge().request<RebaseRunResult>({ type: 'pull', repoRoot, strategy })),
        {
          PULL_DIVERGED: () => ({ kind: 'pull', reason: 'diverged' }),
          PULL_LOCAL_CHANGES: () => ({ kind: 'pull', reason: 'localChanges' }),
        },
      );
    },

    openPushDialog: async (remote, notice) => {
      const repoRoot = repo().activeRepoRoot;
      if (!repoRoot) {
        return;
      }
      try {
        const plan = await getBridge().request<PushPlan>({ type: 'getPushPlan', repoRoot, remote });
        set({ dialog: { kind: 'push', plan, notice } });
      } catch (err) {
        repo().showToast('error', formatError(err).text);
      }
    },

    push: async (target) => {
      const replan = (notice: string) => async () => {
        await getBridge()
          .request({ type: 'fetch', repoRoot: repo().activeRepoRoot! })
          .catch(() => undefined);
        await get().openPushDialog(target.remote, notice);
      };
      useRepoStore.setState({ remoteBusy: 'push' });
      await run(
        'Push',
        async (repoRoot) => {
          await getBridge().request({ type: 'push', repoRoot, target });
          set({ dialog: null });
          repo().showToast('success', `Pushed to ${target.remote}/${target.remoteBranch}`);
          await refreshAll();
        },
        {
          PUSH_REJECTED: replan('Nothing was pushed: the remote has commits you do not have yet.'),
          PUSH_LEASE_STALE: replan(
            'Nothing was overwritten: someone pushed new commits since you opened this.',
          ),
        },
      );
    },

    switchBranch: (branch, isRemote, carryChanges = false) => {
      set({ dialog: null });
      return run(
        'Switch branch',
        async (repoRoot) =>
          showResult(
            await getBridge().request<RebaseRunResult>({
              type: 'switchBranch',
              repoRoot,
              branch,
              isRemote,
              carryChanges,
            }),
          ),
        { LOCAL_CHANGES: () => ({ kind: 'switchBlocked', branch, isRemote }) },
      );
    },

    mergeBranch: async (branch) => {
      await run('Merge', async (repoRoot) =>
        showResult(await getBridge().request<RebaseRunResult>({ type: 'mergeBranch', repoRoot, branch })),
      );
    },

    rebaseBranch: async (onto) => {
      await run('Rebase', async (repoRoot) =>
        showResult(await getBridge().request<RebaseRunResult>({ type: 'rebaseBranch', repoRoot, onto })),
      );
    },

    renameBranch: async (name, newName) => {
      await run('Rename', async (repoRoot) => {
        await getBridge().request({ type: 'renameBranch', repoRoot, name, newName });
        set({ dialog: null });
        repo().showToast('success', `Renamed ${name} to ${newName}`);
        await refreshAll();
      });
    },

    deleteBranch: async (name, force) => {
      set({ dialog: null });
      await run(
        'Delete branch',
        async (repoRoot) => {
          await getBridge().request({ type: 'deleteBranch', repoRoot, name, force });
          repo().showToast('success', `Deleted ${name}`);
          await refreshAll();
        },
        { BRANCH_NOT_MERGED: () => ({ kind: 'deleteUnmerged', name }) },
      );
    },

    openFixupDialog: async (selection) => {
      const { diffDoc, hasUnsavedChanges, whitespaceMode } = repo();
      if (!diffDoc) {
        return;
      }
      if (hasUnsavedChanges) {
        repo().showToast(
          'info',
          `Save the file (${describeShortcut('Mod+S')}) before adding parts of it to a commit.`,
        );
        return;
      }
      const change: FixupChange = {
        path: diffDoc.path,
        origPath: diffDoc.origPath,
        selection,
        whitespaceMode,
        expected:
          diffDoc.indexContent === undefined
            ? undefined
            : {
                head: diffDoc.leftContent,
                index: diffDoc.indexContent,
                working: diffDoc.rightContent,
              },
      };
      await run('Finding the commit', async (repoRoot) => {
        const targets = await getBridge().request<FixupTarget[]>({
          type: 'findFixupTargets',
          repoRoot,
          ...change,
        });
        if (targets.length === 0) {
          repo().showToast('info', 'No earlier commit wrote these lines.');
          return;
        }
        set({ dialog: { kind: 'fixup', change, targets } });
      });
    },

    fixup: async (change, target) => {
      set({ dialog: null });
      await run('Adding to the commit', async (repoRoot) => {
        await getBridge().request<FixupResult>({
          type: 'fixupCommit',
          repoRoot,
          ...change,
          hash: target.hash,
        });
        repo().showToast('success', `Added to ${target.shortHash} "${target.subject}"`);
        await refreshAll();
      });
    },

    undo: async (offer) => {
      if (offer.repoRoot !== repo().activeRepoRoot) {
        repo().showToast('info', 'Switch back to that repository to undo this.');
        return;
      }
      const done = await run('Undo', async (repoRoot) => {
        await getBridge().request({ type: 'restoreSnapshot', repoRoot, id: offer.id });
        repo().showToast('success', 'Undone');
        await refreshAll();
      });
      if (done && offer.commitMessage && !repo().commitMessage.trim()) {
        repo().setCommitMessage(offer.commitMessage);
      }
    },

    restore: async (id, paths) => {
      await run('Restore', async (repoRoot) => {
        await getBridge().request({ type: 'restoreSnapshot', repoRoot, id, paths });
        repo().showToast(
          'success',
          paths ? `Restored ${paths.length === 1 ? paths[0] : `${paths.length} files`}` : 'Restored',
        );
        await refreshAll();
      });
    },

    createRecoveryPoint: async (label) => {
      await run('Recovery point', async (repoRoot) => {
        await getBridge().request({
          type: 'createSnapshot',
          repoRoot,
          label: label.trim() || 'Manual recovery point',
        });
        await get().loadSnapshots();
      });
    },

    loadSnapshots: async () => {
      const repoRoot = repo().activeRepoRoot;
      if (!repoRoot) {
        return;
      }
      try {
        const snapshots = await getBridge().request<SnapshotEntry[]>({ type: 'listSnapshots', repoRoot });
        if (repo().activeRepoRoot !== repoRoot) {
          return;
        }
        set({ snapshots });
        const id = snapshots.find((s) => s.id === get().snapshotId)?.id ?? snapshots[0]?.id;
        if (id) {
          await get().selectSnapshot(id);
        } else {
          set({ snapshotId: null, ...NO_SNAPSHOT });
        }
      } catch (err) {
        repo().showToast('error', `Failed to list recovery points: ${formatError(err).text}`);
      }
    },

    selectSnapshot: async (id) => {
      const repoRoot = repo().activeRepoRoot;
      if (!repoRoot) {
        return;
      }
      const isSame = get().snapshotId === id;
      set({ snapshotId: id, ...(isSame ? {} : NO_SNAPSHOT) });
      try {
        const files = await getBridge().request<CommitFileChange[]>({
          type: 'getSnapshotFiles',
          repoRoot,
          id,
        });
        if (repo().activeRepoRoot !== repoRoot || get().snapshotId !== id) {
          return;
        }
        // Files the action was about come first: that is what people look for
        const own = new Set(get().snapshots.find((s) => s.id === id)?.paths);
        files.sort((a, b) => Number(own.has(b.path)) - Number(own.has(a.path)));
        set({ snapshotFiles: files });
        const file = files.find((f) => f.path === get().snapshotFile) ?? files[0];
        if (file) {
          await get().selectSnapshotFile(file.path);
        } else {
          set({ snapshotFile: null, snapshotDiff: null });
        }
      } catch (err) {
        repo().showToast('error', `Failed to read recovery point: ${formatError(err).text}`);
      }
    },

    selectSnapshotFile: async (path) => {
      const repoRoot = repo().activeRepoRoot;
      const id = get().snapshotId;
      if (!repoRoot || !id) {
        return;
      }
      set({ snapshotFile: path });
      try {
        const doc = await getBridge().request<DiffDocument>({
          type: 'loadSnapshotFileDiff',
          repoRoot,
          id,
          path,
          whitespaceMode: repo().whitespaceMode,
        });
        if (get().snapshotId === id && get().snapshotFile === path) {
          set({ snapshotDiff: doc });
        }
      } catch (err) {
        repo().showToast('error', `Failed to load file: ${formatError(err).text}`);
      }
    },
  };
});

// Every refresh replaces `status`, so the recovery list follows whatever happens to the repository
useRepoStore.subscribe((state, previous) => {
  if (state.activeRepoRoot !== previous.activeRepoRoot) {
    useActionStore.setState({ dialog: null, snapshots: [], snapshotId: null, ...NO_SNAPSHOT });
  }
  const isOpen = state.activeTab === 'recovery' && state.status !== null;
  if (isOpen && (previous.activeTab !== 'recovery' || state.status !== previous.status)) {
    void useActionStore.getState().loadSnapshots();
  }
});
