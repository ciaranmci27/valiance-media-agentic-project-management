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
import { SWITCH_WORDS, type AssistantSwitch, type MyAssistantView } from '@/lib/assistant';
import { ASSISTANT_LANE, saveMyAssistant, sendCurrent } from '@/components/assistant/assistant-api';
import type { FeatureOption, PersonalOptions } from '@/lib/assistant-management';
import { useAuth } from '@/lib/auth-context';
import { inLane } from '@/lib/instant-save';
import { loadRead, setReadData, useRead, type Read } from '@/lib/query-cache';
import { myAssistantRead } from '@/lib/reads';
import { accessImpact } from '@/lib/setup/delegation-preview';

const path = '/api/workspace/assistant/access';
const tables = ['assistant_preferences', 'assistant_delegations', 'assistant_delegation_defaults', 'assistant_key_support',
  'team_member_permissions', 'team_members', 'workspace_modules', 'api_keys', 'communications.inbox_access'];
type Confirmation = { snapshot: PersonalOptions; feature?: FeatureOption };

export function assistantAccessRead(memberId: string, agentId: string): Read<PersonalOptions> {
  return { key: `assistant-access:${memberId}:${agentId}`, ttlMs: 15_000, tables, load: () => workspaceApi(path) };
}

/** Still what the person said yes to: the same step, and nothing added to it. */
function sameOffer(shown: PersonalOptions, latest: PersonalOptions, feature?: FeatureOption) {
  if (latest.agent_id !== shown.agent_id) return false;
  if (!feature) return !!latest.adoption;
  const now = latest.options.find(row => row.setting === feature.setting);
  return !!now && now.action === feature.action && now.includes.every(s => feature.includes.includes(s))
    && now.actions.every(action => feature.actions.includes(action));
}

