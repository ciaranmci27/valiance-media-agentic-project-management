'use client';

import { ChoiceGrid } from '@/components/agent/profile/ChoiceGrid';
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
import { instantSave } from '@/lib/instant-save';
import { useRead, type Read } from '@/lib/query-cache';
import { myAssistantRead } from '@/lib/reads';
import { ASSISTANT_LANE, sendCurrent } from '@/components/assistant/assistant-api';
import { formatAgo } from '@/lib/time-format';

const path = '/api/workspace/assistant/inboxes';
const changes = ['assistant_preferences', 'communications.inbox_access', 'communications.inbox_handlers'];
/** Inboxes switched on or off. Empty keeps new inboxes private and changes none. */
type Sharing = { shown: AssistantInboxView; inboxes: Record<string, boolean> };

type Props = {
  assistant: NonNullable<MyAssistantView['assistant']>;
  onReadyChange?: (ready: boolean) => void;
  /** Connects an inbox right here (the setup wizard); left out, the empty list links to Settings > Email. */
  onConnect?: () => void;
};

export function assistantInboxesRead(memberId: string, agentId: string): Read<AssistantInboxView> {
  return {
    key: `assistant-inboxes:${memberId}:${agentId}`,
    tables: [...changes, 'communications.inboxes', 'business_settings', 'api_keys', 'assistant_key_support'],
    load: () => workspaceApi<AssistantInboxView>(path),
  };
}

export function AssistantInboxes(props: Props) {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  if (isDemoMode || !teamMemberId || !hasPermission(access, 'inbound_email.personal') || !isModuleEnabled(access, 'inbox') || !isModuleEnabled(access, 'agents')) return null;
  return <Choices key={teamMemberId + ':' + props.assistant.id} {...props} memberId={teamMemberId} />;
}

function Choices({ assistant, memberId, onReadyChange, onConnect }: Props & { memberId: string }) {
  const read = assistantInboxesRead(memberId, assistant.id);
  const { data, failed, reload } = useRead(read);
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  const [error, setError] = useState('');
  const container = useRef<HTMLDivElement>(null);
  const shared = data?.inboxes.filter(row => row.shared) ?? [];
  const ready = !failed && data?.agent_id === assistant.id && shared.length > 0
    && shared.every(row => row.enabled && row.received_at && row.state !== 'problem');
  useEffect(() => { onReadyChange?.(ready); }, [ready, onReadyChange]);
  const waiting = data?.inboxes.some(inbox => inbox.enabled && !inbox.received_at);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible' && container.current?.getClientRects().length) reload();
    }, 30_000);
    return () => clearInterval(timer);
  }, [waiting, reload]);

  if (failed || (data && data.agent_id !== assistant.id)) return <EmptyState compact variant="error" title="Could not check inbox sharing" onRetry={reload} />;
  if (!data) return <SkeletonRows label="Checking your inboxes" rows={2} action className="-mx-4 lg:-mx-5" />;
  if (!data.inboxes.length) return <EmptyState compact title="Connect a personal inbox" description="Forward a copy of your mail to PM, then choose what to share."
    action={onConnect ? <Button type="button" size="sm" onClick={onConnect}>Set up forwarding</Button> : <Button size="sm" href={EMAIL_PAGES.mine}>Set up forwarding</Button>} />;

  const save = async (inboxes: Record<string, boolean>) => {
    setError('');
    try {
      await instantSave<AssistantInboxView, Sharing>({
        read, tables: changes, lane: ASSISTANT_LANE,
        apply: (view, choice) => ({
          ...view, legacy: false,
          inboxes: view.inboxes.map(row => ({ ...row, shared: choice.inboxes[row.id] ?? row.shared, selected: choice.inboxes[row.id] ?? row.selected })),
        }),
        merge: (first, second) => ({ shown: second.shown, inboxes: { ...first.inboxes, ...second.inboxes } }),
        send: ({ shown, inboxes: chosen }) => sendCurrent(read, shown,
          latest => latest.agent_id === shown.agent_id && Object.keys(chosen).every(id =>
            latest.inboxes.find(row => row.id === id)?.address === shown.inboxes.find(row => row.id === id)?.address),
          latest => workspaceApi<AssistantInboxView>(path, { method: 'PATCH', body: {
            agent_id: assistant.id, version: latest.version,
            inbox_ids: latest.inboxes.filter(row => chosen[row.id] ?? row.shared).map(row => row.id),
          } })),
        // Sorting can only be turned on once an inbox is chosen, so it hears of the choice now too.
        also: ({ inboxes: chosen }) => ({
          applies: key => key === myAssistantRead(false).key,
          apply: current => {
            const view = current as MyAssistantView;
            const sorting = view.assistant?.inbox_sorting;
            if (!view.assistant || !sorting) return view;
            return { ...view, assistant: { ...view.assistant, inbox_sorting: { ...sorting, inboxes: sorting.inboxes.map(row =>
              chosen[row.inbox_id] === undefined ? row
                : { ...row, selected: chosen[row.inbox_id], ...(chosen[row.inbox_id] ? { state: 'configured' as const } : {}) }) } } };
          },
        }),
      }, { shown: data, inboxes });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not confirm access. Check the inboxes and try again.');
    }
  };
  return (
    <div ref={container} className="space-y-3">
      <p className="wrap-anywhere text-xs leading-relaxed text-zinc-400">
        Choose which forwarded emails {assistant.name} can read. Sharing never sends mail.
        {data.owners_read_personal && ' Workspace owners can also read forwarded mail.'}
        {!data.legacy && ' New inboxes stay private until you share them.'}
      </p>
      {!data.can_share && <p className="text-xs text-zinc-400">New sharing is unavailable. You can still remove access.</p>}
      <div className="space-y-4">
        {data.legacy && (data.sorting || shared.length > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1 basis-44">
              <p className="text-sm font-medium text-input-text">New inboxes</p>
              <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                {data.sorting ? 'Shared automatically.' : 'Shared automatically when sorting is on.'} Keeping new inboxes private leaves existing choices unchanged.
              </p>
            </div>
            <Button size="sm" variant="secondary" onClick={() => void save({})}>Keep private</Button>
          </div>
        )}
        <ChoiceGrid>{data.inboxes.slice(0, shown).map(row => (
          <Toggle key={row.id} className="min-w-0" label={<span className="wrap-anywhere">{row.name && row.name !== row.address ? row.name + ' · ' : ''}{row.address}</span>}
            checked={row.shared} disabled={!row.shared && (!data.can_share || !row.enabled)}
            onChange={on => void save({ [row.id]: on })}
            description={row.state === 'off' ? 'Forwarding is off.' : row.state === 'problem' ? 'Check forwarding in inbox settings.'
              : row.received_at ? 'Last email received ' + formatAgo(row.received_at, { midSentence: true }) : 'Send yourself a test email to check forwarding.'} />
        ))}</ChoiceGrid>
        <ShowMore shown={shown} total={data.inboxes.length} onMore={() => setShown(shown + SHOW_MORE_STEP)} noun="inboxes" />
      </div>
      {error && <p role="alert" className="text-xs text-input-error">{error}</p>}
    </div>
  );
}
