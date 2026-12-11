import { History, Layers, Minus, Plus, Undo2 } from 'lucide-react';
import type { DiffHunk, LineSelection } from '../../../shared/protocol';

function changedLines(hunks: DiffHunk[], selection: LineSelection) {
  let count = 0;
  let canStage = false;
  let canUnstage = false;
  for (const h of hunks) {
    const [start, end] =
      selection.side === 'left' ? [h.leftStart, h.leftEnd] : [h.rightStart, h.rightEnd];
    const overlap = Math.min(end, selection.end) - Math.max(start, selection.start);
    if (overlap > 0) {
      count += overlap;
      canStage ||= h.stageState !== 'staged';
      canUnstage ||= h.stageState !== 'unstaged';
    }
  }
  return { count, canStage, canUnstage };
}

/** Appears while lines are selected, for committing or reverting just those or seeing their history. */
export function LineActions({
  hunks,
  selection,
  canChangeIndex,
  onStage,
  onUnstage,
  onRevert,
  onFixup,
  onShowHistory,
}: {
  hunks: DiffHunk[];
  selection: LineSelection;
  canChangeIndex: boolean;
  onStage: () => void;
  onUnstage: () => void;
  onRevert: () => void;
  onFixup?: () => void;
  onShowHistory?: () => void;
}) {
  const { count, canStage, canUnstage } = changedLines(hunks, selection);
  if (count === 0 && !onShowHistory) {
    return null;
  }
  const total = count || selection.end - selection.start;
  // Keeps the text selection, which the buttons are about
  const keepSelection = (e: React.MouseEvent) => e.preventDefault();
  return (
    <div className="dl-line-actions" role="toolbar" aria-label="Selected lines" onMouseDown={keepSelection}>
      <span>
        {total} {count > 0 ? 'changed ' : ''}
        {total === 1 ? 'line' : 'lines'}
      </span>
      {canChangeIndex && canStage && (
        <button type="button" className="dl-icon-btn primary" onClick={onStage}>
          <Plus size={12} />
          <span>Add to Commit</span>
        </button>
      )}
      {canChangeIndex && canUnstage && (
        <button type="button" className="dl-icon-btn" onClick={onUnstage}>
          <Minus size={12} />
          <span>Remove from Commit</span>
        </button>
      )}
      {count > 0 && canChangeIndex && onFixup && (
        <button
          type="button"
          className="dl-icon-btn"
          title="Add these lines to the earlier commit that they belong to"
          onClick={onFixup}
        >
          <Layers size={12} />
          <span>Add to Older Commit…</span>
        </button>
      )}
      {onShowHistory && (
        <button
          type="button"
          className="dl-icon-btn"
          title="Show every commit that changed these lines"
          onClick={onShowHistory}
        >
          <History size={12} />
          <span>History</span>
        </button>
      )}
      {count > 0 && (
        <button type="button" className="dl-icon-btn danger" onClick={onRevert}>
          <Undo2 size={12} />
          <span>Revert</span>
        </button>
      )}
    </div>
  );
}
