import { useId, type ReactNode } from 'react';
import { cn } from '../../lib/cn';

interface FieldProps {
  label: string;
  hint?: string;
  children: ReactNode;
  className?: string;
  htmlFor?: string;
}

export function Field({ label, hint, children, className, htmlFor }: FieldProps) {
  const id = useId();
  const heading = htmlFor ? <label htmlFor={htmlFor} className="text-[11px] font-medium text-muted">{label}</label> :
    <span id={id} className="text-[11px] font-medium text-muted">{label}</span>;
  return (
    <div className={cn('space-y-1.5', className)} role={htmlFor ? undefined : 'group'} aria-labelledby={htmlFor ? undefined : id}>
      <div className="flex items-center justify-between gap-2">
        {heading}
        {hint ? <span className="text-[10px] text-passive">{hint}</span> : null}
      </div>
      {children}
    </div>
  );
}
