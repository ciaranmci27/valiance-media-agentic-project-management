'use client';

import { useState } from 'react';
import type { ChatConnectionCard } from '@/lib/assistant';
import { Check } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { toast } from '@/components/ui/Toast';
import { invalidateTables } from '@/lib/query-cache';
import { providerLabel, type IdentityView } from '@/lib/identities';
import { workspaceApi } from '@/lib/agent-workspace';

const METHOD_WORDS: Record<string, string> = {
  link: 'you confirmed it',
  admin: 'linked by an admin',
  directory: 'from your directory',
};

export function ChatAccountRow({ identity, connections, onUnlink, disabled, isDemo }: {
  identity: IdentityView;
  connections: ChatConnectionCard[];
  onUnlink: () => void;
  disabled: boolean;
  isDemo: boolean;
}) {
  const handle = identity.handle ?? identity.external_id;
  const linked = connections.some((bot) => bot.enabled);
  const method = identity.verified_method && METHOD_WORDS[identity.verified_method];
  return (
    <div className="flex items-start gap-3">
      <ProviderLogo provider={identity.provider} label={providerLabel(identity.provider)} size="md" tile badge={identity.verified ? 'done' : 'waiting'} decorative />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-medium text-zinc-100">{providerLabel(identity.provider)}</span>
          <span className="truncate text-sm text-zinc-300" title={identity.external_id}>{handle}</span>
          {!identity.verified ? <Pill tone="waiting" dot>Not verified</Pill>
            : linked ? <Pill tone="good" icon={<Check size={11} aria-hidden="true" />}>Connected</Pill>
              : <Pill>{connections.length ? 'Off' : 'Verified'}</Pill>}
        </div>
        <p className="mt-0.5 wrap-anywhere text-xs text-zinc-400">
          {[identity.workspace_id, method].filter(Boolean).join(' · ')}
        </p>
        {connections.map((bot) => (
          <div key={bot.id} className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
            <span>{bot.bot_handle || bot.display_name}</span>
            {!bot.enabled ? <span>Switched off by an admin</span> : !isDemo && bot.open_url && (
              <Button size="sm" variant="secondary" href={bot.open_url} target="_blank" rel="noreferrer"
                aria-label={`Open ${bot.bot_handle || bot.display_name}`}>Open</Button>
            )}
          </div>
        ))}
      </div>
      <Button variant="ghost" size="sm" onClick={onUnlink} disabled={disabled} aria-label={`Unlink ${providerLabel(identity.provider)} account ${handle}`}>
        Unlink
      </Button>
    </div>
  );
}

/**
 * Unlinking a chat account, with its confirmation: `ask(identity)` opens it,
 * `dialog` renders it. Unlinking stops the assistant acting for the person
 * through that account; linking again takes the assistant's one-time link.
 */
export function useUnlinkChatAccount() {
  const [removing, setRemoving] = useState<IdentityView | null>(null);
  const [busy, setBusy] = useState(false);

  const unlink = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      await workspaceApi(`/api/workspace/me/identities/${encodeURIComponent(removing.id)}`, { method: 'DELETE' });
      invalidateTables(['member_identities']);
      toast('success', `${providerLabel(removing.provider)} account unlinked`);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not unlink the account');
    } finally {
      setBusy(false);
      setRemoving(null);
    }
  };

  const dialog = (
    <ConfirmDialog
      isOpen={!!removing}
      onClose={() => setRemoving(null)}
      onConfirm={unlink}
      title="Unlink this account?"
      message={removing
        ? `Your assistant will no longer know ${removing.handle ?? removing.external_id} on ${providerLabel(removing.provider)} is you, and cannot act for you through it. You can link it again from the assistant.`
        : ''}
      confirmLabel="Unlink"
    />
  );
  return { ask: setRemoving, busy, dialog };
}
