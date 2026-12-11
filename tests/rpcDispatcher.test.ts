import { describe, expect, it, vi } from 'vitest';
import { dispatchRpcRequest } from '../src/extension/panel/rpcDispatcher';

describe('dispatchRpcRequest', () => {
  it('routes listRepos, openInEditor, openFileDiff, and revealSidebar to host adapters and wraps errors cleanly', async () => {
    const adapters = {
      listRepos: vi.fn().mockResolvedValue([{ repoRoot: '/tmp/r', repoName: 'r' }]),
      openInEditor: vi.fn().mockResolvedValue(undefined),
      openFileDiff: vi.fn().mockResolvedValue(undefined),
      openGitLogPanel: vi.fn().mockResolvedValue(undefined),
      openStashPanel: vi.fn().mockResolvedValue(undefined),
      openRecoveryPanel: vi.fn(),
      loadPreferences: vi.fn(() => ({})),
  loadChangelists: vi.fn(() => []),
  saveChangelists: vi.fn(),
      savePreferences: vi.fn(),
      revealInOS: vi.fn().mockResolvedValue(undefined),
      revealSidebar: vi.fn().mockResolvedValue(undefined),
      openFolder: vi.fn().mockRejectedValue(new Error('Dialog cancelled')),
    };

    const res1 = await dispatchRpcRequest({ id: '1', request: { type: 'listRepos' } }, adapters);
    expect(res1).toEqual({ id: '1', ok: true, data: [{ repoRoot: '/tmp/r', repoName: 'r' }] });

    const res2 = await dispatchRpcRequest(
      { id: '2', request: { type: 'openInEditor', repoRoot: '/tmp/r', path: 'a.ts', line: 12 } },
      adapters,
    );
    expect(res2).toEqual({ id: '2', ok: true, data: null });
    expect(adapters.openInEditor).toHaveBeenCalledWith('/tmp/r', 'a.ts', 12);

    const resOpenDiff = await dispatchRpcRequest(
      { id: '2b', request: { type: 'openFileDiff', repoRoot: '/tmp/r', path: 'b.ts' } },
      adapters,
    );
    expect(resOpenDiff).toEqual({ id: '2b', ok: true, data: null });
    expect(adapters.openFileDiff).toHaveBeenCalledWith('/tmp/r', 'b.ts');

    const resReveal = await dispatchRpcRequest(
      { id: '2c', request: { type: 'revealSidebar' } },
      adapters,
    );
    expect(resReveal).toEqual({ id: '2c', ok: true, data: null });
    expect(adapters.revealSidebar).toHaveBeenCalledTimes(1);

    const resRevealOS = await dispatchRpcRequest(
      { id: '2d', request: { type: 'revealInOS', repoRoot: '/tmp/r', path: 'b.ts' } },
      adapters,
    );
    expect(resRevealOS).toEqual({ id: '2d', ok: true, data: null });
    expect(adapters.revealInOS).toHaveBeenCalledWith('/tmp/r', 'b.ts');

    const res3 = await dispatchRpcRequest({ id: '3', request: { type: 'openFolder' } }, adapters);
    expect(res3).toEqual({
      id: '3',
      ok: false,
      error: { code: 'UNKNOWN_ERROR', message: 'Dialog cancelled' },
    });
  });
});
