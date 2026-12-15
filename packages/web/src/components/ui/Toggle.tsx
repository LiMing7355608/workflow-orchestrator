import { cn } from '../../lib/cn';

interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
  className?: string;
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled = false,
  className,
}: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'studio-switch inline-flex shrink-0 items-center rounded-full border disabled:pointer-events-none disabled:opacity-50',
        checked ? 'border-primary bg-primary' : 'border-passive bg-surface',
        className,
      )}
    >
      <span aria-hidden="true" className={cn('size-4 rounded-full', checked ? 'bg-white' : 'bg-passive')} />
    </button>
  );
}
