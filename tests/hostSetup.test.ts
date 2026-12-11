import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findRepoRoot, runGit, useGitPath } from '../src/extension/git/gitRunner';
import { buildWebviewHtml, createHostAdapters } from '../src/extension/panel/webviewHtml';
import { describeShortcut, fileManagerLabel } from '../src/webview/lib/platform';
import { TestRepo } from './helpers/testRepo';
import * as vscodeStub from './helpers/vscodeStub';

describe('finding git', () => {
  afterEach(async () => {
    useGitPath(Promise.resolve(undefined));
    await TestRepo.cleanup();
  });

  it('says that git is missing instead of that there is no repository', async () => {
    useGitPath(Promise.resolve(path.join(os.tmpdir(), 'no-git-here')));
    await expect(runGit(os.tmpdir(), ['--version'])).rejects.toMatchObject({ code: 'GIT_NOT_FOUND' });
    await expect(findRepoRoot(os.tmpdir())).rejects.toThrow(/Git was not found/);
  });

  it('treats a missing folder as no repository', async () => {
    expect(await findRepoRoot(path.join(os.tmpdir(), 'no-folder-here'))).toBeNull();
  });

  it('waits for the editor to say which git to use, and falls back to the one on PATH', async () => {
    const repo = await TestRepo.create();
    useGitPath(new Promise((resolve) => setTimeout(() => resolve(undefined), 20)));
    expect(await findRepoRoot(repo.dir)).toBe(repo.dir);
    useGitPath(Promise.reject(new Error('no git extension')));
    expect(await findRepoRoot(repo.dir)).toBe(repo.dir);
  });
});

describe('the page of a view', () => {
  it('may load the parts of the interface that come later, and no other scripts', () => {
    const webview = { cspSource: 'https://own.files', asWebviewUri: (uri: unknown) => uri };
    const html = buildWebviewHtml(
      webview as unknown as Parameters<typeof buildWebviewHtml>[0],
      '/ext' as unknown as Parameters<typeof buildWebviewHtml>[1],
      'diff',
    );
    const scripts = html.match(/script-src ([^;"]*)/)![1].split(' ');
    expect(scripts).toContain('https://own.files');
    expect(scripts).toHaveLength(2);
    expect(html).toContain("default-src 'none'");
  });
});

describe('AI commit messages', () => {
  it('sends nothing to a model when switched off', async () => {
    const send = vi.fn(async () => ({ text: ['feat: x'] }));
    vscodeStub.lm.selectChatModels = async () => [{ sendRequest: send }];
    const { completeWithAi } = createHostAdapters({} as Parameters<typeof createHostAdapters>[0]);
    expect(await completeWithAi!('diff')).toBe('feat: x');
    vscodeStub.settings['diffloom.useAiForCommitMessages'] = false;
    expect(await completeWithAi!('diff')).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('names that depend on the system', () => {
  it('shows the keys and the file manager of each system', () => {
    expect(describeShortcut('Mod+Shift+Enter', 'MacIntel')).toBe('⇧⌘Enter');
    expect(describeShortcut('Mod+S', 'MacIntel')).toBe('⌘S');
    expect(describeShortcut('Mod+Shift+Enter', 'Win32')).toBe('Ctrl+Shift+Enter');
    expect(fileManagerLabel('MacIntel')).toBe('Reveal in Finder');
    expect(fileManagerLabel('Win32')).toBe('Reveal in File Explorer');
    expect(fileManagerLabel('Linux x86_64')).toBe('Open Containing Folder');
  });
});
