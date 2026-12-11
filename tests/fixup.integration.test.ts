import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computeDiff } from '../src/shared/diffEngine';
import { blamedLines } from '../src/shared/linePatch';
import type { FixupTarget, LineSelection } from '../src/shared/protocol';
import { useActionStore } from '../src/webview/store/actionStore';
import { useRepoStore } from '../src/webview/store/repoStore';
import { openRealStore, waitFor } from './helpers/realStore';
import { TestRepo } from './helpers/testRepo';

const right = (start: number, end: number): LineSelection => ({ side: 'right', start, end });
const body = (changes: Record<number, string> = {}) =>
  Array.from({ length: 30 }, (_, i) => changes[i] ?? `line ${i}`).join('\n') + '\n';

describe('lines whose author decides where a change belongs', () => {
  const lines = (l: string, r: string, sel: LineSelection) =>
    blamedLines(computeDiff(l, r, { path: 'f', whitespaceMode: 'none', editable: true }), sel);

  it('takes the replaced lines, or the neighbours of purely new ones', () => {
    expect(lines('a\nb\nc\n', 'a\nB\nc\n', right(1, 2))).toEqual([1]);
    expect(lines('a\nb\nc\n', 'a\nB\nc\n', right(0, 1))).toEqual([]);
    expect(lines('a\nb\n', 'a\nnew\nb\n', right(1, 2))).toEqual([0, 1]);
    expect(lines('a\nb\n', 'a\nb\nnew\n', right(2, 3))).toEqual([1]);
    expect(lines('a\nb\nc\n', 'a\nc\n', { side: 'left', start: 1, end: 2 })).toEqual([1]);
  });
});

