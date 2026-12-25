'use client';

import { InputHTMLAttributes, forwardRef } from 'react';
import { fieldLabelClass, fieldSize } from './inputs/_shared';

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ label, error, className = '', ...props }, ref) => {
    return (
      <div className="space-y-1.5">
        {label && (
          <label htmlFor={props.id} className={fieldLabelClass()}>
            {label}
          </label>
        )}
        <input
          ref={ref}
          className={`w-full px-3 ${fieldSize('default')} bg-input-bg border rounded-input outline-none transition-all duration-150 text-input-text
            ${error
              ? 'border-input-border-error focus:ring-2 focus:ring-input-ring-error'
              : 'border-input-border hover:border-input-border-hover focus:border-input-border-focus focus:ring-2 focus:ring-input-ring'
            }
            placeholder:text-input-text-placeholder
            ${className}`}
          aria-invalid={error ? true : undefined}
          {...props}
        />
        {error && (
          <p role="alert" className="text-xs text-input-error">{error}</p>
        )}
      </div>
    );
  }
);

Input.displayName = 'Input';
