import type { DiffHunk } from '../../../shared/protocol';

export function OverviewRuler({
  hunks,
  totalLines,
  activeHunkIndex,
  onSelectHunk,
}: {
  hunks: DiffHunk[];
  totalLines: number;
  activeHunkIndex: number;
  onSelectHunk: (idx: number) => void;
}) {
  const denom = Math.max(1, totalLines);

  return (
    <div className="dl-overview-ruler" aria-label="Diff Overview Ruler">
      <div className="dl-bridge-header-spacer" />
      <div className="dl-overview-track">
        {hunks.map((h, i) => {
          const topPct = Math.max(0, Math.min(99, (h.rightStart / denom) * 100));
          const spanLines = Math.max(1, h.rightEnd - h.rightStart);
          const heightPct = Math.max(0.6, Math.min(100 - topPct, (spanLines / denom) * 100));
          return (
            <div
              key={h.id}
              className={`dl-overview-tick ${h.kind} ${i === activeHunkIndex ? 'active' : ''}`}
              style={{ top: `${topPct}%`, height: `${heightPct}%` }}
              title={`Hunk ${i + 1} (${h.kind})`}
              onClick={() => onSelectHunk(i)}
            />
          );
        })}
      </div>
    </div>
  );
}
