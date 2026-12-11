import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { RebaseAction, RebasePlanItem, RebaseRunResult } from '../../shared/protocol';
import { GitError, runGit } from './gitRunner';

const HEX_HASH_RE = /^[0-9a-f]{4,40}$/i;
const VALID_ACTIONS = new Set<RebaseAction>(['pick', 'reword', 'squash', 'fixup', 'drop']);

function assertSafeHash(hash: string): string {
  const trimmed = hash.trim();
  if (!HEX_HASH_RE.test(trimmed)) {
    throw new GitError('INVALID_HASH', `Invalid commit hash: ${hash}`);
  }
  return trimmed;
}

/** A plain todo list would drop or fail on merge commits, so stop before touching anything. */
async function assertNoMergeCommits(repoRoot: string, ontoHash: string): Promise<void> {
  const res = await runGit(repoRoot, ['rev-list', '--merges', '--count', `${ontoHash}..HEAD`], {
    allowExitCodes: [0, 128],
  });
  const count = Number.parseInt(String(res.stdout).trim(), 10) || 0;
  if (count > 0) {
    throw new GitError(
      'REBASE_HAS_MERGES',
      `This range contains ${count} merge commit${count === 1 ? '' : 's'}, which interactive rebase cannot handle here. Start from a commit after the last merge.`,
    );
  }
}

export async function getRebasePlan(repoRoot: string, rawOntoHash: string): Promise<RebasePlanItem[]> {
  const ontoHash = assertSafeHash(rawOntoHash);
  await assertNoMergeCommits(repoRoot, ontoHash);
  const format = '%H%x1f%h%x1f%an%x1f%s%x1f%B%x1e';
  const res = await runGit(
    repoRoot,
    ['log', '--reverse', '--first-parent', `--pretty=format:${format}`, `${ontoHash}..HEAD`],
    { allowExitCodes: [0, 128] },
  );
  if (res.exitCode !== 0) {
    return [];
  }

  const items: RebasePlanItem[] = [];
  for (const rec of String(res.stdout).split('\x1e')) {
    const trimmed = rec.replace(/^\r?\n/, '');
    if (!trimmed) {
      continue;
    }
    const [hash, shortHash, authorName = '', subject = '', message = ''] = trimmed.split('\x1f');
    if (!hash) {
      continue;
    }
    items.push({
      hash: hash.trim(),
      shortHash: shortHash.trim(),
      authorName: authorName.trim(),
      subject: subject.replace(/\r?\n$/, ''),
      message: message.trim(),
      action: 'pick',
    });
  }
  return items;
}

export function buildRebaseTodoContent(items: RebasePlanItem[]): string {
  if (items.length === 0) {
    return '';
  }
  const lines: string[] = [];
  for (const item of items) {
    if (!VALID_ACTIONS.has(item.action)) {
      throw new GitError('INVALID_REBASE_ACTION', `Unsupported rebase action: ${item.action}`);
    }
    const hash = assertSafeHash(item.hash);
    const cleanSubj = item.subject.replace(/[\r\n]+/g, ' ').trim();
    lines.push(`${item.action} ${hash} ${cleanSubj}`);
  }
  return `${lines.join('\n')}\n`;
}

async function runGitWithEnv(
  cwd: string,
  args: string[],
  env: Record<string, string>,
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const res = await runGit(cwd, ['-c', 'core.quotepath=false', ...args], { env, allowExitCodes: 'any' });
  return { ...res, stdout: String(res.stdout) };
}

// Git runs editors through a shell. Inside an editor execPath is Electron, which behaves as Node
// only when told to.
const NODE_COMMAND = `ELECTRON_RUN_AS_NODE=1 ${JSON.stringify(process.execPath)}`;

const MESSAGES_FILE = 'diffloom-messages.json';

// Runs as git's commit message editor. Git records the step it is on in rebase-merge/done, so the
// new message goes to exactly the commit it was written for; every other message stays as git
// prepared it. The messages live in rebase-merge, which git removes when the rebase ends.
const MESSAGE_EDITOR_SCRIPT = `
const fs = require("node:fs");
const path = require("node:path");
const target = process.argv[2];
const dir = path.join(path.dirname(target), "rebase-merge");
let messages = {};
let done = "";
try {
  messages = JSON.parse(fs.readFileSync(path.join(dir, ${JSON.stringify(MESSAGES_FILE)}), "utf8"));
  done = fs.readFileSync(path.join(dir, "done"), "utf8");
} catch {}
const step = /^(?:reword|r) ([0-9a-f]+)/.exec(done.trim().split("\\n").pop());
const hash = step && Object.keys(messages).find((h) => h.startsWith(step[1]) || step[1].startsWith(h));
if (hash) {
  fs.writeFileSync(target, messages[hash] + "\\n", "utf8");
}
`;

