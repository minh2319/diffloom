import * as vscode from 'vscode';
import { isMutatingGitRequest, isRpcRequestEnvelope, type HostEventEnvelope } from '../../shared/protocol';
import type { RefreshScope } from './refresher';
import { dispatchRpcRequest } from './rpcDispatcher';
import { buildWebviewHtml, createHostAdapters } from './webviewHtml';

export interface SidebarViewCallbacks {
  onRepoDiscovered: (repoRoot: string) => void;
  onGitMutated: () => void;
  onOpenFileDiff: (repoRoot: string, relPath: string) => Promise<void>;
  onOpenGitLogPanel: (repoRoot: string, pathFilter?: string) => Promise<void>;
  onOpenStashPanel: (repoRoot: string) => Promise<void>;
  onOpenRecoveryPanel: (repoRoot: string) => Promise<void>;
  onRevealSidebar: () => Promise<void>;
}

export class DiffLoomSidebarView implements vscode.WebviewViewProvider {
  public static readonly viewId = 'diffloom.launcher';
  private view: vscode.WebviewView | undefined;
  private webviewReady = false;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly callbacks: SidebarViewCallbacks,
  ) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    this.webviewReady = false;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'dist', 'webview')],
    };

    webviewView.webview.html = buildWebviewHtml(
      webviewView.webview,
      this.extensionUri,
      'sidebar',
    );

    webviewView.onDidDispose(() => {
      if (this.view === webviewView) {
        this.view = undefined;
        this.webviewReady = false;
      }
    });

    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) {
        this.notifyRefresh();
      }
    });

    webviewView.webview.onDidReceiveMessage(async (message: unknown) => {
      if (
        typeof message === 'object' &&
        message !== null &&
        (message as { type?: string }).type === 'webviewReady'
      ) {
        this.webviewReady = true;
        return;
      }

      if (!isRpcRequestEnvelope(message)) {
        return;
      }

      const adapters = createHostAdapters({
        onRepoDiscovered: this.callbacks.onRepoDiscovered,
        onOpenFileDiff: this.callbacks.onOpenFileDiff,
        onOpenGitLogPanel: this.callbacks.onOpenGitLogPanel,
        onOpenStashPanel: this.callbacks.onOpenStashPanel,
        onOpenRecoveryPanel: this.callbacks.onOpenRecoveryPanel,
        onRevealSidebar: this.callbacks.onRevealSidebar,
      });

      const response = await dispatchRpcRequest(message, adapters);
      void webviewView.webview.postMessage(response);

      // Also after a failure: a pull can fail halfway, with files already changed
      if (isMutatingGitRequest(message.request.type)) {
        this.callbacks.onGitMutated();
      }
    });
  }

  public notifyRefresh(scope: RefreshScope = 'all'): void {
    // A hidden view refreshes when it is shown again
    if (!this.view?.visible || !this.webviewReady) {
      return;
    }
    const event: HostEventEnvelope = {
      event: 'refreshRequested',
      filesOnly: scope === 'files',
    };
    void this.view.webview.postMessage(event);
  }
}
