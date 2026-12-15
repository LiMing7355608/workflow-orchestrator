import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'danger'
  | 'link';

export type ButtonSize = 'sm' | 'md' | 'icon';

const baseStyles =
  'studio-button inline-flex items-center justify-center gap-2 whitespace-nowrap font-medium transition-colors disabled:pointer-events-none disabled:opacity-50';

const variantStyles: Record<ButtonVariant, string> = {
  primary: 'border border-transparent bg-primary text-white hover:bg-primary-hover',
  secondary:
    'border border-line bg-surface text-ink hover:border-line-strong hover:bg-subtle',
  ghost:
    'border border-transparent text-muted hover:bg-subtle hover:text-ink',
  danger: 'border border-transparent bg-danger text-white hover:bg-red-800',
  link: 'px-0 text-accent underline-offset-4 hover:underline',
};

const sizeStyles: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-[12px]',
  md: 'h-9 px-4 text-[13px]',
  icon: 'h-8 w-8',
};

interface ButtonStyleOptions {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
}

export function buttonStyles({
  variant = 'primary',
  size = 'md',
  className,
}: ButtonStyleOptions = {}) {
  return cn(baseStyles, variantStyles[variant], sizeStyles[size], className);
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  function Button(
    { className, variant = 'primary', size = 'md', type = 'button', title, ...props },
    ref,
  ) {
    return (
      <button
        ref={ref}
        type={type}
        title={title ?? (size === 'icon' ? props['aria-label'] : undefined)}
        className={buttonStyles({ variant, size, className })}
        {...props}
      />
    );
  },
);
