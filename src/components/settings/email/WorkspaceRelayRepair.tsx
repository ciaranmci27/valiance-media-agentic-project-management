'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { toast } from '@/components/ui/Toast';
import { announceInboxChange, inboxSettingsClient } from '@/lib/communications/inbox-client';
import type { InboxSettings } from '@/lib/communications/inbox-types';
import { configuredRelay, isExampleDomain } from '@/lib/communications/email/relay';
import { useDemo } from '@/lib/demo-context';

export function WorkspaceRelayRepair({ inbox, relay, onSaved, disabled, onBusy }: {
  inbox: InboxSettings;
  relay: string;
  onSaved: (updated: InboxSettings) => void;
  disabled?: boolean;
  onBusy?: (busy: boolean) => void;
}) {
  const { isDemoMode } = useDemo();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const domain = configuredRelay(relay);
  if (isDemoMode || !domain || !isExampleDomain(inbox.routing_domain)) return null;

  async function repair() {
    if (busy || disabled) return;
    setBusy(true);
    onBusy?.(true);
    setError(null);
    try {
      const updated = await inboxSettingsClient(isDemoMode).useWorkspaceRelay(inbox.id);
      onSaved(updated);
      announceInboxChange();
      toast('success', updated.enabled ? 'Relay connected. Send a new test email.' : 'Relay connected. Your inbox is still off.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not connect the relay. Try again.');
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  }

  return (
    <div className="space-y-3 text-sm text-zinc-300">
      <p className="break-words">Connect <strong>{inbox.address}</strong> to <strong>{inbox.routing_local_part}@{domain}</strong>. If you already forward there, keep your rule and send a new test email after connecting.</p>
      <Button size="sm" onClick={() => void repair()} disabled={busy || disabled}>{busy ? 'Connecting…' : 'Use workspace relay'}</Button>
      {error && <p role="alert" className="text-red-300">{error}</p>}
    </div>
  );
}
