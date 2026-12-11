import { useEffect, type ReactNode } from 'react';

export function Modal({
  title,
  wide = false,
  onClose,
  actions,
  children,
}: {
  title: string;
  wide?: boolean;
  onClose: () => void;
  actions: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="dl-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`dl-modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <h4>{title}</h4>
        {children}
        <div className="dl-modal-actions">{actions}</div>
      </div>
    </div>
  );
}
