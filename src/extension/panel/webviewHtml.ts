import crypto from 'node:crypto';
import path from 'node:path';
import * as vscode from 'vscode';
import type { Changelist, Preferences, RepoInfo } from '../../shared/protocol';
import { findNestedRepos, findRepoRoot, resolveSafeRepoPath } from '../git/gitRunner';
import type { RpcHostAdapters } from './rpcDispatcher';

const PREFERENCES_KEY = 'preferences';
const changelistKey = (repoRoot: string) => `changelists:${repoRoot}`;
let preferenceStorage: vscode.Memento | undefined;

/** Called once on activation, before any webview exists */
export function setPreferenceStorage(storage: vscode.Memento): void {
  preferenceStorage = storage;
}

export type WebviewSurface = 'sidebar' | 'diff';

export function buildWebviewHtml(
  webview: vscode.Webview,
  extensionUri: vscode.Uri,
  surface: WebviewSurface,
): string {
  const nonce = crypto.randomBytes(16).toString('base64');
  const webviewDist = vscode.Uri.joinPath(extensionUri, 'dist', 'webview', 'assets');
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(webviewDist, 'index.js'));
  const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(webviewDist, 'index.css'));

  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data:`,
    `font-src ${webview.cspSource} data:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    // The nonce only covers the first script; the views it loads later come from our own folder
    `script-src 'nonce-${nonce}' ${webview.cspSource}`,
  ].join('; ');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>DiffLoom</title>
  <link rel="stylesheet" href="${styleUri}" />
</head>
<body>
  <div id="root" data-surface="${surface}"></div>
  <script type="module" nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

export function createHostAdapters(options: {
  onRepoDiscovered?: (repoRoot: string) => void;
  onOpenFileDiff: (repoRoot: string, relPath: string) => Promise<void>;
  onOpenGitLogPanel: (repoRoot: string, pathFilter?: string) => Promise<void>;
  onOpenStashPanel: (repoRoot: string) => Promise<void>;
  onOpenRecoveryPanel: (repoRoot: string) => Promise<void>;
  onRevealSidebar: () => Promise<void>;
}): RpcHostAdapters {
  return {
    listRepos: async (): Promise<RepoInfo[]> => {
      const folders = vscode.workspace.workspaceFolders ?? [];
      const seen = new Set<string>();
      const repos: RepoInfo[] = [];

      for (const folder of folders) {
        const root = await findRepoRoot(folder.uri.fsPath);
        for (const repo of [...(root ? [root] : []), ...(await findNestedRepos(folder.uri.fsPath))]) {
          if (!seen.has(repo)) {
            seen.add(repo);
            options.onRepoDiscovered?.(repo);
            repos.push({ repoRoot: repo, repoName: path.basename(repo) });
          }
        }
      }

      const activePath = vscode.window.activeTextEditor?.document.uri.fsPath;
      if (activePath) {
        const activeRoot = await findRepoRoot(path.dirname(activePath));
        if (activeRoot && !seen.has(activeRoot)) {
          seen.add(activeRoot);
          options.onRepoDiscovered?.(activeRoot);
          repos.push({ repoRoot: activeRoot, repoName: path.basename(activeRoot) });
        }
      }

      return repos;
    },

    openInEditor: async (repoRoot: string, relPath: string, line: number): Promise<void> => {
      const absPath = await resolveSafeRepoPath(repoRoot, relPath);
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(absPath));
      const editor = await vscode.window.showTextDocument(doc, {
        viewColumn: vscode.ViewColumn.Beside,
        preview: false,
      });
      const clampedLine = Math.max(0, Math.min(line, Math.max(0, doc.lineCount - 1)));
      const pos = new vscode.Position(clampedLine, 0);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    },

    openFileDiff: options.onOpenFileDiff,
    openGitLogPanel: options.onOpenGitLogPanel,
    openStashPanel: options.onOpenStashPanel,
    openRecoveryPanel: options.onOpenRecoveryPanel,
    loadPreferences: () => preferenceStorage?.get<Preferences>(PREFERENCES_KEY) ?? {},
    loadChangelists: (repoRoot) =>
      preferenceStorage?.get<Changelist[]>(changelistKey(repoRoot)) ?? [],
    saveChangelists: async (repoRoot, changelists) => {
      await preferenceStorage?.update(
        changelistKey(repoRoot),
        changelists.length > 0 ? changelists : undefined,
      );
    },
    savePreferences: async (changed) => {
      await preferenceStorage?.update(PREFERENCES_KEY, {
        ...preferenceStorage.get<Preferences>(PREFERENCES_KEY),
        ...changed,
      });
    },
    revealInOS: async (repoRoot: string, relPath: string): Promise<void> => {
      const absPath = await resolveSafeRepoPath(repoRoot, relPath);
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(absPath));
    },
    revealSidebar: options.onRevealSidebar,

    openFolder: async (): Promise<void> => {
      await vscode.commands.executeCommand('vscode.openFolder');
    },

    completeWithAi: async (prompt: string): Promise<string | null> => {
      if (!vscode.workspace.getConfiguration('diffloom').get('useAiForCommitMessages', true)) {
        return null;
      }
      const api = vscode as unknown as {
        lm?: {
          selectChatModels?: (selector?: Record<string, unknown>) => Promise<
            Array<{
              sendRequest: (
                messages: unknown[],
                options?: Record<string, unknown>,
                token?: vscode.CancellationToken,
              ) => Promise<{ text: AsyncIterable<string> }>;
            }>
          >;
        };
        LanguageModelChatMessage?: { User?: (text: string) => unknown };
      };

      const selectChatModels = api.lm?.selectChatModels;
      const createUserMsg = api.LanguageModelChatMessage?.User;
      if (typeof selectChatModels !== 'function' || typeof createUserMsg !== 'function') {
        return null;
      }

      const cts = new vscode.CancellationTokenSource();
      const timeout = setTimeout(() => cts.cancel(), 10_000);
      try {
        const models = await selectChatModels();
        if (!Array.isArray(models) || models.length === 0) {
          return null;
        }
        const model = models[0];
        const response = await model.sendRequest([createUserMsg(prompt)], {}, cts.token);
        let text = '';
        for await (const chunk of response.text) {
          text += chunk;
        }
        const trimmed = text.trim();
        return trimmed.length > 0 ? trimmed : null;
      } catch {
        return null;
      } finally {
        clearTimeout(timeout);
        cts.dispose();
      }
    },
  };
}
