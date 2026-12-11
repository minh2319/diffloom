import * as vscode from 'vscode';
import { isMutatingGitRequest, isRpcRequestEnvelope, type HostEventEnvelope } from '../../shared/protocol';
import type { RefreshScope } from './refresher';
import { dispatchRpcRequest } from './rpcDispatcher';
import { buildWebviewHtml, createHostAdapters } from './webviewHtml';

type WorkspaceTab = Extract<HostEventEnvelope, { event: 'openTab' }>['tab'];

export interface FocusTarget {
  repoRoot: string;
  path: string;
}

export interface DiffPanelCallbacks {
  onRepoDiscovered?: (repoRoot: string) => void;
  onGitMutated?: () => void;
  onRevealSidebar?: () => Promise<void>;
}

export class DiffLoomPanel {
  public static currentPanel: DiffLoomPanel | undefined;
  private static readonly viewType = 'diffloom.panel';

  private readonly panel: vscode.WebviewPanel;
  private readonly extensionUri: vscode.Uri;
  private readonly callbacks: DiffPanelCallbacks;
  private readonly disposables: vscode.Disposable[] = [];
  private pendingFocus: FocusTarget | undefined;
  private pendingTab:
    | { tab: WorkspaceTab; repoRoot?: string; pathFilter?: string }
    | undefined;
  private webviewReady = false;
  /** Something changed while the panel was behind another tab */
  private missedRefresh = false;

  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    focusTarget?: FocusTarget,
    callbacks: DiffPanelCallbacks = {},
  ) {
    this.panel = panel;
    this.extensionUri = extensionUri;
    this.pendingFocus = focusTarget;
    this.callbacks = callbacks;

    this.panel.webview.html = buildWebviewHtml(this.panel.webview, this.extensionUri, 'diff');

    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    this.panel.onDidChangeViewState(
      (e) => {
        if (e.webviewPanel.visible && (e.webviewPanel.active || this.missedRefresh)) {
          this.notifyRefresh();
        }
      },
      null,
      this.disposables,
    );

    this.panel.webview.onDidReceiveMessage(
      async (message: unknown) => {
        if (
          typeof message === 'object' &&
          message !== null &&
          (message as { type?: string }).type === 'webviewReady'
        ) {
          this.webviewReady = true;
          if (this.pendingFocus) {
            this.postEvent({
              event: 'focusFile',
              repoRoot: this.pendingFocus.repoRoot,
              path: this.pendingFocus.path,
            });
            this.pendingFocus = undefined;
          }
          if (this.pendingTab) {
            this.postEvent({
              event: 'openTab',
              tab: this.pendingTab.tab,
              repoRoot: this.pendingTab.repoRoot,
              pathFilter: this.pendingTab.pathFilter,
            });
            this.pendingTab = undefined;
          }
          return;
        }

        if (!isRpcRequestEnvelope(message)) {
          return;
        }

        const adapters = createHostAdapters({
          onRepoDiscovered: this.callbacks.onRepoDiscovered,
          onOpenFileDiff: async (repoRoot, relPath) => {
            this.focusFile({ repoRoot, path: relPath });
          },
          onOpenGitLogPanel: async (repoRoot, pathFilter) => {
            this.openTab('log', repoRoot, pathFilter);
          },
          onOpenStashPanel: async (repoRoot) => {
            this.openTab('stash', repoRoot);
          },
          onOpenRecoveryPanel: async (repoRoot) => {
            this.openTab('recovery', repoRoot);
          },
          onRevealSidebar:
            this.callbacks.onRevealSidebar ??
            (async () => {
              await vscode.commands.executeCommand('workbench.view.extension.diffloom');
            }),
        });

        const response = await dispatchRpcRequest(message, adapters);
        void this.panel.webview.postMessage(response);

        // Also after a failure: a pull can fail halfway, with files already changed
        if (isMutatingGitRequest(message.request.type)) {
          this.callbacks.onGitMutated?.();
        }
      },
      null,
      this.disposables,
    );
  }

  public static createOrShow(
    extensionUri: vscode.Uri,
    focusTarget?: FocusTarget,
    callbacks: DiffPanelCallbacks = {},
  ): void {
    const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One;

    if (DiffLoomPanel.currentPanel) {
      DiffLoomPanel.currentPanel.panel.reveal(column);
      if (focusTarget) {
        DiffLoomPanel.currentPanel.focusFile(focusTarget);
      }
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      DiffLoomPanel.viewType,
      'DiffLoom — Git Diff',
      column,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist', 'webview')],
      },
    );

    panel.iconPath = {
      light: vscode.Uri.joinPath(extensionUri, 'media', 'tab-light.svg'),
      dark: vscode.Uri.joinPath(extensionUri, 'media', 'tab-dark.svg'),
    };
    DiffLoomPanel.currentPanel = new DiffLoomPanel(panel, extensionUri, focusTarget, callbacks);
  }

  public focusFile(target: FocusTarget): void {
    if (!this.webviewReady) {
      this.pendingFocus = target;
      this.pendingTab = undefined;
      return;
    }
    this.postEvent({ event: 'focusFile', repoRoot: target.repoRoot, path: target.path });
  }

  public openTab(tab: WorkspaceTab, repoRoot?: string, pathFilter?: string): void {
    if (!this.webviewReady) {
      this.pendingTab = { tab, repoRoot, pathFilter };
      return;
    }
    this.postEvent({ event: 'openTab', tab, repoRoot, pathFilter });
  }

  public notifyRefresh(scope: RefreshScope = 'all'): void {
    if (!this.webviewReady) {
      return;
    }
    if (!this.panel.visible) {
      this.missedRefresh = true;
      return;
    }
    this.missedRefresh = false;
    this.postEvent({ event: 'refreshRequested', filesOnly: scope === 'files' });
  }

  private postEvent(event: HostEventEnvelope): void {
    void this.panel.webview.postMessage(event);
  }

  public dispose(): void {
    DiffLoomPanel.currentPanel = undefined;
    this.panel.dispose();
    while (this.disposables.length > 0) {
      this.disposables.pop()?.dispose();
    }
  }
}
