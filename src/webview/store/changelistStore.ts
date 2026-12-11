import { create } from 'zustand';
import type { Changelist } from '../../shared/protocol';
import {
  changelistLookup,
  changelistMessage,
  DEFAULT_CHANGELIST,
  isFreeName,
  moveToChangelist,
  readChangelists,
  removeChangelist,
  setActiveChangelist,
  withChangelistMessage,
} from '../lib/changelists';
import { formatError, getBridge, useRepoStore } from './repoStore';

export interface ChangelistOptions {
  message?: string;
  active?: boolean;
}

interface ChangelistState {
  lists: Changelist[];
  /** The list whose message is in the commit box, or null for the default one */
  messageOf: string | null;
  load: () => Promise<void>;
  /** With null the files go back to the default list */
  move: (paths: string[], target: string | null) => Promise<void>;
  /** False when the name is taken */
  create: (name: string, paths: string[], options?: ChangelistOptions) => Promise<boolean>;
  rename: (name: string, newName: string, message?: string) => Promise<boolean>;
  setMessage: (name: string | null, message: string) => Promise<void>;
  /** New changes go to this list from now on, with null to the default one */
  setActive: (name: string | null) => Promise<void>;
  remove: (name: string) => Promise<void>;
  /** Makes the next commit contain the files of this list and nothing else */
  includeOnly: (name: string | null) => Promise<void>;
}

const repo = () => useRepoStore.getState();
const changedFiles = () => repo().status?.files ?? [];

export const useChangelistStore = create<ChangelistState>((set, get) => {
  async function save(lists: Changelist[]): Promise<void> {
    const repoRoot = repo().activeRepoRoot;
    if (!repoRoot) {
      return;
    }
    set({ lists });
    try {
      await getBridge().request({ type: 'saveChangelists', repoRoot, changelists: lists });
    } catch (err) {
      repo().showToast('error', `Changelists were not saved: ${formatError(err).text}`);
    }
  }

  /** Puts the message of the list in the commit box, and keeps what was there with its own list */
  async function swapMessage(name: string | null): Promise<void> {
    const { lists, messageOf } = get();
    const { amend, commitMessage, setCommitMessage } = repo();
    const message = changelistMessage(lists, name);
    if (amend) {
      return;
    }
    if (name === messageOf) {
      if (message && !commitMessage.trim()) {
        setCommitMessage(message);
      }
      return;
    }
    set({ messageOf: name });
    if (message) {
      setCommitMessage(message);
    }
    // Without a message of its own, the list takes over the text that is there
    await save(withChangelistMessage(lists, messageOf, message ? commitMessage : ''));
  }

  return {
    lists: [],
    messageOf: null,

    load: async () => {
      const repoRoot = repo().activeRepoRoot;
      if (!repoRoot) {
        return;
      }
      const stored = await getBridge()
        .request({ type: 'loadChangelists', repoRoot })
        .catch(() => null);
      if (repo().activeRepoRoot === repoRoot) {
        set({ lists: readChangelists(stored) });
      }
    },

    move: (paths, target) => save(moveToChangelist(get().lists, paths, target)),

    create: async (name, paths, { message = '', active = false } = {}) => {
      if (!isFreeName(get().lists, name)) {
        return false;
      }
      const key = name.trim();
      const lists = withChangelistMessage(
        moveToChangelist(get().lists, paths, key),
        key,
        message,
      );
      await save(active ? setActiveChangelist(lists, key, changedFiles()) : lists);
      return true;
    },

    rename: async (name, newName, message) => {
      if (!isFreeName(get().lists, newName, name)) {
        return false;
      }
      const key = newName.trim();
      const lists = get().lists.map((l) => (l.name === name ? { ...l, name: key } : l));
      if (get().messageOf === name) {
        set({ messageOf: key });
        if (message !== undefined) {
          repo().setCommitMessage(message);
        }
      }
      await save(message === undefined ? lists : withChangelistMessage(lists, key, message));
      return true;
    },

    remove: (name) => {
      if (get().messageOf === name) {
        set({ messageOf: null });
      }
      return save(removeChangelist(get().lists, name));
    },

    setMessage: (name, message) => save(withChangelistMessage(get().lists, name, message)),

    setActive: (name) => save(setActiveChangelist(get().lists, name, changedFiles())),

    includeOnly: async (name) => {
      const { activeRepoRoot: repoRoot, status } = repo();
      if (!repoRoot || !status) {
        return;
      }
      const label = name ?? DEFAULT_CHANGELIST;
      const listOf = changelistLookup(get().lists);
      const files = status.files.filter((f) => f.stageState !== 'conflicted');
      const isMine = (f: (typeof files)[number]) =>
        listOf(f) === name && (name !== null || f.stageState !== 'untracked');
      const toStage = files.filter(
        (f) => isMine(f) && (f.stageState === 'unstaged' || f.stageState === 'untracked'),
      );
      const toUnstage = files.filter(
        (f) => !isMine(f) && (f.stageState === 'staged' || f.stageState === 'partial'),
      );
      try {
        // Partly included files cannot be put back by hand, so this can be undone as a whole
        await getBridge().request({
          type: 'createSnapshot',
          repoRoot,
          label: `Include only ${label}`,
        });
        if (toUnstage.length > 0) {
          await getBridge().unstageFiles(
            repoRoot,
            toUnstage.flatMap((f) => (f.origPath ? [f.path, f.origPath] : [f.path])),
          );
        }
        if (toStage.length > 0) {
          await getBridge().stageFiles(repoRoot, toStage.map((f) => f.path));
        }
        await swapMessage(name);
        repo().showToast('success', `The next commit contains only ${label}`);
      } catch (err) {
        repo().showToast('error', `Could not change the commit: ${formatError(err).text}`);
      }
      await repo().refreshStatus(true);
    },
  };
});

useRepoStore.subscribe((state, previous) => {
  if (state.activeRepoRoot !== previous.activeRepoRoot) {
    useChangelistStore.setState({ lists: [], messageOf: null });
    if (state.surface === 'sidebar') {
      void useChangelistStore.getState().load();
    }
  } else if (previous.committing && !state.committing && !state.commitMessage) {
    // Committed, so the list starts over with an empty message
    const { lists, messageOf, setMessage } = useChangelistStore.getState();
    if (changelistMessage(lists, messageOf)) {
      void setMessage(messageOf, '');
    }
  }
});
