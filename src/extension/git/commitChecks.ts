import type { CommitWarning } from '../../shared/protocol';
import { runGit } from './gitRunner';

const LARGE_FILE_BYTES = 5 * 1024 * 1024;
const MAX_WARNINGS = 100;

const SECRETS: Array<[name: string, pattern: RegExp]> = [
  ['private key', /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['GitLab token', /\bglpat-[A-Za-z0-9_-]{20,}/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{20,}/],
  ['Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['OpenAI API key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}/],
  ['Stripe live key', /\b[rs]k_live_[0-9A-Za-z]{20,}/],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}\b/],
];
const ENV_FILE = /(?:^|\/)\.env(?:\.(?!example$|sample$|template$|dist$)[^/]+)?$/;
const SCRIPT_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte)$/;

function inspectLine(path: string, text: string): Pick<CommitWarning, 'kind' | 'message'> | null {
  const secret = SECRETS.find(([, pattern]) => pattern.test(text));
  if (secret) {
    return { kind: 'secret', message: `Looks like a ${secret[0]}` };
  }
  if (/^(?:<{7}|>{7}) /.test(text)) {
    return { kind: 'conflict-marker', message: 'Unresolved conflict marker' };
  }
  if (SCRIPT_FILE.test(path)) {
    if (/^\s*debugger\s*;?\s*$/.test(text)) {
      return { kind: 'leftover', message: 'debugger statement' };
    }
    if (/\b(?:describe|it|test)\.only\s*\(/.test(text)) {
      return { kind: 'leftover', message: 'Only this test will run (.only)' };
    }
  }
  return null;
}

/** Looks at what is about to be committed for things people regret. Warnings never contain the secret. */
export async function checkCommit(repoRoot: string): Promise<CommitWarning[]> {
  const base = ['diff', '--cached', '--no-color', '--no-ext-diff', '--no-renames'];
  const [names, patch] = await Promise.all([
    runGit(repoRoot, [...base, '--name-only', '--diff-filter=AM', '-z']),
    runGit(repoRoot, ['-c', 'core.quotepath=false', ...base, '--no-prefix', '-U0'], {
      maxBuffer: 200 * 1024 * 1024,
    }),
  ]);
  const paths = String(names.stdout).split('\0').filter(Boolean);
  const warnings: CommitWarning[] = [];

  for (const path of paths) {
    if (ENV_FILE.test(path)) {
      warnings.push({ kind: 'secret', path, message: 'Environment files often contain passwords' });
    }
  }

  const sizes = await runGit(repoRoot, ['cat-file', '--batch-check=%(objectsize)'], {
    stdin: paths.filter((p) => !p.includes('\n')).map((p) => `:${p}\n`).join(''),
  });
  paths
    .filter((p) => !p.includes('\n'))
    .forEach((path, i) => {
      const size = Number(String(sizes.stdout).split('\n')[i]);
      if (size > LARGE_FILE_BYTES) {
        const mb = (size / 1024 / 1024).toFixed(1);
        warnings.push({ kind: 'large-file', path, message: `${mb} MB stays in the history forever` });
      }
    });

  let path = '';
  let line = 0;
  let inHeader = true;
  for (const row of String(patch.stdout).split('\n')) {
    if (warnings.length >= MAX_WARNINGS) {
      break;
    }
    if (row.startsWith('diff --git ')) {
      inHeader = true;
    } else if (inHeader && row.startsWith('+++ ')) {
      // Git quotes names with special characters and adds a tab after names with spaces
      path = row.slice(4).replace(/\t$/, '').replace(/^"(.*)"$/, '$1');
    } else if (row.startsWith('@@ ')) {
      inHeader = false;
      line = Number(/\+(\d+)/.exec(row)?.[1] ?? 0);
    } else if (!inHeader && row.startsWith('+')) {
      const found = inspectLine(path, row.slice(1));
      // One warning per file is enough for conflict markers: each conflict has several
      const repeated =
        found?.kind === 'conflict-marker' &&
        warnings.some((w) => w.kind === 'conflict-marker' && w.path === path);
      if (found && !repeated) {
        warnings.push({ ...found, path, line });
      }
      line += 1;
    }
  }
  return warnings;
}
