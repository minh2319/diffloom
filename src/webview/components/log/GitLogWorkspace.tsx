import {
  ArrowDown,
  ArrowUp,
  Code,
  Copy,
  FileArchive,
  FileCode2,
  History,
  FileDiff,
  FoldVertical,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequestArrow,
  ListOrdered,
  Loader2,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Tag,
  UnfoldVertical,
  User,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  computeCommitGraphLayout,
  GRAPH_LANE_COLORS,
  type GraphRowLayout,
} from '../../../shared/gitGraph';
import type { CommitFileChange, DisplayStatus, GitLogCommit, RebasePlanItem } from '../../../shared/protocol';
import { useRepoStore } from '../../store/repoStore';
import { ContextMenu, type ContextMenuItem } from '../ContextMenu';
import { SideBySideDiff } from '../diff/SideBySideDiff';
import { InteractiveRebaseModal } from './InteractiveRebaseModal';

const ROW_HEIGHT = 28;
const LANE_STEP = 14;
const OVERSCAN = 14;

const STATUS_LETTER: Record<DisplayStatus, string> = {
  modified: 'M',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  untracked: '?',
  conflicted: '!',
};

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

function laneX(lane: number): number {
  return 10 + lane * LANE_STEP;
}

function edgePath(x1: number, y1: number, x2: number, y2: number): string {
  if (x1 === x2) {
    return `M ${x1} ${y1} L ${x2} ${y2}`;
  }
  const midY = (y1 + y2) / 2;
  return `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
}

function GraphCell({
  row,
  isHead,
  svgWidth,
}: {
  row: GraphRowLayout;
  isHead: boolean;
  svgWidth: number;
}) {
  const cy = ROW_HEIGHT / 2;
  const cx = laneX(row.lane);
  const nodeColor = GRAPH_LANE_COLORS[row.colorIndex % GRAPH_LANE_COLORS.length];

  return (
    <svg
      className="dl-log-graph-svg"
      width={svgWidth}
      height={ROW_HEIGHT}
      viewBox={`0 0 ${svgWidth} ${ROW_HEIGHT}`}
    >
      {row.passThrough.map((e, i) => (
        <path
          key={`pt-${i}`}
          d={edgePath(laneX(e.fromLane), 0, laneX(e.toLane), ROW_HEIGHT)}
          stroke={GRAPH_LANE_COLORS[e.colorIndex % GRAPH_LANE_COLORS.length]}
          strokeWidth={1.7}
          fill="none"
          strokeOpacity={0.82}
        />
      ))}
      {row.topEdges.map((e, i) => (
        <path
          key={`top-${i}`}
          d={edgePath(laneX(e.fromLane), 0, laneX(e.toLane), cy)}
          stroke={GRAPH_LANE_COLORS[e.colorIndex % GRAPH_LANE_COLORS.length]}
          strokeWidth={1.7}
          fill="none"
          strokeOpacity={0.9}
        />
      ))}
      {row.bottomEdges.map((e, i) => (
        <path
          key={`bot-${i}`}
          d={edgePath(laneX(e.fromLane), cy, laneX(e.toLane), ROW_HEIGHT)}
          stroke={GRAPH_LANE_COLORS[e.colorIndex % GRAPH_LANE_COLORS.length]}
          strokeWidth={1.7}
          fill="none"
          strokeOpacity={0.9}
        />
      ))}
      {isHead ? (
        <>
          <circle cx={cx} cy={cy} r={5.2} fill="var(--jb-canvas)" stroke={nodeColor} strokeWidth={2} />
          <circle cx={cx} cy={cy} r={2.2} fill={nodeColor} />
        </>
      ) : (
        <circle cx={cx} cy={cy} r={3.6} fill={nodeColor} stroke="var(--jb-canvas)" strokeWidth={1.2} />
      )}
    </svg>
  );
}

export function GitLogWorkspace() {
  const logCommits = useRepoStore((s) => s.logCommits);
  const logHasMore = useRepoStore((s) => s.logHasMore);
  const logLoading = useRepoStore((s) => s.logLoading);
  const logQuery = useRepoStore((s) => s.logQuery);
  const branches = useRepoStore((s) => s.branches);
  const selectedCommitHash = useRepoStore((s) => s.selectedCommitHash);
  const commitDetail = useRepoStore((s) => s.commitDetail);
  const commitDetailLoading = useRepoStore((s) => s.commitDetailLoading);
  const selectedCommitFile = useRepoStore((s) => s.selectedCommitFile);
  const commitDiffMode = useRepoStore((s) => s.commitDiffMode);
  const commitDiffDoc = useRepoStore((s) => s.commitDiffDoc);
  const commitDiffLoading = useRepoStore((s) => s.commitDiffLoading);
  const logActionBusy = useRepoStore((s) => s.logActionBusy);
  const codeFontSize = useRepoStore((s) => s.codeFontSize);

  const loadGitLog = useRepoStore((s) => s.loadGitLog);
  const setLogQuery = useRepoStore((s) => s.setLogQuery);
  const selectCommit = useRepoStore((s) => s.selectCommit);
  const selectCommitFile = useRepoStore((s) => s.selectCommitFile);
  const closeCommitDiff = useRepoStore((s) => s.closeCommitDiff);
  const runCommitAction = useRepoStore((s) => s.runCommitAction);
  const createBranchAtCommit = useRepoStore((s) => s.createBranchAtCommit);
  const saveCompareLocalContent = useRepoStore((s) => s.saveCompareLocalContent);
  const getRebasePlan = useRepoStore((s) => s.getRebasePlan);
  const runInteractiveRebase = useRepoStore((s) => s.runInteractiveRebase);
  const showToast = useRepoStore((s) => s.showToast);

  // Debounced local filter inputs
  const [searchInput, setSearchInput] = useState(logQuery.search ?? '');
  const [authorInput, setAuthorInput] = useState(logQuery.author ?? '');
  const [pathInput, setPathInput] = useState(logQuery.path ?? '');
  const [contentInput, setContentInput] = useState(logQuery.content ?? '');

  // Keep local pathInput synced when opened via "Show File History"
  useEffect(() => {
    setPathInput(logQuery.path ?? '');
  }, [logQuery.path]);

  useEffect(() => {
    const t = window.setTimeout(() => {
      if (
        searchInput !== (logQuery.search ?? '') ||
        authorInput !== (logQuery.author ?? '') ||
        pathInput !== (logQuery.path ?? '') ||
        contentInput !== (logQuery.content ?? '')
      ) {
        setLogQuery({
          search: searchInput,
          author: authorInput,
          path: pathInput,
          content: contentInput,
        });
      }
    }, 240);
    return () => window.clearTimeout(t);
  }, [searchInput, authorInput, pathInput, contentInput, logQuery, setLogQuery]);

  // Virtual scrolling state
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(500);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    setViewportHeight(el.clientHeight || 500);
    const ro = new ResizeObserver(() => {
      setViewportHeight(el.clientHeight || 500);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const graphRows = useMemo(() => computeCommitGraphLayout(logCommits), [logCommits]);
  const maxVisibleLanes = useMemo(
    () => Math.min(12, Math.max(2, ...graphRows.map((r) => r.laneCount))),
    [graphRows],
  );
  const graphColWidth = Math.max(40, 14 + maxVisibleLanes * LANE_STEP);

  const startIndex = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const visibleCount = Math.ceil(viewportHeight / ROW_HEIGHT) + OVERSCAN * 2;
  const endIndex = Math.min(logCommits.length, startIndex + visibleCount);
  const totalHeight = logCommits.length * ROW_HEIGHT;

  // Embedded diff local controls
  const [diffHunkIdx, setDiffHunkIdx] = useState(0);
  const [diffHunkSeq, setDiffHunkSeq] = useState(0);
  const [diffCollapse, setDiffCollapse] = useState(false);
  const [diffExpandedFolds, setDiffExpandedFolds] = useState<string[]>([]);
  const compareDirty = useRepoStore((s) => s.compareDirty);
  const setCompareDraft = useRepoStore((s) => s.setCompareDraft);
  const markCompareDirty = useRepoStore((s) => s.markCompareDirty);

  useEffect(() => {
    setDiffHunkIdx(0);
    setDiffHunkSeq((n) => n + 1);
    setDiffExpandedFolds([]);
  }, [commitDiffDoc?.path, commitDiffMode, commitDetail?.hash]);

  // Context menu & action modals
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    items: ContextMenuItem[];
  } | null>(null);
  const [confirmHardReset, setConfirmHardReset] = useState<GitLogCommit | null>(null);
  const [branchModalCommit, setBranchModalCommit] = useState<GitLogCommit | null>(null);
  const [newBranchName, setNewBranchName] = useState('');
  const [rebaseModal, setRebaseModal] = useState<{
    ontoHash: string;
    ontoShortHash: string;
    items: RebasePlanItem[];
  } | null>(null);

  const openInteractiveRebase = async (commit: GitLogCommit) => {
    try {
      const plan = await getRebasePlan(commit.hash);
      if (plan.length === 0) {
        showToast(
          'info',
          `No commits between ${commit.shortHash} and HEAD to rebase (pick an older ancestor commit).`,
        );
        return;
      }
      setRebaseModal({ ontoHash: commit.hash, ontoShortHash: commit.shortHash, items: plan });
    } catch (err) {
      showToast('error', `Could not load rebase plan: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const openCommitContextMenu = (commit: GitLogCommit, x: number, y: number) => {
    const items: ContextMenuItem[] = [
      {
        type: 'item',
        id: 'interactive-rebase',
        label: 'Interactive Rebase from Here…',
        icon: <ListOrdered size={13} style={{ color: 'var(--jb-amber)' }} />,
        disabled: logActionBusy,
        onSelect: () => void openInteractiveRebase(commit),
      },
      {
        type: 'item',
        id: 'cherry-pick',
        label: 'Cherry-Pick Commit',
        icon: <GitPullRequestArrow size={13} style={{ color: 'var(--jb-status-added)' }} />,
        disabled: logActionBusy,
        onSelect: () => void runCommitAction('cherryPick', commit.hash),
      },
      {
        type: 'item',
        id: 'revert-commit',
        label: 'Revert Commit',
        icon: <RotateCcw size={13} />,
        disabled: logActionBusy,
        onSelect: () => void runCommitAction('revert', commit.hash),
      },
      {
        type: 'item',
        id: 'new-branch',
        label: 'New Branch from Here…',
        icon: <GitBranch size={13} style={{ color: 'var(--jb-status-modified)' }} />,
        disabled: logActionBusy,
        onSelect: () => {
          setNewBranchName('');
          setBranchModalCommit(commit);
        },
      },
      {
        type: 'item',
        id: 'checkout-commit',
        label: 'Checkout Commit (Detached)',
        icon: <GitCommitHorizontal size={13} />,
        disabled: logActionBusy,
        onSelect: () => void runCommitAction('checkout', commit.hash),
      },
      { type: 'separator', id: 'sep-reset' },
      {
        type: 'item',
        id: 'reset-soft',
        label: 'Reset Branch Here (Soft)',
        icon: <RotateCcw size={13} />,
        disabled: logActionBusy,
        onSelect: () => void runCommitAction('resetSoft', commit.hash),
      },
      {
        type: 'item',
        id: 'reset-mixed',
        label: 'Reset Branch Here (Mixed)',
        icon: <RotateCcw size={13} />,
        disabled: logActionBusy,
        onSelect: () => void runCommitAction('resetMixed', commit.hash),
      },
      {
        type: 'item',
        id: 'reset-hard',
        label: 'Reset Branch Here (Hard)…',
        icon: <RotateCcw size={13} />,
        danger: true,
        disabled: logActionBusy,
        onSelect: () => setConfirmHardReset(commit),
      },
      { type: 'separator', id: 'sep-copy' },
      {
        type: 'item',
        id: 'copy-hash',
        label: `Copy Hash (${commit.shortHash})`,
        icon: <Copy size={13} />,
        onSelect: () => {
          void copyText(commit.hash).then(() => showToast('info', `Copied ${commit.shortHash}`));
        },
      },
      {
        type: 'item',
        id: 'copy-subject',
        label: 'Copy Commit Subject',
        icon: <Copy size={13} />,
        onSelect: () => {
          void copyText(commit.subject).then(() => showToast('info', 'Copied commit subject'));
        },
      },
    ];
    setContextMenu({ x, y, items });
  };

  const openFileContextMenu = (file: CommitFileChange, x: number, y: number) => {
    const items: ContextMenuItem[] = [
      {
        type: 'item',
        id: 'show-commit-diff',
        label: 'Show Commit Diff',
        icon: <FileDiff size={13} />,
        onSelect: () => void selectCommitFile(file, 'commit'),
      },
      {
        type: 'item',
        id: 'compare-local',
        label: 'Compare with Local Working Tree',
        icon: <GitCommitHorizontal size={13} style={{ color: 'var(--jb-status-modified)' }} />,
        onSelect: () => void selectCommitFile(file, 'compareLocal'),
      },
      { type: 'separator', id: 'sep-fcopy' },
      {
        type: 'item',
        id: 'copy-path',
        label: 'Copy Relative Path',
        icon: <Copy size={13} />,
        onSelect: () => {
          void copyText(file.path).then(() => showToast('info', 'Copied relative path'));
        },
      },
    ];
    setContextMenu({ x, y, items });
  };

  const { lines } = logQuery;
  const hasActiveFilters = Boolean(
    lines ||
    searchInput.trim() ||
      authorInput.trim() ||
      pathInput.trim() ||
      contentInput ||
      logQuery.sinceDays ||
      (logQuery.branch && logQuery.branch !== '--all'),
  );

  const localBranches = useMemo(() => branches.filter((b) => !b.remote), [branches]);
  const remoteBranches = useMemo(() => branches.filter((b) => b.remote), [branches]);

  const totalDiffHunks = commitDiffDoc?.hunks.length ?? 0;
  const stepDiffHunk = (delta: 1 | -1) => {
    if (totalDiffHunks === 0) {
      return;
    }
    setDiffHunkIdx((cur) => (cur + delta + totalDiffHunks) % totalDiffHunks);
    setDiffHunkSeq((n) => n + 1);
  };

  return (
    <section
      className="dl-log-workspace"
      style={{ '--jb-code-font-size': `${codeFontSize}px` } as CSSProperties}
    >
      {/* IntelliJ-style Git Log Filter Bar */}
      <div className="dl-log-filters">
        <div className="dl-filter-wrap" style={{ flex: 1.4, minWidth: 160 }}>
          <Search size={12} style={{ color: 'var(--jb-text-dim)', flexShrink: 0 }} />
          <input
            className="dl-filter-input"
            placeholder="Text or commit hash…"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
        </div>

        {lines ? (
          <div
            className="dl-filter-wrap dl-lines-chip"
            title={`Only commits that changed these lines of ${lines.path}`}
          >
            <History size={12} />
            <span>
              {lines.start === lines.end ? `Line ${lines.start}` : `Lines ${lines.start}–${lines.end}`} of{' '}
              {lines.path.split('/').pop()}
            </span>
            <button type="button" aria-label="Show all commits" onClick={() => setLogQuery({ lines: undefined })}>
              <X size={12} />
            </button>
          </div>
        ) : (
          <select
            className="dl-select"
            value={logQuery.branch ?? '--all'}
            onChange={(e) => setLogQuery({ branch: e.target.value })}
            aria-label="Filter by branch"
            style={{ maxWidth: 190 }}
          >
            <option value="--all">All Branches</option>
            {localBranches.length > 0 && (
              <optgroup label="Local">
                {localBranches.map((b) => (
                  <option key={`l-${b.name}`} value={b.name}>
                    {b.name}
                  </option>
                ))}
              </optgroup>
            )}
            {remoteBranches.length > 0 && (
              <optgroup label="Remote">
                {remoteBranches.map((b) => (
                  <option key={`r-${b.name}`} value={b.name}>
                    {b.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        )}

        <div className="dl-filter-wrap" style={{ width: 140, flex: '0 1 150px' }}>
          <User size={12} style={{ color: 'var(--jb-text-dim)', flexShrink: 0 }} />
          <input
            className="dl-filter-input"
            placeholder="Author…"
            value={authorInput}
            onChange={(e) => setAuthorInput(e.target.value)}
          />
        </div>

        {!lines && (
          <>
            <div className="dl-filter-wrap" style={{ width: 160, flex: '0 1 180px' }}>
              <FileCode2 size={12} style={{ color: 'var(--jb-text-dim)', flexShrink: 0 }} />
              <input
                className="dl-filter-input"
                placeholder="Path…"
                value={pathInput}
                onChange={(e) => setPathInput(e.target.value)}
              />
            </div>

            <div className="dl-filter-wrap" style={{ width: 170, flex: '0 1 190px' }}>
              <Code size={12} style={{ color: 'var(--jb-text-dim)', flexShrink: 0 }} />
              <input
                className="dl-filter-input"
                placeholder="Added or removed code…"
                title="Find the commits that added or removed this exact text"
                value={contentInput}
                onChange={(e) => setContentInput(e.target.value)}
              />
            </div>
          </>
        )}

        <select
          className="dl-select"
          value={logQuery.sinceDays ?? 0}
          onChange={(e) => setLogQuery({ sinceDays: Number(e.target.value) })}
          aria-label="Filter by date"
        >
          <option value={0}>Any Time</option>
          <option value={1}>Last 24 Hours</option>
          <option value={7}>Last 7 Days</option>
          <option value={30}>Last 30 Days</option>
          <option value={365}>Last Year</option>
        </select>

        {hasActiveFilters && (
          <button
            type="button"
            className="dl-icon-btn"
            title="Clear all filters"
            onClick={() => {
              setSearchInput('');
              setAuthorInput('');
              setPathInput('');
              setContentInput('');
              setLogQuery({
                lines: undefined,
                search: '',
                branch: '--all',
                author: '',
                path: '',
                content: '',
                sinceDays: 0,
              });
            }}
          >
            <X size={13} />
            <span>Clear</span>
          </button>
        )}

        <button
          type="button"
          className="dl-icon-btn"
          disabled={logLoading}
          onClick={() => void loadGitLog(true)}
          title="Refresh Git Log"
        >
          {logLoading ? <Loader2 size={13} className="dl-spin" /> : <RefreshCw size={13} />}
        </button>
      </div>

      {/* Main Split: Top (Graph + Commit Inspector) and Optional Bottom (Commit Side-by-Side Diff) */}
      <div className="dl-log-body">
        <div className={`dl-log-upper ${selectedCommitFile ? 'with-diff' : ''}`}>
          {/* Virtualized Swim-Lane Graph Table */}
          <div className="dl-log-table-col">
            <div className="dl-log-table-head">
              <span style={{ width: graphColWidth, flexShrink: 0 }}>Graph</span>
              <span style={{ flex: 1, minWidth: 0 }}>Commit</span>
              <span className="dl-log-col-author">Author</span>
              <span className="dl-log-col-date">Date</span>
              <span className="dl-log-col-hash">Hash</span>
            </div>

            <div
              ref={scrollRef}
              className="dl-log-scroll"
              onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
            >
              {logCommits.length === 0 && !logLoading ? (
                <div className="dl-center-state">
                  <p>No commits match the current filters.</p>
                </div>
              ) : (
                <div style={{ height: totalHeight + (logHasMore ? 40 : 8), position: 'relative' }}>
                  {logCommits.slice(startIndex, endIndex).map((commit, offset) => {
                    const idx = startIndex + offset;
                    const rowLayout = graphRows[idx];
                    const isSelected = commit.hash === selectedCommitHash;
                    const isHead = commit.refs.some((r) => r.isHead);

                    return (
                      <div
                        key={commit.hash}
                        className={`dl-log-row ${isSelected ? 'selected' : ''}`}
                        style={{ top: idx * ROW_HEIGHT, height: ROW_HEIGHT }}
                        onClick={() => void selectCommit(commit.hash)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          void selectCommit(commit.hash);
                          openCommitContextMenu(commit, e.clientX, e.clientY);
                        }}
                      >
                        <div className="dl-log-graph-cell" style={{ width: graphColWidth }}>
                          {rowLayout && (
                            <GraphCell
                              row={rowLayout}
                              isHead={isHead}
                              svgWidth={graphColWidth}
                            />
                          )}
                        </div>

                        <div className="dl-log-subject-cell">
                          {commit.refs.map((ref) => (
                            <span
                              key={`${ref.kind}-${ref.name}`}
                              className={`dl-ref-chip ${ref.kind} ${ref.isHead ? 'is-head' : ''}`}
                              title={ref.name}
                            >
                              {ref.kind === 'tag' && <Tag size={10} />}
                              <span>{ref.name}</span>
                            </span>
                          ))}
                          <span className="dl-log-subject" title={commit.subject}>
                            {commit.subject}
                          </span>
                        </div>

                        <span className="dl-log-col-author" title={commit.authorName}>
                          {commit.authorName}
                        </span>
                        <span className="dl-log-col-date" title={commit.dateIso}>
                          {commit.relativeDate}
                        </span>
                        <span className="dl-log-col-hash">{commit.shortHash}</span>
                      </div>
                    );
                  })}

                  {logHasMore && (
                    <div
                      className="dl-log-load-more"
                      style={{ top: totalHeight + 4 }}
                    >
                      <button
                        type="button"
                        className="dl-icon-btn secondary"
                        disabled={logLoading}
                        onClick={() => void loadGitLog(false)}
                      >
                        {logLoading ? (
                          <>
                            <Loader2 size={12} className="dl-spin" />
                            <span>Loading…</span>
                          </>
                        ) : (
                          <span>Load More Commits</span>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Right Inspector: Commit Details + Changed Files */}
          <aside className="dl-log-inspector">
            {commitDetailLoading && !commitDetail ? (
              <div className="dl-center-state">
                <Loader2 size={16} className="dl-spin" />
              </div>
            ) : !commitDetail ? (
              <div className="dl-center-state">
                <p>Select a commit to inspect its message and changed files.</p>
              </div>
            ) : (
              <>
                <div className="dl-commit-meta-card">
                  <div className="dl-commit-meta-subject">{commitDetail.subject}</div>
                  {commitDetail.body && (
                    <pre className="dl-commit-meta-body">{commitDetail.body}</pre>
                  )}
                  <div className="dl-commit-meta-row">
                    <span>
                      <strong>{commitDetail.authorName}</strong>{' '}
                      <span style={{ color: 'var(--jb-text-dim)' }}>
                        &lt;{commitDetail.authorEmail}&gt;
                      </span>
                    </span>
                    <span style={{ color: 'var(--jb-text-dim)' }}>
                      {commitDetail.dateIso.replace('T', ' ').slice(0, 19)}
                    </span>
                  </div>
                  <div className="dl-commit-meta-row" style={{ marginTop: 4 }}>
                    <button
                      type="button"
                      className="dl-hash-pill"
                      title="Copy full commit SHA"
                      onClick={() =>
                        void copyText(commitDetail.hash).then(() =>
                          showToast('info', `Copied ${commitDetail.shortHash}`),
                        )
                      }
                    >
                      <Copy size={11} />
                      <span>{commitDetail.shortHash}</span>
                    </button>
                    {commitDetail.parents.length > 0 && (
                      <span className="dl-parents-row">
                        Parents:{' '}
                        {commitDetail.parents.map((p) => (
                          <button
                            key={p}
                            type="button"
                            className="dl-parent-link"
                            onClick={() => void selectCommit(p)}
                          >
                            {p.slice(0, 7)}
                          </button>
                        ))}
                      </span>
                    )}
                  </div>
                </div>

                <div className="dl-inspector-files-head">
                  <span>
                    Changed Files ({commitDetail.files.length})
                  </span>
                  <span className="dl-hint" style={{ color: 'var(--jb-text-dim)', fontWeight: 400 }}>
                    Click for diff · Right-click for actions
                  </span>
                </div>

                <div className="dl-inspector-files-list">
                  {commitDetail.files.length === 0 ? (
                    <div style={{ padding: 14, color: 'var(--jb-text-dim)', fontSize: 12 }}>
                      No file changes recorded.
                    </div>
                  ) : (
                    commitDetail.files.map((file) => {
                      const isFileSelected = selectedCommitFile?.path === file.path;
                      return (
                        <div
                          key={`${file.status}-${file.path}`}
                          className={`dl-commit-file-row ${isFileSelected ? 'selected' : ''}`}
                          title={file.origPath ? `${file.origPath} → ${file.path}` : file.path}
                          onClick={() => void selectCommitFile(file, 'commit')}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            openFileContextMenu(file, e.clientX, e.clientY);
                          }}
                        >
                          <span className={`dl-status-letter status-${file.status}`}>
                            {STATUS_LETTER[file.status]}
                          </span>
                          <span className={`dl-commit-file-path status-${file.status}`}>
                            {file.path}
                          </span>
                          <span className="dl-commit-file-stats">
                            {file.additions > 0 && (
                              <span className="dl-stat-add">+{file.additions}</span>
                            )}
                            {file.deletions > 0 && (
                              <span className="dl-stat-del">-{file.deletions}</span>
                            )}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </aside>
        </div>

        {/* Embedded Side-by-Side Diff Drawer for Selected Commit File */}
        {selectedCommitFile && commitDetail && (
          <div className="dl-log-diff-drawer">
            <div className="dl-log-diff-bar">
              <div className="dl-diff-path-group">
                <FileDiff size={13} style={{ color: 'var(--jb-status-modified)', flexShrink: 0 }} />
                <span className="dl-diff-path">{selectedCommitFile.path}</span>
                <div className="dl-tab-switch" style={{ marginLeft: 6 }}>
                  <button
                    type="button"
                    className={`dl-tab-btn ${commitDiffMode === 'commit' ? 'active' : ''}`}
                    onClick={() => void selectCommitFile(selectedCommitFile, 'commit')}
                  >
                    Commit Diff
                  </button>
                  <button
                    type="button"
                    className={`dl-tab-btn ${commitDiffMode === 'compareLocal' ? 'active' : ''}`}
                    onClick={() => void selectCommitFile(selectedCommitFile, 'compareLocal')}
                  >
                    Compare with Local
                  </button>
                </div>
              </div>

              <div className="dl-diff-controls">
                {commitDiffDoc?.kind === 'text' && (
                  <>
                    <button
                      type="button"
                      className="dl-icon-btn"
                      disabled={totalDiffHunks === 0}
                      onClick={() => stepDiffHunk(-1)}
                      title="Previous change"
                      style={{ padding: '0 5px' }}
                    >
                      <ArrowUp size={13} />
                    </button>
                    <span className="dl-hunk-counter">
                      {totalDiffHunks > 0 ? `${diffHunkIdx + 1}/${totalDiffHunks}` : '0'}
                    </span>
                    <button
                      type="button"
                      className="dl-icon-btn"
                      disabled={totalDiffHunks === 0}
                      onClick={() => stepDiffHunk(1)}
                      title="Next change"
                      style={{ padding: '0 5px' }}
                    >
                      <ArrowDown size={13} />
                    </button>
                    <button
                      type="button"
                      className={`dl-icon-btn ${diffCollapse ? 'active' : ''}`}
                      onClick={() => setDiffCollapse((v) => !v)}
                      title={diffCollapse ? 'Expand unchanged lines' : 'Collapse unchanged lines'}
                      style={{ padding: '0 6px' }}
                    >
                      {diffCollapse ? <UnfoldVertical size={13} /> : <FoldVertical size={13} />}
                    </button>
                    {commitDiffMode === 'compareLocal' && commitDiffDoc.editable && (
                      <button
                        type="button"
                        className={`dl-icon-btn ${compareDirty ? 'primary' : 'secondary'}`}
                        disabled={!compareDirty}
                        onClick={() => void saveCompareLocalContent()}
                      >
                        <Save size={12} />
                        <span>{compareDirty ? 'Save' : 'Saved'}</span>
                      </button>
                    )}
                  </>
                )}

                <button
                  type="button"
                  className="dl-icon-btn"
                  onClick={closeCommitDiff}
                  title="Close diff preview"
                  style={{ padding: '0 5px' }}
                >
                  <X size={13} />
                </button>
              </div>
            </div>

            {commitDiffLoading ? (
              <div className="dl-center-state">
                <Loader2 size={16} className="dl-spin" />
              </div>
            ) : !commitDiffDoc ? null : commitDiffDoc.kind === 'binary' ? (
              <div className="dl-center-state">
                <FileArchive size={28} style={{ color: 'var(--jb-text-dim)' }} />
                <p>Binary file ({commitDiffDoc.leftSize} B → {commitDiffDoc.rightSize} B)</p>
              </div>
            ) : (
              <SideBySideDiff
                diffDoc={commitDiffDoc}
                activeHunkIndex={diffHunkIdx}
                hunkNavSeq={diffHunkSeq}
                hasUnsavedChanges={compareDirty}
                collapseUnchanged={diffCollapse}
                expandedFoldIds={diffExpandedFolds}
                codeFontSize={codeFontSize}
                leftHeaderLabel={
                  commitDiffMode === 'compareLocal'
                    ? `Commit ${commitDetail.shortHash}`
                    : commitDetail.parents[0]
                      ? `Parent ${commitDetail.parents[0].slice(0, 7)}`
                      : 'Empty (Initial Commit)'
                }
                rightHeaderLabel={
                  commitDiffMode === 'compareLocal'
                    ? 'Working Tree (Local)'
                    : `Commit ${commitDetail.shortHash}`
                }
                onEditStart={markCompareDirty}
                onChangeRightContent={setCompareDraft}
                onSave={() => void saveCompareLocalContent()}
                onSelectHunk={(idx) => {
                  setDiffHunkIdx(idx);
                  setDiffHunkSeq((n) => n + 1);
                }}
                onStepHunk={stepDiffHunk}
                onToggleHunkStage={() => {}}
                onExpandFoldRegion={(id) =>
                  setDiffExpandedFolds((prev) => (prev.includes(id) ? prev : [...prev, id]))
                }
              />
            )}
          </div>
        )}
      </div>

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextMenu.items}
          onClose={() => setContextMenu(null)}
        />
      )}

      {confirmHardReset && (
        <div className="dl-modal-backdrop" onClick={() => setConfirmHardReset(null)}>
          <div
            className="dl-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Hard reset confirmation"
            onClick={(e) => e.stopPropagation()}
          >
            <h4>Hard Reset to {confirmHardReset.shortHash}?</h4>
            <p>
              This discards all uncommitted changes and moves the current branch to{' '}
              <code>{confirmHardReset.shortHash}</code> ({confirmHardReset.subject}). You can undo it.
            </p>
            <div className="dl-modal-actions">
              <button
                type="button"
                className="dl-icon-btn secondary"
                onClick={() => setConfirmHardReset(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="dl-icon-btn danger active"
                onClick={() => {
                  const target = confirmHardReset;
                  setConfirmHardReset(null);
                  void runCommitAction('resetHard', target.hash);
                }}
              >
                Hard Reset
              </button>
            </div>
          </div>
        </div>
      )}

      {branchModalCommit && (
        <div className="dl-modal-backdrop" onClick={() => setBranchModalCommit(null)}>
          <div
            className="dl-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Create branch from commit"
            onClick={(e) => e.stopPropagation()}
          >
            <h4>New Branch from {branchModalCommit.shortHash}</h4>
            <p style={{ marginBottom: 10 }}>{branchModalCommit.subject}</p>
            <div className="dl-filter-wrap" style={{ marginBottom: 14 }}>
              <GitBranch size={12} style={{ color: 'var(--jb-text-dim)', flexShrink: 0 }} />
              <input
                className="dl-filter-input"
                placeholder="feat/my-branch"
                value={newBranchName}
                autoFocus
                onChange={(e) => setNewBranchName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && newBranchName.trim()) {
                    e.preventDefault();
                    const target = branchModalCommit;
                    const name = newBranchName.trim();
                    void createBranchAtCommit(name, target.hash).then((ok) => {
                      if (ok) {
                        setBranchModalCommit(null);
                      }
                    });
                  }
                }}
              />
            </div>
            <div className="dl-modal-actions">
              <button
                type="button"
                className="dl-icon-btn secondary"
                onClick={() => setBranchModalCommit(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="dl-icon-btn primary"
                disabled={!newBranchName.trim()}
                onClick={() => {
                  const target = branchModalCommit;
                  const name = newBranchName.trim();
                  void createBranchAtCommit(name, target.hash).then((ok) => {
                    if (ok) {
                      setBranchModalCommit(null);
                    }
                  });
                }}
              >
                Create &amp; Checkout
              </button>
            </div>
          </div>
        </div>
      )}

      {rebaseModal && (
        <InteractiveRebaseModal
          ontoShortHash={rebaseModal.ontoShortHash}
          initialItems={rebaseModal.items}
          busy={logActionBusy}
          onClose={() => setRebaseModal(null)}
          onStart={(items) => {
            const onto = rebaseModal.ontoHash;
            setRebaseModal(null);
            void runInteractiveRebase(onto, items);
          }}
        />
      )}
    </section>
  );
}
