'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';

/**
 * Closing a form with unsaved edits asks first: the edits live only in the
 * form, so they cannot be brought back. Leaving the page warns too. The one
 * guard every side panel form uses (Edit project, a template, a section).
 * Render `dialog` beside the form (TaskPanelShell's `after`) and close with
 * `requestClose`.
 *
 * A form that is a screen of its own rather than a panel (a project's Settings
 * tab) passes `{ links: true }`: following an in-app link while it has edits
 * asks through the same dialog, and Discard goes on to that link.
 */
export function useDiscardGuard(
  dirty: boolean,
  onClose: () => void,
  message = 'Your edits are not saved. Discarding them cannot be undone.',
  { links = false, onDiscard }: { links?: boolean; onDiscard?: () => void } = {},
) {
  const router = useRouter();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // The in-app link a guarded click was going to, followed on Discard.
  const [leaveTo, setLeaveTo] = useState<string | null>(null);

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
      setLeaveTo(`${url.pathname}${url.search}${url.hash}`);
      setConfirmDiscard(true);
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [links, dirty]);

  const requestClose = () => {
    if (dirty) setConfirmDiscard(true);
    else onClose();
  };

  const dialog = (
    <ConfirmDialog
      isOpen={confirmDiscard}
      onClose={() => { setConfirmDiscard(false); setLeaveTo(null); }}
      onConfirm={() => {
        onDiscard?.();
        if (leaveTo) router.push(leaveTo);
        else onClose();
      }}
      title="Discard changes?"
      message={message}
      confirmLabel="Discard"
    />
  );

  return { requestClose, dialog };
}
