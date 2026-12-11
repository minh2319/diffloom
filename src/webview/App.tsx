import { FolderOpen, Undo2, X } from 'lucide-react';
import { lazy, useEffect } from 'react';
import { ActionDialogs } from './components/ActionDialogs';
import { CommitSidebar } from './components/CommitSidebar';
import { LoadBoundary } from './components/LoadBoundary';
import { OperationBanner } from './components/OperationBanner';
import { TopToolbar } from './components/TopToolbar';
import { useActionStore } from './store/actionStore';
import { useRepoStore, type WebviewSurface } from './store/repoStore';

// Loaded when first shown: the commit view never needs them, and they bring the whole editor along
const DiffWorkspace = lazy(() =>
  import('./components/diff/DiffWorkspace').then((m) => ({ default: m.DiffWorkspace })),
);
const GitLogWorkspace = lazy(() =>
  import('./components/log/GitLogWorkspace').then((m) => ({ default: m.GitLogWorkspace })),
);
const RecoveryWorkspace = lazy(() =>
  import('./components/recovery/RecoveryWorkspace').then((m) => ({ default: m.RecoveryWorkspace })),
);
const StashWorkspace = lazy(() =>
  import('./components/stash/StashWorkspace').then((m) => ({ default: m.StashWorkspace })),
);

