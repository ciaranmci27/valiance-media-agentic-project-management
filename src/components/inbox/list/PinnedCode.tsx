'use client';

import { useEffect, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { CopyValueButton } from '@/components/settings/EmailConnectChecklist';
import type { InboxLatestCode } from '@/lib/communications/inbox-types';
import { CODE_PIN_MINUTES } from '@/lib/communications/inbox-view';
import { formatAgo } from '@/lib/time-format';

/**
 * The newest one-time code, pinned above the Inbox while it is fresh, so
 * signing in never means opening Codes. It hides itself when it expires.
 */
export function PinnedCode({ code, onOpen }: { code: InboxLatestCode; onOpen: () => void }) {
  const expiresAt = new Date(code.received_at).getTime() + CODE_PIN_MINUTES * 60_000;
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    // Ticks each minute for the age, and once more when it expires.
    const tick = setInterval(() => setNow(new Date()), 60_000);
    const expire = setTimeout(() => setNow(new Date()), Math.max(0, expiresAt - Date.now()));
    return () => { clearInterval(tick); clearTimeout(expire); };
  }, [expiresAt]);
  if (now.getTime() >= expiresAt) return null;
  const from = code.sender?.name || code.sender?.address || 'A sender';
  return (
    <div className="flex items-center gap-2 border-b border-white/[0.06] bg-brand-500/10 px-3 py-2">
      <KeyRound size={14} className="flex-shrink-0 text-brand-300" aria-hidden="true" />
      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 flex-1 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        <span className="block truncate text-[11px] text-zinc-300">{from} code, {formatAgo(code.received_at, { now, midSentence: true })}</span>
        <span className="block font-mono text-sm tracking-wider text-white">{code.code ?? 'Open to see the code'}</span>
      </button>
      {code.code && <CopyValueButton value={code.code} label={`Copy the code from ${from}`} />}
    </div>
  );
}
