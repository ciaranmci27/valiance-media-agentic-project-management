'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { AssistantControls } from '@/components/assistant/AssistantControls';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { workspaceApi } from '@/lib/agent-workspace';
import { SWITCH_WORDS, type MyAssistantView } from '@/lib/assistant';
import type { FeatureOption, PersonalOptions } from '@/lib/assistant-management';
import { useAuth } from '@/lib/auth-context';
import { invalidateTables, setReadData, useRead, type Read } from '@/lib/query-cache';
import { accessImpact } from '@/lib/setup/delegation-preview';

const path = '/api/workspace/assistant/access';
const tables = ['assistant_preferences', 'assistant_delegations', 'assistant_delegation_defaults', 'assistant_key_support',
  'team_member_permissions', 'team_members', 'workspace_modules', 'api_keys', 'communications.inbox_access'];
type Confirmation = { snapshot: PersonalOptions; feature?: FeatureOption };

export function assistantAccessRead(memberId: string, agentId: string): Read<PersonalOptions> {
  return { key: `assistant-access:${memberId}:${agentId}`, ttlMs: 15_000, tables, load: () => workspaceApi(path) };
}

/** Choices that need confirmation share their category with switches that save immediately. */
export function AssistantAccessCard({ assistant, capabilities, isDemo = false, busy: saving = false, onSaving = () => {} }: {
  assistant: NonNullable<MyAssistantView['assistant']>;
  capabilities?: MyAssistantView['capabilities'];
  isDemo?: boolean;
  busy?: boolean;
  onSaving?: (saving: boolean) => void;
}) {
  const { teamMemberId, access } = useAuth();
  const params = useSearchParams();
  const query = !isDemo && teamMemberId && access && access.role !== 'guest' ? assistantAccessRead(teamMemberId, assistant.id) : null;
  const { data: view, reload, failed } = useRead(query);
  const data = query && !failed && view?.agent_id === assistant.id ? view : undefined;
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const id = params.get('tab') === 'assistant' && params.get('view') === 'settings' ? params.get('action') : null;
  const target = id && data?.options.find(row => row.actions.includes(id));
  const anchor = target ? 'assistant-action-' + id : null;
  useEffect(() => {
    if (!anchor) return;
    const el = document.getElementById(anchor);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: 'center' });
  }, [anchor]);

  const rows = data?.options.filter(row => row.reason !== 'manual' && (row.reason !== 'restricted' || row === target)) ?? [];
  const refresh = data && (rows.length || data.adoption || error || result) ? (
    <Button variant="ghost" size="sm" disabled={busy} onClick={reload}>Refresh</Button>
  ) : null;

  const save = async ({ snapshot, feature }: Confirmation) => {
    setConfirm(null);
    if (!query || !data || busy || saving) return;
    setError('');
    setResult('');
    if (snapshot.version !== data.version) {
      setError('Access changed. Check your choices again.');
      return;
    }
    setBusy(true);
    try {
      const next = await workspaceApi<PersonalOptions>(path, { method: 'POST', body: {
        action: feature?.action ?? 'adopt', agent_id: snapshot.agent_id, version: snapshot.version, setting: feature?.setting ?? 'manual',
      } });
      invalidateTables(['assistant_preferences', 'assistant_delegations']);
      setReadData(query, () => next);
      setResult(!feature ? 'Guided settings are ready. Choose which features to add.'
        : feature.action === 'request' ? 'Your request went to the workspace owners.'
        : feature.setting === 'sort_inbox' ? 'Sorting is available. Choose which inboxes to share, then turn on sorting.'
        : SWITCH_WORDS[feature.setting].label + ' enabled.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Couldn’t confirm the change. Refresh before trying again.');
      reload();
    } finally {
      setBusy(false);
    }
  };

  const option = confirm?.feature;
  const request = option?.action === 'request';
  const extras = data && new Map(rows.map(row => {
    const configurable = capabilities?.configurable.includes(row.setting);
    const words = SWITCH_WORDS[row.setting];
    const choose = () => setConfirm({ snapshot: data, feature: row });
    // A new grant can turn on the feature in one step. Sorting is different:
    // granting access never starts sorting or chooses an inbox.
    const canEnable = row.action === 'enable' && !configurable && row.setting !== 'sort_inbox';
    return [row.setting, (
      <div key={row.setting} id={row === target ? anchor ?? undefined : undefined} tabIndex={-1} className="scroll-mt-24 focus:outline-none focus:ring-2 focus:ring-brand-500">
        {canEnable ? (
          <Toggle label={words.label} checked={false} disabled={busy || saving} onChange={choose}
            description={<>{words.help}{row.includes.length > 0 && <> Includes {row.includes.map(s => SWITCH_WORDS[s].label).join(', ')}.</>}</>} />
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1 basis-48">
              {!configurable && <>
                <p className="text-sm font-medium text-input-text">{SWITCH_WORDS[row.setting].label}</p>
                <p className="mt-1 text-xs text-zinc-400">{SWITCH_WORDS[row.setting].help}</p>
              </>}
              {row.includes.length > 0 && <p className="mt-1 text-xs text-zinc-400">Includes {row.includes.map(s => SWITCH_WORDS[s].label).join(', ')}</p>}
              {row.reason === 'declined' && <p className="mt-1 text-xs text-zinc-400">An owner declined the previous request.</p>}
            </div>
            {row.action === 'pending' ? <Pill tone="waiting">Waiting for an owner</Pill>
              : row.action === 'repair' ? <p className="text-sm text-zinc-400">Ask an owner to check assistant access.</p>
              : row.action === 'connect' && capabilities?.inboxSetup ? null
              : row.action === 'connect' ? <Button size="sm" variant="secondary" href={assistant.has_personal_inbox ? '#sort-inbox' : EMAIL_PAGES.mine}>
                {assistant.has_personal_inbox ? 'Choose inboxes' : 'Connect inbox'}</Button>
              : <Button size="sm" variant="secondary" disabled={busy || saving} onClick={choose}>
                {row.action === 'request' ? 'Request access' : 'Enable'}</Button>}
          </div>
        )}
      </div>
    )] as const;
  }));

  return (
    <>
      <AssistantControls assistant={assistant} capabilities={capabilities} isDemo={isDemo} busy={saving || busy}
        onSaving={onSaving} extras={extras} refresh={rows.length ? refresh : null} />
      {query && (failed || (view && !data)) ? (
        <EmptyState framed variant="error" title="Couldn’t load additional features" description="Check your connection and try again." onRetry={reload} />
      ) : query && !data && (
        <Card><SkeletonRows label="Loading additional features" rows={1} action className="-mx-4 lg:-mx-5" /></Card>
      )}
      {(error || busy || result || data?.adoption) && (
        <Card bodyClassName="flex flex-wrap items-start justify-between gap-3 p-4 lg:p-5">
          <div className="min-w-0 grow basis-56 space-y-3">
            {error && <p role="alert" className="text-sm text-input-error">{error}</p>}
            {(busy || result) && <p role="status" className="text-sm text-zinc-300">{busy ? 'Saving your choice' : result}</p>}
            {data?.adoption && <div id={target && target.reason === 'manual' ? anchor ?? undefined : undefined} tabIndex={-1} className="space-y-3 wrap-anywhere">
              <p className="text-sm text-zinc-300">{assistant.name} was connected manually. Use guided settings to add features here. You’ll choose each one separately.</p>
              <Button size="sm" variant="secondary" disabled={busy || saving} onClick={() => setConfirm({ snapshot: data })}>Use guided settings</Button>
            </div>}
          </div>
          {!rows.length && refresh}
        </Card>
      )}
      {data && confirm && <ConfirmDialog isOpen variant="default" title={option ? SWITCH_WORDS[option.setting].label + '?' : `Use guided settings for ${assistant.name}?`}
        message={option ? accessImpact(option.setting, option.includes) + (request
          ? ' An owner will review this request. You choose when to enable it after approval.'
          : option.setting === 'sort_inbox' ? ' This lets you set up sorting. Choose your inboxes separately.' : '')
          : 'This connects your current installation to guided settings. Its permissions, sign-in and renewal stay the same. You can still manage the connection yourself.'}
        confirmLabel={!option ? 'Use guided settings' : request ? 'Send request' : 'Enable'}
        onClose={() => setConfirm(null)} onConfirm={() => void save(confirm)} />}
    </>
  );
}