/** Choices that need confirmation share their category with switches that save immediately. */
export function AssistantAccessCard({ assistant, capabilities, isDemo = false }: {
  assistant: NonNullable<MyAssistantView['assistant']>;
  capabilities?: MyAssistantView['capabilities'];
  isDemo?: boolean;
}) {
  const { teamMemberId, access } = useAuth();
  const params = useSearchParams();
  const query = !isDemo && teamMemberId && access && access.role !== 'guest' ? assistantAccessRead(teamMemberId, assistant.id) : null;
  const { data: view, reload, failed } = useRead(query);
  const data = query && !failed && view?.agent_id === assistant.id ? view : undefined;
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState(false);
  // Agreed to and being granted: these switches already show on.
  const [granting, setGranting] = useState<ReadonlySet<AssistantSwitch>>(new Set());
  const release = (settings: readonly AssistantSwitch[]) => setGranting(all => new Set([...all].filter(s => !settings.includes(s))));
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const [offered, setOffered] = useState<string | null>(null);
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
    if (!query || busy) return;
    setError('');
    setResult('');
    const enabling = feature?.action === 'enable' && feature.setting !== 'sort_inbox';
    const turningOn = enabling ? [feature.setting, ...feature.includes.filter(s => s !== 'sort_inbox')] : [];
    if (enabling) setGranting(all => new Set([...all, ...turningOn]));
    else setBusy(true);
    try {
      await inLane(ASSISTANT_LANE, async () => {
        const next = await sendCurrent(query, snapshot, latest => sameOffer(snapshot, latest, feature), latest =>
          workspaceApi<PersonalOptions>(path, { method: 'POST', body: {
            action: feature?.action ?? 'adopt', agent_id: latest.agent_id, version: latest.version, setting: feature?.setting ?? 'manual',
          } }));
        // The switch moves from offered to working in one step, never through a gap.
        await loadRead(myAssistantRead(false), { force: true }).catch(() => undefined);
        setReadData(query, () => next);
      }, ['assistant_preferences', 'assistant_delegations']);
      if (!enabling) setResult(!feature ? 'Guided settings are ready. Choose which features to add.'
        : feature.action === 'request' ? 'Your request went to the workspace owners.'
        : 'Sorting is available. Choose which inboxes to share, then turn on sorting.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Couldn’t confirm the change. Refresh before trying again.');
      reload();
    } finally {
      release(turningOn);
      if (!enabling) setBusy(false);
    }
  };
  // Changed their mind while access was on its way: it goes off again right behind it.
  const turnOff = (setting: AssistantSwitch) => {
    release([setting]);
    saveMyAssistant(false, { switches: { [setting]: false } })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Could not save. Try again.'));
  };

  // A switch that already works is the only control for its feature, even when
  // part of it needs more access. Turning it on asks for that part too. A link
  // to that part opens the same question once, since the switch may be on.
  const isConfigurable = (row: FeatureOption) => !!capabilities?.configurable.includes(row.setting);
  const addsAccess = (row: FeatureOption) => isConfigurable(row) && (row.action === 'enable' || row.action === 'request');
  const linked = target && addsAccess(target)
    && (target.action === 'request' || target.setting === 'sort_inbox' || assistant.preferences.switches[target.setting]);
  if (data && linked && offered !== id) {
    setOffered(id);
    setConfirm({ snapshot: data, feature: target });
  }
  // What a feature brings with it, leaving out what is already on.
  const includesNote = (row: FeatureOption) => {
    const added = row.includes.filter(s => !(capabilities?.configurable.includes(s) && assistant.preferences.switches[s]));
    return added.length ? `Includes ${added.map(s => SWITCH_WORDS[s].label).join(', ')}.` : undefined;
  };
  const grants = data && new Map(rows.filter(row => addsAccess(row) && row.action === 'enable')
    .map(row => [row.setting, { note: includesNote(row), choose: () => setConfirm({ snapshot: data, feature: row }) }] as const));

  const option = confirm?.feature;
  const request = option?.action === 'request';
  const extras = data && new Map(rows.filter(row => !addsAccess(row)).map(row => {
    const configurable = isConfigurable(row);
    const includes = includesNote(row);
    const words = SWITCH_WORDS[row.setting];
    const choose = () => setConfirm({ snapshot: data, feature: row });
    // A new grant can turn on the feature in one step. Sorting is different:
    // granting access never starts sorting or chooses an inbox.
    const canEnable = row.action === 'enable' && !configurable && row.setting !== 'sort_inbox';
    return [row.setting, (
      <div key={row.setting} id={row === target ? anchor ?? undefined : undefined} tabIndex={-1} className="scroll-mt-24 focus:outline-none focus:ring-2 focus:ring-brand-500">
        {canEnable ? (
          <Toggle label={words.label} checked={granting.has(row.setting)}
            onChange={on => (on ? choose() : turnOff(row.setting))}
            description={[words.help, includes].filter(Boolean).join(' ')} />
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1 basis-48">
              {!configurable && <>
                <p className="text-sm font-medium text-input-text">{SWITCH_WORDS[row.setting].label}</p>
                <p className="mt-1 text-xs text-zinc-400">{SWITCH_WORDS[row.setting].help}</p>
              </>}
              {includes && <p className="mt-1 text-xs text-zinc-400">{includes}</p>}
              {row.reason === 'declined' && <p className="mt-1 text-xs text-zinc-400">An owner declined the previous request.</p>}
            </div>
            {row.action === 'pending' ? <Pill tone="waiting">Waiting for an owner</Pill>
              : row.action === 'repair' ? <p className="text-sm text-zinc-400">Ask an owner to check assistant access.</p>
              : row.action === 'connect' && capabilities?.inboxSetup ? null
              : row.action === 'connect' ? <Button size="sm" variant="secondary" href={assistant.has_personal_inbox ? '#sort-inbox' : EMAIL_PAGES.mine}>
                {assistant.has_personal_inbox ? 'Choose inboxes' : 'Connect inbox'}</Button>
              : <Button size="sm" variant="secondary" disabled={busy} onClick={choose}>
                {row.action === 'request' ? 'Request access' : 'Set up'}</Button>}
          </div>
        )}
      </div>
    )] as const;
  }));

  return (
    <>
      <AssistantControls assistant={assistant} capabilities={capabilities} isDemo={isDemo}
        extras={extras} grants={grants} granting={granting} onTurnOff={turnOff} refresh={extras?.size ? refresh : null} />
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
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirm({ snapshot: data })}>Use guided settings</Button>
            </div>}
          </div>
          {!extras?.size && refresh}
        </Card>
      )}
      {data && confirm && <ConfirmDialog isOpen variant="default" title={option ? SWITCH_WORDS[option.setting].label + '?' : `Use guided settings for ${assistant.name}?`}
        message={option ? accessImpact(option.setting, option.includes) + (request
          ? (option.reason === 'declined' ? ' An owner declined the previous request.' : '') + ' An owner will review this request. You choose when to enable it after approval.'
          : option.setting === 'sort_inbox' ? ' This lets you set up sorting. Choose your inboxes separately.' : '')
          : 'This connects your current installation to guided settings. Its permissions, sign-in and renewal stay the same. You can still manage the connection yourself.'}
        confirmLabel={!option ? 'Use guided settings' : request ? 'Send request' : 'Enable'}
        onClose={() => setConfirm(null)} onConfirm={() => void save(confirm)} />}
    </>
  );
}
