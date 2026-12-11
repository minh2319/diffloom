import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Columns2,
  Copy,
  FileArchive,
  FoldVertical,
  Loader2,
  RotateCcw,
  Rows3,
  Save,
  UnfoldVertical,
  UserCheck,
} from 'lucide-react';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { describeShortcut } from '../../lib/platform';
import type { WhitespaceMode } from '../../../shared/protocol';
import { useActionStore } from '../../store/actionStore';
import { useRepoStore } from '../../store/repoStore';
import { ThreeWayMergeView } from '../merge/ThreeWayMergeView';
import { SideBySideDiff } from './SideBySideDiff';
import { UnifiedDiff } from './UnifiedDiff';

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const el = document.createElement('textarea');
    el.value = text;
    el.style.position = 'fixed';
    el.style.opacity = '0';
    document.body.appendChild(el);
    el.select();
    document.execCommand('copy');
    document.body.removeChild(el);
  }
}

export function DiffWorkspace() {
  const diffDoc = useRepoStore((s) => s.diffDoc);
  const mergeDoc = useRepoStore((s) => s.mergeDoc);
  const loadingDiff = useRepoStore((s) => s.loadingDiff);
  const hasUnsavedChanges = useRepoStore((s) => s.hasUnsavedChanges);
  const savingFile = useRepoStore((s) => s.savingFile);
  const viewMode = useRepoStore((s) => s.viewMode);
  const whitespaceMode = useRepoStore((s) => s.whitespaceMode);
  const activeHunkIndex = useRepoStore((s) => s.activeHunkIndex);
  const hunkNavSeq = useRepoStore((s) => s.hunkNavSeq);
  const collapseUnchanged = useRepoStore((s) => s.collapseUnchanged);
  const expandedFoldIds = useRepoStore((s) => s.expandedFoldIds);
  const codeFontSize = useRepoStore((s) => s.codeFontSize);
  const compareBranch = useRepoStore((s) => s.compareBranch);
  const branches = useRepoStore((s) => s.branches);
  const annotateEnabled = useRepoStore((s) => s.annotateEnabled);
  const blameLines = useRepoStore((s) => s.blameLines);
  const blameLoading = useRepoStore((s) => s.blameLoading);
  const status = useRepoStore((s) => s.status);

  const setViewMode = useRepoStore((s) => s.setViewMode);
  const setWhitespaceMode = useRepoStore((s) => s.setWhitespaceMode);
  const setCompareBranch = useRepoStore((s) => s.setCompareBranch);
  const loadBranches = useRepoStore((s) => s.loadBranches);
  const toggleAnnotate = useRepoStore((s) => s.toggleAnnotate);
  const openCommitInLog = useRepoStore((s) => s.openCommitInLog);
  const setActiveHunkIndex = useRepoStore((s) => s.setActiveHunkIndex);
  const stepHunk = useRepoStore((s) => s.stepHunk);
  const updateDraftContent = useRepoStore((s) => s.updateDraftContent);
  const markDraftDirty = useRepoStore((s) => s.markDraftDirty);
  const saveDraft = useRepoStore((s) => s.saveDraft);
  const discardActiveFile = useRepoStore((s) => s.discardActiveFile);
  const toggleHunkStage = useRepoStore((s) => s.toggleHunkStage);
  const applySelectedLines = useRepoStore((s) => s.applySelectedLines);
  const showLineHistory = useRepoStore((s) => s.showLineHistory);
  const openFixupDialog = useActionStore((s) => s.openFixupDialog);
  const setCollapseUnchanged = useRepoStore((s) => s.setCollapseUnchanged);
  const expandFoldRegion = useRepoStore((s) => s.expandFoldRegion);
  const adjustCodeFontSize = useRepoStore((s) => s.adjustCodeFontSize);

  const [confirmRevert, setConfirmRevert] = useState(false);
  const [copiedPath, setCopiedPath] = useState(false);

  useEffect(() => {
    setConfirmRevert(false);
    setCopiedPath(false);
  }, [diffDoc?.path]);

  const diffStats = useMemo(() => {
    if (!diffDoc || diffDoc.kind !== 'text') {
      return { added: 0, deleted: 0 };
    }
    let added = 0;
    let deleted = 0;
    for (const h of diffDoc.hunks) {
      added += Math.max(0, h.rightEnd - h.rightStart);
      deleted += Math.max(0, h.leftEnd - h.leftStart);
    }
    return { added, deleted };
  }, [diffDoc]);

  if (loadingDiff && !diffDoc && !mergeDoc) {
    return (
      <section className="dl-diff-workspace">
        <div className="dl-center-state">
          <p>Loading diff…</p>
        </div>
      </section>
    );
  }

  if (mergeDoc) {
    return <ThreeWayMergeView mergeDoc={mergeDoc} />;
  }

  if (!diffDoc) {
    return (
      <section className="dl-diff-workspace">
        <div className="dl-center-state">
          <h3>No file selected</h3>
          <p>
            {status && status.files.length === 0
              ? 'Your working tree is clean. Modify a file to see its diff here.'
              : 'Select a changed file on the left to inspect its diff, stage or revert individual hunks, or edit directly.'}
          </p>
        </div>
      </section>
    );
  }

  const totalHunks = diffDoc.hunks.length;
  const activeFileChange = status?.files.find((f) => f.path === diffDoc.path);
  const isDeleted = activeFileChange?.displayStatus === 'deleted';
  // Only then do the line numbers on the left stand for lines of the last commit
  const isInHead = !compareBranch && diffDoc.leftContent !== '';
  const displayPath = diffDoc.origPath ? `${diffDoc.origPath} → ${diffDoc.path}` : diffDoc.path;

  return (
    <section
      className="dl-diff-workspace"
      style={{ '--jb-code-font-size': `${codeFontSize}px` } as CSSProperties}
    >
      <div className="dl-diff-header">
        <div className="dl-diff-path-group" title={displayPath}>
          {hasUnsavedChanges && <span className="dl-dirty-dot" title="Unsaved changes" />}
          <span className="dl-diff-path">{displayPath}</span>
          <button
            type="button"
            className="dl-icon-btn"
            style={{ padding: '0 5px', height: 22 }}
            title="Copy file path"
            onClick={() => {
              void copyText(diffDoc.path).then(() => {
                setCopiedPath(true);
                window.setTimeout(() => setCopiedPath(false), 1500);
              });
            }}
          >
            {copiedPath ? <Check size={12} color="var(--jb-status-added)" /> : <Copy size={12} />}
          </button>

          {diffDoc.kind === 'text' && (diffStats.added > 0 || diffStats.deleted > 0) && (
            <span className="dl-diff-stats" title={`+${diffStats.added} / -${diffStats.deleted} lines`}>
              {diffStats.added > 0 && <span className="dl-stat-add">+{diffStats.added}</span>}
              {diffStats.deleted > 0 && <span className="dl-stat-del">-{diffStats.deleted}</span>}
            </span>
          )}
        </div>

        <div className="dl-diff-controls">
          {diffDoc.kind === 'text' && (
            <>
              <button
                type="button"
                className="dl-icon-btn"
                disabled={totalHunks === 0 && (status?.files.length ?? 0) <= 1}
                onClick={() => stepHunk(-1, true)}
                title="Previous change / file (Shift+F7)"
                style={{ padding: '0 5px' }}
              >
                <ArrowUp size={13} />
              </button>
              <span className="dl-hunk-counter">
                {totalHunks > 0 ? `${activeHunkIndex + 1}/${totalHunks}` : '0'}
              </span>
              <button
                type="button"
                className="dl-icon-btn"
                disabled={totalHunks === 0 && (status?.files.length ?? 0) <= 1}
                onClick={() => stepHunk(1, true)}
                title="Next change / file (F7)"
                style={{ padding: '0 5px' }}
              >
                <ArrowDown size={13} />
              </button>

              <span className="dl-vsep" />

              <button
                type="button"
                className={`dl-icon-btn ${viewMode === 'sideBySide' ? 'active' : ''}`}
                onClick={() => setViewMode('sideBySide')}
                title="Side-by-Side Diff"
                style={{ padding: '0 6px' }}
              >
                <Columns2 size={13} />
              </button>
              <button
                type="button"
                className={`dl-icon-btn ${viewMode === 'unified' ? 'active' : ''}`}
                onClick={() => setViewMode('unified')}
                title="Unified Diff"
                style={{ padding: '0 6px' }}
              >
                <Rows3 size={13} />
              </button>

              <button
                type="button"
                className={`dl-icon-btn ${collapseUnchanged ? 'active' : ''}`}
                onClick={() => setCollapseUnchanged(!collapseUnchanged)}
                title={
                  collapseUnchanged
                    ? 'Expand all unchanged code'
                    : 'Collapse unchanged regions'
                }
                style={{ padding: '0 6px' }}
              >
                {collapseUnchanged ? <UnfoldVertical size={13} /> : <FoldVertical size={13} />}
              </button>
              <button
                type="button"
                className={`dl-icon-btn ${annotateEnabled ? 'active' : ''}`}
                onClick={() => void toggleAnnotate()}
                title="Annotate with Git Blame (click any line to inspect commit in Git Log)"
                style={{ padding: '0 7px' }}
              >
                {blameLoading ? (
                  <Loader2 size={13} className="dl-spin" />
                ) : (
                  <UserCheck size={13} />
                )}
                <span>Blame</span>
              </button>

              <span className="dl-vsep" />

              <div className="dl-toolbar-group dl-font-size" style={{ gap: 2 }}>
                <button
                  type="button"
                  className="dl-icon-btn"
                  disabled={codeFontSize <= 11}
                  onClick={() => adjustCodeFontSize(-1)}
                  title="Decrease code font size"
                  style={{ padding: '0 5px', fontSize: 11.5 }}
                >
                  A-
                </button>
                <span className="dl-hunk-counter" style={{ minWidth: 30, textAlign: 'center' }}>
                  {codeFontSize}
                </span>
                <button
                  type="button"
                  className="dl-icon-btn"
                  disabled={codeFontSize >= 18}
                  onClick={() => adjustCodeFontSize(1)}
                  title="Increase code font size"
                  style={{ padding: '0 5px', fontSize: 11.5 }}
                >
                  A+
                </button>
              </div>

              <select
                className="dl-select"
                value={compareBranch ?? ''}
                onFocus={() => {
                  if (branches.length === 0) {
                    void loadBranches();
                  }
                }}
                onChange={(e) => void setCompareBranch(e.target.value || null)}
                aria-label="Compare against branch"
                title="Compare working file against HEAD or another branch"
                style={{ maxWidth: 148 }}
              >
                <option value="">vs HEAD</option>
                {branches.map((b) => (
                  <option key={`${b.remote ? 'r' : 'l'}-${b.name}`} value={b.name}>
                    vs {b.name}
                  </option>
                ))}
              </select>

              <select
                className="dl-select"
                value={whitespaceMode}
                onChange={(e) => void setWhitespaceMode(e.target.value as WhitespaceMode)}
                aria-label="Ignore Whitespace"
                title="Whitespace comparison mode"
              >
                <option value="none">WS: Exact</option>
                <option value="trim">WS: Trim</option>
                <option value="all">WS: Ignore</option>
              </select>

              {diffDoc.editable && (
                <button
                  type="button"
                  className={`dl-icon-btn ${hasUnsavedChanges ? 'primary' : ''}`}
                  disabled={!hasUnsavedChanges || savingFile}
                  onClick={() => void saveDraft()}
                  title={`Save changes to disk (${describeShortcut('Mod+S')})`}
                >
                  <Save size={13} />
                  <span>{savingFile ? 'Saving…' : hasUnsavedChanges ? 'Save' : 'Saved'}</span>
                </button>
              )}
            </>
          )}

          {!confirmRevert ? (
            <button
              type="button"
              className="dl-icon-btn danger"
              onClick={() => setConfirmRevert(true)}
              title={isDeleted ? 'Restore deleted file from HEAD' : 'Revert entire file'}
            >
              <RotateCcw size={13} />
              <span>{isDeleted ? 'Restore' : 'Revert'}</span>
            </button>
          ) : (
            <div className="dl-toolbar-group" style={{ gap: 4 }}>
              <button
                type="button"
                className="dl-icon-btn danger active"
                onClick={() => {
                  setConfirmRevert(false);
                  void discardActiveFile();
                }}
              >
                Confirm {isDeleted ? 'Restore' : 'Revert'}
              </button>
              <button
                type="button"
                className="dl-icon-btn secondary"
                onClick={() => setConfirmRevert(false)}
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {diffDoc.kind === 'text' && diffDoc.wordDiffSkipped && (
        <div className="dl-banner">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangle size={14} />
            Large file ({formatBytes(Math.max(diffDoc.leftSize, diffDoc.rightSize))}) — word-level
            highlights are paused to keep scrolling at 60fps.
          </span>
        </div>
      )}

      {diffDoc.unsupportedEncoding && (
        <div className="dl-banner">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangle size={14} />
            This file is not UTF-8, so some characters may look wrong here. It is read-only to avoid
            corrupting it; you can still stage or revert the whole file.
          </span>
        </div>
      )}

      {diffDoc.kind === 'binary' ? (
        <div className="dl-center-state">
          <FileArchive size={36} style={{ color: 'var(--jb-text-dim)' }} />
          <h3>Binary file</h3>
          <p>
            HEAD: {formatBytes(diffDoc.leftSize)} &nbsp;•&nbsp; Working Tree:{' '}
            {formatBytes(diffDoc.rightSize)}
          </p>
        </div>
      ) : viewMode === 'sideBySide' ? (
        <SideBySideDiff
          diffDoc={diffDoc}
          activeHunkIndex={activeHunkIndex}
          hunkNavSeq={hunkNavSeq}
          hasUnsavedChanges={hasUnsavedChanges}
          collapseUnchanged={collapseUnchanged}
          expandedFoldIds={expandedFoldIds}
          codeFontSize={codeFontSize}
          leftHeaderLabel={compareBranch ? `Branch: ${compareBranch}` : undefined}
          annotateEnabled={annotateEnabled}
          blameLines={blameLines}
          onClickBlameCommit={(hash) => void openCommitInLog(hash)}
          onChangeRightContent={updateDraftContent}
          onEditStart={markDraftDirty}
          onSave={() => void saveDraft()}
          onSelectHunk={setActiveHunkIndex}
          onStepHunk={(delta) => stepHunk(delta, true)}
          onToggleHunkStage={(idx, stage) => void toggleHunkStage(idx, stage)}
          onStageLines={(action, selection) => void applySelectedLines(action, selection)}
          onFixupLines={
            isInHead ? (selection) => void openFixupDialog(selection) : undefined
          }
          onShowLineHistory={isInHead ? showLineHistory : undefined}
          onExpandFoldRegion={expandFoldRegion}
        />
      ) : (
        <UnifiedDiff
          diffDoc={diffDoc}
          activeHunkIndex={activeHunkIndex}
          hunkNavSeq={hunkNavSeq}
          openFolds={collapseUnchanged ? expandedFoldIds : null}
          codeFontSize={codeFontSize}
          // Blame describes the saved file, so its lines do not fit an unsaved one
          blameLines={annotateEnabled && !hasUnsavedChanges ? blameLines : null}
          onOpenCommit={(hash) => void openCommitInLog(hash)}
          onChangeRightContent={updateDraftContent}
          onSave={() => void saveDraft()}
          canStage={!hasUnsavedChanges && !compareBranch && diffDoc.editable}
          onSelectHunk={setActiveHunkIndex}
          onToggleHunkStage={(idx, stage) => void toggleHunkStage(idx, stage)}
          onOpenFold={expandFoldRegion}
        />
      )}
    </section>
  );
}
