import { Minus, Plus, Undo2 } from 'lucide-react';
import { useEffect, useMemo, useRef, type CSSProperties, type KeyboardEvent } from 'react';
import { revertHunk } from '../../../shared/linePatch';
import type { BlameLineInfo, DiffDocument } from '../../../shared/protocol';
import { highlightLines, splitLine, type Token } from '../../lib/highlightLines';
import { scrollBehavior } from '../../lib/motion';
import {
  buildUnifiedRows,
  rowOfHunk,
  TAB_SIZE,
  textColumns,
  type UnifiedLine,
} from '../../lib/unifiedRows';
import { useVisibleRange } from '../../lib/virtualRows';

const ROW_CLASS = { '+': 'cm-diff-insert', '-': 'cm-diff-delete', ' ': '' };
const WORD_CLASS = { '+': 'cm-diff-word-insert', '-': 'cm-diff-word-delete', ' ': '' };

function Code({ row, tokens }: { row: UnifiedLine; tokens: Token[] | undefined }) {
  return (
    <span className="dl-unified-code">
      {splitLine(row.text, tokens ?? [], row.spans).map((part, i) => (
        <span key={i} style={part.style} className={part.changed ? WORD_CLASS[row.sign] : undefined}>
          {part.text}
        </span>
      ))}
    </span>
  );
}

function Blame({
  info,
  isFirst,
  onOpenCommit,
}: {
  info: BlameLineInfo | undefined;
  /** The line above is from another commit, so this one carries the date and author */
  isFirst: boolean;
  onOpenCommit: (hash: string) => void;
}) {
  if (!info) {
    return <span className="cm-blame-cell empty" />;
  }
  return (
    <span
      className={`cm-blame-cell heat-${info.heat} ${info.uncommitted ? 'uncommitted' : 'committed'}`}
      title={`${info.shortHash} · ${info.author} · ${info.dateShort}\n${info.summary}`}
      onClick={info.uncommitted ? undefined : () => onOpenCommit(info.hash)}
    >
      {isFirst && (
        <>
          <span className="cm-blame-date">{info.dateShort}</span>
          <span className="cm-blame-author">{info.author.split(/\s+/)[0]}</span>
        </>
      )}
    </span>
  );
}

