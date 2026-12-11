import fs from 'node:fs/promises';
import path from 'node:path';
import type { CommitSuggestionResult, DisplayStatus, FileChange } from '../../shared/protocol';
import { getRecentCommitMessages } from './gitOps';
import { GitError, resolveSafeRepoPath, runGit } from './gitRunner';
import { getRepoStatus, isBinaryBuffer } from './gitStatus';

export interface DiffFileStat {
  path: string;
  status: DisplayStatus;
  additions: number;
  deletions: number;
}

export interface CommitDiffSnapshot {
  scope: 'staged' | 'workingTree';
  branchName: string;
  files: DiffFileStat[];
  patch: string;
  recentMessages: string[];
}

const MAX_PATCH_CHARS = 8000;
const MAX_AI_PROMPT_PATCH_CHARS = 6000;
const GENERIC_DIR_SEGMENTS = new Set(['src', 'app', 'lib', 'libs', 'packages', 'pkg', 'components']);

export function sanitizeCommitSuggestion(raw: string): string {
  let cleaned = raw.replace(/\r\n/g, '\n').trim();
  const fenceMatch = /^```[a-zA-Z0-9_-]*\n([\s\S]*?)\n```$/.exec(cleaned);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }
  cleaned = cleaned.replace(/^(commit message|suggested commit message)\s*:\s*/i, '').trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'")) ||
    (cleaned.startsWith('`') && cleaned.endsWith('`'))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

function isDocFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  const base = path.posix.basename(lower);
  return (
    lower.endsWith('.md') ||
    lower.endsWith('.mdx') ||
    lower.endsWith('.txt') ||
    lower.endsWith('.rst') ||
    lower.includes('/docs/') ||
    lower.startsWith('docs/') ||
    base.startsWith('readme') ||
    base.startsWith('changelog') ||
    base.startsWith('license')
  );
}

function isTestFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return (
    lower.includes('.test.') ||
    lower.includes('.spec.') ||
    lower.startsWith('test/') ||
    lower.startsWith('tests/') ||
    lower.includes('/test/') ||
    lower.includes('/tests/') ||
    lower.includes('/__tests__/')
  );
}

function isStyleFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return (
    lower.endsWith('.css') ||
    lower.endsWith('.scss') ||
    lower.endsWith('.sass') ||
    lower.endsWith('.less') ||
    lower.endsWith('.woff2') ||
    lower.endsWith('.woff') ||
    lower.includes('/styles/') ||
    lower.startsWith('styles/')
  );
}

function isChoreFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  const base = path.posix.basename(lower);
  return (
    base === 'package.json' ||
    base === 'package-lock.json' ||
    base === 'yarn.lock' ||
    base === 'pnpm-lock.yaml' ||
    base.startsWith('tsconfig') ||
    base.startsWith('vite.config') ||
    base.startsWith('esbuild') ||
    base.startsWith('.eslintrc') ||
    base.startsWith('.prettierrc') ||
    base === '.gitignore' ||
    base === 'makefile' ||
    base === 'dockerfile' ||
    lower.endsWith('.yml') ||
    lower.endsWith('.yaml') ||
    lower.endsWith('.toml') ||
    lower.endsWith('.ini') ||
    lower.endsWith('.lock') ||
    lower.startsWith('.github/')
  );
}

function isRedundantScope(seg: string, commitType: string): boolean {
  return (
    seg === commitType ||
    (commitType === 'test' && (seg === 'tests' || seg === '__tests__')) ||
    (commitType === 'docs' && (seg === 'doc' || seg === 'docs')) ||
    (commitType === 'style' && seg === 'styles')
  );
}

