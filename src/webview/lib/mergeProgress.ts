import type { MergeResolutionState } from '../../shared/mergeEngine';
import type { MergeDocument } from '../../shared/protocol';

export interface MergeProgress {
  resolution: MergeResolutionState;
  undoStack: MergeResolutionState[];
}

// The merge view unmounts when another tab, file or repo is opened, so its choices live here
const progressByRepo = new Map<string, Map<string, { docKey: string; progress: MergeProgress }>>();

export function saveMergeProgress(
  repoRoot: string,
  doc: MergeDocument,
  progress: MergeProgress,
): void {
  const byPath = progressByRepo.get(repoRoot) ?? new Map();
  byPath.set(doc.path, { docKey: JSON.stringify(doc), progress });
  progressByRepo.set(repoRoot, byPath);
}

/** Returns the saved choices only if they were made on exactly this conflict. */
export function loadMergeProgress(repoRoot: string, doc: MergeDocument): MergeProgress | null {
  const saved = progressByRepo.get(repoRoot)?.get(doc.path);
  return saved && saved.docKey === JSON.stringify(doc) ? saved.progress : null;
}

export function pruneMergeProgress(repoRoot: string, conflictedPaths: string[]): void {
  const byPath = progressByRepo.get(repoRoot);
  for (const path of byPath ? [...byPath.keys()] : []) {
    if (!conflictedPaths.includes(path)) {
      byPath?.delete(path);
    }
  }
}
