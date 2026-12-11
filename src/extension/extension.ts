import fs from 'node:fs/promises';
import path from 'node:path';
import * as vscode from 'vscode';
import { findRepoRoot, useGitPath } from './git/gitRunner';
import { getRepoStatus } from './git/gitStatus';
import { watchGitRepo, type RepoGitWatcher } from './git/repoWatcher';
import { DiffLoomPanel, type FocusTarget } from './panel/DiffLoomPanel';
import { DiffLoomSidebarView } from './panel/DiffLoomSidebarView';
import { createRefresher, type RefreshScope } from './panel/refresher';
import { setPreferenceStorage } from './panel/webviewHtml';

interface BuiltinGitRepository {
  rootUri?: vscode.Uri;
  state: { onDidChange: (listener: () => void) => vscode.Disposable };
}

interface BuiltinGitApi {
  git?: { path?: string };
  repositories: BuiltinGitRepository[];
  onDidOpenRepository: (listener: (repo: BuiltinGitRepository) => void) => vscode.Disposable;
}

export function activate(context: vscode.ExtensionContext): void {
  setPreferenceStorage(context.globalState);
  const repoWatchers = new Map<string, RepoGitWatcher>();
  let cachedPrimaryRepoRoot: string | null | undefined;
  let sidebarView: DiffLoomSidebarView;

  const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 95);
  statusBarItem.command = 'diffloom.open';
  statusBarItem.tooltip = 'Open DiffLoom Git Diff';
  statusBarItem.text = '$(git-compare) DiffLoom';
  statusBarItem.show();

  const ensureWatchingRepo = (repoRoot: string) => {
    if (repoWatchers.has(repoRoot)) {
      return;
    }
    const watcher = watchGitRepo(repoRoot, () => refresher.request('all', false), 100);
    repoWatchers.set(repoRoot, watcher);
  };

  const updateStatusBar = async () => {
    if (cachedPrimaryRepoRoot === undefined) {
      const firstFolder = vscode.workspace.workspaceFolders?.[0];
      // Without git the panel explains the problem; the status bar just stays plain
      cachedPrimaryRepoRoot = firstFolder
        ? await findRepoRoot(firstFolder.uri.fsPath).catch(() => null)
        : null;
      if (cachedPrimaryRepoRoot) {
        ensureWatchingRepo(cachedPrimaryRepoRoot);
      }
    }

    if (!cachedPrimaryRepoRoot) {
      statusBarItem.text = '$(git-compare) DiffLoom';
      return;
    }

    try {
      const status = await getRepoStatus(cachedPrimaryRepoRoot);
      const count = status.files.length;
      statusBarItem.text =
        count > 0 ? `$(git-compare) DiffLoom: ${count}` : '$(git-compare) DiffLoom';
    } catch {
      statusBarItem.text = '$(git-compare) DiffLoom';
    }
  };

  const refresher = createRefresher((scope: RefreshScope) => {
    void updateStatusBar();
    sidebarView.notifyRefresh(scope);
    DiffLoomPanel.currentPanel?.notifyRefresh(scope);
  });

  const revealSidebar = async () => {
    await vscode.commands.executeCommand('workbench.view.extension.diffloom');
  };

  const openDiffPanel = (focusTarget?: FocusTarget) => {
    DiffLoomPanel.createOrShow(context.extensionUri, focusTarget, {
      onRepoDiscovered: ensureWatchingRepo,
      onGitMutated: () => refresher.request('all', true),
      onRevealSidebar: revealSidebar,
    });
  };

  const openGitLogPanel = (repoRoot?: string, pathFilter?: string) => {
    openDiffPanel();
    DiffLoomPanel.currentPanel?.openTab('log', repoRoot, pathFilter);
  };

  const openStashPanel = (repoRoot?: string) => {
    openDiffPanel();
    DiffLoomPanel.currentPanel?.openTab('stash', repoRoot);
  };

  const openRecoveryPanel = (repoRoot?: string) => {
    openDiffPanel();
    DiffLoomPanel.currentPanel?.openTab('recovery', repoRoot);
  };

  sidebarView = new DiffLoomSidebarView(context.extensionUri, {
    onRepoDiscovered: ensureWatchingRepo,
    onGitMutated: () => refresher.request('all', true),
    onOpenFileDiff: async (repoRoot, relPath) => {
      openDiffPanel({ repoRoot, path: relPath });
    },
    onOpenGitLogPanel: async (repoRoot, pathFilter) => {
      openGitLogPanel(repoRoot, pathFilter);
    },
    onOpenStashPanel: async (repoRoot) => {
      openStashPanel(repoRoot);
    },
    onOpenRecoveryPanel: async (repoRoot) => {
      openRecoveryPanel(repoRoot);
    },
    onRevealSidebar: revealSidebar,
  });

  const openCmd = vscode.commands.registerCommand('diffloom.open', () => {
    void revealSidebar();
    openDiffPanel();
  });

  const openLogCmd = vscode.commands.registerCommand('diffloom.openGitLog', () => {
    openGitLogPanel(cachedPrimaryRepoRoot ?? undefined);
  });

  const openStashCmd = vscode.commands.registerCommand('diffloom.openStash', () => {
    openStashPanel(cachedPrimaryRepoRoot ?? undefined);
  });

  const openRecoveryCmd = vscode.commands.registerCommand('diffloom.openRecovery', () => {
    openRecoveryPanel(cachedPrimaryRepoRoot ?? undefined);
  });

  const openCurrentCmd = vscode.commands.registerCommand('diffloom.openCurrentFile', async () => {
    const activeUri = vscode.window.activeTextEditor?.document.uri;
    if (!activeUri || activeUri.scheme !== 'file') {
      openDiffPanel();
      return;
    }
    let resolvedFsPath = activeUri.fsPath;
    try {
      resolvedFsPath = await fs.realpath(activeUri.fsPath);
    } catch {
      // Fallback to lexical fsPath if realpath fails
    }
    const repoRoot = await findRepoRoot(path.dirname(resolvedFsPath)).catch(() => null);
    if (!repoRoot) {
      openDiffPanel();
      return;
    }
    ensureWatchingRepo(repoRoot);
    const relPath = path.relative(repoRoot, resolvedFsPath).split(path.sep).join('/');
    openDiffPanel({ repoRoot, path: relPath });
  });

  const viewReg = vscode.window.registerWebviewViewProvider(
    DiffLoomSidebarView.viewId,
    sidebarView,
    { webviewOptions: { retainContextWhenHidden: true } },
  );

  const shouldIgnoreUri = (uri: vscode.Uri): boolean => {
    const normalized = uri.fsPath.replace(/\\/g, '/');
    return (
      normalized.includes('/node_modules/') ||
      normalized.includes('/.git/objects/') ||
      normalized.includes('/.git/logs/') ||
      normalized.includes('/dist/') ||
      normalized.includes('/.superpowers/')
    );
  };

  const treeWatcher = vscode.workspace.createFileSystemWatcher('**/*');
  const onTreeEvent = (uri: vscode.Uri) => {
    if (!shouldIgnoreUri(uri)) {
      refresher.request(/[\\/]\.git[\\/]/.test(uri.fsPath) ? 'all' : 'files', false);
    }
  };
  treeWatcher.onDidChange(onTreeEvent);
  treeWatcher.onDidCreate(onTreeEvent);
  treeWatcher.onDidDelete(onTreeEvent);

  const saveSub = vscode.workspace.onDidSaveTextDocument(() => {
    refresher.request('files', true);
  });

  const focusSub = vscode.window.onDidChangeWindowState((e) => {
    if (e.focused) {
      refresher.request('all', true);
    }
  });

  const folderSub = vscode.workspace.onDidChangeWorkspaceFolders(() => {
    cachedPrimaryRepoRoot = undefined;
    refresher.request('all', true);
  });

  const gitDisposables: vscode.Disposable[] = [];
  const subscribeBuiltinGit = async (): Promise<string | undefined> => {
    try {
      const gitExt = vscode.extensions.getExtension('vscode.git');
      if (!gitExt) {
        return undefined;
      }
      const exported = (gitExt.isActive ? gitExt.exports : await gitExt.activate()) as
        | { getAPI?: (version: number) => BuiltinGitApi }
        | undefined;
      const api = exported?.getAPI?.(1);
      if (!api) {
        return undefined;
      }
      const watchRepo = (repo: BuiltinGitRepository) => {
        if (repo.rootUri?.fsPath) {
          ensureWatchingRepo(repo.rootUri.fsPath);
        }
        gitDisposables.push(repo.state.onDidChange(() => refresher.request('all', false)));
      };
      api.repositories.forEach(watchRepo);
      gitDisposables.push(api.onDidOpenRepository(watchRepo));
      return api.git?.path;
    } catch {
      // Optional vscode.git integration; native fs.watch still covers .git
      return undefined;
    }
  };
  useGitPath(
    Promise.race([
      subscribeBuiltinGit(),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 5000)),
    ]),
  );

  void updateStatusBar();

  const cleanupDisposable = new vscode.Disposable(() => {
    refresher.dispose();
    for (const w of repoWatchers.values()) {
      w.dispose();
    }
    repoWatchers.clear();
    while (gitDisposables.length > 0) {
      gitDisposables.pop()?.dispose();
    }
  });

  context.subscriptions.push(
    openCmd,
    openLogCmd,
    openStashCmd,
    openRecoveryCmd,
    openCurrentCmd,
    viewReg,
    statusBarItem,
    treeWatcher,
    saveSub,
    focusSub,
    folderSub,
    cleanupDisposable,
  );
}

export function deactivate(): void {
  DiffLoomPanel.currentPanel?.dispose();
}
