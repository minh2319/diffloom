import { FileArchive, FileDiff, GitBranch, History, Plus, RotateCcw, Undo2 } from 'lucide-react';
import { useEffect, useState, type CSSProperties } from 'react';
import type { CommitFileChange, SnapshotEntry } from '../../../shared/protocol';
import { useActionStore } from '../../store/actionStore';
import { useRepoStore } from '../../store/repoStore';
import { SideBySideDiff } from '../diff/SideBySideDiff';

const EFFECT: Partial<Record<CommitFileChange['status'], { letter: string; label: string }>> = {
  added: { letter: 'D', label: 'Did not exist then. Restoring removes it.' },
  deleted: { letter: 'A', label: 'Is gone now. Restoring brings it back.' },
};

function formatTime(ms: number): string {
  const date = new Date(ms);
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return date.toDateString() === new Date().toDateString()
    ? time
    : `${date.toLocaleDateString([], { day: 'numeric', month: 'short' })} ${time}`;
}

function SnapshotCard({ entry, isSelected }: { entry: SnapshotEntry; isSelected: boolean }) {
  const { selectSnapshot, restore } = useActionStore.getState();
  const busy = useActionStore((s) => s.busy);
  return (
    <div
      className={`dl-stash-card ${isSelected ? 'selected' : ''}`}
      onClick={() => void selectSnapshot(entry.id)}
    >
      <div className="dl-stash-card-top">
        {entry.branch && (
          <span className="dl-ref-chip local">
            <GitBranch size={9} />
            <span>{entry.branch}</span>
          </span>
        )}
        {entry.shortHead && <span className="dl-stash-ref">{entry.shortHead}</span>}
        <span className="dl-stash-date">{formatTime(entry.dateMs)}</span>
      </div>
      <div className="dl-stash-msg" title={entry.label}>
        Before: {entry.label}
      </div>
      {entry.skippedFiles > 0 && (
        <div className="dl-stash-date" style={{ marginLeft: 0 }}>
          {entry.skippedFiles} untracked {entry.skippedFiles === 1 ? 'file' : 'files'} over 20 MB not kept
        </div>
      )}
      {isSelected && entry.canRestoreAll && (
        <div className="dl-stash-card-actions">
          <button
            type="button"
            className="dl-icon-btn primary"
            style={{ height: 22, padding: '0 8px', fontSize: 11 }}
            disabled={busy}
            title="Undo this action: the branch, staged changes and files go back to this moment"
            onClick={(e) => {
              e.stopPropagation();
              void restore(entry.id);
            }}
          >
            <Undo2 size={11} />
            <span>Undo this</span>
          </button>
        </div>
      )}
    </div>
  );
}

