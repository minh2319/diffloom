import { ArrowDown, ArrowUp, GripVertical, Loader2, Play, X } from 'lucide-react';
import { useState } from 'react';
import type { RebaseAction, RebasePlanItem } from '../../../shared/protocol';

const ACTION_ORDER: RebaseAction[] = ['pick', 'reword', 'squash', 'fixup', 'drop'];

export function InteractiveRebaseModal({
  ontoShortHash,
  initialItems,
  busy,
  onStart,
  onClose,
}: {
  ontoShortHash: string;
  initialItems: RebasePlanItem[];
  busy: boolean;
  onStart: (items: RebasePlanItem[]) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<RebasePlanItem[]>(initialItems);
  const [dragIndex, setDragIndex] = useState<number | null>(null);

  const cycleAction = (idx: number) => {
    setItems((prev) =>
      prev.map((item, i) => {
        if (i !== idx) {
          return item;
        }
        const nextAction = ACTION_ORDER[(ACTION_ORDER.indexOf(item.action) + 1) % ACTION_ORDER.length];
        return {
          ...item,
          action: nextAction,
          newMessage: nextAction === 'reword' ? (item.newMessage ?? item.message ?? item.subject) : item.newMessage,
        };
      }),
    );
  };

  const setAction = (idx: number, action: RebaseAction) => {
    setItems((prev) =>
      prev.map((item, i) =>
        i === idx
          ? {
              ...item,
              action,
              newMessage: action === 'reword' ? (item.newMessage ?? item.message ?? item.subject) : item.newMessage,
            }
          : item,
      ),
    );
  };

  const setNewMessage = (idx: number, msg: string) => {
    setItems((prev) => prev.map((item, i) => (i === idx ? { ...item, newMessage: msg } : item)));
  };

  const moveItem = (from: number, to: number) => {
    if (to < 0 || to >= items.length || from === to) {
      return;
    }
    setItems((prev) => {
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  };

  const firstActive = items.find((i) => i.action !== 'drop');
  const invalidLead =
    firstActive !== undefined &&
    (firstActive.action === 'squash' || firstActive.action === 'fixup');

  return (
    <div className="dl-modal-backdrop" onClick={onClose}>
      <div
        className="dl-modal dl-rebase-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Interactive Rebase"
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <h4 style={{ margin: 0 }}>
            Interactive Rebase onto <code>{ontoShortHash}</code> ({items.length} commits)
          </h4>
          <button type="button" className="dl-icon-btn" style={{ padding: '0 4px' }} onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        <p style={{ marginBottom: 10, fontSize: 12 }}>
          Drag rows to reorder (top runs first). Click an action badge to cycle{' '}
          <code>pick / reword / squash / fixup / drop</code>.
        </p>

        <div className="dl-rebase-list">
          {items.map((item, idx) => (
            <div
              key={item.hash}
              className={`dl-rebase-row action-${item.action} ${dragIndex === idx ? 'dragging' : ''}`}
              draggable
              onDragStart={() => setDragIndex(idx)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => {
                if (dragIndex !== null && dragIndex !== idx) {
                  moveItem(dragIndex, idx);
                }
                setDragIndex(null);
              }}
              onDragEnd={() => setDragIndex(null)}
            >
              <div className="dl-rebase-row-main">
                <span className="dl-rebase-grip" title="Drag to reorder">
                  <GripVertical size={13} />
                </span>

                <button
                  type="button"
                  className={`dl-rebase-action-chip action-${item.action}`}
                  onClick={() => cycleAction(idx)}
                  title="Click to cycle action"
                >
                  {item.action}
                </button>

                <select
                  className="dl-select"
                  style={{ height: 22, padding: '0 4px', fontSize: 11 }}
                  value={item.action}
                  aria-label={`Action for ${item.shortHash}`}
                  onChange={(e) => setAction(idx, e.target.value as RebaseAction)}
                >
                  {ACTION_ORDER.map((act) => (
                    <option key={act} value={act}>
                      {act}
                    </option>
                  ))}
                </select>

                <span className="dl-log-col-hash" style={{ textAlign: 'left', width: 58 }}>
                  {item.shortHash}
                </span>

                <span
                  className={`dl-rebase-subject ${item.action === 'drop' ? 'dropped' : ''}`}
                  title={item.subject}
                >
                  {item.subject}
                </span>

                <div style={{ display: 'flex', gap: 2, flexShrink: 0 }}>
                  <button
                    type="button"
                    className="dl-icon-btn"
                    style={{ height: 20, padding: '0 3px' }}
                    disabled={idx === 0}
                    onClick={() => moveItem(idx, idx - 1)}
                    title="Move up"
                  >
                    <ArrowUp size={11} />
                  </button>
                  <button
                    type="button"
                    className="dl-icon-btn"
                    style={{ height: 20, padding: '0 3px' }}
                    disabled={idx === items.length - 1}
                    onClick={() => moveItem(idx, idx + 1)}
                    title="Move down"
                  >
                    <ArrowDown size={11} />
                  </button>
                </div>
              </div>

              {item.action === 'reword' && (
                <div className="dl-rebase-reword-wrap">
                  <textarea
                    className="dl-filter-input"
                    rows={Math.min(8, (item.newMessage ?? item.subject).split('\n').length + 1)}
                    style={{ width: '100%', resize: 'vertical', fontFamily: 'inherit' }}
                    value={item.newMessage ?? item.subject}
                    placeholder="New commit message…"
                    onChange={(e) => setNewMessage(idx, e.target.value)}
                  />
                </div>
              )}
            </div>
          ))}
        </div>

        {invalidLead && (
          <div className="dl-commit-error" style={{ marginBottom: 10 }}>
            The first kept commit cannot be squash or fixup — pick or reword it instead.
          </div>
        )}

        <div className="dl-modal-actions">
          <button type="button" className="dl-icon-btn secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="dl-icon-btn primary"
            disabled={busy || items.length === 0 || invalidLead}
            onClick={() => onStart(items)}
          >
            {busy ? <Loader2 size={13} className="dl-spin" /> : <Play size={13} />}
            <span>{busy ? 'Rebasing…' : 'Start Rebase'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
