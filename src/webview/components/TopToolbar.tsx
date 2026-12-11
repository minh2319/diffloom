import {
  Archive,
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronDown,
  ExternalLink,
  FileDiff,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  History,
  Loader2,
  Monitor,
  Moon,
  PanelLeft,
  RefreshCw,
  Sun,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { describeShortcut } from '../lib/platform';
import { useActionStore } from '../store/actionStore';
import { useRepoStore } from '../store/repoStore';
import { BranchMenu } from './BranchMenu';

const TABS = [
  { id: 'diff', label: 'Diff', Icon: FileDiff },
  { id: 'log', label: 'Git Log', Icon: GitCommitHorizontal },
  { id: 'stash', label: 'Stash', Icon: Archive },
  { id: 'recovery', label: 'Recovery', Icon: History },
] as const;

export function TopToolbar({ compact = false }: { compact?: boolean }) {
  const repos = useRepoStore((s) => s.repos);
  const activeRepoRoot = useRepoStore((s) => s.activeRepoRoot);
  const status = useRepoStore((s) => s.status);
  const selectedPath = useRepoStore((s) => s.selectedPath);
  const diffDoc = useRepoStore((s) => s.diffDoc);
  const activeHunkIndex = useRepoStore((s) => s.activeHunkIndex);
  const remoteBusy = useRepoStore((s) => s.remoteBusy);
  const activeTab = useRepoStore((s) => s.activeTab);
  const themePreference = useRepoStore((s) => s.themePreference);

  const selectRepo = useRepoStore((s) => s.selectRepo);
  const setActiveTab = useRepoStore((s) => s.setActiveTab);
  const setThemePreference = useRepoStore((s) => s.setThemePreference);
  const openGitLogPanel = useRepoStore((s) => s.openGitLogPanel);
  const openStashPanel = useRepoStore((s) => s.openStashPanel);
  const refreshStatus = useRepoStore((s) => s.refreshStatus);
  const openActiveInEditor = useRepoStore((s) => s.openActiveInEditor);
  const revealSidebar = useRepoStore((s) => s.revealSidebar);
  const openFolder = useRepoStore((s) => s.openFolder);
  const loadBranches = useRepoStore((s) => s.loadBranches);
  const runFetch = useRepoStore((s) => s.runFetch);
  const openRecoveryPanel = useRepoStore((s) => s.openRecoveryPanel);
  const busy = useActionStore((s) => s.busy);
  const pull = useActionStore((s) => s.pull);
  const openPushDialog = useActionStore((s) => s.openPushDialog);

  const [branchMenuOpen, setBranchMenuOpen] = useState(false);
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!branchMenuOpen) {
      return;
    }
    const onPointerDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setBranchMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setBranchMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [branchMenuOpen]);

  // The highlight slides to the chosen tab, so it has to know where that tab is
  useLayoutEffect(() => {
    const tabs = tabsRef.current;
    if (!tabs) {
      return;
    }
    const place = () => {
      const active = tabs.querySelector<HTMLElement>('.dl-tab-btn.active');
      if (active) {
        tabs.style.setProperty('--tab-x', `${active.offsetLeft}px`);
        tabs.style.setProperty('--tab-width', `${active.offsetWidth}px`);
      }
    };
    place();
    // The tabs grow when the font arrives; only after that first layout may the highlight move
    const observer = new ResizeObserver(() => {
      place();
      tabs.dataset.placed = '';
    });
    observer.observe(tabs);
    return () => observer.disconnect();
  }, [activeTab]);

  const branch = status?.branch;

  const handleToggleBranchMenu = () => {
    const next = !branchMenuOpen;
    setBranchMenuOpen(next);
    if (next) {
      void loadBranches();
    }
  };

  return (
    <header className={`dl-toolbar ${compact ? 'compact' : ''}`}>
      {(remoteBusy !== null || busy) && <div className="dl-progress" role="progressbar" />}
      <div className="dl-toolbar-group" ref={popoverRef} style={{ flex: 1, minWidth: 0 }}>
        {!compact && (
          <button
            type="button"
            className="dl-icon-btn"
            style={{ padding: '0 7px' }}
            onClick={() => void revealSidebar()}
            title="Show Commit Changes sidebar"
          >
            <PanelLeft size={14} />
            <span>Changes</span>
          </button>
        )}

        {!compact && <span className="dl-brand">DiffLoom</span>}

        {!compact && (
          <div
            className="dl-tab-switch sliding"
            role="tablist"
            aria-label="Workspace view"
            ref={tabsRef}
          >
            {TABS.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={activeTab === id}
                className={`dl-tab-btn ${activeTab === id ? 'active' : ''}`}
                onClick={() => setActiveTab(id)}
              >
                <Icon size={12} />
                <span>{label}</span>
              </button>
            ))}
          </div>
        )}

        {repos.length > 1 ? (
          <select
            className="dl-select"
            value={activeRepoRoot ?? ''}
            onChange={(e) => void selectRepo(e.target.value)}
            aria-label="Repository"
            style={{ maxWidth: compact ? 110 : 180 }}
          >
            {repos.map((r) => (
              <option key={r.repoRoot} value={r.repoRoot}>
                {r.repoName}
              </option>
            ))}
          </select>
        ) : status && !compact ? (
          <span
            className="dl-repo-name"
            style={{ color: 'var(--jb-text-muted)', fontSize: 12.5, fontWeight: 500 }}
          >
            {status.repoName}
          </span>
        ) : null}

        {branch && (
          <button
            type="button"
            className={`dl-branch-pill ${branch.detached ? 'detached' : ''}`}
            onClick={(e) => {
              const pill = e.currentTarget.getBoundingClientRect();
              popoverRef.current?.style.setProperty('--popover-x', `${pill.left}px`);
              popoverRef.current?.style.setProperty('--popover-y', `${pill.bottom + 6}px`);
              handleToggleBranchMenu();
            }}
            style={{ minWidth: 0, maxWidth: compact ? '100%' : 280 }}
            title={
              branch.upstream
                ? `Tracking ${branch.upstream} (↑${branch.ahead} ↓${branch.behind}) — click to switch or create branch`
                : branch.unborn
                  ? 'New repository (no commits yet)'
                  : `${branch.name} — click to switch or create branch`
            }
          >
            <GitBranch size={13} style={{ flexShrink: 0 }} />
            <span
              style={{
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {branch.name}
            </span>
            {(branch.ahead > 0 || branch.behind > 0) && (
              <span className="dl-ab-badge">
                {branch.ahead > 0 ? `↑${branch.ahead}` : ''}
                {branch.ahead > 0 && branch.behind > 0 ? ' ' : ''}
                {branch.behind > 0 ? `↓${branch.behind}` : ''}
              </span>
            )}
            <ChevronDown size={13} style={{ flexShrink: 0 }} />
          </button>
        )}

        {branchMenuOpen && <BranchMenu onClose={() => setBranchMenuOpen(false)} />}
      </div>

      <div
        className="dl-toolbar-group dl-toolbar-actions"
        style={{ flexShrink: 0, gap: compact ? 2 : 7 }}
      >
        {activeRepoRoot && (
          <>
            <button
              type="button"
              className="dl-icon-btn"
              style={compact ? { padding: '0 4px' } : undefined}
              disabled={remoteBusy !== null}
              onClick={() => void runFetch()}
              title="Fetch from remote (git fetch --prune)"
            >
              {remoteBusy === 'fetch' ? (
                <Loader2 size={13} className="dl-spin" />
              ) : (
                <RefreshCw size={13} />
              )}
              {!compact && <span>Fetch</span>}
            </button>
            <button
              type="button"
              className="dl-icon-btn"
              style={compact ? { padding: '0 4px' } : undefined}
              disabled={remoteBusy !== null}
              onClick={() => void pull()}
              title="Pull from remote (git pull)"
            >
              {remoteBusy === 'pull' ? (
                <Loader2 size={13} className="dl-spin" />
              ) : (
                <ArrowDownToLine size={13} />
              )}
              {!compact && <span>Pull</span>}
            </button>
            <button
              type="button"
              className="dl-icon-btn"
              style={compact ? { padding: '0 4px' } : undefined}
              disabled={remoteBusy !== null}
              onClick={() => void openPushDialog()}
              title="Review and push commits"
            >
              {remoteBusy === 'push' ? (
                <Loader2 size={13} className="dl-spin" />
              ) : (
                <ArrowUpFromLine size={13} />
              )}
              {!compact && <span>Push</span>}
            </button>
            {compact && (
              <>
                <button
                  type="button"
                  className="dl-icon-btn"
                  style={{ padding: '0 4px' }}
                  onClick={() => void openGitLogPanel()}
                  title="Open Git Log & Branch Graph"
                >
                  <GitCommitHorizontal size={13} />
                </button>
                <button
                  type="button"
                  className="dl-icon-btn"
                  style={{ padding: '0 4px' }}
                  onClick={() => void openStashPanel()}
                  title="Open Stash / Shelf Manager"
                >
                  <Archive size={13} />
                </button>
                <button
                  type="button"
                  className="dl-icon-btn"
                  style={{ padding: '0 4px' }}
                  onClick={() => void openRecoveryPanel()}
                  title="Open Recovery: undo reverts, resets, rebases and more"
                >
                  <History size={13} />
                </button>
              </>
            )}
          </>
        )}

        {!compact && selectedPath && (
          <button
            type="button"
            className="dl-icon-btn"
            onClick={() => {
              const targetLine = diffDoc?.hunks[activeHunkIndex]?.rightStart ?? 0;
              void openActiveInEditor(targetLine);
            }}
            title="Open file in host editor at current hunk"
          >
            <ExternalLink size={13} />
            <span>Open in Editor</span>
          </button>
        )}
        {!compact && (
          <button
            type="button"
            className="dl-icon-btn"
            style={{ padding: '0 6px' }}
            onClick={() => {
              const next =
                themePreference === 'auto'
                  ? 'light'
                  : themePreference === 'light'
                    ? 'dark'
                    : 'auto';
              setThemePreference(next);
            }}
            title={`Theme: ${themePreference} (click to cycle Auto / Light / Dark)`}
          >
            {themePreference === 'light' ? (
              <Sun size={13} />
            ) : themePreference === 'dark' ? (
              <Moon size={13} />
            ) : (
              <Monitor size={13} />
            )}
          </button>
        )}
        <button
          type="button"
          className="dl-icon-btn"
          style={compact ? { padding: '0 4px' } : undefined}
          onClick={() => void refreshStatus(true)}
          disabled={!activeRepoRoot}
          title={`Refresh Git status (F5 / ${describeShortcut('Mod+R')})`}
        >
          <RefreshCw size={13} />
        </button>
        {repos.length === 0 && (
          <button type="button" className="dl-icon-btn primary" onClick={() => void openFolder()}>
            <FolderOpen size={13} />
            {!compact && <span>Open Folder</span>}
          </button>
        )}
      </div>
    </header>
  );
}
