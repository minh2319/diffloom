import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildHeuristicCommitMessage,
  sanitizeCommitSuggestion,
  suggestCommitMessage,
} from '../src/extension/git/commitSuggest';

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];

async function initTempRepo(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-suggest-'));
  tempDirs.push(dir);
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: dir });
  await execFileAsync('git', ['config', 'user.name', 'Test User'], { cwd: dir });
  await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
  await fs.writeFile(path.join(dir, 'README.md'), '# Repo\n', 'utf8');
  await fs.writeFile(path.join(dir, 'app.ts'), 'export function main() { return 1; }\n', 'utf8');
  await execFileAsync('git', ['add', '.'], { cwd: dir });
  await execFileAsync('git', ['commit', '-m', 'chore: init repo'], { cwd: dir });
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe('sanitizeCommitSuggestion', () => {
  it('strips code fences, labels, and surrounding quotes', () => {
    expect(sanitizeCommitSuggestion('```\nfeat(diff): add suggest button\n```')).toBe(
      'feat(diff): add suggest button',
    );
    expect(sanitizeCommitSuggestion('Commit message: "fix(git): handle unborn HEAD"')).toBe(
      'fix(git): handle unborn HEAD',
    );
  });
});

describe('buildHeuristicCommitMessage', () => {
  it('classifies docs and extracts Vietnamese Markdown heading', () => {
    const msg = buildHeuristicCommitMessage({
      scope: 'workingTree',
      branchName: 'main',
      recentMessages: [],
      files: [{ path: 'Docs/Task/MO_TA_FLOW.md', status: 'modified', additions: 12, deletions: 0 }],
      patch: [
        '+++ b/Docs/Task/MO_TA_FLOW.md',
        '+### 4. Trường hợp đặc biệt: Lỡ nạp file sai dữ liệu',
        '+- Nguyên tắc: kiểm tra dữ liệu đầu vào.',
      ].join('\n'),
    });
    expect(msg.startsWith('docs(task):')).toBe(true);
    expect(msg).toContain('Trường hợp đặc biệt');
    expect(msg.length).toBeLessThanOrEqual(72);
  });

  it('classifies test, style, chore, feat, and fix appropriately', () => {
    expect(
      buildHeuristicCommitMessage({
        scope: 'staged',
        branchName: 'main',
        recentMessages: [],
        files: [{ path: 'tests/commitSuggest.test.ts', status: 'added', additions: 40, deletions: 0 }],
        patch: '',
      }),
    ).toBe('test: add commitSuggest.test.ts');

    expect(
      buildHeuristicCommitMessage({
        scope: 'staged',
        branchName: 'main',
        recentMessages: [],
        files: [{ path: 'src/webview/styles/jetbrains.css', status: 'modified', additions: 20, deletions: 5 }],
        patch: '',
      }),
    ).toBe('style(webview): update jetbrains.css');

    expect(
      buildHeuristicCommitMessage({
        scope: 'staged',
        branchName: 'main',
        recentMessages: [],
        files: [{ path: 'package.json', status: 'modified', additions: 1, deletions: 1 }],
        patch: '',
      }),
    ).toBe('chore: update package.json');

    expect(
      buildHeuristicCommitMessage({
        scope: 'staged',
        branchName: 'main',
        recentMessages: [],
        files: [{ path: 'src/extension/git/commitSuggest.ts', status: 'added', additions: 90, deletions: 0 }],
        patch: '+export async function suggestCommitMessage() {\n+  return null;\n+}',
      }),
    ).toBe('feat(extension): add suggestCommitMessage in commitSuggest.ts');

    expect(
      buildHeuristicCommitMessage({
        scope: 'workingTree',
        branchName: 'main',
        recentMessages: [],
        files: [{ path: 'src/extension/git/gitOps.ts', status: 'modified', additions: 4, deletions: 1 }],
        patch: '+if (!trimmed) { throw new Error("fallback guard"); }',
      }),
    ).toBe('fix(extension): update gitOps.ts');
  });

  it('includes up to 5 bullet lines when 4+ files changed and keeps subject <= 72 chars', () => {
    const files = Array.from({ length: 6 }, (_, i) => ({
      path: `src/webview/components/very-long-component-name-number-${i + 1}.tsx`,
      status: 'modified' as const,
      additions: 3,
      deletions: 1,
    }));
    const msg = buildHeuristicCommitMessage({
      scope: 'workingTree',
      branchName: 'main',
      recentMessages: [],
      files,
      patch: '',
    });
    const [subject, , ...bullets] = msg.split('\n');
    expect(subject.length).toBeLessThanOrEqual(72);
    expect(bullets).toHaveLength(6); // 5 files + "...and 1 more files"
    expect(bullets[5]).toBe('- ...and 1 more files');
  });
});

describe('suggestCommitMessage integration', () => {
  it('prioritizes staged changes when both staged and unstaged edits exist, and falls back to workingTree otherwise', async () => {
    const dir = await initTempRepo();

    // Unstaged change only (keep main() unchanged, add helperFn)
    await fs.writeFile(
      path.join(dir, 'app.ts'),
      'export function main() { return 1; }\nexport function helperFn() { return 3; }\n',
      'utf8',
    );
    const workingSuggestion = await suggestCommitMessage(dir);
    expect(workingSuggestion.source).toBe('heuristic');
    expect(workingSuggestion.scope).toBe('workingTree');
    expect(workingSuggestion.fileCount).toBe(1);
    expect(workingSuggestion.message).toContain('helperFn');

    // Stage README.md only while app.ts stays unstaged -> staged scope wins
    await fs.writeFile(path.join(dir, 'README.md'), '# Repo\n\n## Getting Started\nInstall steps.\n', 'utf8');
    await execFileAsync('git', ['add', 'README.md'], { cwd: dir });

    const stagedSuggestion = await suggestCommitMessage(dir);
    expect(stagedSuggestion.scope).toBe('staged');
    expect(stagedSuggestion.fileCount).toBe(1);
    expect(stagedSuggestion.message).toMatch(/^docs:/);
    expect(stagedSuggestion.message).toContain('Getting Started');
  });

  it('uses AI completer when available and falls back to heuristic when AI throws', async () => {
    const dir = await initTempRepo();
    await fs.writeFile(path.join(dir, 'app.ts'), 'export function main() { return 9; }\n', 'utf8');

    const aiOk = await suggestCommitMessage(dir, async () => '```\nfeat(core): update return value\n```');
    expect(aiOk).toEqual({
      message: 'feat(core): update return value',
      source: 'ai',
      scope: 'workingTree',
      fileCount: 1,
    });

    const warnSpy = vi.fn(async () => {
      throw new Error('Model unavailable');
    });
    const fallback = await suggestCommitMessage(dir, warnSpy);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(fallback.source).toBe('heuristic');
    expect(fallback.message).toContain('app.ts');
  });
});
