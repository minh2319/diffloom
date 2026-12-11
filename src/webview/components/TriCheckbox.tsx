import { Check, Minus } from 'lucide-react';
import type { CheckState } from '../lib/changesTree';

export function TriCheckbox({
  state,
  onClick,
  ariaLabel,
  title,
}: {
  state: CheckState;
  onClick: () => void;
  ariaLabel: string;
  title?: string;
}) {
  return (
    <span
      role="checkbox"
      tabIndex={-1}
      aria-checked={state === 'indeterminate' ? 'mixed' : state === 'checked'}
      aria-label={ariaLabel}
      title={title}
      className={`dl-checkbox ${state}`}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      {state === 'checked' && <Check size={10} strokeWidth={3} />}
      {state === 'indeterminate' && <Minus size={10} strokeWidth={3} />}
    </span>
  );
}
