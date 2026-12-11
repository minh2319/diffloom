import {
  Check,
  GitBranch,
  GitCompareArrows,
  GitMerge,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import type { BranchListItem } from '../../shared/protocol';
import { useActionStore } from '../store/actionStore';
import { useRepoStore } from '../store/repoStore';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';

export function BranchMenu({ onClose }: { onClose: () => void }) {
  const branches = useRepoStore((s) => s.branches);
  const loading = useRepoStore((s) => s.loadingBranches);
  const currentName = useRepoStore((s) => s.status?.branch.name);
  const createBranch = useRepoStore((s) => s.createBranch);
  const { switchBranch, mergeBranch, rebaseBranch, deleteBranch, openDialog } =
    useActionStore.getState();

  const [filter, setFilter] = useState('');
  const [newName, setNewName] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);

  const groups = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const matching = branches.filter((b) => !q || b.name.toLowerCase().includes(q));
    return [
      { title: 'Local Branches', items: matching.filter((b) => !b.remote) },
      { title: 'Remote Branches', items: matching.filter((b) => b.remote) },
    ].filter((g) => g.items.length > 0);
  }, [branches, filter]);

  const switchTo = (b: BranchListItem) => {
    onClose();
    if (!b.current) {
      void switchBranch(b.name, b.remote);
    }
  };

  const create = async () => {
    if (newName.trim() && (await createBranch(newName))) {
      onClose();
    }
  };

  const openMenu = (b: BranchListItem, x: number, y: number) => {
    const item = (
      id: string,
      label: string,
      icon: ReactNode,
      run: () => void,
      danger = false,
    ): ContextMenuItem => ({
      type: 'item',
      id,
      label,
      icon,
      danger,
      onSelect: () => {
        onClose();
        run();
      },
    });
    const items: ContextMenuItem[] = [];
    if (!b.current) {
      items.push(
        item('switch', b.remote ? 'Check Out' : 'Switch', <GitBranch size={13} />, () => switchTo(b)),
        { type: 'separator', id: 'sep-1' },
        item('merge', `Merge into ${currentName}`, <GitMerge size={13} />, () => void mergeBranch(b.name)),
        item('rebase', `Rebase ${currentName} onto This`, <GitCompareArrows size={13} />, () =>
          void rebaseBranch(b.name),
        ),
      );
    }
    if (!b.remote) {
      items.push(
        ...(b.current ? [] : [{ type: 'separator' as const, id: 'sep-2' }]),
        item('rename', 'Rename…', <Pencil size={13} />, () => openDialog({ kind: 'renameBranch', name: b.name })),
      );
      if (!b.current) {
        items.push(
          item('delete', 'Delete', <Trash2 size={13} />, () => void deleteBranch(b.name, false), true),
        );
      }
    }
    setMenu({ x, y, items });
  };

  return (
    <div className="dl-popover" role="dialog" aria-label="Branches">
      <div className="dl-popover-section">
        <div className="dl-filter-wrap">
          <input
            className="dl-filter-input"
            placeholder="Filter branches..."
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              const first = groups[0]?.items[0];
              if (e.key === 'Enter' && first) {
                switchTo(first);
              }
            }}
            autoFocus
          />
        </div>
        <div style={{ display: 'flex', gap: 5 }}>
          <div className="dl-filter-wrap" style={{ flex: 1 }}>
            <Plus size={12} style={{ color: 'var(--jb-text-muted)', flexShrink: 0 }} />
            <input
              className="dl-filter-input"
              placeholder="New branch name..."
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void create();
                }
              }}
            />
          </div>
          <button
            type="button"
            className="dl-icon-btn primary"
            disabled={!newName.trim()}
            onClick={() => void create()}
          >
            Create
          </button>
        </div>
      </div>

      <div className="dl-popover-list">
        {groups.length === 0 && (
          <div style={{ padding: '10px 12px', color: 'var(--jb-text-muted)' }}>
            {loading && branches.length === 0 ? 'Loading branches…' : 'No branches match.'}
          </div>
        )}
        {groups.map((g) => (
          <div key={g.title}>
            <div className="dl-popover-heading">{g.title}</div>
            {g.items.map((b) => (
              <div
                key={b.name}
                className={`dl-branch-row ${b.current ? 'current' : ''}`}
                role="button"
                tabIndex={0}
                title={[b.name, b.lastCommitDate, b.lastCommitSubject].filter(Boolean).join('\n')}
                onClick={() => switchTo(b)}
                onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && switchTo(b)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openMenu(b, e.clientX, e.clientY);
                }}
              >
                <span style={{ width: 14, display: 'inline-flex', flexShrink: 0 }}>
                  {b.current && <Check size={13} />}
                </span>
                <span className="dl-branch-name">{b.name}</span>
                {(Boolean(b.ahead) || Boolean(b.behind)) && (
                  <span className="dl-ab-badge">
                    {[b.ahead && `↑${b.ahead}`, b.behind && `↓${b.behind}`].filter(Boolean).join(' ')}
                  </span>
                )}
                {b.upstreamGone && (
                  <span className="dl-ab-badge" title="Its branch on the remote was deleted">
                    gone
                  </span>
                )}
                {!(b.current && b.remote) && (
                  <button
                    type="button"
                    className="dl-row-menu-btn"
                    aria-label={`Actions for ${b.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      const rect = e.currentTarget.getBoundingClientRect();
                      openMenu(b, rect.left, rect.bottom + 2);
                    }}
                  >
                    <MoreHorizontal size={13} />
                  </button>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
    </div>
  );
}