export function App({ surface = 'diff' }: { surface?: WebviewSurface }) {
  const setSurface = useRepoStore((s) => s.setSurface);
  const activeTab = useRepoStore((s) => s.activeTab);
  const themePreference = useRepoStore((s) => s.themePreference);
  const init = useRepoStore((s) => s.init);
  const repos = useRepoStore((s) => s.repos);
  const loadingRepos = useRepoStore((s) => s.loadingRepos);
  const error = useRepoStore((s) => s.error);
  const pendingSwitchPath = useRepoStore((s) => s.pendingSwitchPath);
  const pendingSwitchRepo = useRepoStore((s) => s.pendingSwitchRepo);
  const pendingCompareLeave = useRepoStore((s) => s.pendingCompareLeave);
  const undo = useActionStore((s) => s.undo);
  const hasUnsavedChanges = useRepoStore((s) => s.hasUnsavedChanges);
  const selectedCommitFile = useRepoStore((s) => s.selectedCommitFile);
  const saveConflictPath = useRepoStore((s) => s.saveConflictPath);
  const selectedPath = useRepoStore((s) => s.selectedPath);
  const toast = useRepoStore((s) => s.toast);

  const confirmSwitchFile = useRepoStore((s) => s.confirmSwitchFile);
  const resolveSaveConflict = useRepoStore((s) => s.resolveSaveConflict);
  const refreshStatus = useRepoStore((s) => s.refreshStatus);
  const stepHunk = useRepoStore((s) => s.stepHunk);
  const openFolder = useRepoStore((s) => s.openFolder);
  const dismissToast = useRepoStore((s) => s.dismissToast);

  useEffect(() => {
    setSurface(surface);
    void init();
  }, [surface, setSurface, init]);

  // Sync JetBrains Dark / Light theme automatically with IDE host theme (or manual override)
  useEffect(() => {
    const applyTheme = () => {
      if (themePreference === 'light' || themePreference === 'dark') {
        document.documentElement.dataset.theme = themePreference;
        return;
      }
      const isHostLight =
        document.body.classList.contains('vscode-light') ||
        document.body.classList.contains('vscode-high-contrast-light');
      document.documentElement.dataset.theme = isHostLight ? 'light' : 'dark';
    };
    applyTheme();
    const observer = new MutationObserver(applyTheme);
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, [themePreference]);

  // Auto-dismiss non-error toasts
  useEffect(() => {
    if (!toast || toast.kind === 'error') {
      return;
    }
    const timer = window.setTimeout(() => dismissToast(), toast.undo ? 12000 : 3200);
    return () => window.clearTimeout(timer);
  }, [toast, dismissToast]);

  // Global keyboard shortcuts (Cmd+R / F5 refresh, F7 / Shift+F7 hunk jump)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        void refreshStatus(true, false);
      } else if (e.key === 'F5') {
        e.preventDefault();
        void refreshStatus(true, false);
      } else if (surface === 'diff' && activeTab === 'diff' && e.key === 'F7') {
        e.preventDefault();
        stepHunk(e.shiftKey ? -1 : 1, true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [surface, activeTab, refreshStatus, stepHunk]);

  const isSidebar = surface === 'sidebar';
  const switchTarget = pendingCompareLeave
    ? pendingCompareLeave.target
    : pendingSwitchRepo
    ? (repos.find((r) => r.repoRoot === pendingSwitchRepo)?.repoName ?? pendingSwitchRepo)
    : pendingSwitchPath;
  const unsavedPath = hasUnsavedChanges && !pendingCompareLeave ? selectedPath : selectedCommitFile?.path;

  return (
    <div className={`dl-shell ${isSidebar ? 'sidebar' : ''}`}>
      <TopToolbar compact={isSidebar} />
      <OperationBanner compact={isSidebar} />

      {loadingRepos ? (
        <div className="dl-center-state">
          <p>Detecting Git repositories in workspace…</p>
        </div>
      ) : repos.length === 0 ? (
        <div className="dl-center-state">
          <h3>{error ? 'DiffLoom could not read your repositories' : 'No Git repository detected'}</h3>
          <p>
            {error ??
              'Open a workspace folder containing a Git repository to inspect changes with DiffLoom.'}
          </p>
          <button type="button" className="dl-icon-btn primary" onClick={() => void openFolder()}>
            <FolderOpen size={14} />
            <span>Open Folder</span>
          </button>
        </div>
      ) : isSidebar ? (
        <main className="dl-main">
          <CommitSidebar fullWidth />
        </main>
      ) : (
        <main className="dl-main">
          <LoadBoundary key={activeTab}>
            {activeTab === 'log' ? (
              <GitLogWorkspace />
            ) : activeTab === 'recovery' ? (
              <RecoveryWorkspace />
            ) : activeTab === 'stash' ? (
              <StashWorkspace />
            ) : (
              <DiffWorkspace />
            )}
          </LoadBoundary>
        </main>
      )}

      {!isSidebar && switchTarget && (
        <div className="dl-modal-backdrop">
          <div className="dl-modal" role="dialog" aria-modal="true" aria-label="Unsaved changes">
            <h4>Unsaved changes</h4>
            <p>
              You have unsaved edits in <code>{unsavedPath}</code>. Save them before switching to{' '}
              <code>{switchTarget}</code>?
            </p>
            <div className="dl-modal-actions">
              <button
                type="button"
                className="dl-icon-btn"
                onClick={() => void confirmSwitchFile('cancel')}
              >
                Cancel
              </button>
              <button
                type="button"
                className="dl-icon-btn danger"
                onClick={() => void confirmSwitchFile('discard')}
              >
                Discard
              </button>
              <button
                type="button"
                className="dl-icon-btn primary"
                onClick={() => void confirmSwitchFile('save')}
              >
                Save &amp; Switch
              </button>
            </div>
          </div>
        </div>
      )}

      {!isSidebar && saveConflictPath && (
        <div className="dl-modal-backdrop">
          <div className="dl-modal" role="dialog" aria-modal="true" aria-label="File changed on disk">
            <h4>File changed on disk</h4>
            <p>
              <code>{saveConflictPath}</code> was changed by another program after you opened it. Saving
              would overwrite those changes.
            </p>
            <div className="dl-modal-actions">
              <button
                type="button"
                className="dl-icon-btn"
                onClick={() => void resolveSaveConflict('cancel')}
              >
                Keep Editing
              </button>
              <button
                type="button"
                className="dl-icon-btn danger"
                onClick={() => void resolveSaveConflict('reload')}
              >
                Discard Mine &amp; Reload
              </button>
              <button
                type="button"
                className="dl-icon-btn danger"
                onClick={() => void resolveSaveConflict('overwrite')}
              >
                Overwrite
              </button>
            </div>
          </div>
        </div>
      )}

      <ActionDialogs />

      {toast && (
        <div key={toast.id} className={`dl-toast ${toast.kind}`} role="status">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontWeight: 500 }}>{toast.text}</div>
            {toast.detail && (
              <div
                style={{
                  marginTop: 4,
                  fontSize: 12,
                  color: 'var(--jb-text-muted)',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {toast.detail}
              </div>
            )}
          </div>
          {toast.undo && (
            <button
              type="button"
              className="dl-icon-btn secondary"
              style={{ height: 22, padding: '0 8px' }}
              onClick={() => void undo(toast.undo!)}
            >
              <Undo2 size={12} />
              <span>Undo</span>
            </button>
          )}
          <button
            type="button"
            className="dl-icon-btn"
            style={{ padding: 2, height: 22 }}
            onClick={dismissToast}
            aria-label="Dismiss notification"
          >
            <X size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
