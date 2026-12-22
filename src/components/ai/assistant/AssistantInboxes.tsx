'use client';

import { useEffect, useRef, useState } from 'react';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { workspaceApi } from '@/lib/agent-workspace';
import type { AssistantInboxView } from '@/lib/api/assistant-inboxes';
import type { MyAssistantView } from '@/lib/assistant';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { invalidateTables, peekRead, setReadData, useRead } from '@/lib/query-cache';
import { formatAgo } from '@/lib/time-format';

const path = '/api/workspace/assistant/inboxes';
const changes = ['assistant_preferences', 'communications.inbox_access', 'communications.inbox_handlers'];

type Props = {
  assistant: NonNullable<MyAssistantView['assistant']>;
  onChanged?: () => void;
  onReadyChange?: (ready: boolean) => void;
  busy?: boolean;
  onSaving?: (saving: boolean) => void;
};

export function AssistantInboxes(props: Props) {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  if (isDemoMode || !teamMemberId || !hasPermission(access, 'inbound_email.personal') || !isModuleEnabled(access, 'inbox') || !isModuleEnabled(access, 'agents')) return null;
  const identity = teamMemberId + ':' + props.assistant.id;
  return <Choices key={identity} {...props} identity={identity} />;
}

function Choices({ assistant, identity, busy, onSaving, onChanged, onReadyChange }: Props & { identity: string }) {
  const read = {
    key: 'assistant-inboxes:' + identity,
    tables: [...changes, 'communications.inboxes', 'business_settings', 'api_keys', 'assistant_key_support'],
    load: () => workspaceApi<AssistantInboxView>(path),
  };
  const { data, failed, reload, revalidating } = useRead(read);
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  const [saving, setSaving] = useState('');
  const [error, setError] = useState('');
  const lock = useRef(false);
  const container = useRef<HTMLDivElement>(null);
  const shared = data?.inboxes.filter(row => row.shared) ?? [];
  const ready = !failed && data?.agent_id === assistant.id && shared.length > 0
    && shared.every(row => row.enabled && row.received_at && row.state !== 'problem');
  useEffect(() => { onReadyChange?.(ready); }, [ready, onReadyChange]);
  const waiting = data?.inboxes.some(inbox => inbox.enabled && !inbox.received_at);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && !lock.current && container.current?.getClientRects().length) reload();
    }, 30_000);
    return () => clearInterval(timer);
  }, [waiting, reload]);

  if (failed || (data && data.agent_id !== assistant.id)) return <EmptyState compact variant="error" title="Could not check inbox sharing" onRetry={reload} />;
  if (!data) return <SkeletonRows label="Checking your inboxes" rows={2} action className="-mx-4 lg:-mx-5" />;
  if (!data.inboxes.length) return <EmptyState compact title="Connect a personal inbox" description="Forward a copy of your mail to PM, then choose what to share."
    action={<Button size="sm" href={EMAIL_PAGES.mine}>Set up forwarding</Button>} />;

  const save = async (id: string, enabled: boolean) => {
    if (lock.current || busy) return;
    lock.current = true;
    setSaving(id);
    setError('');
    onSaving?.(true);
    try {
      const inbox_ids = data.inboxes.filter(row => row.id === id ? enabled : row.shared).map(row => row.id);
      const result = await workspaceApi<AssistantInboxView>(path, {
        method: 'PATCH', body: { agent_id: assistant.id, version: data.version, inbox_ids },
      });
      if (peekRead(read) === data && result.agent_id === assistant.id) setReadData(read, () => result);
      onChanged?.();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not confirm access. Check the inboxes and try again.');
    } finally {
      invalidateTables(changes);
      lock.current = false;
      setSaving('');
      onSaving?.(false);
    }
  };
  const disabled = busy || !!saving || revalidating;
  return (
    <div ref={container} className="space-y-3">
      <p className="wrap-anywhere text-xs leading-relaxed text-zinc-400">
        Choose which forwarded emails {assistant.name} can read. Sharing never sends mail.
        {data.owners_read_personal && ' Workspace owners can also read forwarded mail.'}
        {!data.legacy && ' New inboxes stay private until you share them.'}
      </p>
      {!data.can_share && <p className="text-xs text-zinc-400">New sharing is unavailable. You can still remove access.</p>}
      <div className="divide-y divide-white/[0.06]">
        {data.legacy && (data.sorting || shared.length > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3">
            <div className="min-w-0 flex-1 basis-44">
              <p className="text-sm font-medium text-input-text">New inboxes</p>
              <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                {data.sorting ? 'Shared automatically.' : 'Shared automatically when sorting is on.'} Keeping new inboxes private leaves existing choices unchanged.
              </p>
            </div>
            <Button size="sm" variant="secondary" disabled={disabled} onClick={() => void save('keep', false)}>Keep private</Button>
          </div>
        )}
        {data.inboxes.slice(0, shown).map(row => (
          <Toggle key={row.id} className="py-3 last:pb-0" label={<span className="wrap-anywhere">{row.name && row.name !== row.address ? row.name + ' · ' : ''}{row.address}</span>}
            checked={row.shared} disabled={disabled || (!row.shared && (!data.can_share || !row.enabled))}
            onChange={on => void save(row.id, on)}
            description={saving === row.id ? 'Saving' : row.state === 'off' ? 'Forwarding is off.' : row.state === 'problem' ? 'Check forwarding in inbox settings.'
              : row.received_at ? 'Last email received ' + formatAgo(row.received_at, { midSentence: true }) : 'Send yourself a test email to check forwarding.'} />
        ))}
        <ShowMore shown={shown} total={data.inboxes.length} onMore={() => setShown(shown + SHOW_MORE_STEP)} noun="inboxes" />
      </div>
      {error && <p role="alert" className="text-xs text-input-error">{error}</p>}
    </div>
  );
}
