import { ChevronsLeft, ChevronsRight, X } from 'lucide-react';
import type { MergeChangeKind, MergeSideState } from '../../../shared/protocol';

export interface VisibleMergeRibbon {
  hunkId: number;
  hunkIndex: number;
  kind: MergeChangeKind;
  sideState: MergeSideState;
  path: string;
  buttonTop: number;
  active: boolean;
}

function ribbonColors(
  kind: MergeChangeKind,
  side: 'left' | 'right',
  sideState: MergeSideState,
): { fill: string; stroke: string } {
  if (sideState !== 'pending') {
    return {
      fill: 'rgba(157, 160, 168, 0.1)',
      stroke: 'rgba(157, 160, 168, 0.28)',
    };
  }
  if (kind === 'conflict') {
    return {
      fill: 'rgba(204, 78, 92, 0.3)',
      stroke: '#e06c75',
    };
  }
  if (kind === 'both-same') {
    return {
      fill: 'rgba(42, 172, 184, 0.28)',
      stroke: '#2aacb8',
    };
  }
  if (side === 'left') {
    return {
      fill: 'rgba(77, 130, 199, 0.3)',
      stroke: '#56a8f5',
    };
  }
  return {
    fill: 'rgba(77, 143, 89, 0.3)',
    stroke: '#6ec278',
  };
}

export function MergeBridge({
  side,
  ribbons,
  viewportHeight,
  onAccept,
  onIgnore,
  onSelectHunk,
}: {
  side: 'left' | 'right';
  ribbons: VisibleMergeRibbon[];
  viewportHeight: number;
  onAccept: (hunkId: number) => void;
  onIgnore: (hunkId: number) => void;
  onSelectHunk: (hunkIndex: number) => void;
}) {
  const isLeft = side === 'left';

  return (
    <div className="dl-merge-bridge-col">
      <div className="dl-bridge-header-spacer" />
      <div className="dl-bridge-canvas">
        <svg className="dl-bridge-svg" preserveAspectRatio="none">
          {ribbons.map((r) => {
            const colors = ribbonColors(r.kind, side, r.sideState);
            return (
              <path
                key={r.hunkId}
                d={r.path}
                fill={colors.fill}
                stroke={colors.stroke}
                strokeWidth={r.active ? 1.4 : 0.85}
                strokeOpacity={r.sideState === 'pending' ? (r.active ? 0.95 : 0.65) : 0.35}
                style={{ pointerEvents: 'auto', cursor: 'pointer' }}
                onClick={() => onSelectHunk(r.hunkIndex)}
              />
            );
          })}
        </svg>

        {ribbons
          .filter(
            (r) =>
              r.sideState === 'pending' && r.buttonTop >= -4 && r.buttonTop <= viewportHeight - 18,
          )
          .map((r) => (
            <div
              key={`mact-${side}-${r.hunkId}`}
              className="dl-hunk-actions"
              style={{ top: Math.max(2, r.buttonTop) }}
            >
              {isLeft ? (
                <>
                  <button
                    type="button"
                    className="dl-hunk-revert-btn"
                    title="Accept Yours into Result (append if Theirs already applied)"
                    aria-label={`Accept left change ${r.hunkIndex + 1}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onAccept(r.hunkId);
                    }}
                  >
                    <ChevronsRight size={13} />
                  </button>
                  <button
                    type="button"
                    className="dl-hunk-revert-btn dl-merge-ignore-btn"
                    title="Ignore Yours change"
                    aria-label={`Ignore left change ${r.hunkIndex + 1}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onIgnore(r.hunkId);
                    }}
                  >
                    <X size={11} />
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="dl-hunk-revert-btn dl-merge-ignore-btn"
                    title="Ignore Theirs change"
                    aria-label={`Ignore right change ${r.hunkIndex + 1}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onIgnore(r.hunkId);
                    }}
                  >
                    <X size={11} />
                  </button>
                  <button
                    type="button"
                    className="dl-hunk-revert-btn"
                    title="Accept Theirs into Result (append if Yours already applied)"
                    aria-label={`Accept right change ${r.hunkIndex + 1}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onAccept(r.hunkId);
                    }}
                  >
                    <ChevronsLeft size={13} />
                  </button>
                </>
              )}
            </div>
          ))}
      </div>
    </div>
  );
}
