'use client';

import { leaveField, whenSavesSettle } from './pending-saves';
import { useEffect, useEffectEvent, useId, useState } from 'react';
import { useRouter } from 'next/navigation';
import { guardHistory, leaveHistory } from '@/lib/history-guard';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';

/**
 * Closing a form with unsaved edits asks first: the edits live only in the
 * form, so they cannot be brought back. Leaving the page warns too. The one
 * guard every side panel form uses (Edit project, a template, a section).
 * Render `dialog` beside the form (TaskPanelShell's `after`) and close with
 * `requestClose`.
 *
 * A form that is a screen of its own rather than a panel (a project's Settings
 * tab) passes `{ links: true }`: following an in-app link, or going Back, while
 * it has edits asks through the same dialog, and Discard goes on from there.
 * `address: true` is for one the address itself opens (?task=): Back on the
 * same page closes it, so that asks too.
 */
export function useDiscardGuard(
  dirty: boolean,
  onClose: () => void,
  message = 'Your edits are not saved. Discarding them cannot be undone.',
  { links = false, address = false, onDiscard, autoSave = false }: { links?: boolean; address?: boolean; onDiscard?: () => void; autoSave?: boolean } = {},
) {
  const router = useRouter();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // The in-app link a guarded click was going to, followed on Discard.
  const [leaveTo, setLeaveTo] = useState<string | null>(null);
  // Back and Forward: how far they were going.
  const guardId = useId();
  const [steps, setSteps] = useState<number | null>(null);

  // A normal link, Back and Forward wait through typing delays and outstanding
  // writes. Invalid or failed edits still require a deliberate decision before leaving.
  const goOn = useEffectEvent(() => {
    if (dirty) { setConfirmDiscard(true); return; }
    setLeaveTo(null);
    setSteps(null);
    if (steps !== null) leaveHistory(guardId, steps);
    else if (leaveTo) router.push(leaveTo);
  });
  const leaving = leaveTo !== null || steps !== null;
  useEffect(() => {
    if (!autoSave || !leaving || confirmDiscard) return;
    const cancel = () => { setLeaveTo(null); setSteps(null); };
    const stop = whenSavesSettle(() => goOn());
    // New input supersedes a navigation that is waiting on a slow save.
    document.addEventListener('pointerdown', cancel, true);
    document.addEventListener('keydown', cancel, true);
    return () => {
      stop();
      document.removeEventListener('pointerdown', cancel, true);
      document.removeEventListener('keydown', cancel, true);
    };
  }, [autoSave, leaving, leaveTo, steps, confirmDiscard]);

  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  useEffect(() => {
    if (!links || !dirty) return;
    const onClick = (e: MouseEvent) => {
      // A new tab or window keeps this page and its edits.
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = (e.target as Element | null)?.closest?.('a[href]');
      if (!(link instanceof HTMLAnchorElement) || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
      const url = new URL(link.href, window.location.href);
      // Another site unloads the page, which the browser's own prompt covers;
      // a link to this same screen (another of its tabs) keeps the form.
      if (url.origin !== window.location.origin || url.pathname === window.location.pathname) return;
      e.preventDefault();
      e.stopPropagation();
      setSteps(null);
      setLeaveTo(`${url.pathname}${url.search}${url.hash}`);
      if (autoSave) leaveField();
      else setConfirmDiscard(true);
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [links, dirty, autoSave]);

  // Back and Forward ask the same way.
  useEffect(() => {
    if (!links || !dirty) return;
    return guardHistory(guardId, (by) => {
      setLeaveTo(null);
      setSteps(by);
      if (autoSave) leaveField();
      else setConfirmDiscard(true);
    }, address);
  }, [links, address, dirty, autoSave, guardId]);

  const requestClose = () => {
    if (dirty) setConfirmDiscard(true);
    else onClose();
  };

  const dialog = (
    <ConfirmDialog
      isOpen={confirmDiscard}
      onClose={() => { setConfirmDiscard(false); setLeaveTo(null); setSteps(null); }}
      onConfirm={() => {
        onDiscard?.();
        if (steps !== null) leaveHistory(guardId, steps);
        else if (leaveTo) router.push(leaveTo);
        else onClose();
      }}
      title="Discard changes?"
      message={message}
      confirmLabel="Discard"
    />
  );

  return { requestClose, dialog };
}
