import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { EditorState } from '@codemirror/state';
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCheck,
  FileArchive,
  GitMerge,
  RotateCcw,
  Trash2,
  Undo2,
  Wand2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { describeShortcut } from '../../lib/platform';
import {
  acceptAllFromSide,
  applyAllNonConflicting,
  applyMergeHunkSide,
  hasConflictMarkers,
  isMergeHunkTrueConflictRemaining,
  remapMergeHunksForLineEdit,
  type MergeResolutionState,
} from '../../../shared/mergeEngine';
import type { MergeDocument, MergeHunk } from '../../../shared/protocol';
import {
  computeRibbonPath,
  isHunkVisible,
  mapScrollTop,
  type LineSpanBox,
  type ScrollAnchor,
} from '../../lib/diffGeometry';
import { loadMergeProgress, saveMergeProgress, type MergeProgress } from '../../lib/mergeProgress';
import { useRepoStore } from '../../store/repoStore';
import {
  jetbrainsEditorTheme,
  languageExtensionForPath,
  mergeDecorationsField,
  setMergeDecorationsEffect,
} from '../diff/cmExtensions';
import { MergeBridge, type VisibleMergeRibbon } from './MergeBridge';

const MERGE_BRIDGE_WIDTH = 48;

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function conflictCodeLabel(code: string): string {
  switch (code) {
    case 'UU':
      return 'Both Modified';
    case 'AA':
      return 'Both Added';
    case 'DD':
      return 'Both Deleted';
    case 'DU':
      return 'Deleted by Yours';
    case 'UD':
      return 'Deleted by Theirs';
    case 'AU':
      return 'Added by Yours';
    case 'UA':
      return 'Added by Theirs';
    default:
      return code || 'Unmerged';
  }
}

function measureRangeBox(view: EditorView, start: number, end: number): LineSpanBox {
  const doc = view.state.doc;
  const scrollTop = view.scrollDOM.scrollTop;
  if (doc.lines === 0) {
    return { top: 0, bottom: 0 };
  }
  if (start < end) {
    const firstLineNum = Math.max(1, Math.min(start + 1, doc.lines));
    const lastLineNum = Math.max(firstLineNum, Math.min(end, doc.lines));
    const topBlock = view.lineBlockAt(doc.line(firstLineNum).from);
    const botBlock = view.lineBlockAt(doc.line(lastLineNum).from);
    return {
      top: topBlock.top - scrollTop,
      bottom: botBlock.bottom - scrollTop,
    };
  }
  let y: number;
  if (start <= 0) {
    y = view.lineBlockAt(doc.line(1).from).top - scrollTop;
  } else if (start < doc.lines) {
    y = view.lineBlockAt(doc.line(start + 1).from).top - scrollTop;
  } else {
    y = view.lineBlockAt(doc.line(doc.lines).from).bottom - scrollTop;
  }
  return { top: y, bottom: y };
}

function buildPairAnchors(
  viewA: EditorView,
  viewB: EditorView,
  hunks: MergeHunk[],
  getRangeA: (h: MergeHunk) => [number, number],
  getRangeB: (h: MergeHunk) => [number, number],
): ScrollAnchor[] {
  const anchors: ScrollAnchor[] = [{ leftY: 0, rightY: 0 }];
  const lineTop = (view: EditorView, idx0: number): number => {
    const d = view.state.doc;
    if (idx0 <= 0) {
      return view.lineBlockAt(d.line(1).from).top;
    }
    if (idx0 < d.lines) {
      return view.lineBlockAt(d.line(idx0 + 1).from).top;
    }
    return view.lineBlockAt(d.line(d.lines).from).bottom;
  };

  for (const h of hunks) {
    const [a0, a1] = getRangeA(h);
    const [b0, b1] = getRangeB(h);
    anchors.push({ leftY: lineTop(viewA, a0), rightY: lineTop(viewB, b0) });
    anchors.push({ leftY: lineTop(viewA, a1), rightY: lineTop(viewB, b1) });
  }

  const docA = viewA.state.doc;
  const docB = viewB.state.doc;
  anchors.push({
    leftY: viewA.lineBlockAt(docA.line(docA.lines).from).bottom,
    rightY: viewB.lineBlockAt(docB.line(docB.lines).from).bottom,
  });
  return anchors;
}

