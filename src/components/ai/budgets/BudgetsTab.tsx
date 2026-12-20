'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { AlertTriangle, CalendarDays, CircleDollarSign, Gauge, Plus, Users, Wallet } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { aiBudgetsRead, aiBudgetUsageRead } from '@/lib/reads';
import { AI_BUDGET_ROLE_LABELS, AI_BUDGET_ROLES, sortUsage, type AiBudgetRole, type AiBudgetUsage } from '@/lib/ai-budgets';
import {
  aboutUsed, bindingLabel, budgetAmount, budgetTargetName, extendedLine, extendStepOf, roleBudgetLine, usageCounts, usagePill, usd, usedThisMonth,
} from '@/lib/ai-budgets-ui';
import type { AiBudgetEntry } from '@/lib/api/ai-budgets';
import { formatDay } from '@/lib/time-format';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Card, CardRow } from '@/components/ui/Card';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { StatStrip } from '@/components/ui/StatStrip';
import { toast } from '@/components/ui/Toast';
import { UndoLine } from '@/components/ui/UndoLine';
import { Bone, SkeletonRows } from '@/components/ui/Skeleton';
import { BudgetPanel, type BudgetPanelTarget } from './BudgetPanel';
import { budgetErrorText, saveAiBudget } from './budget-actions';
import { ExtendBudget, useExtendBudget, type ExtendTarget } from './ExtendBudget';

const PAGE = 24;

type Removed = { entry: AiBudgetEntry; card: 'roles' | 'others' };
type Extended = { target: ExtendTarget; amountUsd: number };

/** What Extend adds to on a This month row: the budget's subject, its month and its step. */
const extendTargetOf = (row: AiBudgetUsage): ExtendTarget => ({
  subjectId: row.subject.id, name: row.subject.name, periodStart: row.period_start, stepUsd: extendStepOf(row),
});

/** Who a budget covers, for the undo line and the menu's label. */
const entryName = (entry: AiBudgetEntry) => (entry.scope === 'role' ? `the ${AI_BUDGET_ROLE_LABELS[entry.target.role as AiBudgetRole]} budget` : `${entry.target.name}'s budget`);

/** What a budget sends to be set again (Undo after Remove). */
const bodyOf = (entry: AiBudgetEntry, monthly: number | null) => (entry.scope === 'role'
  ? { scope: 'role' as const, role: entry.target.role as AiBudgetRole, monthly_usd: monthly }
  : entry.scope === 'member' && monthly !== null && entry.period !== 'month'
    ? { scope: 'member' as const, member_id: entry.target.id!, monthly_usd: monthly, budget_period: entry.period }
    : { scope: entry.scope, member_id: entry.target.id!, monthly_usd: monthly });

/**
 * AI > Budgets (?tab=budgets), for whoever manages AI budgets: this month at
 * a glance, a budget per role, budgets for one person with their assistants
 * or one agent, and This month (worst first). Each budget opens in the side
 * panel; Remove acts at once with Undo in its card. A used-up row has
 * Extend (lib/ai-budgets-ui), its Undo line at the top of This month, since
 * the row stops being used up at once. Amounts are about:
 * priced from the tokens used. The demo shows sample rows with saving off.
 */
