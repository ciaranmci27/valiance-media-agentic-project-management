'use client';

import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';

/**
 * Explicit submissions only, e.g. creating a view, changing access or
 * updating a project that notifies people. Existing settings use AutoSave.
 * Keep these actions inside the panel footer or at the end of the form.
 */
export function SaveBar({
  dirty,
  saving = false,
  onDiscard,
  onSave,
  form,
  saveLabel,
  discardLabel = 'Discard',
  message,
  disabled = false,
  placement = 'inline',
  className = '',
}: {
  dirty: boolean;
  saving?: boolean;
  onDiscard: () => void;
  /** Left out when `form` submits instead. */
  onSave?: () => void;
  /** The form's id: Save becomes its submit button. */
  form?: string;
  saveLabel?: string;
  discardLabel?: string;
  /** Optional consequence or validation message. */
  message?: string;
  /** Save stays off while the form has errors. */
  disabled?: boolean;
  placement?: 'panel' | 'inline';
  /** Spacing inside the form. */
  className?: string;
}) {
  if (!dirty && !saving) return null;
  return (
    <div
      role="group"
      aria-label="Form actions"
      className={`flex shrink-0 flex-wrap items-center justify-end gap-x-4 gap-y-2 ${placement === 'panel'
        ? 'border-t border-surface-border px-5 py-3' : ''
      } ${className}`}
    >
      {message && <span role="status" className="max-w-sm px-1 text-xs wrap-anywhere text-zinc-300">{message}</span>}
      <div className="flex max-w-full flex-wrap items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onDiscard} disabled={saving}>{discardLabel}</Button>
        <Button
          type={form ? 'submit' : 'button'}
          form={form}
          size="sm"
          onClick={onSave}
          disabled={saving || disabled}
          icon={saving ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : undefined}
        >
          {saving ? 'Saving' : saveLabel ?? 'Save'}
        </Button>
      </div>
    </div>
  );
}
