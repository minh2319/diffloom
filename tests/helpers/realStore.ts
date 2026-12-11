import { dispatchRpcRequest, type RpcHostAdapters } from '../../src/extension/panel/rpcDispatcher';
import type { Changelist, HostEventEnvelope, Preferences, RpcRequestEnvelope } from '../../src/shared/protocol';
import { createVsCodeBridge } from '../../src/webview/bridge/vscodeBridge';
import { resetRepoStoreForTest, setBridgeForTest, useRepoStore } from '../../src/webview/store/repoStore';

type MessageListener = (ev: { data: unknown }) => void;
let listeners: MessageListener[] = [];
let repoRoots: string[] = [];
let preferences: Preferences = {};
let changelists: Record<string, Changelist[]> = {};

/** Starts with no stored changelists and returns them by repository. */
export function useSavedChangelists(): Record<string, Changelist[]> {
  changelists = {};
  return changelists;
}

/** Starts with empty stored preferences and returns them, so tests can look at what is saved. */
export function usePreferences(): Preferences {
  preferences = {};
  return preferences;
}

const deliver = (data: unknown) => listeners.forEach((l) => l({ data }));

function installFakeWebviewHost(): void {
  (globalThis as { window?: unknown }).window = {
    addEventListener: (_type: string, listener: MessageListener) => listeners.push(listener),
    setTimeout: (fn: () => void, ms: number) => {
      const timer = setTimeout(fn, ms);
      timer.unref();
      return timer;
    },
    clearTimeout,
    acquireVsCodeApi: () => ({
      postMessage: (message: RpcRequestEnvelope | { type: string }) => {
        if ('request' in message) {
          const adapters = {
            listRepos: async () => repoRoots.map((r) => ({ repoRoot: r, repoName: r })),
            loadPreferences: () => ({ ...preferences }),
            loadChangelists: (root: string) => structuredClone(changelists[root] ?? []),
            saveChangelists: async (root: string, lists: Changelist[]) => {
              changelists[root] = structuredClone(lists);
            },
            savePreferences: async (changed: Preferences) => void Object.assign(preferences, changed),
          } as unknown as RpcHostAdapters;
          void dispatchRpcRequest(message, adapters).then(deliver);
        }
      },
    }),
  };
}

/** Runs the real store, bridge, RPC dispatcher and git. Only VS Code's postMessage pipe is faked. */
export async function openRealStore(...repos: string[]): Promise<void> {
  installFakeWebviewHost();
  listeners = [];
  repoRoots = repos;
  resetRepoStoreForTest();
  setBridgeForTest(createVsCodeBridge());
  await useRepoStore.getState().init();
}

export function emitHostEvent(event: HostEventEnvelope): void {
  deliver(event);
}

export async function waitFor(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for: ${what}`);
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}
