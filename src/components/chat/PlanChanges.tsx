'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { useEmailOnScreen } from '@/lib/chat/app-chat-client';
import { planLinesOf, undoablePlanChanges } from '@/lib/chat/chat-ui';
import type { ThreadItem } from './MessageBubble';

/** Quiet words to press. On a touch screen each has its own 44px, clear of a link above and the message's buttons below. */
const LINK = 'relative rounded text-zinc-400 underline-offset-2 transition-colors after:absolute after:-inset-x-1.5 after:-inset-y-1 hover:text-zinc-200 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-50 pointer-coarse:py-2.5';

/**
 * Under an answer that changed the plan of an email: Undo, and See the plan
 * while the plan is not already beside the chat (it is from 1280px, with
 * that email open). Only the newest answer offers them; one taken back says
 * so for good.
 */
export function PlanChanges({ message, newest, onUndo, onSee }: {
  message: ThreadItem;
  newest: boolean;
  onUndo: (message: ThreadItem) => Promise<void>;
  onSee: (message: ThreadItem) => void;
}) {
  const [busy, setBusy] = useState(false);
  const undone = useRef<HTMLParagraphElement>(null);
  const pressed = useRef(false);
  const lines = planLinesOf(message);
  const beside = useEmailOnScreen(lines?.threadId ?? '');
  const canUndo = undoablePlanChanges(message).length > 0;
  const isUndone = !canUndo && !!message.plan_changes?.some((change) => change.undone);
  // The button that had focus is gone: the word that took its place has it now.
  useLayoutEffect(() => {
    if (isUndone && pressed.current) undone.current?.focus({ preventScroll: true });
  }, [isUndone]);
  if (isUndone) return <p ref={undone} tabIndex={-1} className="text-xs text-zinc-400 focus:outline-none">Undone</p>;
  if (!newest || !lines) return null;
  const undo = async () => {
    pressed.current = true;
    setBusy(true);
    await onUndo(message);
    setBusy(false);
    pressed.current = false;
  };
  return (
    <p className="flex gap-3 text-xs">
      {canUndo && <button type="button" disabled={busy} onClick={() => void undo()} className={LINK}>Undo</button>}
      <button type="button" onClick={() => onSee(message)} className={`${LINK} ${beside ? 'xl:hidden' : ''}`}>See the plan</button>
    </p>
  );
}