/** Runs a rebase command (start, --continue, --skip) that can still reach commits to reword. */
export async function runRebaseStep(
  repoRoot: string,
  args: string[],
  extraEnv: Record<string, string> = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-editor-'));
  try {
    const editorPath = path.join(tmpDir, 'msg-editor.cjs');
    await fs.writeFile(editorPath, MESSAGE_EDITOR_SCRIPT, 'utf8');
    return await runGitWithEnv(repoRoot, args, {
      GIT_EDITOR: `${NODE_COMMAND} ${JSON.stringify(editorPath)}`,
      ...extraEnv,
    });
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

export async function runInteractiveRebase(
  repoRoot: string,
  rawOntoHash: string,
  items: RebasePlanItem[],
): Promise<RebaseRunResult> {
  const ontoHash = assertSafeHash(rawOntoHash);
  if (items.length === 0) {
    throw new GitError('EMPTY_REBASE_PLAN', 'Rebase plan has no commits.');
  }

  // Validate first non-drop item is not squash/fixup
  const firstActive = items.find((i) => i.action !== 'drop');
  if (firstActive && (firstActive.action === 'squash' || firstActive.action === 'fixup')) {
    throw new GitError(
      'INVALID_REBASE_PLAN',
      'The first kept commit cannot be squash or fixup (it needs a preceding commit).',
    );
  }

  await assertNoMergeCommits(repoRoot, ontoHash);
  const todoContent = buildRebaseTodoContent(items);
  const rewordMessages = Object.fromEntries(
    items
      .filter((i) => i.action === 'reword' && i.newMessage?.trim())
      .map((i) => [i.hash, i.newMessage!.trim()]),
  );

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'diffloom-rebase-'));
  try {
    const todoPayloadPath = path.join(tmpDir, 'todo.txt');
    const seqEditorPath = path.join(tmpDir, 'seq-editor.cjs');

    await fs.writeFile(todoPayloadPath, todoContent, 'utf8');
    await fs.writeFile(
      seqEditorPath,
      [
        'const fs = require("node:fs");',
        'const path = require("node:path");',
        'const target = process.argv[2];',
        `const content = fs.readFileSync(${JSON.stringify(todoPayloadPath)}, "utf8");`,
        'fs.writeFileSync(target, content, "utf8");',
        `const messages = ${JSON.stringify(JSON.stringify(rewordMessages))};`,
        `fs.writeFileSync(path.join(path.dirname(target), ${JSON.stringify(MESSAGES_FILE)}), messages, "utf8");`,
      ].join('\n'),
      'utf8',
    );

    const res = await runRebaseStep(repoRoot, ['rebase', '-i', ontoHash], {
      GIT_SEQUENCE_EDITOR: `${NODE_COMMAND} ${JSON.stringify(seqEditorPath)}`,
    });

    if (res.exitCode === 0) {
      return { status: 'completed', message: 'Interactive rebase completed cleanly.' };
    }

    const combined = `${res.stdout}\n${res.stderr}`;
    if (/CONFLICT|could not apply|Resolve all conflicts/i.test(combined)) {
      return {
        status: 'conflict',
        message: 'Rebase paused on merge conflicts. Resolve them in the 3-Way Merge editor, then continue rebase.',
      };
    }

    throw new GitError(
      'REBASE_FAILED',
      res.stderr.trim() || res.stdout.trim() || 'Interactive rebase failed.',
      res.stderr,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

export async function continueRebase(repoRoot: string): Promise<RebaseRunResult> {
  const res = await runRebaseStep(repoRoot, ['rebase', '--continue']);
  if (res.exitCode === 0) {
    return { status: 'completed', message: 'Rebase continued and completed.' };
  }
  const combined = `${res.stdout}\n${res.stderr}`;
  if (/CONFLICT|Resolve all conflicts/i.test(combined)) {
    return { status: 'conflict', message: 'More conflicts remain to resolve.' };
  }
  throw new GitError('REBASE_CONTINUE_FAILED', res.stderr.trim() || 'Could not continue rebase.');
}

export async function abortRebase(repoRoot: string): Promise<void> {
  await runGit(repoRoot, ['rebase', '--abort']);
}
