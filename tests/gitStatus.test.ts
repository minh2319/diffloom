import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { resolveSafeRepoPath } from '../src/extension/git/gitRunner';
import { isBinaryBuffer, loadFileDiff, parsePorcelainV2Status } from '../src/extension/git/gitStatus';

describe('parsePorcelainV2Status', () => {
  it('parses branch ahead/behind, ordinary, partial, renamed, deleted, and UTF-8 space paths', () => {
    const raw = [
      '# branch.oid abc1234567890',
      '# branch.head main',
      '# branch.upstream origin/main',
      '# branch.ab +2 -1',
      '1 .M N... 100644 100644 100644 aaa bbb src/bài viết/my file.ts',
      '1 MM N... 100644 100644 100644 aaa bbb src/partial.ts',
      '1 A. N... 000000 100644 100644 000 aaa src/added.ts',
      '1 .D N... 100644 100644 000000 aaa bbb src/deleted.ts',
      '2 R. N... 100644 100644 100644 aaa aaa R100 src/new name.ts\0src/old name.ts',
      '? src/untracked file.ts',
      '',
    ].join('\0');

    const status = parsePorcelainV2Status(raw, '/repo/demo');
    expect(status.branch).toEqual({
      name: 'main',
      oid: 'abc1234567890',
      upstream: 'origin/main',
      ahead: 2,
      behind: 1,
      detached: false,
      unborn: false,
    });
    expect(status.files).toEqual([
      expect.objectContaining({ path: 'src/bài viết/my file.ts', stageState: 'unstaged', displayStatus: 'modified' }),
      expect.objectContaining({ path: 'src/partial.ts', stageState: 'partial', displayStatus: 'modified' }),
      expect.objectContaining({ path: 'src/added.ts', stageState: 'staged', displayStatus: 'added' }),
      expect.objectContaining({ path: 'src/deleted.ts', stageState: 'unstaged', displayStatus: 'deleted' }),
      expect.objectContaining({ path: 'src/new name.ts', origPath: 'src/old name.ts', stageState: 'staged', displayStatus: 'renamed' }),
      expect.objectContaining({ path: 'src/untracked file.ts', stageState: 'untracked', displayStatus: 'untracked' }),
    ]);
  });

  it('parses detached HEAD and unborn HEAD', () => {
    const detached = parsePorcelainV2Status('# branch.oid deadbeef\0# branch.head (detached)\0', '/repo');
    expect(detached.branch.detached).toBe(true);
    expect(detached.branch.name).toBe('HEAD @ deadbee');

    const unborn = parsePorcelainV2Status('# branch.oid (initial)\0# branch.head main\0', '/repo');
    expect(unborn.branch.unborn).toBe(true);
    expect(unborn.branch.oid).toBeNull();
  });
});

describe('isBinaryBuffer, path safety & loadFileDiff', () => {
  it('detects NUL byte within first 8KB as binary', () => {
    expect(isBinaryBuffer(Buffer.from('hello world'))).toBe(false);
    expect(isBinaryBuffer(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]))).toBe(true);
  });

  it('rejects path traversal outside repo root', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-safe-'));
    await expect(resolveSafeRepoPath(dir, '../../etc/passwd')).rejects.toMatchObject({ code: 'PATH_TRAVERSAL' });
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('loads diff on an unborn repo and detects binary working files', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-unborn-'));
    execFileSync('git', ['init'], { cwd: dir });
    await fs.writeFile(path.join(dir, 'hello.txt'), 'first\nsecond\n');
    await fs.writeFile(path.join(dir, 'img.bin'), Buffer.from([1, 2, 0, 4]));

    const textDoc = await loadFileDiff(dir, 'hello.txt', { whitespaceMode: 'none', isUntracked: true });
    expect(textDoc.kind).toBe('text');
    expect(textDoc.leftContent).toBe('');
    expect(textDoc.rightContent).toBe('first\nsecond\n');
    expect(textDoc.hunks).toHaveLength(1);

    const binDoc = await loadFileDiff(dir, 'img.bin', { whitespaceMode: 'none', isUntracked: true });
    expect(binDoc.kind).toBe('binary');
    expect(binDoc.rightSize).toBe(4);
    await fs.rm(dir, { recursive: true, force: true });
  });
});