function startingProgress(repoRoot: string | null, mergeDoc: MergeDocument): MergeProgress {
  return (
    (repoRoot ? loadMergeProgress(repoRoot, mergeDoc) : null) ?? {
      resolution: { resultContent: mergeDoc.initialResultContent, hunks: mergeDoc.hunks },
      undoStack: [],
    }
  );
}

export function ThreeWayMergeView({ mergeDoc }: { mergeDoc: MergeDocument }) {
  const codeFontSize = useRepoStore((s) => s.codeFontSize);
  const resolvingConflict = useRepoStore((s) => s.resolvingConflict);
  const adjustCodeFontSize = useRepoStore((s) => s.adjustCodeFontSize);
  const resolveMergeConflict = useRepoStore((s) => s.resolveMergeConflict);
  const resolveConflictUsingSide = useRepoStore((s) => s.resolveConflictUsingSide);
  const showToast = useRepoStore((s) => s.showToast);

  const repoRoot = useRepoStore((s) => s.activeRepoRoot);

  const [initialProgress] = useState(() => startingProgress(repoRoot, mergeDoc));
  const [resolution, setResolution] = useState(initialProgress.resolution);
  const [undoStack, setUndoStack] = useState(initialProgress.undoStack);
  const [activeHunkIndex, setActiveHunkIndex] = useState(0);
  const [confirmUnresolved, setConfirmUnresolved] = useState(false);

  const leftHostRef = useRef<HTMLDivElement | null>(null);
  const centerHostRef = useRef<HTMLDivElement | null>(null);
  const rightHostRef = useRef<HTMLDivElement | null>(null);

  const leftViewRef = useRef<EditorView | null>(null);
  const centerViewRef = useRef<EditorView | null>(null);
  const rightViewRef = useRef<EditorView | null>(null);

  const resolutionRef = useRef(resolution);
  resolutionRef.current = resolution;
  const activeHunkRef = useRef(activeHunkIndex);
  activeHunkRef.current = activeHunkIndex;

  const isProgrammaticCenterEditRef = useRef(false);
  const isSyncingScrollRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  const [leftRibbons, setLeftRibbons] = useState<VisibleMergeRibbon[]>([]);
  const [rightRibbons, setRightRibbons] = useState<VisibleMergeRibbon[]>([]);
  const [viewportHeight, setViewportHeight] = useState(500);

  // Reset resolution state whenever the active merge file changes
  useEffect(() => {
    const progress = startingProgress(repoRoot, mergeDoc);
    setResolution(progress.resolution);
    setUndoStack(progress.undoStack);
    const firstConflictIdx = progress.resolution.hunks.findIndex(isMergeHunkTrueConflictRemaining);
    setActiveHunkIndex(firstConflictIdx >= 0 ? firstConflictIdx : 0);
    setConfirmUnresolved(false);
  }, [repoRoot, mergeDoc]);

  // mergeDoc is left out of the deps on purpose: right after it changes, resolution still belongs
  // to the previous conflict. The reset above then updates resolution and runs this again.
  useEffect(() => {
    if (repoRoot) {
      saveMergeProgress(repoRoot, mergeDoc, { resolution, undoStack });
    }
  }, [resolution, undoStack]);

  const remainingConflicts = useMemo(
    () => resolution.hunks.filter(isMergeHunkTrueConflictRemaining).length,
    [resolution.hunks],
  );

  const nonConflictingPending = useMemo(
    () =>
      resolution.hunks.filter(
        (h) =>
          h.kind !== 'conflict' && (h.leftState === 'pending' || h.rightState === 'pending'),
      ).length,
    [resolution.hunks],
  );

  const scheduleRibbonUpdate = useCallback(() => {
    if (rafRef.current !== null) {
      return;
    }
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      const leftView = leftViewRef.current;
      const centerView = centerViewRef.current;
      const rightView = rightViewRef.current;
      if (!leftView || !centerView || !rightView) {
        return;
      }

      const vh = centerView.scrollDOM.clientHeight || leftView.scrollDOM.clientHeight;
      setViewportHeight(vh);

      const hunks = resolutionRef.current.hunks;
      const activeIdx = activeHunkRef.current;
      const nextLeft: VisibleMergeRibbon[] = [];
      const nextRight: VisibleMergeRibbon[] = [];

      for (let i = 0; i < hunks.length; i++) {
        const h = hunks[i];
        const centerBox = measureRangeBox(centerView, h.resultStart, h.resultEnd);

        if (h.kind === 'conflict' || h.kind === 'left' || h.kind === 'both-same') {
          const leftBox = measureRangeBox(leftView, h.leftStart, h.leftEnd);
          if (isHunkVisible(leftBox, centerBox, vh, 60)) {
            nextLeft.push({
              hunkId: h.id,
              hunkIndex: i,
              kind: h.kind,
              sideState: h.leftState,
              path: computeRibbonPath(leftBox, centerBox, MERGE_BRIDGE_WIDTH),
              buttonTop: Math.min(leftBox.top, centerBox.top) + 2,
              active: i === activeIdx,
            });
          }
        }

        if (h.kind === 'conflict' || h.kind === 'right' || h.kind === 'both-same') {
          const rightBox = measureRangeBox(rightView, h.rightStart, h.rightEnd);
          if (isHunkVisible(centerBox, rightBox, vh, 60)) {
            nextRight.push({
              hunkId: h.id,
              hunkIndex: i,
              kind: h.kind,
              sideState: h.rightState,
              path: computeRibbonPath(centerBox, rightBox, MERGE_BRIDGE_WIDTH),
              buttonTop: Math.min(centerBox.top, rightBox.top) + 2,
              active: i === activeIdx,
            });
          }
        }
      }

      setLeftRibbons(nextLeft);
      setRightRibbons(nextRight);
    });
  }, []);

  const syncCenterEditorDoc = useCallback((nextContent: string) => {
    const centerView = centerViewRef.current;
    if (!centerView) {
      return;
    }
    if (centerView.state.doc.toString() === nextContent) {
      return;
    }
    isProgrammaticCenterEditRef.current = true;
    try {
      centerView.dispatch({
        changes: { from: 0, to: centerView.state.doc.length, insert: nextContent },
      });
    } finally {
      isProgrammaticCenterEditRef.current = false;
    }
  }, []);

  const commitResolutionTransition = useCallback(
    (next: MergeResolutionState) => {
      setUndoStack((prev) => [...prev.slice(-39), resolutionRef.current]);
      setResolution(next);
      syncCenterEditorDoc(next.resultContent);
    },
    [syncCenterEditorDoc],
  );

  const handleHunkSideAction = useCallback(
    (hunkId: number, side: 'left' | 'right', action: 'accept' | 'ignore') => {
      const next = applyMergeHunkSide(mergeDoc, resolutionRef.current, hunkId, side, action);
      commitResolutionTransition(next);
    },
    [mergeDoc, commitResolutionTransition],
  );

  const handleApplyNonConflicting = useCallback(() => {
    const { next, appliedCount } = applyAllNonConflicting(mergeDoc, resolutionRef.current);
    if (appliedCount === 0) {
      showToast('info', 'No pending non-conflicting changes left');
      return;
    }
    commitResolutionTransition(next);
    showToast(
      'info',
      `Applied ${appliedCount} non-conflicting ${appliedCount === 1 ? 'change' : 'changes'}`,
    );
  }, [mergeDoc, commitResolutionTransition, showToast]);

  const handleAcceptAllSide = useCallback(
    (side: 'left' | 'right') => {
      const next = acceptAllFromSide(mergeDoc, resolutionRef.current, side);
      commitResolutionTransition(next);
    },
    [mergeDoc, commitResolutionTransition],
  );

  const handleUndoAction = useCallback(() => {
    setUndoStack((prev) => {
      if (prev.length === 0) {
        return prev;
      }
      const previous = prev[prev.length - 1];
      setResolution(previous);
      syncCenterEditorDoc(previous.resultContent);
      return prev.slice(0, -1);
    });
  }, [syncCenterEditorDoc]);

  const handleReset = useCallback(() => {
    const fresh: MergeResolutionState = {
      resultContent: mergeDoc.initialResultContent,
      hunks: mergeDoc.hunks,
    };
    commitResolutionTransition(fresh);
  }, [mergeDoc, commitResolutionTransition]);

  const scrollToHunk = useCallback(
    (idx: number) => {
      const hunks = resolutionRef.current.hunks;
      const hunk = hunks[idx];
      const centerView = centerViewRef.current;
      if (!hunk || !centerView) {
        return;
      }
      setActiveHunkIndex(idx);
      const lineNum = Math.max(1, Math.min(hunk.resultStart + 1, centerView.state.doc.lines));
      const pos = centerView.state.doc.line(lineNum).from;
      centerView.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
      scheduleRibbonUpdate();
    },
    [scheduleRibbonUpdate],
  );

  const stepHunk = useCallback(
    (delta: 1 | -1) => {
      const hunks = resolutionRef.current.hunks;
      if (hunks.length === 0) {
        return;
      }
      const nextIdx = (activeHunkRef.current + delta + hunks.length) % hunks.length;
      scrollToHunk(nextIdx);
    },
    [scrollToHunk],
  );

  const attemptApplyAndResolve = useCallback(() => {
    const content = centerViewRef.current?.state.doc.toString() ?? resolutionRef.current.resultContent;
    const unresolved = resolutionRef.current.hunks.filter(isMergeHunkTrueConflictRemaining).length;
    if (unresolved > 0 || hasConflictMarkers(content)) {
      setConfirmUnresolved(true);
      return;
    }
    void resolveMergeConflict(content, false);
  }, [resolveMergeConflict]);

  const stepRef = useRef(stepHunk);
  stepRef.current = stepHunk;
  const resolveRef = useRef(attemptApplyAndResolve);
  resolveRef.current = attemptApplyAndResolve;

  // Mount 3 CodeMirror editors for text conflicts
  useEffect(() => {
    if (mergeDoc.kind !== 'text') {
      return;
    }
    const leftHost = leftHostRef.current;
    const centerHost = centerHostRef.current;
    const rightHost = rightHostRef.current;
    if (!leftHost || !centerHost || !rightHost) {
      return;
    }

    const langExt = languageExtensionForPath(mergeDoc.path);
    const sharedKeymap = keymap.of([
      {
        key: 'Mod-s',
        run: () => {
          resolveRef.current();
          return true;
        },
      },
      {
        key: 'F7',
        run: () => {
          stepRef.current(1);
          return true;
        },
      },
      {
        key: 'Shift-F7',
        run: () => {
          stepRef.current(-1);
          return true;
        },
      },
    ]);

    const leftView = new EditorView({
      state: EditorState.create({
        doc: mergeDoc.leftContent,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          search({ top: true }),
          highlightSelectionMatches(),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          keymap.of([...searchKeymap, ...defaultKeymap]),
          sharedKeymap,
          jetbrainsEditorTheme,
          langExt,
          mergeDecorationsField,
        ],
      }),
      parent: leftHost,
    });

    const centerView = new EditorView({
      state: EditorState.create({
        doc: startingProgress(repoRoot, mergeDoc).resolution.resultContent,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          history(),
          search({ top: true }),
          highlightSelectionMatches(),
          keymap.of([...historyKeymap, ...searchKeymap, ...defaultKeymap]),
          sharedKeymap,
          jetbrainsEditorTheme,
          langExt,
          mergeDecorationsField,
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !isProgrammaticCenterEditRef.current) {
              const nextText = update.state.doc.toString();
              let remappedHunks = resolutionRef.current.hunks;
              update.changes.iterChanges((fromA, toA, fromB, toB) => {
                const startLine = update.startState.doc.lineAt(fromA).number - 1;
                const oldEndLine = update.startState.doc.lineAt(toA).number - 1;
                const newEndLine = update.state.doc.lineAt(toB).number - 1;
                remappedHunks = remapMergeHunksForLineEdit(
                  remappedHunks,
                  startLine,
                  oldEndLine,
                  newEndLine,
                );
              });
              setResolution({ resultContent: nextText, hunks: remappedHunks });
            }
            if (update.geometryChanged || update.viewportChanged) {
              scheduleRibbonUpdate();
            }
          }),
        ],
      }),
      parent: centerHost,
    });

    const rightView = new EditorView({
      state: EditorState.create({
        doc: mergeDoc.rightContent,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          search({ top: true }),
          highlightSelectionMatches(),
          EditorState.readOnly.of(true),
          EditorView.editable.of(false),
          keymap.of([...searchKeymap, ...defaultKeymap]),
          sharedKeymap,
          jetbrainsEditorTheme,
          langExt,
          mergeDecorationsField,
        ],
      }),
      parent: rightHost,
    });

    leftViewRef.current = leftView;
    centerViewRef.current = centerView;
    rightViewRef.current = rightView;

    const handleScroll = (source: 'left' | 'center' | 'right') => {
      scheduleRibbonUpdate();
      if (isSyncingScrollRef.current) {
        return;
      }
      isSyncingScrollRef.current = true;
      const hunks = resolutionRef.current.hunks;
      const leftCenterAnchors = buildPairAnchors(
        leftView,
        centerView,
        hunks,
        (h) => [h.leftStart, h.leftEnd],
        (h) => [h.resultStart, h.resultEnd],
      );
      const centerRightAnchors = buildPairAnchors(
        centerView,
        rightView,
        hunks,
        (h) => [h.resultStart, h.resultEnd],
        (h) => [h.rightStart, h.rightEnd],
      );

      const maxLeft = leftView.scrollDOM.scrollHeight - leftView.scrollDOM.clientHeight;
      const maxCenter = centerView.scrollDOM.scrollHeight - centerView.scrollDOM.clientHeight;
      const maxRight = rightView.scrollDOM.scrollHeight - rightView.scrollDOM.clientHeight;

      if (source === 'left') {
        const cTop = mapScrollTop(leftView.scrollDOM.scrollTop, leftCenterAnchors, 'leftToRight', maxCenter);
        centerView.scrollDOM.scrollTop = cTop;
        rightView.scrollDOM.scrollTop = mapScrollTop(cTop, centerRightAnchors, 'leftToRight', maxRight);
      } else if (source === 'center') {
        const cTop = centerView.scrollDOM.scrollTop;
        leftView.scrollDOM.scrollTop = mapScrollTop(cTop, leftCenterAnchors, 'rightToLeft', maxLeft);
        rightView.scrollDOM.scrollTop = mapScrollTop(cTop, centerRightAnchors, 'leftToRight', maxRight);
      } else {
        const cTop = mapScrollTop(rightView.scrollDOM.scrollTop, centerRightAnchors, 'rightToLeft', maxCenter);
        centerView.scrollDOM.scrollTop = cTop;
        leftView.scrollDOM.scrollTop = mapScrollTop(cTop, leftCenterAnchors, 'rightToLeft', maxLeft);
      }

      window.requestAnimationFrame(() => {
        isSyncingScrollRef.current = false;
        scheduleRibbonUpdate();
      });
    };

    const onLeftScroll = () => handleScroll('left');
    const onCenterScroll = () => handleScroll('center');
    const onRightScroll = () => handleScroll('right');
    leftView.scrollDOM.addEventListener('scroll', onLeftScroll, { passive: true });
    centerView.scrollDOM.addEventListener('scroll', onCenterScroll, { passive: true });
    rightView.scrollDOM.addEventListener('scroll', onRightScroll, { passive: true });

    const resizeObserver = new ResizeObserver(() => scheduleRibbonUpdate());
    resizeObserver.observe(leftHost);
    resizeObserver.observe(centerHost);
    resizeObserver.observe(rightHost);

    scheduleRibbonUpdate();

    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      resizeObserver.disconnect();
      leftView.scrollDOM.removeEventListener('scroll', onLeftScroll);
      centerView.scrollDOM.removeEventListener('scroll', onCenterScroll);
      rightView.scrollDOM.removeEventListener('scroll', onRightScroll);
      leftView.destroy();
      centerView.destroy();
      rightView.destroy();
      leftViewRef.current = null;
      centerViewRef.current = null;
      rightViewRef.current = null;
    };
  }, [repoRoot, mergeDoc, scheduleRibbonUpdate]);

  // Apply merge decorations whenever hunks, activeHunkIndex, or font size changes
  useEffect(() => {
    const leftView = leftViewRef.current;
    const centerView = centerViewRef.current;
    const rightView = rightViewRef.current;
    if (!leftView || !centerView || !rightView) {
      return;
    }

    leftView.dispatch({
      effects: setMergeDecorationsEffect.of({
        hunks: resolution.hunks,
        pane: 'left',
        activeHunkIndex,
      }),
    });
    centerView.dispatch({
      effects: setMergeDecorationsEffect.of({
        hunks: resolution.hunks,
        pane: 'center',
        activeHunkIndex,
      }),
    });
    rightView.dispatch({
      effects: setMergeDecorationsEffect.of({
        hunks: resolution.hunks,
        pane: 'right',
        activeHunkIndex,
      }),
    });
    scheduleRibbonUpdate();
  }, [resolution.hunks, activeHunkIndex, codeFontSize, scheduleRibbonUpdate]);

  const totalCenterLines = Math.max(1, resolution.resultContent.split('\n').length);
  const totalHunks = resolution.hunks.length;
  const isModifyDelete = !mergeDoc.leftExists || !mergeDoc.rightExists;

  return (
    <section
      className="dl-diff-workspace"
      style={{ '--jb-code-font-size': `${codeFontSize}px` } as CSSProperties}
    >
      <div className="dl-diff-header">
        <div className="dl-diff-path-group" title={mergeDoc.path}>
          <GitMerge size={14} style={{ color: 'var(--jb-danger)', flexShrink: 0 }} />
          <span className="dl-diff-path">{mergeDoc.path}</span>
          <span className="dl-merge-badge" title={`Git conflict code: ${mergeDoc.conflictCode}`}>
            {mergeDoc.conflictCode} · {conflictCodeLabel(mergeDoc.conflictCode)}
          </span>
          {mergeDoc.kind === 'text' && (
            <span className={`dl-merge-remaining ${remainingConflicts === 0 ? 'resolved' : ''}`}>
              {remainingConflicts === 0
                ? 'All Conflicts Resolved ✓'
                : `${remainingConflicts} ${remainingConflicts === 1 ? 'Conflict' : 'Conflicts'} Left`}
            </span>
          )}
        </div>

        <div className="dl-diff-controls">
          {mergeDoc.kind === 'text' && (
            <>
              <button
                type="button"
                className="dl-icon-btn"
                disabled={totalHunks === 0}
                onClick={() => stepHunk(-1)}
                title="Previous change (Shift+F7)"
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
                disabled={totalHunks === 0}
                onClick={() => stepHunk(1)}
                title="Next change (F7)"
                style={{ padding: '0 5px' }}
              >
                <ArrowDown size={13} />
              </button>

              <span className="dl-vsep" />

              <button
                type="button"
                className="dl-icon-btn secondary"
                disabled={nonConflictingPending === 0}
                onClick={handleApplyNonConflicting}
                title="Automatically apply all non-conflicting changes from both sides"
              >
                <Wand2 size={13} style={{ color: 'var(--jb-amber)' }} />
                <span>
                  Non-Conflicting{nonConflictingPending > 0 ? ` (${nonConflictingPending})` : ''}
                </span>
              </button>

              <button
                type="button"
                className="dl-icon-btn"
                onClick={() => handleAcceptAllSide('left')}
                title="Accept all Yours changes into Result"
              >
                All Yours
              </button>
              <button
                type="button"
                className="dl-icon-btn"
                onClick={() => handleAcceptAllSide('right')}
                title="Accept all Theirs changes into Result"
              >
                All Theirs
              </button>

              <button
                type="button"
                className="dl-icon-btn"
                disabled={undoStack.length === 0}
                onClick={handleUndoAction}
                title="Undo last merge action"
                style={{ padding: '0 6px' }}
              >
                <Undo2 size={13} />
              </button>
              <button
                type="button"
                className="dl-icon-btn"
                onClick={handleReset}
                title="Reset Result back to base"
                style={{ padding: '0 6px' }}
              >
                <RotateCcw size={13} />
              </button>

              <span className="dl-vsep" />

              <div className="dl-toolbar-group" style={{ gap: 2 }}>
                <button
                  type="button"
                  className="dl-icon-btn"
                  disabled={codeFontSize <= 11}
                  onClick={() => adjustCodeFontSize(-1)}
                  title="Decrease font size"
                  style={{ padding: '0 5px', fontSize: 11.5 }}
                >
                  A-
                </button>
                <span className="dl-hunk-counter" style={{ minWidth: 26, textAlign: 'center' }}>
                  {codeFontSize}
                </span>
                <button
                  type="button"
                  className="dl-icon-btn"
                  disabled={codeFontSize >= 18}
                  onClick={() => adjustCodeFontSize(1)}
                  title="Increase font size"
                  style={{ padding: '0 5px', fontSize: 11.5 }}
                >
                  A+
                </button>
              </div>

              <button
                type="button"
                className="dl-icon-btn primary"
                disabled={resolvingConflict}
                onClick={attemptApplyAndResolve}
                title="Save Result and mark conflict resolved (git add)"
              >
                <CheckCheck size={13} />
                <span>{resolvingConflict ? 'Applying…' : 'Apply & Mark Resolved'}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {isModifyDelete && mergeDoc.kind === 'text' && (
        <div className="dl-banner">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <AlertTriangle size={14} />
            {!mergeDoc.leftExists && !mergeDoc.rightExists
              ? 'Both sides deleted this file.'
              : !mergeDoc.leftExists
                ? `${mergeDoc.leftLabel} deleted this file while ${mergeDoc.rightLabel} modified it.`
                : `${mergeDoc.rightLabel} deleted this file while ${mergeDoc.leftLabel} modified it.`}
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              type="button"
              className="dl-icon-btn secondary"
              disabled={resolvingConflict}
              onClick={() => void resolveConflictUsingSide(mergeDoc.path, 'ours')}
            >
              Accept Yours
            </button>
            <button
              type="button"
              className="dl-icon-btn secondary"
              disabled={resolvingConflict}
              onClick={() => void resolveConflictUsingSide(mergeDoc.path, 'theirs')}
            >
              Accept Theirs
            </button>
            <button
              type="button"
              className="dl-icon-btn danger"
              disabled={resolvingConflict}
              onClick={() => void resolveMergeConflict('', true)}
            >
              <Trash2 size={12} />
              <span>Delete File</span>
            </button>
          </div>
        </div>
      )}

      {mergeDoc.kind === 'binary' ? (
        <div className="dl-center-state">
          <FileArchive size={36} style={{ color: 'var(--jb-danger)' }} />
          <h3>Binary or Non-UTF-8 Merge Conflict ({mergeDoc.conflictCode})</h3>
          <p>
            {mergeDoc.leftLabel}: {mergeDoc.leftExists ? formatBytes(mergeDoc.leftSize) : 'Deleted'}{' '}
            &nbsp;•&nbsp; {mergeDoc.rightLabel}:{' '}
            {mergeDoc.rightExists ? formatBytes(mergeDoc.rightSize) : 'Deleted'}
          </p>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <button
              type="button"
              className="dl-icon-btn primary"
              disabled={resolvingConflict}
              onClick={() => void resolveConflictUsingSide(mergeDoc.path, 'ours')}
            >
              Accept Yours
            </button>
            <button
              type="button"
              className="dl-icon-btn secondary"
              disabled={resolvingConflict}
              onClick={() => void resolveConflictUsingSide(mergeDoc.path, 'theirs')}
            >
              Accept Theirs
            </button>
            <button
              type="button"
              className="dl-icon-btn danger"
              disabled={resolvingConflict}
              onClick={() => void resolveMergeConflict('', true)}
            >
              <Trash2 size={13} />
              <span>Delete File</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="dl-merge-container">
          <div className="dl-pane">
            <div className="dl-pane-label dl-pane-label-left">
              <span className="dl-pane-title" title={mergeDoc.leftLabel}>
                {mergeDoc.leftLabel}
              </span>
              <span className="dl-pane-meta">{mergeDoc.leftExists ? 'Read-only' : 'Deleted'}</span>
            </div>
            <div ref={leftHostRef} className="dl-cm-host" />
          </div>

          <MergeBridge
            side="left"
            ribbons={leftRibbons}
            viewportHeight={viewportHeight}
            onAccept={(id) => handleHunkSideAction(id, 'left', 'accept')}
            onIgnore={(id) => handleHunkSideAction(id, 'left', 'ignore')}
            onSelectHunk={scrollToHunk}
          />

          <div className="dl-pane dl-merge-center-pane">
            <div className="dl-pane-label dl-pane-label-center">
              <span className="dl-pane-title">Result (Merged)</span>
              <span className="dl-pane-meta">Editable · {describeShortcut('Mod+S')} to resolve</span>
            </div>
            <div ref={centerHostRef} className="dl-cm-host" />
          </div>

          <MergeBridge
            side="right"
            ribbons={rightRibbons}
            viewportHeight={viewportHeight}
            onAccept={(id) => handleHunkSideAction(id, 'right', 'accept')}
            onIgnore={(id) => handleHunkSideAction(id, 'right', 'ignore')}
            onSelectHunk={scrollToHunk}
          />

          <div className="dl-pane">
            <div className="dl-pane-label dl-pane-label-right">
              <span className="dl-pane-title" title={mergeDoc.rightLabel}>
                {mergeDoc.rightLabel}
              </span>
              <span className="dl-pane-meta">{mergeDoc.rightExists ? 'Read-only' : 'Deleted'}</span>
            </div>
            <div ref={rightHostRef} className="dl-cm-host" />
          </div>

          <div className="dl-overview-ruler" title="Click a marker to jump to conflict/change">
            <div className="dl-bridge-header-spacer" />
            <div className="dl-overview-track">
              {resolution.hunks.map((h, idx) => {
                const topPct = (h.resultStart / totalCenterLines) * 100;
                const span = Math.max(1, h.resultEnd - h.resultStart);
                const heightPct = Math.max(1.2, (span / totalCenterLines) * 100);
                const tickKind = isMergeHunkTrueConflictRemaining(h)
                  ? 'delete'
                  : h.leftState === 'pending'
                    ? 'modify'
                    : h.rightState === 'pending'
                      ? 'insert'
                      : 'resolved';
                return (
                  <div
                    key={h.id}
                    className={`dl-overview-tick ${tickKind} ${idx === activeHunkIndex ? 'active' : ''}`}
                    style={{ top: `${Math.min(98.5, topPct)}%`, height: `${heightPct}%` }}
                    onClick={() => scrollToHunk(idx)}
                  />
                );
              })}
            </div>
          </div>
        </div>
      )}

      {confirmUnresolved && (
        <div className="dl-modal-backdrop" onClick={() => setConfirmUnresolved(false)}>
          <div
            className="dl-modal"
            role="dialog"
            aria-modal="true"
            aria-label="Unresolved conflicts remaining"
            onClick={(e) => e.stopPropagation()}
          >
            <h4>Unresolved conflicts remaining</h4>
            <p>
              {remainingConflicts > 0
                ? `There ${remainingConflicts === 1 ? 'is' : 'are'} still ${remainingConflicts} unresolved conflict(s) in ${mergeDoc.path}. `
                : `Conflict markers (<<<<<<< / >>>>>>>) are still present in ${mergeDoc.path}. `}
              Do you still want to save this Result and mark the file resolved?
            </p>
            <div className="dl-modal-actions">
              <button
                type="button"
                className="dl-icon-btn secondary"
                onClick={() => setConfirmUnresolved(false)}
              >
                Keep Editing
              </button>
              <button
                type="button"
                className="dl-icon-btn primary"
                onClick={() => {
                  setConfirmUnresolved(false);
                  const content =
                    centerViewRef.current?.state.doc.toString() ?? resolutionRef.current.resultContent;
                  void resolveMergeConflict(content, false);
                }}
              >
                Save &amp; Mark Resolved
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