export function BudgetsTab() {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const budgets = useRead(aiBudgetsRead(isDemoMode));
  const usage = useRead(aiBudgetUsageRead(isDemoMode));
  const [panel, setPanel] = useState<BudgetPanelTarget | null>(null);
  const [removed, setRemoved] = useState<Removed | null>(null);
  const [undoing, setUndoing] = useState(false);
  const [extended, setExtended] = useState<Extended | null>(null);
  const extender = useExtendBudget();
  // Opened for one budget (?subject=, from Needs you or a notice): its row leads This month.
  const subject = useSearchParams().get('subject');

  const rows = useMemo(() => {
    const sorted = sortUsage(usage.data?.rows ?? []);
    const first = subject ? sorted.filter((row) => row.subject.id === subject) : [];
    return first.length ? [...first, ...sorted.filter((row) => row.subject.id !== subject)] : sorted;
  }, [usage.data, subject]);
  const list = budgets.data;
  const scrolledTo = useRef<string | null>(null);
  useEffect(() => {
    // Usage can arrive before settings, including when the list needs a retry.
    if (!list || !subject || scrolledTo.current === subject || !rows.some((row) => row.subject.id === subject)) return;
    const target = document.getElementById('ai-budget-usage');
    if (!target) return;
    target.scrollIntoView({ block: 'start' });
    scrolledTo.current = subject;
  }, [list, subject, rows]);
  const counts = usage.data ? usageCounts(rows) : null;
  const isOwner = access?.role === 'owner';

  const remove = async (entry: AiBudgetEntry, card: Removed['card']) => {
    if (isDemoMode) { toast('info', 'Changes are off in the demo'); return; }
    try {
      await saveAiBudget(bodyOf(entry, null));
      setRemoved({ entry, card });
    } catch (error) {
      toast('error', budgetErrorText(error, 'Could not remove the budget'));
    }
  };
  const undo = async () => {
    if (!removed) return;
    setUndoing(true);
    try {
      await saveAiBudget(bodyOf(removed.entry, removed.entry.monthly_usd));
      setRemoved(null);
    } catch (error) {
      toast('error', budgetErrorText(error, 'Could not bring the budget back'));
    } finally {
      setUndoing(false);
    }
  };
  const onExtended = (row: AiBudgetUsage, amountUsd: number) => setExtended({ target: extendTargetOf(row), amountUsd });
  const undoExtend = async () => {
    if (extended && await extender.run(extended.target, -extended.amountUsd)) setExtended(null);
  };
  const undoLine = (card: Removed['card']) => removed?.card === card && (
    <UndoLine onUndo={() => void undo()} busy={undoing} className="px-4 pb-3 lg:px-5">
      Removed {entryName(removed.entry)}.
    </UndoLine>
  );

  if (list?.migration_pending || usage.data?.migration_pending) {
    return (
      <div role="status" className="glass-card flex flex-wrap items-center gap-3 rounded-xl px-4 py-3 lg:px-5">
        <AlertTriangle size={16} className="flex-shrink-0 text-amber-300" aria-hidden="true" />
        <p className="min-w-0 flex-1 text-sm text-zinc-300">
          AI budgets need a database update before they can be set. {isOwner ? 'Apply it in Settings > Updates.' : 'An Owner applies it in Settings > Updates.'}
        </p>
        {isOwner && <Button size="sm" variant="secondary" href="/settings/updates">Open Updates</Button>}
      </div>
    );
  }

  // Usage and settings load in parallel. A late settings list must not hide confirmed totals.
  const summary = (
    <StatStrip
      label="AI budgets this month"
      loading={usage.loading}
      stats={[
        { label: 'Used this month (about)', value: usage.data ? usd(usedThisMonth(rows)) : null, empty: 'Unavailable', icon: CircleDollarSign, context: 'By everyone with a budget' },
        { label: 'Near the limit', value: counts?.near ?? null, empty: 'Unavailable', icon: Gauge, context: '80% or more used' },
        { label: 'Used up', value: counts?.usedUp ?? null, empty: 'Unavailable', icon: AlertTriangle, context: 'At or over their budget' },
      ]}
    />
  );

  if (budgets.loading) {
    return (
      <div className="space-y-6">
        {summary}
        <CardRow className="lg:grid-cols-2">
          <Card fill title="Role budgets" icon={<Users />} id="ai-budget-roles"
            description="Each person with the role, with their assistants, on their own." bodyClassName="border-t border-white/[0.06]">
            <SkeletonRows label="Loading role budgets" rows={AI_BUDGET_ROLES.length} action />
          </Card>
          <Card fill title="People and agents" icon={<Wallet />} id="ai-budget-others"
            description="One person with their assistants, or one agent." action={<Bone className="h-7 w-24" />}
            bodyClassName="border-t border-white/[0.06]">
            <SkeletonRows label="Loading people and agents" leading="avatar" rows={4} action />
          </Card>
        </CardRow>
        <Card title="This month" icon={<CalendarDays />} id="ai-budget-usage"
          description="Every budget in use, the closest to its limit first. Amounts are about." bodyClassName="border-t border-white/[0.06]">
          <SkeletonRows label="Loading this month" leading="avatar" action />
        </Card>
      </div>
    );
  }
  if (budgets.failed || !list) {
    return (
      <div className="space-y-6">
        {usage.data && summary}
        <EmptyState framed variant="error" title="Could not load AI budgets" description="Check your connection, then try again."
          onRetry={() => { budgets.reload(); if (usage.failed) usage.reload(); }} />
      </div>
    );
  }

  const panelView = panel && (
    <BudgetPanel
      target={panel}
      list={list}
      onClose={() => setPanel(null)}
      onSaved={(entry) => { setPanel(null); setRemoved(null); toast('success', entry.monthly_usd == null ? 'Budget removed' : 'Budget saved'); }}
    />
  );

  const nothingSet = list.roles.length + list.people.length + list.agents.length === 0;
  if (nothingSet && !removed) {
    return (
      <>
        <EmptyState
          framed
          icon={<Wallet />}
          title="No AI budgets yet"
          description="Set a monthly amount for a role, a person and their assistants, or one agent."
          action={<Button size="sm" icon={<Plus size={14} aria-hidden="true" />} onClick={() => setPanel({})}>Add budget</Button>}
        />
        {panelView}
      </>
    );
  }

  const roleBy = new Map(list.roles.map((entry) => [entry.target.role, entry]));
  const others = [...list.people, ...list.agents];
  const setBy = (entry: AiBudgetEntry) => [entry.updated_by ? `Set by ${entry.updated_by.name}` : null, entry.updated_at ? formatDay(entry.updated_at) : null].filter(Boolean).join(', ');
  const actionsFor = (entry: AiBudgetEntry, card: Removed['card']): RowAction[] => [
    { label: 'Edit', onClick: () => setPanel({ entry }) },
    ...(isDemoMode ? [] : [{ label: 'Remove', variant: 'danger' as const, onClick: () => void remove(entry, card) }]),
  ];

  const columns: Column<AiBudgetUsage>[] = [
    { key: 'name', header: 'Name', render: (row) => <SubjectName row={row} /> },
    { key: 'applies', header: 'Budget that applies', className: 'whitespace-nowrap', render: (row) => <span className="text-sm text-zinc-300">{bindingLabel(row)}</span> },
    { key: 'used', header: 'Used', className: 'whitespace-nowrap', render: (row) => <span className="text-sm text-zinc-300 tabular-nums">{aboutUsed(row.used_usd, row.limit_usd)}</span> },
    { key: 'state', header: <span className="sr-only">Status</span>, width: 'w-36', render: (row) => <UsagePill row={row} /> },
    { key: 'extend', header: <span className="sr-only">Extend</span>, className: 'whitespace-nowrap text-right', render: (row) => (row.state === 'used_up' ? <ExtendBudget target={extendTargetOf(row)} onExtended={(amount) => onExtended(row, amount)} /> : null) },
  ];

  return (
    <div className="space-y-6">
      {summary}

      <CardRow className="lg:grid-cols-2">
        <Card fill title="Role budgets" icon={<Users />} id="ai-budget-roles" description="Each person with the role, with their assistants, on their own." bodyClassName="">
          {/* Always the four roles: the list sets the row height rather than scrolling. */}
          {undoLine('roles')}
          <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
            {AI_BUDGET_ROLES.map((role) => {
              const entry = roleBy.get(role);
              return (
                <li key={role} className="flex items-center gap-3 px-4 py-3 lg:px-5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-zinc-100">{entry ? roleBudgetLine(role, entry.monthly_usd) : AI_BUDGET_ROLE_LABELS[role]}</p>
                    <p className="truncate text-xs text-zinc-400">{entry ? setBy(entry) : roleBudgetLine(role, null)}</p>
                  </div>
                  <RowActionsMenu
                    label={`Actions for ${AI_BUDGET_ROLE_LABELS[role]}`}
                    actions={entry ? actionsFor(entry, 'roles') : [{ label: 'Set budget', onClick: () => setPanel({ scope: 'role', role }) }]}
                  />
                </li>
              );
            })}
          </ul>
        </Card>

        <Card
          fill
          title="People and agents"
          icon={<Wallet />}
          id="ai-budget-others"
          description="One person with their assistants, or one agent."
          action={<Button size="sm" variant="secondary" icon={<Plus size={14} aria-hidden="true" />} onClick={() => setPanel({})}>Add budget</Button>}
          bodyClassName=""
        >
          {undoLine('others')}
          {others.length === 0 ? (
            <EmptyState compact title="No one has a budget of their own" description="Add one for a person and their assistants, or for one agent." className="border-t border-white/[0.06]" />
          ) : (
            <ul className="card-scroll divide-y divide-white/[0.06] border-t border-white/[0.06]">
              {others.map((entry) => (
                <li key={`${entry.scope}:${entry.target.id}`} className="flex items-center gap-3 px-4 py-3 lg:px-5">
                  {entry.target.kind === 'agent'
                    ? <AgentAvatar id={entry.target.id!} name={entry.target.name} src={entry.target.avatar_url} size="sm" />
                    : <Avatar id={entry.target.id ?? undefined} name={entry.target.name} src={entry.target.avatar_url ?? undefined} size="sm" />}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-zinc-100">{budgetTargetName(entry.target)}</p>
                    <p className="truncate text-xs text-zinc-400">
                      {entry.monthly_usd == null ? 'No budget' : budgetAmount(entry.monthly_usd, entry.period)}
                      {entry.target.kind === 'agent' && entry.target.delegate_of ? ' · An assistant, on its own' : ''}
                    </p>
                  </div>
                  <RowActionsMenu label={`Actions for ${entry.target.name}`} actions={actionsFor(entry, 'others')} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </CardRow>

      <Card title="This month" icon={<CalendarDays />} id="ai-budget-usage" description="Every budget in use, the closest to its limit first. Amounts are about." bodyClassName="border-t border-white/[0.06]">
        {extended && (
          <UndoLine onUndo={() => void undoExtend()} busy={extender.busy} className="border-b border-white/[0.06] px-4 py-2 lg:px-5">
            {extendedLine(extended.target.name, extended.amountUsd, extended.target.periodStart)}
          </UndoLine>
        )}
        {usage.failed ? (
          <EmptyState compact variant="error" title="Could not load this month" description="Check your connection, then try again." onRetry={usage.reload} />
        ) : usage.loading ? (
          <SkeletonRows label="Loading this month" leading="avatar" action />
        ) : (
          <DataTable
            bare
            columns={columns}
            data={rows}
            keyExtractor={(row) => `${row.binding}:${row.subject.id}`}
            pageSize={PAGE}
            noun="budgets"
            emptyState={<EmptyState compact title="Nothing to show this month yet" description="A budget shows here once it applies to someone with an assistant, or to an agent." />}
            mobileCard={(row) => (
              <div className="flex items-start gap-3 px-4 py-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <SubjectName row={row} />
                  <p className="text-xs text-zinc-400">{bindingLabel(row)} · <span className="tabular-nums">{aboutUsed(row.used_usd, row.limit_usd)}</span></p>
                </div>
                <div className="flex flex-col items-end gap-2">
                  <UsagePill row={row} />
                  {row.state === 'used_up' && <ExtendBudget target={extendTargetOf(row)} onExtended={(amount) => onExtended(row, amount)} />}
                </div>
              </div>
            )}
          />
        )}
      </Card>
      {panelView}
    </div>
  );
}

function SubjectName({ row }: { row: AiBudgetUsage }) {
  const { subject } = row;
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      {subject.kind === 'agent'
        ? <AgentAvatar id={subject.id} name={subject.name} src={subject.avatar_url} size="xs" />
        : <Avatar id={subject.id} name={subject.name} src={subject.avatar_url ?? undefined} size="xs" />}
      <span className="truncate text-sm font-medium text-zinc-100">{budgetTargetName(subject)}</span>
    </span>
  );
}

function UsagePill({ row }: { row: AiBudgetUsage }) {
  const pill = usagePill(row);
  return pill ? <Pill tone={pill.tone} dot>{pill.label}</Pill> : null;
}
