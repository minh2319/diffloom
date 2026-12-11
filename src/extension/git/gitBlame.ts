import type { BlameLineInfo } from '../../shared/protocol';
import { resolveSafeRepoPath, runGit } from './gitRunner';

const ZERO_HASH = '0000000000000000000000000000000000000000';

interface RawCommitMeta {
  author: string;
  authorTime: number;
  summary: string;
}

function formatDateShort(epochSec: number): string {
  if (!Number.isFinite(epochSec) || epochSec <= 0) {
    return '';
  }
  const d = new Date(epochSec * 1000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseLinePorcelainBlame(raw: string): BlameLineInfo[] {
  if (!raw) {
    return [];
  }
  const lines = raw.split('\n');
  const metaCache = new Map<string, RawCommitMeta>();
  const entries: Array<{
    line: number;
    hash: string;
    author: string;
    authorTime: number;
    summary: string;
    uncommitted: boolean;
  }> = [];

  let i = 0;
  while (i < lines.length) {
    const header = lines[i];
    const m = /^([0-9a-f]{40})\s+(\d+)\s+(\d+)(?:\s+(\d+))?$/.exec(header);
    if (!m) {
      i += 1;
      continue;
    }

    const hash = m[1];
    const finalLine = Number.parseInt(m[3], 10);
    const uncommitted = hash === ZERO_HASH;
    i += 1;

    let author = metaCache.get(hash)?.author ?? '';
    let authorTime = metaCache.get(hash)?.authorTime ?? 0;
    let summary = metaCache.get(hash)?.summary ?? '';

    while (i < lines.length && !lines[i].startsWith('\t')) {
      const prop = lines[i];
      if (prop.startsWith('author ')) {
        author = prop.slice('author '.length).trim();
      } else if (prop.startsWith('author-time ')) {
        authorTime = Number.parseInt(prop.slice('author-time '.length).trim(), 10) || 0;
      } else if (prop.startsWith('summary ')) {
        summary = prop.slice('summary '.length).trim();
      }
      i += 1;
    }

    // Consume the source line starting with '\t'
    if (i < lines.length && lines[i].startsWith('\t')) {
      i += 1;
    }

    metaCache.set(hash, { author, authorTime, summary });
    entries.push({
      line: finalLine,
      hash,
      author: uncommitted ? 'Uncommitted' : author || 'Unknown',
      authorTime,
      summary: uncommitted ? 'Local uncommitted change' : summary,
      uncommitted,
    });
  }

  // Compute heat buckets (0..4) across committed timestamps
  const committedTimes = entries.filter((e) => !e.uncommitted && e.authorTime > 0).map((e) => e.authorTime);
  const minTime = committedTimes.length > 0 ? Math.min(...committedTimes) : 0;
  const maxTime = committedTimes.length > 0 ? Math.max(...committedTimes) : 0;
  const span = Math.max(1, maxTime - minTime);

  return entries
    .sort((a, b) => a.line - b.line)
    .map((e) => {
      const heat = e.uncommitted
        ? 4
        : committedTimes.length <= 1 || maxTime === minTime
          ? 2
          : Math.min(4, Math.max(0, Math.round(((e.authorTime - minTime) / span) * 4)));
      return {
        line: e.line,
        hash: e.hash,
        shortHash: e.uncommitted ? 'local' : e.hash.slice(0, 7),
        author: e.author,
        dateIso: e.authorTime > 0 ? new Date(e.authorTime * 1000).toISOString() : '',
        dateShort: e.uncommitted ? 'Local' : formatDateShort(e.authorTime),
        summary: e.summary,
        uncommitted: e.uncommitted,
        heat,
      };
    });
}

/** With a revision, blames the file as it is there instead of the one on disk */
export async function getFileBlame(
  repoRoot: string,
  relPath: string,
  rev?: string,
): Promise<BlameLineInfo[]> {
  await resolveSafeRepoPath(repoRoot, relPath);
  const args = ['blame', '--line-porcelain', ...(rev ? [rev] : []), '--', relPath];
  const res = await runGit(repoRoot, args, {
    allowExitCodes: [0, 128],
  });
  if (res.exitCode !== 0) {
    return [];
  }
  return parseLinePorcelainBlame(String(res.stdout ?? ''));
}