function inferScope(files: DiffFileStat[], commitType: string): string | null {
  const candidateSegments: string[] = [];
  for (const f of files) {
    const parts = f.path.split('/').filter(Boolean);
    if (parts.length <= 1) {
      return null;
    }
    const meaningful = parts
      .slice(0, -1)
      .find(
        (seg) =>
          !GENERIC_DIR_SEGMENTS.has(seg.toLowerCase()) &&
          !isRedundantScope(seg.toLowerCase(), commitType),
      );
    if (!meaningful) {
      return null;
    }
    candidateSegments.push(meaningful.toLowerCase());
  }

  if (candidateSegments.length === 0) {
    return null;
  }
  const first = candidateSegments[0];
  if (!candidateSegments.every((seg) => seg === first)) {
    return null;
  }
  const clean = first.replace(/[^a-z0-9_-]/g, '');
  return clean && clean.length <= 18 ? clean : null;
}

function extractAddedLines(patch: string): string[] {
  const lines: string[] = [];
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++') || !line.startsWith('+')) {
      continue;
    }
    const content = line.slice(1).trim();
    if (content) {
      lines.push(content);
    }
  }
  return lines;
}

function extractMarkdownHeading(addedLines: string[]): string | null {
  for (const line of addedLines) {
    const m = /^#{1,4}\s+(.+)$/.exec(line);
    if (m) {
      const heading = m[1].replace(/[`*_#]/g, '').trim();
      if (heading.length >= 2) {
        return heading;
      }
    }
  }
  return null;
}

function extractAddedSymbol(addedLines: string[]): string | null {
  for (const line of addedLines) {
    const jsMatch =
      /^(?:export\s+)?(?:async\s+)?(?:function|class|interface|type)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(
        line,
      );
    if (jsMatch) {
      return jsMatch[1];
    }
    const constMatch = /^(?:export\s+)?const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (constMatch) {
      return constMatch[1];
    }
    const pyMatch = /^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/.exec(line);
    if (pyMatch) {
      return pyMatch[1];
    }
  }
  return null;
}

function hasFixSignal(files: DiffFileStat[], addedLines: string[]): boolean {
  const joined = `${files.map((f) => f.path).join(' ')}\n${addedLines.slice(0, 60).join('\n')}`;
  return /\b(fix|bug|error|catch|fallback|guard|null|undefined|retry|timeout|prevent|clamp|handle|sanitize)\b/i.test(
    joined,
  );
}

function classifyCommitType(
  files: DiffFileStat[],
  addedLines: string[],
  totalAdd: number,
  totalDel: number,
): string {
  if (files.every((f) => isDocFile(f.path))) {
    return 'docs';
  }
  if (files.every((f) => isTestFile(f.path))) {
    return 'test';
  }
  if (files.every((f) => isStyleFile(f.path))) {
    return 'style';
  }
  if (files.every((f) => f.status === 'deleted') || files.every((f) => isChoreFile(f.path))) {
    return 'chore';
  }
  if (files.every((f) => f.status === 'added' || f.status === 'untracked')) {
    return 'feat';
  }
  if (hasFixSignal(files, addedLines)) {
    return 'fix';
  }
  if (totalAdd > totalDel * 2 + 5 && extractAddedSymbol(addedLines)) {
    return 'feat';
  }
  return 'refactor';
}

function truncateSubject(subject: string, maxLen = 72): string {
  const clean = subject.replace(/[\r\n]+/g, ' ').replace(/\.+$/, '').trim();
  if (clean.length <= maxLen) {
    return clean;
  }
  return `${clean.slice(0, maxLen - 3).trimEnd()}...`;
}

function statusVerb(status: DisplayStatus): string {
  switch (status) {
    case 'added':
    case 'untracked':
      return 'add';
    case 'deleted':
      return 'remove';
    case 'renamed':
      return 'rename';
    default:
      return 'update';
  }
}

export function buildHeuristicCommitMessage(snapshot: CommitDiffSnapshot): string {
  const { files, patch } = snapshot;
  if (files.length === 0) {
    return 'chore: update repository files';
  }

  const totalAdd = files.reduce((sum, f) => sum + f.additions, 0);
  const totalDel = files.reduce((sum, f) => sum + f.deletions, 0);
  const addedLines = extractAddedLines(patch);
  const commitType = classifyCommitType(files, addedLines, totalAdd, totalDel);
  const scope = inferScope(files, commitType);
  const prefix = scope ? `${commitType}(${scope})` : commitType;

  let description: string;
  if (files.length === 1) {
    const file = files[0];
    const baseName = path.posix.basename(file.path);
    const verb = statusVerb(file.status);

    if (commitType === 'docs') {
      const heading = extractMarkdownHeading(addedLines);
      description = heading ? `${verb} ${baseName} (${heading})` : `${verb} ${baseName}`;
    } else {
      const symbol = extractAddedSymbol(addedLines);
      description = symbol ? `${verb} ${symbol} in ${baseName}` : `${verb} ${baseName}`;
    }
  } else if (files.length <= 3) {
    const allSameVerb = files.every((f) => statusVerb(f.status) === statusVerb(files[0].status));
    const leadVerb = allSameVerb ? statusVerb(files[0].status) : 'update';
    const names = files.map((f) => path.posix.basename(f.path)).join(', ');
    description = `${leadVerb} ${names}`;
  } else {
    const allAdded = files.every((f) => f.status === 'added' || f.status === 'untracked');
    const allDeleted = files.every((f) => f.status === 'deleted');
    const leadVerb = allAdded ? 'add' : allDeleted ? 'remove' : 'update';
    const areaLabel = scope ? `${scope} files` : `${files.length} files`;
    description =
      scope !== null ? `${leadVerb} ${files.length} ${areaLabel}` : `${leadVerb} ${areaLabel}`;
  }

  const subject = truncateSubject(`${prefix}: ${description}`);

  if (files.length < 4) {
    return subject;
  }

  const bullets = files.slice(0, 5).map((f) => `- ${statusVerb(f.status)} ${f.path}`);
  if (files.length > 5) {
    bullets.push(`- ...and ${files.length - 5} more files`);
  }
  return `${subject}\n\n${bullets.join('\n')}`;
}

function parseNumstat(output: string): Map<string, { additions: number; deletions: number }> {
  const map = new Map<string, { additions: number; deletions: number }>();
  for (const line of output.split('\n')) {
    if (!line.trim()) {
      continue;
    }
    const parts = line.split('\t');
    if (parts.length < 3) {
      continue;
    }
    const additions = parts[0] === '-' ? 0 : Number.parseInt(parts[0], 10) || 0;
    const deletions = parts[1] === '-' ? 0 : Number.parseInt(parts[1], 10) || 0;
    const filePath = parts.slice(2).join('\t');
    map.set(filePath, { additions, deletions });
  }
  return map;
}

async function readUntrackedSample(
  repoRoot: string,
  untrackedFiles: FileChange[],
  currentPatchLength: number,
): Promise<string> {
  if (untrackedFiles.length === 0 || currentPatchLength >= MAX_PATCH_CHARS) {
    return '';
  }
  const first = untrackedFiles[0];
  try {
    const safePath = await resolveSafeRepoPath(repoRoot, first.path);
    const buf = await fs.readFile(safePath);
    if (isBinaryBuffer(buf)) {
      return '';
    }
    const text = buf.toString('utf8');
    const lines = text.split(/\r?\n/).slice(0, 40);
    const body = [`+++ b/${first.path}`, ...lines.map((l) => `+${l}`)].join('\n');
    return body.slice(0, Math.max(0, MAX_PATCH_CHARS - currentPatchLength));
  } catch {
    return '';
  }
}

function buildAiPrompt(snapshot: CommitDiffSnapshot): string {
  const fileSummary = snapshot.files
    .slice(0, 30)
    .map((f) => `- [${f.status}] ${f.path} (+${f.additions}/-${f.deletions})`)
    .join('\n');
  const truncatedFiles =
    snapshot.files.length > 30 ? `\n...and ${snapshot.files.length - 30} more files` : '';

  const recentSection =
    snapshot.recentMessages.length > 0
      ? `Recent commit subjects in this repo:\n${snapshot.recentMessages
          .map((m) => `- ${m}`)
          .join('\n')}\n\n`
      : '';

  const patchExcerpt = snapshot.patch.slice(0, MAX_AI_PROMPT_PATCH_CHARS);

  return [
    'Generate a concise, accurate Git commit message in Conventional Commits style for the changes below.',
    'Rules:',
    '- First line: <type>(<optional-scope>): <imperative summary> (<= 72 characters, no trailing period).',
    '- Only add a short blank line + 2-4 concise "- " bullet points if multiple distinct areas changed.',
    '- Output ONLY the commit message text with no markdown code fences or extra commentary.',
    '',
    `Branch: ${snapshot.branchName}`,
    `Scope: ${snapshot.scope === 'staged' ? 'Staged changes' : 'Working tree changes'}`,
    '',
    'Changed files:',
    `${fileSummary}${truncatedFiles}`,
    '',
    recentSection,
    patchExcerpt ? `Diff excerpt:\n${patchExcerpt}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export async function suggestCommitMessage(
  repoRoot: string,
  completeWithAi?: (prompt: string) => Promise<string | null>,
): Promise<CommitSuggestionResult> {
  const status = await getRepoStatus(repoRoot);
  if (status.files.length === 0) {
    throw new GitError('NO_CHANGES', 'No changed files to generate a commit message from.');
  }

  const stagedFiles = status.files.filter(
    (f) => f.stageState === 'staged' || f.stageState === 'partial',
  );
  const scope: 'staged' | 'workingTree' = stagedFiles.length > 0 ? 'staged' : 'workingTree';
  const targetFiles = scope === 'staged' ? stagedFiles : status.files;

  const numstatArgs =
    scope === 'staged' ? ['diff', '--cached', '--numstat'] : ['diff', '--numstat'];
  const patchArgs =
    scope === 'staged'
      ? ['diff', '--cached', '-U1', '--no-color']
      : ['diff', '-U1', '--no-color'];

  const [numstatRes, patchRes, recentMessages] = await Promise.all([
    runGit(repoRoot, numstatArgs, { allowExitCodes: [0, 1, 128] }),
    runGit(repoRoot, patchArgs, { allowExitCodes: [0, 1, 128] }),
    getRecentCommitMessages(repoRoot, 5),
  ]);

  const statsMap = parseNumstat(String(numstatRes.stdout ?? ''));
  const files: DiffFileStat[] = targetFiles.map((f) => {
    const stat = statsMap.get(f.path);
    return {
      path: f.path,
      status: f.displayStatus,
      additions: stat?.additions ?? 0,
      deletions: stat?.deletions ?? 0,
    };
  });

  let patch = String(patchRes.stdout ?? '').slice(0, MAX_PATCH_CHARS);
  if (scope === 'workingTree' && patch.length < MAX_PATCH_CHARS) {
    const untracked = targetFiles.filter((f) => f.stageState === 'untracked');
    const untrackedSample = await readUntrackedSample(repoRoot, untracked, patch.length);
    if (untrackedSample) {
      patch = patch ? `${patch}\n${untrackedSample}` : untrackedSample;
    }
  }

  const snapshot: CommitDiffSnapshot = {
    scope,
    branchName: status.branch.name,
    files,
    patch,
    recentMessages,
  };

  if (completeWithAi) {
    try {
      const rawAi = await completeWithAi(buildAiPrompt(snapshot));
      if (rawAi) {
        const sanitized = sanitizeCommitSuggestion(rawAi);
        if (sanitized.length > 0) {
          return {
            message: sanitized,
            source: 'ai',
            scope,
            fileCount: files.length,
          };
        }
      }
    } catch {
      // Fall back cleanly to deterministic heuristic analyzer
    }
  }

  return {
    message: buildHeuristicCommitMessage(snapshot),
    source: 'heuristic',
    scope,
    fileCount: files.length,
  };
}
