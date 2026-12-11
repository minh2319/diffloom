import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState } from '@codemirror/state';
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { describeShortcut } from '../../lib/platform';
import { revertSelectedLines } from '../../../shared/linePatch';
import type { BlameLineInfo, DiffDocument, DiffHunk, LineSelection } from '../../../shared/protocol';
import { createDebouncedFlusher, type DebouncedFlusher } from '../../lib/debouncedFlusher';
import {
  computeRibbonPath,
  isHunkVisible,
  mapScrollTop,
  type LineSpanBox,
  type ScrollAnchor,
} from '../../lib/diffGeometry';
import { computeUnchangedRegions } from '../../lib/foldRegions';
import { glideTo } from '../../lib/motion';
import {
  createBlameGutter,
  diffDecorationsField,
  foldUnchangedField,
  jetbrainsEditorTheme,
  languageExtensionForPath,
  setDiffDecorationsEffect,
  setFoldRegionsEffect,
} from './cmExtensions';
import { LineActions } from './LineActions';
import { DiffBridge, type VisibleRibbon } from './DiffBridge';
import { OverviewRuler } from './OverviewRuler';

const BRIDGE_WIDTH = 56;

function countLogicalLines(text: string): number {
  if (!text) {
    return 0;
  }
  const parts = text.split('\n');
  return text.endsWith('\n') ? parts.length - 1 : parts.length;
}

function measureLineRangeBox(view: EditorView, start: number, end: number): LineSpanBox {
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

function buildScrollAnchors(
  leftView: EditorView,
  rightView: EditorView,
  hunks: DiffHunk[],
): ScrollAnchor[] {
  const anchors: ScrollAnchor[] = [{ leftY: 0, rightY: 0 }];
  const leftDoc = leftView.state.doc;
  const rightDoc = rightView.state.doc;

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
    anchors.push({
      leftY: lineTop(leftView, h.leftStart),
      rightY: lineTop(rightView, h.rightStart),
    });
    anchors.push({
      leftY: lineTop(leftView, h.leftEnd),
      rightY: lineTop(rightView, h.rightEnd),
    });
  }

  anchors.push({
    leftY: leftView.lineBlockAt(leftDoc.line(leftDoc.lines).from).bottom,
    rightY: rightView.lineBlockAt(rightDoc.line(rightDoc.lines).from).bottom,
  });

  return anchors;
}

function selectedLines(state: EditorState, side: LineSelection['side']): LineSelection | null {
  const { from, to, empty } = state.selection.main;
  if (empty) {
    return null;
  }
  const last = state.doc.lineAt(to);
  return {
    side,
    start: state.doc.lineAt(from).number - 1,
    // A selection that ends at the very start of a line does not include that line
    end: to === last.from ? last.number - 1 : last.number,
  };
}

