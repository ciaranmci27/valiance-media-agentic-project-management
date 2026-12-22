'use client';

import { useEffectEvent, useLayoutEffect, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { usePendingSave } from './pending-saves';
import { Button } from '@/components/ui/Button';

interface Props {
  /** A serializable snapshot of the edits. Never use a new timestamp or a File. */
  value: unknown;
  dirty: boolean;
  saving: boolean;
  /** Pause while editing a number or waiting for an access check. */
  paused?: boolean;
  disabled?: boolean;
  message?: string | null;
  /** A discrete choice can use zero. Text waits for typing to stop. */
  delay?: number;
  onSave: () => Promise<void | boolean>;
  onDiscard: () => void;
  discardLabel?: string;
  className?: string;
}

interface Attempt {
  key: string;
  status: 'pending' | 'failed' | 'saved';
  error?: string;
}

/**
 * One outstanding write per form. The form owns its draft, permission and
 * conflict checks, and merges an accepted response with any newer edits.
 * A failed snapshot waits for a real edit or an explicit retry, including
 * when a hidden tab is shown again. No writes on cleanup or navigation.
 */
export function AutoSave({
  value, dirty, saving, paused, disabled, message, delay = 700,
  onSave, onDiscard, discardLabel = 'Discard', className = '',
}: Props) {
  const key = JSON.stringify(value) ?? '';
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [retry, setRetry] = useState(false);
  const pending = saving || attempt?.status === 'pending';
  if (attempt && !pending && (attempt.key !== key || (!dirty && attempt.status === 'saved'))) setAttempt(null);

  const ready = dirty && !pending && !paused && !disabled && !attempt;
  usePendingSave(ready || pending);
  // Renders and cache refreshes must not restart the timer. Check the latest
  // committed draft again before starting, and only submit that draft.
  const submit = useEffectEvent(async (scheduled: string) => {
    if (!ready || key !== scheduled) return;
    setRetry(false);
    setAttempt({ key, status: 'pending' });
    try {
      const result = await onSave();
      setAttempt({ key, status: result === false ? 'failed' : 'saved' });
    } catch (error) {
      setAttempt({ key, status: 'failed', error: error instanceof Error ? error.message : undefined });
    }
  });

  useLayoutEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => { void submit(key); }, retry ? 0 : delay);
    return () => window.clearTimeout(timer);
  }, [ready, key, delay, retry]);

  const failed = attempt?.status === 'failed';
  // Keep the form still during normal edits. Only recovery needs visible controls.
  if (!dirty && !pending) return null;
  if (pending || (!failed && !(disabled && message))) {
    return <span className="sr-only" role="status">{pending ? 'Saving' : attempt?.status === 'saved' ? 'Saved' : ''}</span>;
  }

  return (
    <div className={`mt-3 flex flex-wrap items-center gap-2 ${className}`}>
      <span role="alert" className="flex min-w-0 items-center gap-2 text-xs text-red-300">
        <AlertCircle size={14} className="shrink-0" aria-hidden="true" />
        <span className="wrap-anywhere">{message || attempt?.error || 'Could not save your changes.'}</span>
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => { setAttempt(null); onDiscard(); }}>{discardLabel}</Button>
        {failed && !disabled && (
          <Button type="button" variant="secondary" size="sm" disabled={paused}
            onClick={() => { setRetry(true); setAttempt(null); }}>Try again</Button>
        )}
      </div>
    </div>
  );
}
