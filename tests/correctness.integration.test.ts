import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getGitLog } from '../src/extension/git/gitLog';
import {
  continueGitOperation,
  discardFile,
  skipGitOperation,
  stageFiles,
  stageHunk,
  unstageFiles,
  unstageHunk,
  writeWorkingFile,
} from '../src/extension/git/gitOps';
import { getRebasePlan, runInteractiveRebase } from '../src/extension/git/gitRebase';
import { getRepoStatus, loadFileDiff } from '../src/extension/git/gitStatus';
import { requestTimeoutMs } from '../src/shared/protocol';
import { loadMergeProgress, saveMergeProgress } from '../src/webview/lib/mergeProgress';
import { useRepoStore } from '../src/webview/store/repoStore';
import { closeRealStore, emitHostEvent, openRealStore, waitFor } from './helpers/realStore';
import { removeTempDir } from './helpers/testRepo';

describe('correctness', () => {
  const dirs: string[] = [];
  let dir: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' }).toString();
  const tryGit = (...args: string[]) => spawnSync('git', args, { cwd: dir });
  const write = async (rel: string, content: string) => {
    await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await fs.writeFile(path.join(dir, rel), content);
  };
  const read = (rel: string) => fs.readFile(path.join(dir, rel), 'utf8');
  const commitAll = (msg: string) => {
    git('add', '-A');
    git('commit', '-qm', msg);
    return git('rev-parse', 'HEAD').trim();
  };
  const subjects = () => git('log', '--format=%s').trim().split('\n');
  const newRepo = async () => {
    const d = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-correct-')));
    dirs.push(d);
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: d });
    for (const [k, v] of [
      ['user.name', 'Test User'],
      ['user.email', 'test@example.com'],
      ['core.autocrlf', 'false'],
    ]) {
      execFileSync('git', ['config', k, v], { cwd: d });
    }
    return d;
  };

  beforeEach(async () => {
    dir = await newRepo();
  });
  afterEach(async () => {
    await closeRealStore();
    await Promise.all(dirs.splice(0).map(removeTempDir));
  });

  describe('staging', () => {
    it('treats [brackets] in paths literally', async () => {
      await write('app/[slug]/p.ts', '1\n');
      await write('app/s/p.ts', '1\n');
      commitAll('base');
      await write('app/[slug]/p.ts', '2\n');
      await write('app/s/p.ts', '2\n');

      await stageFiles(dir, ['app/[slug]/p.ts']);
      expect(git('diff', '--cached', '--name-only').trim()).toBe('app/[slug]/p.ts');

      git('add', '-A');
      await unstageFiles(dir, ['app/[slug]/p.ts']);
      expect(git('diff', '--cached', '--name-only').trim()).toBe('app/s/p.ts');

      git('add', '-A');
      await discardFile(dir, 'app/[slug]/p.ts', false);
      expect(await read('app/s/p.ts')).toBe('2\n');
      expect(await read('app/[slug]/p.ts')).toBe('1\n');
    });

    it('stages the rest of a folder when one file in it is already staged as deleted', async () => {
      await write('a', '1\n');
      await write('b', '1\n');
      commitAll('base');
      git('rm', '-q', 'a');
      await write('b', '2\n');
      await stageFiles(dir, ['a', 'b']);
      expect(git('status', '--short')).toBe('D  a\nM  b\n');
    });

    it('refuses to stage a hunk when the file changed after the diff was shown', async () => {
      const lines = Array.from({ length: 20 }, (_, i) => `${i}`);
      await write('f', `${lines.join('\n')}\n`);
      commitAll('base');
      lines[15] = 'X';
      await write('f', `${lines.join('\n')}\n`);
      await openRealStore(dir);
      expect(useRepoStore.getState().diffDoc?.hunks).toHaveLength(1);
      lines[2] = 'AGENT';
      await write('f', `${lines.join('\n')}\n`);

      await useRepoStore.getState().toggleHunkStage(0, true);

      expect(git('diff', '--cached')).toBe('');
      // The panel now shows the current file, so a second try hits the hunk the user sees
      expect(useRepoStore.getState().diffDoc?.hunks).toHaveLength(2);
      await useRepoStore.getState().toggleHunkStage(1, true);
      expect(git('diff', '--cached', '-U0')).toContain('+X');
      expect(git('diff', '--cached', '-U0')).not.toContain('AGENT');
    });

    it.each(['true', 'input'])('stages only the hunk in a CRLF file with autocrlf=%s', async (mode) => {
      git('config', 'core.autocrlf', mode);
      await write('f.txt', '1\r\n2\r\n3\r\n4\r\n5\r\n');
      commitAll('base');
      await write('f.txt', 'A\r\n2\r\n3\r\n4\r\nB\r\n');
      await stageHunk(dir, 'f.txt', 0, 'none');
      expect(git('diff', '--cached', '--numstat')).toBe('1\t1\tf.txt\n');
      await unstageHunk(dir, 'f.txt', 0, 'none');
      expect(git('diff', '--cached', '--numstat')).toBe('');
    });

    it('stages and unstages hunks in a file with mixed line endings without touching other lines', async () => {
      await write('m.txt', '1\r\n2\n3\n4\r\n');
      commitAll('base');
      await write('m.txt', '1\r\n2\nX\n4\r\n');
      await stageHunk(dir, 'm.txt', 0, 'none');
      expect(git('diff', '--cached', '--numstat')).toBe('1\t1\tm.txt\n');
      expect(git('show', ':m.txt')).toBe('1\r\n2\nX\n4\r\n');
      await unstageHunk(dir, 'm.txt', 0, 'none');
      expect(git('status', '--short')).toBe(' M m.txt\n');
    });

    // Windows has no executable bit
    it.skipIf(process.platform === 'win32')('keeps the executable bit when staging a hunk of an untracked script', async () => {
      await write('z', 'z');
      commitAll('base');
      await write('x.sh', 'echo\n');
      await fs.chmod(path.join(dir, 'x.sh'), 0o755);
      await stageHunk(dir, 'x.sh', 0, 'none');
      expect(git('ls-files', '-s', 'x.sh')).toMatch(/^100755 /);
    });
  });

  it('saves an edit in a mixed line ending file without rewriting the other lines', async () => {
    await write('m.txt', '1\r\n2\n3\n4\r\n');
    commitAll('base');
    const doc = await loadFileDiff(dir, 'm.txt', { whitespaceMode: 'none' });
    await writeWorkingFile(dir, 'm.txt', '1\n2\nnew\n3\n4\n', doc.lineEnding, doc.rightContent);
    expect(await read('m.txt')).toBe('1\r\n2\nnew\n3\n4\r\n');
    await writeWorkingFile(dir, 'm.txt', '1\n2\nnew\n3\n4\n', doc.lineEnding);
    expect(await read('m.txt')).toBe('1\r\n2\nnew\n3\n4\r\n');
  });

  it('shows and stages a change that only adds or removes the final newline', async () => {
    await write('f', '1\n2\n');
    commitAll('base');
    await write('f', '1\n2');
    const doc = await loadFileDiff(dir, 'f', { whitespaceMode: 'none' });
    expect(doc.hunks).toMatchObject([{ kind: 'modify', leftStart: 1, rightStart: 1 }]);
    await stageHunk(dir, 'f', 0, 'none');
    expect(git('show', ':f')).toBe('1\n2');
    expect(git('status', '--short')).toBe('M  f\n');
    expect((await loadFileDiff(dir, 'f', { whitespaceMode: 'all' })).hunks).toHaveLength(0);
  });

  it('shows a submodule as a read-only commit change', async () => {
    const main = dir;
    const sub = await newRepo();
    dir = sub;
    await write('a', '1');
    const first = commitAll('one');
    dir = main;
    git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'sub');
    commitAll('add sub');
    dir = path.join(main, 'sub');
    git('config', 'user.name', 't');
    git('config', 'user.email', 't@t');
    await write('a', '2');
    const second = commitAll('two');
    dir = main;

    const doc = await loadFileDiff(dir, 'sub', { whitespaceMode: 'none' });
    expect(doc.leftContent).toBe(`Subproject commit ${first}\n`);
    expect(doc.rightContent).toBe(`Subproject commit ${second}\n`);
    expect(doc).toMatchObject({ editable: false, isSubmodule: true });
  });

  describe('interactive rebase', () => {
    it('gives the new message to the reworded commit, not to the squashed one', async () => {
      await write('a', '1');
      const base = commitAll('base');
      for (const name of ['c1', 'c2', 'c3']) {
        await write(name, name);
        commitAll(name);
      }
      const plan = await getRebasePlan(dir, base);
      plan[1].action = 'squash';
      plan[2] = { ...plan[2], action: 'reword', newMessage: 'REWORDED' };
      await runInteractiveRebase(dir, base, plan);
      expect(subjects()).toEqual(['REWORDED', 'c1', 'base']);
      const squashed = git('log', '-1', '--format=%B', 'HEAD~1');
      expect(squashed).toContain('c1');
      expect(squashed).toContain('c2');
    });

    it('offers the full message for rewording and keeps it when left unchanged', async () => {
      await write('a', '1');
      const base = commitAll('base');
      await write('b', '1');
      git('add', '-A');
      git('commit', '-qm', 'subject', '-m', 'Body\n\nRefs #12');
      const plan = await getRebasePlan(dir, base);
      expect(plan[0].message).toBe('subject\n\nBody\n\nRefs #12');
      plan[0].action = 'reword';
      await runInteractiveRebase(dir, base, plan);
      expect(git('log', '-1', '--format=%B').trim()).toBe('subject\n\nBody\n\nRefs #12');
    });

    const conflictThenReword = async (conflictAction: 'pick' | 'reword') => {
      await write('f', '0\n');
      const base = commitAll('base');
      await write('f', '1\n');
      commitAll('c1');
      await write('f', '2\n');
      commitAll('c2');
      await write('g', 'g');
      commitAll('c3');
      const plan = await getRebasePlan(dir, base);
      plan[0].action = 'drop';
      plan[1] = { ...plan[1], action: conflictAction, newMessage: 'NEW c2' };
      plan[2] = { ...plan[2], action: 'reword', newMessage: 'NEW c3' };
      expect((await runInteractiveRebase(dir, base, plan)).status).toBe('conflict');
    };

    it('still applies new messages after stopping on a conflict', async () => {
      await conflictThenReword('reword');
      await write('f', '2\n');
      git('add', 'f');
      expect((await continueGitOperation(dir)).status).toBe('completed');
      expect(subjects()).toEqual(['NEW c3', 'NEW c2', 'base']);
    });

    it('still applies new messages after skipping the conflicting commit', async () => {
      await conflictThenReword('pick');
      expect((await skipGitOperation(dir)).status).toBe('completed');
      expect(subjects()).toEqual(['NEW c3', 'base']);
    });

    it('refuses up front when the range contains merge commits', async () => {
      await write('a', '1');
      const base = commitAll('base');
      git('checkout', '-qb', 'side');
      await write('s', 's');
      commitAll('side');
      git('checkout', '-q', 'main');
      git('merge', '-q', '--no-ff', '-m', 'merge side', 'side');
      const head = git('rev-parse', 'HEAD');
      await expect(getRebasePlan(dir, base)).rejects.toMatchObject({ code: 'REBASE_HAS_MERGES' });
      expect(git('rev-parse', 'HEAD')).toBe(head);
      expect((await getRepoStatus(dir)).operation).toBeNull();
    });
  });

  describe('git log', () => {
    it('hides stash internals from the log', async () => {
      await write('a', '1');
      commitAll('only commit');
      await write('a', '2');
      git('stash');
      expect((await getGitLog(dir)).commits.map((c) => c.subject)).toEqual(['only commit']);
    });

    it('follows a file through renames', async () => {
      await write('old[1].ts', '1\n2\n3\n');
      commitAll('create');
      git('mv', 'old[1].ts', 'new[1].ts');
      commitAll('rename');
      await write('other.ts', 'x');
      commitAll('unrelated');
      const log = await getGitLog(dir, { path: 'new[1].ts' });
      expect(log.commits.map((c) => c.subject)).toEqual(['rename', 'create']);
    });

    it('still filters by folder and by wildcard', async () => {
      await write('src/a.ts', '1');
      commitAll('ts');
      await write('docs/a.md', '1');
      commitAll('md');
      expect((await getGitLog(dir, { path: 'src' })).commits.map((c) => c.subject)).toEqual(['ts']);
      expect((await getGitLog(dir, { path: '*.md' })).commits.map((c) => c.subject)).toEqual(['md']);
    });

    const openLogDiff = async (mode: 'commit' | 'compareLocal') => {
      await write('f', '1\n');
      commitAll('one');
      await write('f', '2\n');
      commitAll('two');
      await openRealStore(dir);
      const s = useRepoStore.getState();
      s.setActiveTab('log');
      await waitFor(() => useRepoStore.getState().commitDetail !== null, 'commit detail');
      await s.selectCommitFile(useRepoStore.getState().commitDetail!.files[0], mode);
      expect(useRepoStore.getState().commitDiffDoc).not.toBeNull();
    };
    const refreshLog = async () => {
      const before = useRepoStore.getState().logCommits;
      emitHostEvent({ event: 'refreshRequested' });
      await waitFor(() => useRepoStore.getState().logCommits !== before, 'log reload');
      await new Promise((r) => setTimeout(r, 150));
    };

    it('keeps the open commit diff when the repo refreshes', async () => {
      await openLogDiff('commit');
      await write('elsewhere', 'x');
      await refreshLog();
      expect(useRepoStore.getState().commitDiffDoc?.path).toBe('f');
      expect(useRepoStore.getState().selectedCommitFile?.path).toBe('f');
    });

    it('updates a clean Compare with Local when the file changes', async () => {
      await openLogDiff('compareLocal');
      await write('f', 'AGENT\n');
      await refreshLog();
      expect(useRepoStore.getState().commitDiffDoc?.rightContent).toBe('AGENT\n');
    });

    it('keeps a Compare with Local draft and asks before overwriting newer content', async () => {
      await openLogDiff('compareLocal');
      const s = useRepoStore.getState();
      s.setCompareDraft('MINE\n');
      await write('f', 'AGENT\n');
      await refreshLog();
      expect(useRepoStore.getState().compareDraft).toBe('MINE\n');

      await s.saveCompareLocalContent();
      expect(await read('f')).toBe('AGENT\n');
      expect(useRepoStore.getState().saveConflictPath).toBe('f');
      await s.resolveSaveConflict('overwrite');
      expect(await read('f')).toBe('MINE\n');
      expect(useRepoStore.getState().compareDirty).toBe(false);

      // The saved text is the new baseline: no false conflict on the next save
      s.setCompareDraft('MINE 2\n');
      await s.saveCompareLocalContent();
      expect(await read('f')).toBe('MINE 2\n');
    });

    it('can reload Compare with Local from disk', async () => {
      await openLogDiff('compareLocal');
      const s = useRepoStore.getState();
      s.setCompareDraft('MINE\n');
      await write('f', 'AGENT\n');
      await s.saveCompareLocalContent();
      await s.resolveSaveConflict('reload');
      expect(useRepoStore.getState().commitDiffDoc?.rightContent).toBe('AGENT\n');
      expect(useRepoStore.getState().compareDirty).toBe(false);
    });
  });

  it('opens a file without changes and stays on it across refreshes', async () => {
    await write('changed', '1\n');
    await write('clean', 'same\n');
    commitAll('base');
    await write('changed', '2\n');
    await openRealStore(dir);
    const s = useRepoStore.getState();
    emitHostEvent({ event: 'focusFile', repoRoot: dir, path: 'clean' });
    await waitFor(() => useRepoStore.getState().diffDoc?.path === 'clean', 'clean file diff');
    expect(useRepoStore.getState().diffDoc).toMatchObject({ rightContent: 'same\n', hunks: [] });
    await s.refreshStatus(true, true);
    expect(useRepoStore.getState().diffDoc?.path).toBe('clean');
    await s.requestSelectFile('changed');
    expect(useRepoStore.getState().diffDoc?.path).toBe('changed');
  });

  it('gives git commands that change the repo far longer than 30 seconds', () => {
    for (const type of ['commit', 'commitAndPush', 'push', 'pull', 'fetch', 'runInteractiveRebase'] as const) {
      expect(requestTimeoutMs(type)).toBeGreaterThanOrEqual(600_000);
    }
    expect(requestTimeoutMs('getRepoStatus')).toBe(30_000);
  });

  describe('drafts', () => {
    const openDraft = async () => {
      await write('f', '1\n');
      commitAll('base');
      git('branch', 'other');
      await write('f', '1\n2\n');
    };
    const store = () => useRepoStore.getState();

    it('survive switching the comparison branch', async () => {
      await openDraft();
      await openRealStore(dir);
      store().updateDraftContent('DRAFT\n');
      await store().setCompareBranch('other');
      expect(store().compareBranch).toBe('other');
      expect(store().diffDoc?.rightContent).toBe('DRAFT\n');
      expect(store().hasUnsavedChanges).toBe(true);
      expect(await store().saveDraft()).toBe(true);
      expect(await read('f')).toBe('DRAFT\n');
    });

    it('are not dropped by switching repo without asking', async () => {
      await openDraft();
      const first = dir;
      dir = await newRepo();
      await write('second', '1\n');
      const second = dir;
      dir = first;
      await openRealStore(first, second);
      store().updateDraftContent('DRAFT\n');

      await store().selectRepo(second);
      expect(store().activeRepoRoot).toBe(first);
      expect(store().pendingSwitchRepo).toBe(second);
      expect(store().draftRightContent).toBe('DRAFT\n');

      await store().confirmSwitchFile('cancel');
      expect(store().pendingSwitchRepo).toBeNull();

      await store().selectRepo(second);
      await store().confirmSwitchFile('save');
      expect(await read('f')).toBe('DRAFT\n');
      expect(store().activeRepoRoot).toBe(second);
      expect(store().pendingSwitchRepo).toBeNull();
    });

    it('opens the requested file after confirming a repo switch', async () => {
      await openDraft();
      const first = dir;
      dir = await newRepo();
      await write('x1', '1\n');
      await write('x2', '1\n');
      const second = dir;
      await openRealStore(first, second);
      store().updateDraftContent('DRAFT\n');
      emitHostEvent({ event: 'focusFile', repoRoot: second, path: 'x2' });
      await waitFor(() => store().pendingSwitchRepo !== null && store().pendingSwitchPath !== null, 'prompt');
      await store().confirmSwitchFile('discard');
      expect(store().activeRepoRoot).toBe(second);
      expect(store().diffDoc?.path).toBe('x2');
    });

    it('keeps merge choices until the conflict is gone', async () => {
      await write('f', '0\n');
      commitAll('base');
      git('checkout', '-qb', 'other');
      await write('f', 'x\n');
      commitAll('x');
      git('checkout', '-q', 'main');
      await write('f', 'm\n');
      commitAll('m');
      tryGit('merge', 'other');
      await openRealStore(dir);
      const doc = store().mergeDoc!;
      const progress = { resolution: { resultContent: 'half done\n', hunks: doc.hunks }, undoStack: [] };
      saveMergeProgress(dir, doc, progress);

      expect(loadMergeProgress(dir, structuredClone(doc))).toEqual(progress);
      expect(loadMergeProgress(dir, { ...doc, rightContent: 'different merge\n' })).toBeNull();
      expect(loadMergeProgress('/other', doc)).toBeNull();

      await store().refreshStatus(true, true);
      expect(loadMergeProgress(dir, doc)).toEqual(progress);
      git('merge', '--abort');
      await store().refreshStatus(true, true);
      expect(loadMergeProgress(dir, doc)).toBeNull();
    });
  });
});