describe('putting changes in the commit they belong to', () => {
  let repo: TestRepo;
  const head = () => repo.git('rev-parse', 'HEAD').trim();
  const show = (rev: string, path = 'f') => repo.git('show', `${rev}:${path}`);
  const subjects = () => repo.git('log', '--format=%s').trim().split('\n');
  const commit = async (content: string, message: string, path = 'f') => {
    await repo.write(path, content);
    repo.commitAll(message);
  };
  const targets = (selection: LineSelection, path = 'f') =>
    repo.call<FixupTarget[]>({ type: 'findFixupTargets', path, selection, whitespaceMode: 'none' });
  const fixup = (hash: string, selection: LineSelection, path = 'f') =>
    repo.send({ type: 'fixupCommit', path, selection, whitespaceMode: 'none', hash });

  beforeEach(async () => {
    repo = await TestRepo.create();
    await commit('r\n', 'root', 'readme');
    await commit(body(), 'feat: add f');
    await commit(body({ 10: 'TEN' }), 'feat: ten');
    await commit('other\n', 'feat: other', 'g');
  });
  afterEach(() => TestRepo.cleanup());

  it('finds the commit that wrote the lines and what moving the change there means', async () => {
    await repo.write('f', body({ 10: 'ten!', 2: 'two!' }));
    const [target, ...rest] = await targets(right(10, 11));
    expect(rest).toEqual([]);
    expect(target).toMatchObject({ subject: 'feat: ten', rewrites: 2, isPushed: false, signed: 0 });
    const both = await targets(right(0, 30));
    expect(both.map((t) => t.subject).sort()).toEqual(['feat: add f', 'feat: ten']);
  });

  it('changes that commit and leaves all other work as it was', async () => {
    await repo.write('f', body({ 10: 'ten!', 2: 'two!', 25: 'staged' }));
    await repo.write('g', 'other\nmore\n');
    repo.git('add', 'g');
    await repo.write('new', 'n\n');
    const working = await repo.read('f');
    const [target] = await targets(right(10, 11));
    const before = repo.git('log', '-3', '--format=%an %ae %ad %B');

    const res = await fixup(target.hash, right(10, 11));
    expect(res.ok).toBe(true);
    expect(show('HEAD~1')).toBe(body({ 10: 'ten!' }));
    expect(show('HEAD')).toBe(body({ 10: 'ten!' }));
    expect(show('HEAD~2')).toBe(body());
    expect(show('HEAD', 'g')).toBe('other\n');
    expect(subjects()).toEqual(['feat: other', 'feat: ten', 'feat: add f', 'root']);
    expect(repo.git('log', '-3', '--format=%an %ae %ad %B')).toBe(before);
    expect(await repo.read('f')).toBe(working);
    expect(repo.git('diff', '--cached', '--name-only').trim()).toBe('g');
    expect(repo.git('diff', 'f')).not.toContain('ten!\n-');
    expect(repo.status()).toContain('?? new');
    expect(repo.git('rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('main');
    expect(repo.git('fsck', '--no-dangling').trim()).toBe('');
  });

  it('can be undone exactly', async () => {
    await repo.write('f', body({ 10: 'ten!', 2: 'two!' }));
    const old = head();
    const status = repo.status();
    const [target] = await targets(right(10, 11));
    const res = await fixup(target.hash, right(10, 11));
    expect(head()).not.toBe(old);
    await repo.call({ type: 'restoreSnapshot', id: (res as { snapshotId: string }).snapshotId });
    expect(head()).toBe(old);
    expect(repo.status()).toBe(status);
    expect(await repo.read('f')).toBe(body({ 10: 'ten!', 2: 'two!' }));
  });

  it('changes nothing when a later commit changed the same lines', async () => {
    await commit(body({ 10: 'TEN AGAIN' }), 'feat: again');
    await repo.write('f', body({ 10: 'mine' }));
    const old = head();
    const status = repo.status();
    const first = repo.git('rev-parse', 'HEAD~2').trim();
    const res = await fixup(first, right(10, 11));
    expect(res).toMatchObject({ ok: false, error: { code: 'FIXUP_CONFLICT' } });
    expect(head()).toBe(old);
    expect(repo.status()).toBe(status);
    expect(repo.git('diff', '--cached')).toBe('');
  });

  it('keeps lines that were staged already out of the index afterwards', async () => {
    await repo.write('f', body({ 10: 'ten!', 25: 'other' }));
    repo.git('add', 'f');
    const [target] = await targets(right(10, 11));
    expect((await fixup(target.hash, right(10, 11))).ok).toBe(true);
    const staged = repo.git('diff', '--cached');
    expect(staged).toContain('+other');
    expect(staged).not.toContain('ten!');
    expect(repo.git('diff')).toBe('');
  });

  it('works for new lines, deleted lines and the very first commit', async () => {
    await repo.write('readme', 'r\nsecond\n');
    const [root] = await targets(right(1, 2), 'readme');
    expect(root).toMatchObject({ subject: 'root', rewrites: 4 });
    expect((await fixup(root.hash, right(1, 2), 'readme')).ok).toBe(true);
    expect(show('HEAD~3', 'readme')).toBe('r\nsecond\n');
    expect(repo.status().trim()).toBe('');

    await repo.write('f', body({ 10: 'TEN' }).replace('line 20\n', ''));
    const removed: LineSelection = { side: 'left', start: 20, end: 21 };
    const [target] = await targets(removed);
    expect(target.subject).toBe('feat: add f');
    expect((await fixup(target.hash, removed)).ok).toBe(true);
    expect(show('HEAD~2')).not.toContain('line 20\n');
    expect(repo.status().trim()).toBe('');
  });

  it('says why a commit cannot be changed', async () => {
    repo.git('checkout', '-qb', 'side', 'HEAD~1');
    await commit('s\n', 'side', 's');
    repo.git('checkout', '-q', 'main');
    repo.git('merge', '-q', '--no-edit', 'side');
    await repo.write('f', body({ 10: 'ten!' }));
    const [target] = await targets(right(10, 11));
    expect(target.blocked).toBe('merge');
    expect(await fixup(target.hash, right(10, 11))).toMatchObject({
      ok: false,
      error: { code: 'FIXUP_HAS_MERGES' },
    });
    await repo.write('brand-new', 'x\n');
    await expect(targets(right(0, 1), 'brand-new')).rejects.toMatchObject({ code: 'NOT_COMMITTED' });
  });

  it('refuses a commit from another branch, and a file that changed meanwhile', async () => {
    repo.git('checkout', '-qb', 'side', 'HEAD~1');
    await commit('s\n', 'side', 's');
    const foreign = head();
    repo.git('checkout', '-q', 'main');
    await repo.write('f', body({ 10: 'ten!' }));
    expect(await fixup(foreign, right(10, 11))).toMatchObject({ ok: false });
    const res = await repo.send({
      type: 'fixupCommit',
      path: 'f',
      selection: right(10, 11),
      whitespaceMode: 'none',
      hash: repo.git('rev-parse', 'HEAD~1').trim(),
      expected: { head: 'old', index: 'old', working: 'old' },
    });
    expect(res).toMatchObject({ ok: false, error: { code: 'FILE_CHANGED' } });
  });

  it('refuses when the file had another name in that commit', async () => {
    repo.git('mv', 'f', 'h');
    repo.git('commit', '-qm', 'rename');
    await repo.write('h', body({ 10: 'ten!' }));
    const [target] = await targets(right(10, 11), 'h');
    expect(target).toMatchObject({ subject: 'feat: ten', blocked: 'renamed' });
    expect(await fixup(target.hash, right(10, 11), 'h')).toMatchObject({
      ok: false,
      error: { code: 'FIXUP_RENAMED' },
    });
  });

  it('works on a file that is being renamed', async () => {
    repo.git('mv', 'f', 'h');
    await repo.write('h', body({ 10: 'ten!', 2: 'two!' }));
    const selection = { path: 'h', origPath: 'f', selection: right(10, 11), whitespaceMode: 'none' } as const;
    const [target] = await repo.call<FixupTarget[]>({ type: 'findFixupTargets', ...selection });
    expect(target.subject).toBe('feat: ten');
    await repo.call({ type: 'fixupCommit', ...selection, hash: target.hash });
    expect(show('HEAD')).toBe(body({ 10: 'ten!' }));
    expect(repo.git('show', ':h')).toBe(body({ 10: 'ten!' }));
    expect(repo.status().trim()).toMatch(/^RM? +f -> h$/);
    expect(await repo.read('h')).toBe(body({ 10: 'ten!', 2: 'two!' }));
  });

  it('knows which commits are on the remote', async () => {
    const origin = await TestRepo.create('--bare');
    repo.git('remote', 'add', 'origin', origin.dir);
    repo.git('push', '-q', 'origin', 'HEAD~1:refs/heads/main');
    repo.git('fetch', '-q');
    await repo.write('f', body({ 10: 'ten!' }));
    expect((await targets(right(10, 11)))[0].isPushed).toBe(true);
    await repo.write('g', 'other!\n');
    expect((await targets(right(0, 1), 'g'))[0].isPushed).toBe(false);
  });

  it('keeps Windows line endings and messages that are not plain text', async () => {
    const crlf = (text: string) => text.replace(/\n/g, '\r\n');
    await repo.write('w', crlf(body()));
    repo.git('add', 'w');
    execFileSync('git', ['commit', '-q', '-F', '-'], {
      cwd: repo.dir,
      input: 'feat: tiếng Việt\n\n# not a comment\n\nlast\n',
      env: { ...process.env, GIT_AUTHOR_NAME: 'Nguyễn A' },
    });
    repo.git('commit', '-q', '--allow-empty', '-m', 'after');
    const info = repo.git('log', '-2', '--format=%an|%ae|%at|%B');
    await repo.write('w', crlf(body({ 5: 'FIVE' })));
    const [target] = await targets(right(5, 6), 'w');
    expect((await fixup(target.hash, right(5, 6), 'w')).ok).toBe(true);
    expect(show('HEAD~1', 'w')).toBe(crlf(body({ 5: 'FIVE' })));
    expect(repo.git('log', '-2', '--format=%an|%ae|%at|%B')).toBe(info);
    expect(repo.status().trim()).toBe('');
  });
});

describe('adding lines to an older commit from the diff', () => {
  let repo: TestRepo;
  const s = useRepoStore.getState;
  const a = useActionStore.getState;

  beforeEach(async () => {
    repo = await TestRepo.create();
    await repo.write('f', body());
    repo.commitAll('feat: add f');
    await repo.write('g', 'other\n');
    repo.commitAll('feat: other');
    await repo.write('f', body({ 10: 'ten!', 2: 'two!' }));
    await openRealStore(repo.dir);
    await s().requestSelectFile('f');
    await waitFor(() => s().diffDoc?.path === 'f', 'diff');
  });
  afterEach(() => TestRepo.cleanup());

  it('asks which commit, changes it, and offers Undo', async () => {
    await a().openFixupDialog(right(10, 11));
    const dialog = a().dialog;
    if (dialog?.kind !== 'fixup') {
      throw new Error(`Unexpected dialog: ${JSON.stringify(dialog)}`);
    }
    expect(dialog.targets.map((t) => t.subject)).toEqual(['feat: add f']);
    const old = repo.head();

    await a().fixup(dialog.change, dialog.targets[0]);
    expect(a().dialog).toBeNull();
    expect(repo.git('show', 'HEAD~1:f')).toBe(body({ 10: 'ten!' }));
    expect(s().toast).toMatchObject({ kind: 'success' });
    expect(s().toast?.text).toContain('feat: add f');
    await waitFor(() => s().diffDoc?.hunks.length === 1, 'only the other change to be left');

    const undo = s().toast?.undo;
    expect(undo).toBeDefined();
    await a().undo(undo!);
    expect(repo.head()).toBe(old);
  });

  it('asks to save first, and never acts on an outdated diff', async () => {
    useRepoStore.setState({ hasUnsavedChanges: true });
    await a().openFixupDialog(right(10, 11));
    expect(a().dialog).toBeNull();
    expect(s().toast?.text).toMatch(/Save the file/);
    useRepoStore.setState({ hasUnsavedChanges: false });

    await a().openFixupDialog(right(10, 11));
    const dialog = a().dialog;
    if (dialog?.kind !== 'fixup') {
      throw new Error('No dialog');
    }
    const old = repo.head();
    await repo.write('f', `new first line\n${body({ 10: 'ten!' })}`);
    await a().fixup(dialog.change, dialog.targets[0]);
    expect(repo.head()).toBe(old);
    expect(a().dialog).toBeNull();
    expect(s().toast?.text).toMatch(/changed since/);
  });
});