export function SideBySideDiff({
  diffDoc,
  activeHunkIndex,
  hunkNavSeq,
  hasUnsavedChanges,
  collapseUnchanged,
  expandedFoldIds,
  codeFontSize,
  leftHeaderLabel,
  rightHeaderLabel,
  annotateEnabled = false,
  blameLines,
  onClickBlameCommit,
  onChangeRightContent,
  onEditStart,
  onSave,
  onSelectHunk,
  onStepHunk,
  onToggleHunkStage,
  onStageLines,
  onFixupLines,
  onShowLineHistory,
  onExpandFoldRegion,
}: {
  diffDoc: DiffDocument;
  activeHunkIndex: number;
  hunkNavSeq: number;
  hasUnsavedChanges: boolean;
  collapseUnchanged: boolean;
  expandedFoldIds: string[];
  codeFontSize: number;
  leftHeaderLabel?: string;
  rightHeaderLabel?: string;
  annotateEnabled?: boolean;
  blameLines?: BlameLineInfo[];
  onClickBlameCommit?: (hash: string) => void;
  onChangeRightContent: (next: string) => void;
  /** Called on every user edit, before the debounced onChangeRightContent */
  onEditStart?: () => void;
  onSave: () => void;
  onSelectHunk: (idx: number) => void;
  onStepHunk: (delta: 1 | -1) => void;
  onToggleHunkStage: (hunkIndex: number, stage: boolean) => void;
  /** Enables staging, unstaging and reverting the selected lines */
  onStageLines?: (action: 'stage' | 'unstage', selection: LineSelection) => void;
  /** Adds the selected lines to an older commit */
  onFixupLines?: (selection: LineSelection) => void;
  onShowLineHistory?: (selection: LineSelection) => void;
  onExpandFoldRegion: (id: string) => void;
}) {
  const leftHostRef = useRef<HTMLDivElement | null>(null);
  const rightHostRef = useRef<HTMLDivElement | null>(null);
  const leftViewRef = useRef<EditorView | null>(null);
  const rightViewRef = useRef<EditorView | null>(null);

  const diffDocRef = useRef(diffDoc);
  diffDocRef.current = diffDoc;
  const activeHunkRef = useRef(activeHunkIndex);
  activeHunkRef.current = activeHunkIndex;

  const onChangeRef = useRef(onChangeRightContent);
  onChangeRef.current = onChangeRightContent;
  const onEditStartRef = useRef(onEditStart);
  onEditStartRef.current = onEditStart;
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const onStepRef = useRef(onStepHunk);
  onStepRef.current = onStepHunk;
  const onExpandFoldRef = useRef(onExpandFoldRegion);
  onExpandFoldRef.current = onExpandFoldRegion;
  const onClickBlameRef = useRef(onClickBlameCommit);
  onClickBlameRef.current = onClickBlameCommit;

  const blameCompartmentRef = useRef(new Compartment());

  const isSyncingScrollRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const flusherRef = useRef<DebouncedFlusher<string> | null>(null);
  const lastMountedPathRef = useRef<string | null>(null);

  const [ribbons, setRibbons] = useState<VisibleRibbon[]>([]);
  const [viewportHeight, setViewportHeight] = useState(600);
  const [selection, setSelection] = useState<LineSelection | null>(null);
  // Picking a word to copy is not about lines, so it brings up nothing
  const [isBlockSelected, setIsBlockSelected] = useState(false);

  const scheduleRibbonUpdate = useCallback(() => {
    if (rafRef.current !== null) {
      return;
    }
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = null;
      const leftView = leftViewRef.current;
      const rightView = rightViewRef.current;
      if (!leftView || !rightView) {
        return;
      }

      const vh = rightView.scrollDOM.clientHeight || leftView.scrollDOM.clientHeight;
      setViewportHeight(vh);
      const hunks = diffDocRef.current.hunks;
      const activeIdx = activeHunkRef.current;
      const next: VisibleRibbon[] = [];

      for (let i = 0; i < hunks.length; i++) {
        const h = hunks[i];
        const leftBox = measureLineRangeBox(leftView, h.leftStart, h.leftEnd);
        const rightBox = measureLineRangeBox(rightView, h.rightStart, h.rightEnd);

        if (!isHunkVisible(leftBox, rightBox, vh, 60)) {
          continue;
        }

        next.push({
          hunkId: h.id,
          hunkIndex: i,
          kind: h.kind,
          stageState: h.stageState,
          path: computeRibbonPath(leftBox, rightBox, BRIDGE_WIDTH),
          buttonTop: Math.min(leftBox.top, rightBox.top) + 2,
          active: i === activeIdx,
        });
      }

      setRibbons(next);
    });
  }, []);

  // Mount / remount editors when switching file path or editability
  useEffect(() => {
    const leftHost = leftHostRef.current;
    const rightHost = rightHostRef.current;
    if (!leftHost || !rightHost) {
      return;
    }

    const flusher = createDebouncedFlusher<string>((nextText) => {
      onChangeRef.current(nextText);
    }, 80);
    flusherRef.current = flusher;

    const langExt = languageExtensionForPath(diffDoc.path);
    const reportSelection = (side: LineSelection['side']) =>
      EditorView.updateListener.of((update) => {
        if (!update.selectionSet && !update.docChanged) {
          return;
        }
        const next = selectedLines(update.state, side);
        // Clearing the selection on one side must not hide the one made on the other
        setSelection((current) => next ?? (current?.side === side ? null : current));
        if (next) {
          const { from, to } = update.state.selection.main;
          setIsBlockSelected(update.state.doc.lineAt(from).to < to);
        }
      });
    setSelection(null);

    const sharedKeymap = keymap.of([
      {
        key: 'Mod-s',
        run: () => {
          flusher.flush();
          onSaveRef.current();
          return true;
        },
      },
      {
        key: 'F7',
        run: () => {
          onStepRef.current(1);
          return true;
        },
      },
      {
        key: 'Shift-F7',
        run: () => {
          onStepRef.current(-1);
          return true;
        },
      },
    ]);

    const leftView = new EditorView({
      state: EditorState.create({
        doc: diffDoc.leftContent,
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
          diffDecorationsField,
          foldUnchangedField,
          reportSelection('left'),
        ],
      }),
      parent: leftHost,
    });

    const rightView = new EditorView({
      state: EditorState.create({
        doc: diffDoc.rightContent,
        extensions: [
          blameCompartmentRef.current.of([]),
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          history(),
          search({ top: true }),
          highlightSelectionMatches(),
          EditorState.readOnly.of(!diffDoc.editable),
          EditorView.editable.of(diffDoc.editable),
          keymap.of([...historyKeymap, ...searchKeymap, ...defaultKeymap]),
          sharedKeymap,
          jetbrainsEditorTheme,
          langExt,
          diffDecorationsField,
          foldUnchangedField,
          reportSelection('right'),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              const nextText = update.state.doc.toString();
              flusher.schedule(nextText);
              if (nextText !== diffDocRef.current.rightContent) {
                onEditStartRef.current?.();
              }
            }
            if (update.geometryChanged || update.viewportChanged) {
              scheduleRibbonUpdate();
            }
          }),
        ],
      }),
      parent: rightHost,
    });

    leftViewRef.current = leftView;
    rightViewRef.current = rightView;
    lastMountedPathRef.current = diffDoc.path;

    const handleScroll = (source: 'left' | 'right') => {
      scheduleRibbonUpdate();
      if (isSyncingScrollRef.current) {
        return;
      }
      isSyncingScrollRef.current = true;
      const anchors = buildScrollAnchors(leftView, rightView, diffDocRef.current.hunks);
      if (source === 'left') {
        const maxRight = rightView.scrollDOM.scrollHeight - rightView.scrollDOM.clientHeight;
        rightView.scrollDOM.scrollTop = mapScrollTop(
          leftView.scrollDOM.scrollTop,
          anchors,
          'leftToRight',
          maxRight,
        );
      } else {
        const maxLeft = leftView.scrollDOM.scrollHeight - leftView.scrollDOM.clientHeight;
        leftView.scrollDOM.scrollTop = mapScrollTop(
          rightView.scrollDOM.scrollTop,
          anchors,
          'rightToLeft',
          maxLeft,
        );
      }
      window.requestAnimationFrame(() => {
        isSyncingScrollRef.current = false;
        scheduleRibbonUpdate();
      });
    };

    const onLeftScroll = () => handleScroll('left');
    const onRightScroll = () => handleScroll('right');
    leftView.scrollDOM.addEventListener('scroll', onLeftScroll, { passive: true });
    rightView.scrollDOM.addEventListener('scroll', onRightScroll, { passive: true });

    const resizeObserver = new ResizeObserver(() => scheduleRibbonUpdate());
    resizeObserver.observe(leftHost);
    resizeObserver.observe(rightHost);

    leftView.dispatch({
      effects: setDiffDecorationsEffect.of({
        hunks: diffDoc.hunks,
        side: 'left',
        activeHunkIndex: activeHunkRef.current,
      }),
    });
    rightView.dispatch({
      effects: setDiffDecorationsEffect.of({
        hunks: diffDoc.hunks,
        side: 'right',
        activeHunkIndex: activeHunkRef.current,
      }),
    });
    scheduleRibbonUpdate();

    return () => {
      if (diffDocRef.current.path === lastMountedPathRef.current) {
        flusher.flush();
      } else {
        flusher.cancel();
      }
      flusherRef.current = null;
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      resizeObserver.disconnect();
      leftView.scrollDOM.removeEventListener('scroll', onLeftScroll);
      rightView.scrollDOM.removeEventListener('scroll', onRightScroll);
      leftView.destroy();
      rightView.destroy();
      leftViewRef.current = null;
      rightViewRef.current = null;
    };
    // Remount editors only when file identity or editability changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diffDoc.path, diffDoc.origPath, diffDoc.editable, scheduleRibbonUpdate]);

  // Sync external left/right content updates, diff decorations & collapse-unchanged folds
  useEffect(() => {
    const leftView = leftViewRef.current;
    const rightView = rightViewRef.current;
    if (!leftView || !rightView) {
      return;
    }

    if (leftView.state.doc.toString() !== diffDoc.leftContent) {
      leftView.dispatch({
        changes: { from: 0, to: leftView.state.doc.length, insert: diffDoc.leftContent },
      });
    }

    if (
      lastMountedPathRef.current === diffDoc.path &&
      !flusherRef.current?.isPending() &&
      rightView.state.doc.toString() !== diffDoc.rightContent
    ) {
      rightView.dispatch({
        changes: { from: 0, to: rightView.state.doc.length, insert: diffDoc.rightContent },
      });
    }

    const regions = collapseUnchanged
      ? computeUnchangedRegions(
          countLogicalLines(diffDoc.leftContent),
          countLogicalLines(diffDoc.rightContent),
          diffDoc.hunks,
        ).filter((r) => !expandedFoldIds.includes(r.id))
      : [];

    const onExpand = (id: string) => onExpandFoldRef.current(id);

    leftView.dispatch({
      effects: [
        setDiffDecorationsEffect.of({
          hunks: diffDoc.hunks,
          side: 'left',
          activeHunkIndex,
        }),
        setFoldRegionsEffect.of({
          regions: regions.map((r) => ({
            id: r.id,
            start: r.leftStart,
            end: r.leftEnd,
            lineCount: r.lineCount,
          })),
          onExpand,
        }),
      ],
    });
    rightView.dispatch({
      effects: [
        setDiffDecorationsEffect.of({
          hunks: diffDoc.hunks,
          side: 'right',
          activeHunkIndex,
        }),
        setFoldRegionsEffect.of({
          regions: regions.map((r) => ({
            id: r.id,
            start: r.rightStart,
            end: r.rightEnd,
            lineCount: r.lineCount,
          })),
          onExpand,
        }),
      ],
    });

    scheduleRibbonUpdate();
  }, [diffDoc, activeHunkIndex, collapseUnchanged, expandedFoldIds, codeFontSize, scheduleRibbonUpdate]);

  // Dynamically toggle/update JetBrains Git Blame / Annotate gutter without remounting CodeMirror
  useEffect(() => {
    const rightView = rightViewRef.current;
    if (!rightView) {
      return;
    }
    const ext =
      annotateEnabled && blameLines && blameLines.length > 0
        ? createBlameGutter(blameLines, (hash) => onClickBlameRef.current?.(hash))
        : [];
    rightView.dispatch({
      effects: blameCompartmentRef.current.reconfigure(ext),
    });
    scheduleRibbonUpdate();
  }, [annotateEnabled, blameLines, diffDoc.path, scheduleRibbonUpdate]);

  // Scroll to active hunk on explicit navigation (F7 / Shift+F7 / arrows / overview click) or newly loaded file
  const prevNavSeqRef = useRef<number>(-1);
  const navPathRef = useRef<string | null>(null);
  const stopGlideRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    const hunk = diffDoc.hunks[activeHunkIndex];
    const rightView = rightViewRef.current;
    const leftView = leftViewRef.current;
    if (!hunk || !rightView || !leftView) {
      return;
    }
    if (prevNavSeqRef.current === hunkNavSeq) {
      return;
    }
    prevNavSeqRef.current = hunkNavSeq;
    const isNewFile = navPathRef.current !== diffDoc.path;
    navPathRef.current = diffDoc.path;
    stopGlideRef.current();

    const targetLineNum = Math.max(1, Math.min(hunk.rightStart + 1, rightView.state.doc.lines));
    const pos = rightView.state.doc.line(targetLineNum).from;
    const center = () => {
      rightView.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
      scheduleRibbonUpdate();
    };
    if (isNewFile) {
      center();
      return;
    }
    const block = rightView.lineBlockAt(pos);
    const scroller = rightView.scrollDOM;
    const top = block.top - (scroller.clientHeight - block.height) / 2;
    const maxTop = scroller.scrollHeight - scroller.clientHeight;
    stopGlideRef.current = glideTo(scroller, Math.max(0, Math.min(maxTop, top)), center);
  }, [activeHunkIndex, hunkNavSeq, diffDoc.hunks, diffDoc.path, scheduleRibbonUpdate]);

  useEffect(() => () => stopGlideRef.current(), [diffDoc.path]);

  const handleRevertHunk = useCallback((hunkIndex: number) => {
    const leftView = leftViewRef.current;
    const rightView = rightViewRef.current;
    const hunk = diffDocRef.current.hunks[hunkIndex];
    if (!leftView || !rightView || !hunk || !diffDocRef.current.editable) {
      return;
    }

    const leftDoc = leftView.state.doc;
    const rightDoc = rightView.state.doc;

    const leftLines: string[] = [];
    for (let l = hunk.leftStart; l < hunk.leftEnd; l++) {
      const lineNum = l + 1;
      if (lineNum >= 1 && lineNum <= leftDoc.lines) {
        leftLines.push(leftDoc.line(lineNum).text);
      }
    }

    let from = 0;
    let to = 0;
    let insert = '';

    if (hunk.kind === 'modify') {
      const firstRight = Math.max(1, Math.min(hunk.rightStart + 1, rightDoc.lines));
      const lastRight = Math.max(firstRight, Math.min(hunk.rightEnd, rightDoc.lines));
      from = rightDoc.line(firstRight).from;
      to = rightDoc.line(lastRight).to;
      insert = leftLines.join('\n');
    } else if (hunk.kind === 'insert') {
      if (hunk.rightEnd < rightDoc.lines) {
        from = rightDoc.line(hunk.rightStart + 1).from;
        to = rightDoc.line(hunk.rightEnd + 1).from;
      } else if (hunk.rightStart > 0) {
        from = rightDoc.line(hunk.rightStart).to;
        to = rightDoc.line(Math.min(hunk.rightEnd, rightDoc.lines)).to;
      } else {
        from = 0;
        to = rightDoc.length;
      }
      insert = '';
    } else {
      const joined = leftLines.join('\n');
      if (rightDoc.length === 0) {
        from = 0;
        to = 0;
        insert = `${joined}\n`;
      } else if (hunk.rightStart < rightDoc.lines) {
        const anchor = rightDoc.line(hunk.rightStart + 1).from;
        from = anchor;
        to = anchor;
        insert = `${joined}\n`;
      } else {
        from = rightDoc.length;
        to = rightDoc.length;
        const needsLeadingNl = rightDoc.toString().endsWith('\n') ? '' : '\n';
        insert = `${needsLeadingNl}${joined}\n`;
      }
    }

    rightView.dispatch({ changes: { from, to, insert } });
    flusherRef.current?.cancel();
    rightView.focus();
    onChangeRef.current(rightView.state.doc.toString());
  }, []);

  const handleRevertLines = () => {
    const rightView = rightViewRef.current;
    if (!rightView || !selection) {
      return;
    }
    const current = rightView.state.doc.toString();
    const next =
      current === diffDoc.rightContent ? revertSelectedLines(diffDoc, selection) : null;
    if (next === null) {
      return;
    }
    // Replace only what differs, so the scroll position and Cmd+Z behave as after a normal edit
    let from = 0;
    while (from < current.length && from < next.length && current[from] === next[from]) {
      from += 1;
    }
    let tail = 0;
    while (
      tail < current.length - from &&
      tail < next.length - from &&
      current[current.length - 1 - tail] === next[next.length - 1 - tail]
    ) {
      tail += 1;
    }
    rightView.dispatch({
      changes: { from, to: current.length - tail, insert: next.slice(from, next.length - tail) },
      selection: { anchor: from },
    });
    flusherRef.current?.flush();
    rightView.focus();
  };

  const totalRightLines = Math.max(1, diffDoc.rightContent.split('\n').length);

  return (
    <div
      className="dl-sbs-container"
      style={{ '--jb-code-font-size': `${codeFontSize}px` } as CSSProperties}
    >
      <div className="dl-pane">
        <div className="dl-pane-label">
          <span className="dl-pane-title" title={diffDoc.origPath ?? leftHeaderLabel ?? 'HEAD'}>
            {leftHeaderLabel ?? `HEAD${diffDoc.origPath ? ` (${diffDoc.origPath})` : ''}`}
          </span>
          <span className="dl-pane-meta">Read-only</span>
        </div>
        <div ref={leftHostRef} className="dl-cm-host" />
      </div>

      <DiffBridge
        ribbons={ribbons}
        viewportHeight={viewportHeight}
        canRevert={diffDoc.editable}
        canStageHunks={
          diffDoc.kind === 'text' && !leftHeaderLabel && !diffDoc.unsupportedEncoding
        }
        hasUnsavedChanges={hasUnsavedChanges}
        onRevertHunk={handleRevertHunk}
        onToggleHunkStage={onToggleHunkStage}
        onSelectHunk={onSelectHunk}
      />

      <div className="dl-pane">
        <div className="dl-pane-label">
          <span className="dl-pane-title" title={diffDoc.path}>
            {rightHeaderLabel ?? 'Working Tree'}
          </span>
          <span className="dl-pane-meta">
            {diffDoc.editable
              ? `Editable · ${describeShortcut('Mod+S')}`
              : rightHeaderLabel || diffDoc.unsupportedEncoding
                ? 'Read-only'
                : 'Deleted'}
          </span>
        </div>
        <div ref={rightHostRef} className="dl-cm-host" />
      </div>

      <OverviewRuler
        hunks={diffDoc.hunks}
        totalLines={totalRightLines}
        activeHunkIndex={activeHunkIndex}
        onSelectHunk={onSelectHunk}
      />

      {onStageLines && selection && diffDoc.editable && (
        <LineActions
          hunks={diffDoc.hunks}
          selection={selection}
          canChangeIndex={!hasUnsavedChanges && !leftHeaderLabel}
          onStage={() => onStageLines('stage', selection)}
          onUnstage={() => onStageLines('unstage', selection)}
          onRevert={handleRevertLines}
          onFixup={onFixupLines && (() => onFixupLines(selection))}
          onShowHistory={
            onShowLineHistory && !hasUnsavedChanges && isBlockSelected
              ? () => onShowLineHistory(selection)
              : undefined
          }
        />
      )}
    </div>
  );
}
