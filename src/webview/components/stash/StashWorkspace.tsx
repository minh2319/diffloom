import {
  Archive,
  ArrowDown,
  ArrowUp,
  Check,
  FileArchive,
  FileDiff,
  FoldVertical,
  GitBranch,
  Loader2,
  PackagePlus,
  Play,
  RefreshCw,
  Trash2,
  UnfoldVertical,
} from 'lucide-react';
import { useEffect, useState, type CSSProperties } from 'react';
import type { DisplayStatus, GitStashEntry } from '../../../shared/protocol';
import { useRepoStore } from '../../store/repoStore';
import { SideBySideDiff } from '../diff/SideBySideDiff';

const STATUS_LETTER: Record<DisplayStatus, string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  untracked: '?',
  conflicted: '!',
};

export function StashWorkspace() {
  const stashes = useRepoStore((s) => s.stashes);
  const stashesLoading = useRepoStore((s) => s.stashesLoading);
  const selectedStashRef = useRepoStore((s) => s.selectedStashRef);
  const stashFiles = useRepoStore((s) => s.stashFiles);
  const selectedStashFile = useRepoStore((s) => s.selectedStashFile);
  const stashDiffDoc = useRepoStore((s) => s.stashDiffDoc);
  const stashDiffLoading = useRepoStore((s) => s.stashDiffLoading);
  const stashBusy = useRepoStore((s) => s.stashBusy);
  const codeFontSize = useRepoStore((s) => s.codeFontSize);

  const loadStashes = useRepoStore((s) => s.loadStashes);
  const createStash = useRepoStore((s) => s.createStash);
  const selectStash = useRepoStore((s) => s.selectStash);
  const selectStashFile = useRepoStore((s) => s.selectStashFile);
  const applyStash = useRepoStore((s) => s.applyStash);
  const popStash = useRepoStore((s) => s.popStash);
  const dropStash = useRepoStore((s) => s.dropStash);

  const [newMessage, setNewMessage] = useState('');
  const [includeUntracked, setIncludeUntracked] = useState(true);
  const [confirmDrop, setConfirmDrop] = useState<GitStashEntry | null>(null);

  const [diffHunkIdx, setDiffHunkIdx] = useState(0);
  const [diffHunkSeq, setDiffHunkSeq] = useState(0);
  const [diffCollapse, setDiffCollapse] = useState(false);
  const [diffExpandedFolds, setDiffExpandedFolds] = useState<string[]>([]);

  useEffect(() => {
    setDiffHunkIdx(0);
    setDiffHunkSeq((n) => n + 1);
    setDiffExpandedFolds([]);
  }, [stashDiffDoc?.path, selectedStashRef]);

  const selectedEntry = stashes.find((s) => s.ref === selectedStashRef) ?? null;
  const totalHunks = stashDiffDoc?.hunks.length ?? 0;

  const stepHunk = (delta: 1 | -1) => {
    if (totalHunks === 0) {
      return;
    }
    setDiffHunkIdx((cur) => (cur + delta + totalHunks) % totalHunks);
    setDiffHunkSeq((n) => n + 1);
  };

  const handleCreate = async () => {
    const ok = await createStash(newMessage, includeUntracked);
    if (ok) {
      setNewMessage('');
    }
  };

  return (
    <section
      className="dl-stash-workspace"
      style={{ '--jb-code-font-size': `${codeFontSize}px` } as CSSProperties}
    >
      {/* Left: New Stash composer + Stash list */}
      <aside className="dl-stash-list-col">
        <div className="dl-stash-create-box">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--jb-text)' }}>
              Shelve / Stash Changes
            </span>
            <button
              type="button"
              className="dl-icon-btn"
              style={{ height: 22, padding: '0 5px' }}
              disabled={stashesLoading}
              onClick={() => void loadStashes()}
              title="Refresh stashes"
            >
              {stashesLoading ? <Loader2 size={12} className="dl-spin" /> : <RefreshCw size={12} />}
            </button>
          </div>

          <div className="dl-filter-wrap">
            <input
              className="dl-filter-input"
              placeholder="Stash name / note (optional)…"
              value={newMessage}
              onChange={(e) => setNewMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !stashBusy) {
                  e.preventDefault();
                  void handleCreate();
                }
              }}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
            <label className="dl-amend-label">
              <input
                type="checkbox"
                checked={includeUntracked}
                onChange={(e) => setIncludeUntracked(e.target.checked)}
              />
              <span>Include untracked</span>
            </label>
            <button
              type="button"
              className="dl-icon-btn primary"
              disabled={stashBusy}
              onClick={() => void handleCreate()}
            >
              <PackagePlus size={13} />
              <span>Stash</span>
            </button>
          </div>
        </div>

        <div className="dl-inspector-files-head">
          <span>Saved Stashes ({stashes.length})</span>
        </div>

        <div className="dl-stash-entries">
          {stashes.length === 0 && !stashesLoading ? (
            <div className="dl-center-state" style={{ padding: 18 }}>
              <Archive size={28} style={{ color: 'var(--jb-text-dim)' }} />
              <p style={{ fontSize: 12 }}>
                No stashes yet. Shelve work-in-progress changes above to keep your working tree clean.
              </p>
            </div>
          ) : (
            stashes.map((entry) => {
              const isSelected = entry.ref === selectedStashRef;
              return (
                <div
                  key={entry.ref}
                  className={`dl-stash-card ${isSelected ? 'selected' : ''}`}
                  onClick={() => void selectStash(entry.ref)}
                >
                  <div className="dl-stash-card-top">
                    <span className="dl-stash-ref">{entry.ref}</span>
                    {entry.branch && (
                      <span className="dl-ref-chip local">
                        <GitBranch size={9} />
                        <span>{entry.branch}</span>
                      </span>
                    )}
                    <span className="dl-stash-date">{entry.relativeDate}</span>
                  </div>
                  <div className="dl-stash-msg" title={entry.message}>
                    {entry.message}
                  </div>
                  <div className="dl-stash-card-actions">
                    <button
                      type="button"
                      className="dl-icon-btn secondary"
                      style={{ height: 22, padding: '0 7px', fontSize: 11 }}
                      disabled={stashBusy}
                      title="Apply stash without removing it from list"
                      onClick={(e) => {
                        e.stopPropagation();
                        void applyStash(entry.ref);
                      }}
                    >
                      <Check size={11} />
                      <span>Apply</span>
                    </button>
                    <button
                      type="button"
                      className="dl-icon-btn primary"
                      style={{ height: 22, padding: '0 7px', fontSize: 11 }}
                      disabled={stashBusy}
                      title="Apply stash and remove it from list"
                      onClick={(e) => {
                        e.stopPropagation();
                        void popStash(entry.ref);
                      }}
                    >
                      <Play size={11} />
                      <span>Pop</span>
                    </button>
                    <button
                      type="button"
                      className="dl-icon-btn danger"
                      style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                      disabled={stashBusy}
                      title="Permanently drop this stash"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDrop(entry);
                      }}
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Right: Files inside selected stash + Side-by-Side Diff */}
      <div className="dl-stash-detail-col">
        {!selectedEntry ? (
          <div className="dl-center-state">
            <Archive size={34} style={{ color: 'var(--jb-text-dim)' }} />
            <h3>No stash selected</h3>
            <p>Select a stash on the left to see its files and their diffs.</p>
          </div>
        ) : (
          <>
            <div className="dl-stash-files-panel">
              <div className="dl-inspector-files-head">
                <span>
                  {selectedEntry.ref}: {selectedEntry.message} ({stashFiles.length}{' '}
                  {stashFiles.length === 1 ? 'file' : 'files'})
                </span>
              </div>
              <div className="dl-inspector-files-list">
                {stashFiles.map((file) => {
                  const isFileSelected = selectedStashFile?.path === file.path;
                  return (
                    <div
                      key={`${file.status}-${file.path}`}
                      className={`dl-commit-file-row ${isFileSelected ? 'selected' : ''}`}
                      onClick={() => void selectStashFile(file)}
                    >
                      <span className={`dl-status-letter status-${file.status}`}>
                        {STATUS_LETTER[file.status]}
                      </span>
                      <span className={`dl-commit-file-path status-${file.status}`}>
                        {file.path}
                      </span>
                      <span className="dl-commit-file-stats">
                        {file.additions > 0 && <span className="dl-stat-add">+{file.additions}</span>}
                        {file.deletions > 0 && <span className="dl-stat-del">-{file.deletions}</span>}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="dl-stash-diff-panel">
              {selectedStashFile && (
                <div className="dl-log-diff-bar">
                  <div className="dl-diff-path-group">
                    <FileDiff size={13} style={{ color: 'var(--jb-status-modified)', flexShrink: 0 }} />
                    <span className="dl-diff-path">{selectedStashFile.path}</span>
                  </div>
                  {stashDiffDoc?.kind === 'text' && (
                    <div className="dl-diff-controls">
                      <button
                        type="button"
                        className="dl-icon-btn"
                        disabled={totalHunks === 0}
                        onClick={() => stepHunk(-1)}
                        style={{ padding: '0 5px' }}
                      >
                        <ArrowUp size={13} />
                      </button>
                      <span className="dl-hunk-counter">
                        {totalHunks > 0 ? `${diffHunkIdx + 1}/${totalHunks}` : '0'}
                      </span>
                      <button
                        type="button"
                        className="dl-icon-btn"
                        disabled={totalHunks === 0}
                        onClick={() => stepHunk(1)}
                        style={{ padding: '0 5px' }}
                      >
                        <ArrowDown size={13} />
                      </button>
                      <button
                        type="button"
                        className={`dl-icon-btn ${diffCollapse ? 'active' : ''}`}
                        onClick={() => setDiffCollapse((v) => !v)}
                        style={{ padding: '0 6px' }}
                      >
                        {diffCollapse ? <UnfoldVertical size={13} /> : <FoldVertical size={13} />}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {stashDiffLoading ? (
                <div className="dl-center-state">
                  <Loader2 size={16} className="dl-spin" />
                </div>
              ) : !stashDiffDoc ? (
                <div className="dl-center-state">
                  <p>Select a file above to inspect its stashed diff.</p>
                </div>
              ) : stashDiffDoc.kind === 'binary' ? (
                <div className="dl-center-state">
                  <FileArchive size={28} style={{ color: 'var(--jb-text-dim)' }} />
                  <p>Binary file ({stashDiffDoc.leftSize} B → {stashDiffDoc.rightSize} B)</p>
                </div>
              ) : (
                <SideBySideDiff
                  diffDoc={stashDiffDoc}
                  activeHunkIndex={diffHunkIdx}
                  hunkNavSeq={diffHunkSeq}
                  hasUnsavedChanges={false}
                  collapseUnchanged={diffCollapse}
                  expandedFoldIds={diffExpandedFolds}
                  codeFontSize={codeFontSize}
                  leftHeaderLabel={`Base (${selectedEntry.ref}^1)`}
                  rightHeaderLabel={`Stashed (${selectedEntry.ref})`}
                  onChangeRightContent={() => {}}
                  onSave={() => {}}
                  onSelectHunk={(idx) => {
                    setDiffHunkIdx(idx);
                    setDiffHunkSeq((n) => n + 1);
                  }}
                  onStepHunk={stepHunk}
                  onToggleHunkStage={() => {}}
                  onExpandFoldRegion={(id) =>
                    setDiffExpandedFolds((prev) => (prev.includes(id) ? prev : [...prev, id]))
                  }
                />
              )}
            </div>
          </>
        )}
      </div>

      {confirmDrop && (
        <div className="dl-modal-backdrop" onClick={() => setConfirmDrop(null)}>
          <div
            className="dl-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Drop stash confirmation"
            onClick={(e) => e.stopPropagation()}
          >
            <h4>Drop {confirmDrop.ref}?</h4>
            <p>
              Delete stash <code>{confirmDrop.ref}</code> ({confirmDrop.message})? You can undo this
              from Recovery.
            </p>
            <div className="dl-modal-actions">
              <button
                type="button"
                className="dl-icon-btn secondary"
                onClick={() => setConfirmDrop(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="dl-icon-btn danger active"
                onClick={() => {
                  const target = confirmDrop;
                  setConfirmDrop(null);
                  void dropStash(target.ref);
                }}
              >
                Drop Stash
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
