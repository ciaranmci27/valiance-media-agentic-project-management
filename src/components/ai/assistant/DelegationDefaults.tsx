'use client';

import { useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { Button } from '@/components/ui/Button';
import { Card, CardActions } from '@/components/ui/Card';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { Pill } from '@/components/ui/Pill';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { Select } from '@/components/ui/inputs/Select';
import { useInstantSave } from '@/components/ui/useInstantSave';
import { workspaceApi } from '@/lib/agent-workspace';
import { SWITCH_GROUPS, SWITCH_WORDS } from '@/lib/assistant';
import type { DelegationSummary, FeatureMode } from '@/lib/assistant-management';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { invalidateTables, setReadData, useRead, type Read } from '@/lib/query-cache';
import { inLane } from '@/lib/instant-save';
import { accessImpact, opensAccess } from '@/lib/setup/delegation-preview';

const path = '/api/workspace/assistants/access';
const modes: { value: FeatureMode; label: string }[] = [
  { value: 'ask', label: 'Ask an owner' },
  { value: 'allow', label: 'Person can enable' },
  { value: 'off', label: 'No extra access' },
];
const stateLabel = { pending: 'Waiting for review', approved: 'Approved', enabled: 'Enabled' };
type Rule = DelegationSummary['defaults'][number];
type Request = DelegationSummary['requests'][number];
type Decision = 'approve' | 'decline' | 'revoke';
type Change = Rule | { id: string; decision: Decision };
type Confirmation = { change: Change; title: string; message: string; label: string; danger?: boolean; snapshot: DelegationSummary };

/** Owner decisions cover missing permissions only. The person opts in separately. */
export function DelegationDefaults() {
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  const query: Read<DelegationSummary> | null = teamMemberId && access?.role === 'owner' && access.status === 'active' && !isDemoMode ? {
    key: `assistant-delegation:${teamMemberId}`, ttlMs: 15_000,
    tables: ['assistant_delegation_defaults', 'assistant_delegations', 'assistant_preferences', 'team_members', 'team_member_permissions', 'role_permissions', 'workspace_modules', 'api_keys'],
    load: () => workspaceApi(path),
  } : null;
  const { data, reload, failed } = useRead(query);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const rules = useInstantSave<FeatureMode>('assistant-delegation');
  const [example, setExample] = useState<'member' | 'limited'>('member');
  const [shown, setShown] = useState(SHOW_MORE_STEP);

  if (!query) return null;
  if (failed) return <EmptyState framed variant="error" title="Couldn’t check assistant access" description="Refresh before reviewing access." onRetry={reload} />;
  const header = {
    id: 'assistant-access', title: 'Assistant access', icon: <ShieldCheck />,
    mobileActionRow: true,
    action: <CardActions>
      <Button size="sm" variant="secondary" disabled={busy || !data} onClick={reload}>Refresh</Button>
      <Button size="sm" variant="secondary" aria-expanded={reviewing} aria-controls="assistant-defaults"
        disabled={!data} onClick={() => setReviewing(!reviewing)}>
        {reviewing ? 'Hide defaults' : 'View defaults'}
      </Button>
    </CardActions>,
  };
  if (!data) return (
    <Card {...header} bodyClassName="">
      <SkeletonRows label="Checking assistant access" action rows={2} />
    </Card>
  );

  const send = async (change: Change) => {
    const next = await workspaceApi<DelegationSummary>(path, { method: 'POST', body: change });
    invalidateTables(['assistant_preferences', 'assistant_delegation_defaults', 'assistant_delegations']);
    setReadData(query, () => next);
  };
  const save = async (change: Change) => {
    if ('mode' in change) {
      setError('');
      await rules.save(change.setting, change.mode, () => send(change), message => { setError(message); reload(); });
      return;
    }
    if (busy) return;
    setBusy(true);
    setError('');
    setResult('');
    try {
      await inLane('assistant-delegation', () => send(change));
      setResult({
        approve: 'Approved. The person still needs to enable this feature.',
        decline: 'Request declined.', revoke: 'Extra access revoked.',
      }[change.decision]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not confirm the change. Check the latest settings.');
      reload();
    } finally {
      setBusy(false);
    }
  };

  const changeRule = (row: Rule, mode: FeatureMode) => {
    const current = rules.value(row.setting, row.mode);
    if (mode === current) return;
    const change = { setting: row.setting, mode };
    if (!opensAccess(current, mode)) {
      void save(change);
      return;
    }
    const scope = mode === 'allow'
      ? 'Eligible people on managed servers can choose this without asking an owner.'
      : 'An owner can approve requests for this feature.';
    setConfirm({ change, label: 'Change default', title: 'Allow more access?', snapshot: data,
      message: `${accessImpact(row.setting)} ${scope} Previous choices may become available again. Existing role and key permissions stay in place.` });
  };

  const decide = (row: Request, decision: Decision) => {
    const change = { id: row.id, decision };
    const who = `${row.person} · ${row.agent}`;
    const impact = accessImpact(row.setting, row.includes);
    if (decision === 'decline') {
      void save(change);
      return;
    }
    setConfirm(decision === 'approve'
      ? { change, snapshot: data, label: 'Approve', title: 'Approve this request?',
        message: `${who}. ${impact} This person still chooses whether to enable it. Their role, existing credentials and required reviews stay unchanged.` }
      : { change, snapshot: data, label: 'Revoke', title: 'Revoke extra access?', danger: true,
        message: `${who}. ${impact} This removes the extra approval for this assistant. Access already granted through other permissions stays in place.` });
  };

  const pending = data.requests.filter((row) => row.state === 'pending');
  const rows = [...pending, ...data.requests.filter((row) => row.state !== 'pending')];
  return (
    <Card {...header}>
      <div className="space-y-4">
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        <p role="status" className="text-sm text-zinc-300">{busy ? 'Saving access' : result || (pending.length
          ? `${pending.length} ${pending.length === 1 ? 'request needs' : 'requests need'} your decision.` : 'No requests waiting for review.')}</p>
        {!!rows.length && (
          <div>
            <ul className="divide-y divide-white/[0.06]">
              {rows.slice(0, shown).map((row) => (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0 flex-auto sm:flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="break-words text-sm font-medium text-white">{row.person} · {row.agent}</span>
                      <Pill dot tone={row.state === 'pending' ? 'waiting' : 'neutral'}>{stateLabel[row.state]}</Pill>
                    </div>
                    <p className="mt-1 text-xs text-zinc-400">{accessImpact(row.setting, row.includes)}</p>
                  </div>
                  {row.state === 'pending' ? (
                    <div className="flex gap-2">
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => decide(row, 'decline')}>Decline</Button>
                      <Button size="sm" variant="secondary" disabled={busy} onClick={() => decide(row, 'approve')}>Approve</Button>
                    </div>
                  ) : <Button size="sm" variant="secondary" disabled={busy} onClick={() => decide(row, 'revoke')}>Revoke</Button>}
                </li>
              ))}
            </ul>
            <ShowMore shown={shown} total={rows.length} onMore={() => setShown((n) => n + SHOW_MORE_STEP)} noun="decisions" />
          </div>
        )}
        <div id="assistant-defaults" hidden={!reviewing} className="@container border-t border-white/[0.06] text-sm text-zinc-300">
          <p className="mt-3 text-xs text-zinc-400">Choose which extra features people can enable, which need approval and which stay off. Manually connected assistants always need approval. A stricter default can stop features that depend on it.</p>
          {data.preview && !!data.defaults.length && (
            <div className="mt-4 flex flex-wrap items-end gap-3">
              <Select className="w-full sm:w-72" size="sm" visibleLabel="Preview for" value={example}
                options={[{ value: 'member', label: 'Member role defaults' }, { value: 'limited', label: 'Task read access only' }]}
                onChange={value => setExample(value === 'limited' ? 'limited' : 'member')} />
              <p className="min-w-0 flex-1 basis-64 text-xs text-zinc-400">This example assumes a managed assistant supports the feature and needs access. A person’s own restrictions and required approvals still apply.</p>
            </div>
          )}
          {!data.defaults.length && <p className="mt-3 text-sm">No additional features are available for this workspace.</p>}
          <div className="mt-4 space-y-6 gap-6 @4xl:columns-2">
            {SWITCH_GROUPS.map((group) => {
              const listed = data.defaults.filter((row) => group.switches.includes(row.setting));
              if (!listed.length) return null;
              return (
                <section key={group.label} className="min-w-0 break-inside-avoid">
                  <GroupLabel as="h3">{group.label}</GroupLabel>
                  <ul className="divide-y divide-white/[0.06]">
                    {listed.map((row) => (
                      <li className="flex flex-wrap items-center justify-between gap-3 py-3" key={row.setting}>
                        <div className="min-w-0 grow basis-44">
                          <p className="text-sm font-medium text-white">{SWITCH_WORDS[row.setting].label}</p>
                          <p className="mt-1 text-xs text-zinc-400">{SWITCH_WORDS[row.setting].help}</p>
                          {data.preview && <p className="mt-1 text-xs text-zinc-300">
                            {data.preview[example][row.setting] === 'enable' ? 'Can enable'
                              : data.preview[example][row.setting] === 'request' ? 'Can request' : 'Unavailable in this example'}
                          </p>}
                        </div>
                        <Select className="w-full sm:w-48" size="sm" ariaLabel={`Default for ${SWITCH_WORDS[row.setting].label}`}
                          value={rules.value(row.setting, row.mode)} options={modes} onChange={(value) => changeRule(row, value as FeatureMode)} />
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        </div>
      </div>
      {confirm && <ConfirmDialog isOpen title={confirm.title} message={confirm.message} confirmLabel={confirm.label}
        variant={confirm.danger ? 'danger' : 'default'} onClose={() => setConfirm(null)}
        onConfirm={() => {
          setConfirm(null);
          if (data !== confirm.snapshot) {
            setError('Access was refreshed. Check the latest details before confirming.');
            return;
          }
          void save(confirm.change);
        }} />}
    </Card>
  );
}
