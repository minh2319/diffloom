import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  discardFile,
  stageHunk,
  unstageHunk,
  writeWorkingFile,
} from '../src/extension/git/gitOps';
import { loadCompareWithBranchDiff, loadCompareWithLocalDiff } from '../src/extension/git/gitLog';
import { loadFileDiff, loadMergeConflict } from '../src/extension/git/gitStatus';
import { useRepoStore } from '../src/webview/store/repoStore';
import { closeRealStore, openRealStore } from './helpers/realStore';
import { removeTempDir } from './helpers/testRepo';

// "日本" in Shift-JIS followed by ASCII lines: not valid UTF-8
const SJIS_HEAD = Buffer.from([0x93, 0xfa, 0x96, 0x7b, 0x0a]);

describe('data safety', () => {
  let dir: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir }).toString();
  const write = (rel: string, content: string | Buffer) => fs.writeFile(path.join(dir, rel), content);
  const read = (rel: string) => fs.readFile(path.join(dir, rel), 'utf8');
  const commitAll = (msg: string) => {
    git('add', '-A');
    git('commit', '-qm', msg);
  };

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-safety-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.name', 'Test User');
    git('config', 'user.email', 'test@example.com');
    git('config', 'core.autocrlf', 'false');
  });

  afterEach(async () => {
    await closeRealStore();
    await removeTempDir(dir);
  });

  describe('symlinks', () => {
    it('deletes an untracked symlink without touching its target', async () => {
      await write('real.txt', 'keep me\n');
      commitAll('base');
      await fs.symlink('real.txt', path.join(dir, 'link'));

      await discardFile(dir, 'link', true);

      expect(await read('real.txt')).toBe('keep me\n');
      await expect(fs.lstat(path.join(dir, 'link'))).rejects.toMatchObject({ code: 'ENOENT' });
    });

    it('rolls back a newly staged symlink without touching its target', async () => {
      await write('real.txt', 'keep me\n');
      commitAll('base');
      await fs.symlink('real.txt', path.join(dir, 'link'));
      git('add', 'link');

      await discardFile(dir, 'link', false);

      expect(await read('real.txt')).toBe('keep me\n');
      expect(git('status', '--short')).toBe('');
    });

    it('still refuses to delete through a symlinked directory that leaves the repo', async () => {
      const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-outside-'));
      try {
        await fs.writeFile(path.join(outside, 'secret.txt'), 'x');
        await fs.symlink(outside, path.join(dir, 'out'));
        await expect(discardFile(dir, 'out/secret.txt', true)).rejects.toMatchObject({
          code: 'PATH_TRAVERSAL',
        });
        await expect(discardFile(dir, '../x', true)).rejects.toMatchObject({ code: 'PATH_TRAVERSAL' });
        expect(await fs.readFile(path.join(outside, 'secret.txt'), 'utf8')).toBe('x');
      } finally {
        await fs.rm(outside, { recursive: true, force: true });
      }
    });
  });

  describe('files that are not UTF-8', () => {
    const before = Buffer.concat([SJIS_HEAD, Buffer.from('a\nb\nc\n')]);
    const after = Buffer.concat([SJIS_HEAD, Buffer.from('a\nb\nC\n')]);

    beforeEach(async () => {
      await write('sjis.txt', before);
      commitAll('base');
      await write('sjis.txt', after);
    });

    it('opens them read-only in every diff that can write to disk', async () => {
      for (const doc of [
        await loadFileDiff(dir, 'sjis.txt', { whitespaceMode: 'none' }),
        await loadCompareWithLocalDiff(dir, git('rev-parse', 'HEAD').trim(), 'sjis.txt', 'none'),
        await loadCompareWithBranchDiff(dir, 'main', 'sjis.txt', 'none'),
      ]) {
        expect(doc.editable).toBe(false);
        expect(doc.unsupportedEncoding).toBe(true);
      }
    });

    it('refuses to save over them', async () => {
      await expect(writeWorkingFile(dir, 'sjis.txt', 'x\n', '\n')).rejects.toMatchObject({
        code: 'UNSUPPORTED_ENCODING',
      });
      expect((await fs.readFile(path.join(dir, 'sjis.txt'))).equals(after)).toBe(true);
    });

    it('refuses to stage or unstage single hunks and leaves the index intact', async () => {
      await expect(stageHunk(dir, 'sjis.txt', 0, 'none')).rejects.toMatchObject({
        code: 'UNSUPPORTED_ENCODING',
      });
      git('add', 'sjis.txt');
      await expect(unstageHunk(dir, 'sjis.txt', 0, 'none')).rejects.toMatchObject({
        code: 'UNSUPPORTED_ENCODING',
      });
      expect(execFileSync('git', ['show', ':sjis.txt'], { cwd: dir }).equals(after)).toBe(true);
    });

    it('offers only whole-file resolution for merge conflicts', async () => {
      commitAll('main change');
      git('checkout', '-qb', 'other', 'HEAD~1');
      await write('sjis.txt', Buffer.concat([SJIS_HEAD, Buffer.from('a\nb\nZ\n')]));
      commitAll('other change');
      expect(spawnSync('git', ['merge', 'main'], { cwd: dir }).status).not.toBe(0);

      expect((await loadMergeConflict(dir, 'sjis.txt')).kind).toBe('binary');
    });
  });

  it('keeps UTF-8 files with Vietnamese, Japanese and a BOM editable', async () => {
    await write('utf8.txt', '﻿xin chào\n日本\n');
    commitAll('base');
    await write('utf8.txt', '﻿xin chào bạn\n日本\n');
    const doc = await loadFileDiff(dir, 'utf8.txt', { whitespaceMode: 'none' });
    expect(doc.editable).toBe(true);
    await writeWorkingFile(dir, 'utf8.txt', doc.rightContent, doc.lineEnding, doc.rightContent);
    expect(await read('utf8.txt')).toBe('﻿xin chào bạn\n日本\n');
  });

  it('does not overwrite a recreated original file when reverting a rename', async () => {
    await write('old.txt', '1\n2\n3\n');
    commitAll('base');
    git('mv', 'old.txt', 'new.txt');
    await write('old.txt', 'recreated\n');

    await discardFile(dir, 'new.txt', false, 'old.txt');

    expect(await read('old.txt')).toBe('recreated\n');
  });

  describe('editing in the diff panel', () => {
    const store = () => useRepoStore.getState();
    const openStore = () => openRealStore(dir);

    afterEach(() => closeRealStore());

    it('reverts a renamed file back to its original path', async () => {
      await write('old.txt', '1\n2\n3\n');
      commitAll('base');
      git('mv', 'old.txt', 'new.txt');
      await openStore();

      await store().discardActiveFile();

      expect(await read('old.txt')).toBe('1\n2\n3\n');
      expect(git('status', '--short')).toBe('');
    });

    describe('when the file changed on disk after it was opened', () => {
      beforeEach(async () => {
        await write('f.txt', '1\n');
        commitAll('base');
        await write('f.txt', '1\n2\n');
        await openStore();
        store().updateDraftContent('1\n2\nMINE\n');
        await write('f.txt', '1\n2\nAGENT\n');
      });

      it('does not overwrite it on save and asks instead', async () => {
        expect(await store().saveDraft()).toBe(false);
        expect(await read('f.txt')).toBe('1\n2\nAGENT\n');
        expect(store().saveConflictPath).toBe('f.txt');
        expect(store().draftRightContent).toBe('1\n2\nMINE\n');
        expect(store().hasUnsavedChanges).toBe(true);
      });

      it('overwrites only after explicit confirmation', async () => {
        await store().saveDraft();
        await store().resolveSaveConflict('overwrite');
        expect(await read('f.txt')).toBe('1\n2\nMINE\n');
        expect(store().saveConflictPath).toBeNull();
        expect(store().hasUnsavedChanges).toBe(false);
      });

      it('can reload the version from disk', async () => {
        await store().saveDraft();
        await store().resolveSaveConflict('reload');
        expect(await read('f.txt')).toBe('1\n2\nAGENT\n');
        expect(store().draftRightContent).toBe('1\n2\nAGENT\n');
        expect(store().hasUnsavedChanges).toBe(false);
      });

      it('keeps the draft when the prompt is cancelled', async () => {
        await store().saveDraft();
        await store().resolveSaveConflict('cancel');
        expect(store().saveConflictPath).toBeNull();
        expect(store().draftRightContent).toBe('1\n2\nMINE\n');
        expect(store().hasUnsavedChanges).toBe(true);
      });
    });

    it('saves twice in a row without a false conflict, including CRLF files', async () => {
      await write('f.txt', '1\r\n');
      commitAll('base');
      await write('f.txt', '1\r\n2\r\n');
      await openStore();
      store().updateDraftContent('1\n2\n3\n');
      expect(await store().saveDraft()).toBe(true);
      store().updateDraftContent('1\n2\n3\n4\n');
      expect(await store().saveDraft()).toBe(true);
      expect(await read('f.txt')).toBe('1\r\n2\r\n3\r\n4\r\n');
    });

    it('keeps the draft when the file drops out of git status', async () => {
      await write('a.txt', '1\n');
      await write('b.txt', '1\n');
      commitAll('base');
      await write('a.txt', '2\n');
      await write('b.txt', '2\n');
      await openStore();
      expect(store().selectedPath).toBe('a.txt');
      store().updateDraftContent('DRAFT\n');
      git('checkout', '--', 'a.txt');

      await store().refreshStatus(true, true);

      expect(store().status?.files.map((f) => f.path)).toEqual(['b.txt']);
      expect(store().selectedPath).toBe('a.txt');
      expect(store().draftRightContent).toBe('DRAFT\n');
      expect(store().hasUnsavedChanges).toBe(true);

      // Revert on such a file drops the draft and moves on
      await store().discardActiveFile();
      expect(store().hasUnsavedChanges).toBe(false);
      expect(store().selectedPath).toBe('b.txt');
    });

    it('keeps text typed while a background reload is in flight', async () => {
      await write('f.txt', '1\n');
      commitAll('base');
      await write('f.txt', '1\n2\n');
      await openStore();
      await write('f.txt', '1\n2\nAGENT\n');

      const refresh = store().refreshStatus(true, true);
      const unsubscribe = useRepoStore.subscribe((s, prev) => {
        // Status has arrived, the file diff is now loading: type at this moment
        if (s.status !== prev.status) {
          unsubscribe();
          store().updateDraftContent('1\n2\nTYPED\n');
        }
      });
      await refresh;

      expect(store().draftRightContent).toBe('1\n2\nTYPED\n');
      expect(store().hasUnsavedChanges).toBe(true);
      expect(await store().saveDraft()).toBe(false);
      expect(await read('f.txt')).toBe('1\n2\nAGENT\n');
    });

    it('protects an edit that the editor has reported but not delivered yet (debounce window)', async () => {
      await write('f.txt', '1\n');
      commitAll('base');
      await write('f.txt', '1\n2\n');
      await openStore();
      store().markDraftDirty();
      await write('f.txt', '1\n2\nAGENT\n');
      await store().refreshStatus(true, true);
      store().updateDraftContent('1\n2\nTYPED\n');

      expect(await store().saveDraft()).toBe(false);
      expect(await read('f.txt')).toBe('1\n2\nAGENT\n');
    });

    it('keeps merge progress when the conflicted file is selected again', async () => {
      await write('f.txt', '0\n');
      commitAll('base');
      git('checkout', '-qb', 'other');
      await write('f.txt', 'x\n');
      commitAll('x');
      git('checkout', '-q', 'main');
      await write('f.txt', 'm\n');
      commitAll('m');
      spawnSync('git', ['merge', 'other'], { cwd: dir });
      await openStore();
      const doc = store().mergeDoc;
      expect(doc?.path).toBe('f.txt');

      // ThreeWayMergeView resets its choices whenever the mergeDoc identity changes
      await store().refreshStatus(true);
      expect(store().mergeDoc).toBe(doc);
      expect(store().loadingDiff).toBe(false);
    });
  });
});