export function UnifiedDiff({
  diffDoc,
  activeHunkIndex,
  hunkNavSeq,
  openFolds,
  codeFontSize,
  canStage,
  blameLines,
  onOpenCommit,
  onSelectHunk,
  onToggleHunkStage,
  onChangeRightContent,
  onSave,
  onOpenFold,
}: {
  diffDoc: DiffDocument;
  activeHunkIndex: number;
  hunkNavSeq: number;
  /** Unchanged parts to show although the rest is folded, or null to fold nothing */
  openFolds: string[] | null;
  codeFontSize: number;
  canStage: boolean;
  /** Who last changed each line, or null to leave that column out */
  blameLines: BlameLineInfo[] | null;
  onOpenCommit: (hash: string) => void;
  onSelectHunk: (index: number) => void;
  onToggleHunkStage: (index: number, stage: boolean) => void;
  onChangeRightContent: (content: string) => void;
  onSave: () => void;
  onOpenFold: (id: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const shownPathRef = useRef<string | null>(null);
  const revertsRef = useRef<{ before: string; after: string }[]>([]);

  const isFolding = openFolds !== null;
  const rowHeight = Math.round(codeFontSize * 1.58);
  const rows = useMemo(() => buildUnifiedRows(diffDoc, openFolds), [diffDoc, openFolds]);
  const { first, last } = useVisibleRange(scrollRef, rows.length, rowHeight);
  const columns = useMemo(
    () => rows.reduce((max, r) => (r.kind === 'line' ? Math.max(max, textColumns(r.text)) : max), 0),
    [rows],
  );
  const blameByLine = useMemo(
    () => blameLines && new Map(blameLines.map((b) => [b.line, b])),
    [blameLines],
  );
  const leftTokens = useMemo(
    () => highlightLines(diffDoc.leftContent, diffDoc.origPath ?? diffDoc.path),
    [diffDoc.leftContent, diffDoc.origPath, diffDoc.path],
  );
  const rightTokens = useMemo(
    () => highlightLines(diffDoc.rightContent, diffDoc.path),
    [diffDoc.rightContent, diffDoc.path],
  );

  useEffect(() => {
    const isNewFile = shownPathRef.current !== diffDoc.path;
    shownPathRef.current = diffDoc.path;
    const el = scrollRef.current;
    const row = rowOfHunk(rows, activeHunkIndex);
    if (!el) {
      return;
    }
    if (row === -1) {
      el.scrollTop = isNewFile ? 0 : el.scrollTop;
      return;
    }
    const top = row * rowHeight - (el.clientHeight - rowHeight) / 2;
    // Code that rushes past helps nobody, so far targets are reached at once
    const isFar = Math.abs(top - el.scrollTop) > el.clientHeight * 3;
    el.scrollTo({ top, behavior: isNewFile || isFar ? 'auto' : scrollBehavior() });
    // Only a jump, another file or folding moves the view, not every edit or refresh
  }, [activeHunkIndex, hunkNavSeq, diffDoc.path, isFolding]);

  const revert = (index: number) => {
    const before = diffDoc.rightContent;
    const after = revertHunk(diffDoc, index);
    if (after !== null) {
      revertsRef.current.push({ before, after });
      onChangeRightContent(after);
      // The button that had the focus is gone; the keys below should still work
      scrollRef.current?.focus({ preventScroll: true });
    }
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) {
      return;
    }
    if (e.key === 's') {
      e.preventDefault();
      onSave();
    } else if (e.key === 'z') {
      const lastRevert = revertsRef.current.pop();
      if (lastRevert?.after === diffDoc.rightContent) {
        e.preventDefault();
        onChangeRightContent(lastRevert.before);
      } else {
        revertsRef.current = [];
      }
    }
  };

  return (
    <div className="dl-unified-scroll" ref={scrollRef} tabIndex={0} onKeyDown={onKeyDown}>
      <div
        className="dl-unified-rows"
        style={
          {
            '--row-height': `${rowHeight}px`,
            height: rows.length * rowHeight,
            paddingTop: first * rowHeight,
            minWidth: `max(100%, calc(${columns}ch + ${blameByLine ? 340 : 190}px))`,
            tabSize: TAB_SIZE,
          } as CSSProperties
        }
      >
        {rows.slice(first, last).map((row) => {
          if (row.kind === 'fold') {
            return (
              <button
                key={row.key}
                type="button"
                className="cm-diff-fold-bar"
                onClick={() => onOpenFold(row.key)}
              >
                ⋯ {row.lineCount} unchanged lines (click to expand) ⋯
              </button>
            );
          }
          const start = row.startsHunk;
          const isStaged = start !== null && diffDoc.hunks[start]?.stageState === 'staged';
          const tokens =
            row.rightNum !== null ? rightTokens?.[row.rightNum - 1] : leftTokens?.[row.leftNum! - 1];
          const blame = row.rightNum === null ? undefined : blameByLine?.get(row.rightNum);
          return (
            <div
              key={row.key}
              className={`dl-unified-line ${ROW_CLASS[row.sign]} ${
                row.hunk !== null && row.hunk === activeHunkIndex ? 'active' : ''
              }`}
            >
              {blameByLine && (
                <Blame
                  info={blame}
                  isFirst={blameByLine.get((row.rightNum ?? 0) - 1)?.hash !== blame?.hash}
                  onOpenCommit={onOpenCommit}
                />
              )}
              <span className="dl-unified-gutter">{row.leftNum ?? ''}</span>
              <span className="dl-unified-gutter">{row.rightNum ?? ''}</span>
              <span className="dl-unified-sign">{row.sign}</span>
              <Code row={row} tokens={tokens} />
              {start !== null && diffDoc.editable && (
                <span className="dl-unified-actions">
                  <button
                    type="button"
                    className="dl-icon-btn secondary"
                    title="Put this change back to how it was. Nothing is written until you save."
                    onClick={() => revert(start)}
                  >
                    <Undo2 size={11} />
                    <span>Revert</span>
                  </button>
                  {canStage && (
                    <button
                      type="button"
                      className={`dl-icon-btn secondary ${isStaged ? 'staged' : ''}`}
                      onClick={() => {
                        onSelectHunk(start);
                        onToggleHunkStage(start, !isStaged);
                      }}
                    >
                      {isStaged ? <Minus size={11} /> : <Plus size={11} />}
                      <span>{isStaged ? 'Remove from Commit' : 'Add to Commit'}</span>
                    </button>
                  )}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
