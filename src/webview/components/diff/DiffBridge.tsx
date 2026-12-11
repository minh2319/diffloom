import { Check, ChevronsRight, Minus } from 'lucide-react';
import { describeShortcut } from '../../lib/platform';
import type { HunkKind, HunkStageState } from '../../../shared/protocol';

export interface VisibleRibbon {
  hunkId: number;
  hunkIndex: number;
  kind: HunkKind;
  stageState: HunkStageState;
  path: string;
  buttonTop: number;
  active: boolean;
}

const RIBBON_FILL: Record<HunkKind, string> = {
  insert: 'var(--jb-diff-insert-ribbon)',
  modify: 'var(--jb-diff-modify-ribbon)',
  delete: 'var(--jb-diff-delete-ribbon)',
};

const RIBBON_STROKE: Record<HunkKind, string> = {
  insert: 'var(--jb-diff-insert-stroke)',
  modify: 'var(--jb-diff-modify-stroke)',
  delete: 'var(--jb-diff-delete-stroke)',
};

export function DiffBridge({
  ribbons,
  viewportHeight,
  canRevert,
  canStageHunks,
  hasUnsavedChanges,
  onRevertHunk,
  onToggleHunkStage,
  onSelectHunk,
}: {
  ribbons: VisibleRibbon[];
  viewportHeight: number;
  canRevert: boolean;
  canStageHunks: boolean;
  hasUnsavedChanges: boolean;
  onRevertHunk: (hunkIndex: number) => void;
  onToggleHunkStage: (hunkIndex: number, stage: boolean) => void;
  onSelectHunk: (hunkIndex: number) => void;
}) {
  return (
    <div className="dl-bridge-col">
      <div className="dl-bridge-header-spacer" />
      <div className="dl-bridge-canvas">
        <svg className="dl-bridge-svg" preserveAspectRatio="none">
          {ribbons.map((r) => (
            <path
              key={r.hunkId}
              d={r.path}
              fill={RIBBON_FILL[r.kind]}
              stroke={RIBBON_STROKE[r.kind]}
              strokeWidth={r.active ? 1.2 : 0.8}
              strokeOpacity={r.active ? 0.9 : 0.55}
              style={{ pointerEvents: 'auto', cursor: 'pointer' }}
              onClick={() => onSelectHunk(r.hunkIndex)}
            />
          ))}
        </svg>

        {ribbons
          .filter((r) => r.buttonTop >= -4 && r.buttonTop <= viewportHeight - 18)
          .map((r) => {
            const isChecked = r.stageState === 'staged';
            const isIndeterminate = r.stageState === 'partial';
            return (
              <div
                key={`act-${r.hunkId}`}
                className="dl-hunk-actions"
                style={{ top: Math.max(2, r.buttonTop) }}
              >
                {canStageHunks && (
                  <span
                    role="checkbox"
                    tabIndex={0}
                    aria-checked={
                      isIndeterminate ? 'mixed' : isChecked
                    }
                    aria-label={`Stage hunk ${r.hunkIndex + 1}`}
                    title={
                      hasUnsavedChanges
                        ? `Save file (${describeShortcut('Mod+S')}) before staging individual hunks`
                        : isChecked
                          ? 'Unstage this hunk'
                          : 'Stage this hunk'
                    }
                    className={`dl-checkbox ${isChecked ? 'checked' : isIndeterminate ? 'indeterminate' : ''}`}
                    style={{
                      width: 14,
                      height: 14,
                      opacity: hasUnsavedChanges ? 0.45 : 1,
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleHunkStage(r.hunkIndex, !isChecked);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === ' ' || e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        onToggleHunkStage(r.hunkIndex, !isChecked);
                      }
                    }}
                  >
                    {isChecked && <Check size={9} strokeWidth={3} />}
                    {isIndeterminate && <Minus size={9} strokeWidth={3} />}
                  </span>
                )}

                {canRevert && (
                  <button
                    type="button"
                    className="dl-hunk-revert-btn"
                    title={`Revert this hunk from HEAD (${describeShortcut('Mod+Z')} to undo)`}
                    aria-label={`Revert hunk ${r.hunkIndex + 1}`}
                    onClick={() => onRevertHunk(r.hunkIndex)}
                  >
                    <ChevronsRight size={13} />
                  </button>
                )}
              </div>
            );
          })}
      </div>
    </div>
  );
}
