import { forwardRef, type SelectHTMLAttributes } from 'react';
import './rounded-select.css';

/** A real select: labelled/form-associated, keyboard and typeahead handled by the browser. */
export const RoundedSelect = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(
  function RoundedSelect({ className = '', ...props }, ref) {
    return <select {...props} ref={ref} className={`studio-rounded-select ${className}`.trim()} />;
  },
);
