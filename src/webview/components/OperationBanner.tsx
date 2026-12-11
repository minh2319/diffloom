import { AlertTriangle, Check, GitMerge, Loader2, Play, SkipForward, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useRepoStore } from '../store/repoStore';

export function OperationBanner({ compact = false }: { compact?: boolean }) {
  const status = useRepoStore((s) => s.status);
  const operationBusy = useRepoStore((s) => s.operationBusy);
  const continueOperation = useRepoStore((s) => s.continueOperation);
  const skipOperation = useRepoStore((s) => s.skipOperation);
  const abortOperation = useRepoStore((s) => s.abortOperation);

  const [confirmAbort, setConfirmAbort] = useState(false);

  const operation = status?.operation ?? null;

  useEffect(() => {
    setConfirmAbort(false);
  }, [operation?.kind, operation?.step]);

  if (!operation) {
    return null;
  }

  const conflictCount = status?.files.filter((f) => f.stageState === 'conflicted').length ?? 0;
  const canSkip = operation.kind !== 'merge';

  return (
    <div className={`dl-op-banner ${compact ? 'compact' : ''}`} role="status">
      <div className="dl-op-banner-info">
        <GitMerge size={14} style={{ color: 'var(--jb-amber)', flexShrink: 0 }} />
        <span className="dl-op-banner-title">{operation.label}</span>
        {conflictCount > 0 ? (
          <span className="dl-merge-remaining" style={{ fontSize: 11 }}>
            <AlertTriangle size={10} style={{ marginRight: 3 }} />
            {conflictCount} {conflictCount === 1 ? 'conflict' : 'conflicts'} left
          </span>
        ) : (
          <span className="dl-merge-remaining resolved" style={{ fontSize: 11 }}>
            <Check size={10} style={{ marginRight: 3 }} />
            Ready to continue
          </span>
        )}
      </div>

      <div className="dl-op-banner-actions">
        <button
          type="button"
          className="dl-icon-btn primary"
          style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
          disabled={operationBusy || conflictCount > 0}
          title={
            conflictCount > 0
              ? `Resolve ${conflictCount} remaining conflict(s) before continuing`
              : `Continue ${operation.kind}`
          }
          onClick={() => void continueOperation()}
        >
          {operationBusy ? <Loader2 size={12} className="dl-spin" /> : <Play size={11} />}
          <span>Continue</span>
        </button>

        {canSkip && (
          <button
            type="button"
            className="dl-icon-btn secondary"
            style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
            disabled={operationBusy}
            title={`Skip current commit in ${operation.kind}`}
            onClick={() => void skipOperation()}
          >
            <SkipForward size={12} />
            {!compact && <span>Skip</span>}
          </button>
        )}

        {!confirmAbort ? (
          <button
            type="button"
            className="dl-icon-btn danger"
            style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
            disabled={operationBusy}
            title={`Abort ${operation.kind} and restore pre-operation state`}
            onClick={() => setConfirmAbort(true)}
          >
            <X size={12} />
            <span>Abort</span>
          </button>
        ) : (
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <button
              type="button"
              className="dl-icon-btn danger active"
              style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
              disabled={operationBusy}
              onClick={() => {
                setConfirmAbort(false);
                void abortOperation();
              }}
            >
              Confirm Abort
            </button>
            <button
              type="button"
              className="dl-icon-btn secondary"
              style={{ height: 24, padding: '0 6px', fontSize: 11.5 }}
              onClick={() => setConfirmAbort(false)}
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