export function RecoveryWorkspace() {
  const snapshots = useActionStore((s) => s.snapshots);
  const snapshotId = useActionStore((s) => s.snapshotId);
  const files = useActionStore((s) => s.snapshotFiles);
  const selectedFile = useActionStore((s) => s.snapshotFile);
  const diffDoc = useActionStore((s) => s.snapshotDiff);
  const busy = useActionStore((s) => s.busy);
  const codeFontSize = useRepoStore((s) => s.codeFontSize);
  const { createRecoveryPoint, restore, selectSnapshotFile } = useActionStore.getState();

  const [label, setLabel] = useState('');
  const [hunkIdx, setHunkIdx] = useState(0);
  const [hunkSeq, setHunkSeq] = useState(0);
  const [expandedFolds, setExpandedFolds] = useState<string[]>([]);
  const goToHunk = (index: number) => {
    setHunkIdx(index);
    setHunkSeq((n) => n + 1);
  };
  useEffect(() => {
    goToHunk(0);
    setExpandedFolds([]);
  }, [diffDoc?.path, snapshotId]);

  const create = () => {
    void createRecoveryPoint(label);
    setLabel('');
  };

  return (
    <section
      className="dl-stash-workspace"
      style={{ '--jb-code-font-size': `${codeFontSize}px` } as CSSProperties}
    >
      <aside className="dl-stash-list-col">
        <div className="dl-stash-create-box">
          <span style={{ fontSize: 12, fontWeight: 600 }}>Recovery</span>
          <span style={{ fontSize: 11.5, color: 'var(--jb-text-muted)', lineHeight: 1.45 }}>
            DiffLoom saves your work before every action that could lose it. Kept for 30 days, on this
            computer only.
          </span>
          <div style={{ display: 'flex', gap: 5 }}>
            <div className="dl-filter-wrap" style={{ flex: 1 }}>
              <input
                className="dl-filter-input"
                placeholder="Save the current state as…"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && !busy && create()}
              />
            </div>
            <button type="button" className="dl-icon-btn primary" disabled={busy} onClick={create}>
              <Plus size={13} />
              <span>Save</span>
            </button>
          </div>
        </div>
        <div className="dl-stash-entries">
          {snapshots.map((s) => (
            <SnapshotCard key={s.id} entry={s} isSelected={s.id === snapshotId} />
          ))}
        </div>
      </aside>

      <div className="dl-stash-detail-col">
        {files.length === 0 ? (
          <div className="dl-center-state">
            {snapshots.length === 0 ? (
              <>
                <History size={28} style={{ color: 'var(--jb-text-dim)' }} />
                <p>
                  Nothing to recover yet. Entries appear here when you revert, reset, rebase, pull or
                  commit.
                </p>
              </>
            ) : (
              <p>Your files are the same now as they were then.</p>
            )}
          </div>
        ) : (
          <>
            <div className="dl-stash-files-panel">
              <div className="dl-inspector-files-head">
                <span>Different now ({files.length})</span>
              </div>
              <div className="dl-inspector-files-list">
                {files.map((file) => {
                  const effect = EFFECT[file.status];
                  return (
                    <div
                      key={file.path}
                      className={`dl-commit-file-row ${selectedFile === file.path ? 'selected' : ''}`}
                      title={effect?.label}
                      onClick={() => void selectSnapshotFile(file.path)}
                    >
                      <span className={`dl-status-letter status-${file.status}`}>
                        {effect?.letter ?? 'M'}
                      </span>
                      <span className="dl-commit-file-path">{file.path}</span>
                      <button
                        type="button"
                        className="dl-icon-btn secondary"
                        style={{ height: 20, padding: '0 7px', fontSize: 11, marginLeft: 'auto' }}
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation();
                          void restore(snapshotId!, [file.path]);
                        }}
                      >
                        <RotateCcw size={11} />
                        <span>{file.status === 'added' ? 'Remove' : 'Restore'}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="dl-stash-diff-panel">
              {!diffDoc ? null : diffDoc.kind === 'binary' ? (
                <div className="dl-center-state">
                  <FileArchive size={28} style={{ color: 'var(--jb-text-dim)' }} />
                  <p>
                    Binary file ({diffDoc.leftSize} B then, {diffDoc.rightSize} B now)
                  </p>
                </div>
              ) : (
                <>
                  <div className="dl-log-diff-bar">
                    <div className="dl-diff-path-group">
                      <FileDiff size={13} style={{ flexShrink: 0 }} />
                      <span className="dl-diff-path">{diffDoc.path}</span>
                    </div>
                  </div>
                  <SideBySideDiff
                    diffDoc={diffDoc}
                    activeHunkIndex={hunkIdx}
                    hunkNavSeq={hunkSeq}
                    hasUnsavedChanges={false}
                    collapseUnchanged
                    expandedFoldIds={expandedFolds}
                    codeFontSize={codeFontSize}
                    leftHeaderLabel="Saved then"
                    rightHeaderLabel="Now"
                    onChangeRightContent={() => {}}
                    onSave={() => {}}
                    onSelectHunk={goToHunk}
                    onStepHunk={(delta) =>
                      goToHunk((hunkIdx + delta + diffDoc.hunks.length) % Math.max(1, diffDoc.hunks.length))
                    }
                    onToggleHunkStage={() => {}}
                    onExpandFoldRegion={(id) => setExpandedFolds((prev) => [...prev, id])}
                  />
                </>
              )}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
