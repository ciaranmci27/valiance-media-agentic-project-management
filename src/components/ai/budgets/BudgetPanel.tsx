'use client';

import { useMemo, useState } from 'react';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { AI_BUDGET_MAX_USD, AI_BUDGET_ROLE_LABELS, AI_BUDGET_ROLES, type AiBudgetRole, type AiBudgetScope } from '@/lib/ai-budgets';
import { budgetAmount } from '@/lib/ai-budgets-ui';
import type { AiBudgetEntry, AiBudgetList } from '@/lib/api/ai-budgets';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { SaveBar } from '@/components/ui/SaveBar';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { RadioGroup } from '@/components/ui/inputs/RadioGroup';
import { Select, type SelectOption } from '@/components/ui/inputs/Select';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { saveAiBudget, budgetErrorText } from './budget-actions';

/** What the panel opens on: a new budget (optionally a role picked already), or one to edit. */
export type BudgetPanelTarget = { entry: AiBudgetEntry } | { scope?: AiBudgetScope; role?: AiBudgetRole };

const SCOPE_OPTIONS: { value: AiBudgetScope; label: string; description: string }[] = [
  { value: 'role', label: 'Everyone with a role', description: 'Each person with that role, with their assistants, gets this amount on their own.' },
  { value: 'family', label: 'One person with their assistants', description: 'One amount shared by the person and their assistants.' },
  { value: 'member', label: 'One agent', description: 'A company agent, or one assistant on its own.' },
];

/**
 * One AI budget in the side panel (DESIGN.md Rules 1 and 8): who it applies
 * to (a role, a person with their assistants, or one agent), the monthly
 * amount, and the rule that the lowest budget counts. SaveBar with the
 * discard guard. Who a saved budget covers stays fixed: remove it and add
 * another to move it. The demo shows the form with saving off.
 */
export function BudgetPanel({ target, list, onClose, onSaved }: {
  target: BudgetPanelTarget;
  list: AiBudgetList;
  onClose: () => void;
  onSaved: (entry: AiBudgetEntry) => void;
}) {
  const { team } = useApp();
  const { isDemoMode } = useDemo();
  const editing = 'entry' in target ? target.entry : null;
  const fresh = 'entry' in target ? null : target;
  const [scope, setScope] = useState<AiBudgetScope>(editing?.scope ?? fresh?.scope ?? (fresh?.role ? 'role' : 'family'));
  const [who, setWho] = useState<string>(editing ? (editing.target.role ?? editing.target.id ?? '') : fresh?.role ?? '');
  const [amount, setAmount] = useState<number | ''>(editing?.monthly_usd ?? '');
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Who can still get a budget of this kind: one each, so those with one already are left out.
  const options = useMemo<SelectOption[]>(() => {
    if (editing) return [{ value: who, label: editing.target.name }];
    const active = team.filter((m) => m.status !== 'suspended').sort((a, b) => a.name.localeCompare(b.name));
    if (scope === 'role') {
      const taken = new Set(list.roles.map((r) => r.target.role));
      return AI_BUDGET_ROLES.filter((role) => !taken.has(role)).map((role) => ({ value: role, label: AI_BUDGET_ROLE_LABELS[role] }));
    }
    if (scope === 'family') {
      const taken = new Set(list.people.map((p) => p.target.id));
      return active.filter((m) => m.role !== 'agent' && !taken.has(m.id)).map((m) => {
        const assistants = active.filter((a) => a.role === 'agent' && a.delegate_of === m.id).map((a) => a.name);
        return { value: m.id, label: m.name, detail: assistants.length === 1 ? `With ${assistants[0]}` : assistants.length > 1 ? `With ${assistants.length} assistants` : undefined };
      });
    }
    const taken = new Set(list.agents.map((a) => a.target.id));
    const nameOf = (id: string | null | undefined) => team.find((m) => m.id === id)?.name;
    return active.filter((m) => m.role === 'agent' && !taken.has(m.id)).map((m) => ({
      value: m.id, label: m.name, group: m.delegate_of ? 'Assistants' : 'Company agents', detail: m.delegate_of && nameOf(m.delegate_of) ? `${nameOf(m.delegate_of)}'s assistant` : undefined,
    })).sort((a, b) => (a.group === b.group ? 0 : a.group === 'Company agents' ? -1 : 1));
  }, [editing, who, team, scope, list]);

  const whoLabel = scope === 'role' ? 'Role' : scope === 'family' ? 'Person' : 'Agent';
  const problems: { who?: string; amount?: string } = {};
  if (!who) problems.who = `Choose ${scope === 'role' ? 'a role' : scope === 'family' ? 'a person' : 'an agent'}.`;
  if (amount === '' || !(amount > 0)) problems.amount = 'Enter an amount above $0.';
  else if (amount > AI_BUDGET_MAX_USD) problems.amount = 'Enter at most $1,000,000.';
  const problemCount = Object.keys(problems).length;
  // Changed from what the panel opened with (a prefilled role is not a change).
  const openedWho = editing ? (editing.target.role ?? editing.target.id ?? '') : fresh?.role ?? '';
  const dirty = !isDemoMode && (editing ? amount !== editing.monthly_usd : who !== openedWho || amount !== '');
  const guard = useDiscardGuard(dirty, onClose, editing ? 'Your change to this budget is not saved. Discarding it cannot be undone.' : 'This budget is not set yet. Discarding it cannot be undone.');

  const requestClose = () => { if (!saving) guard.requestClose(); };

  const save = async () => {
    setAttempted(true);
    setError(null);
    if (problemCount || saving || isDemoMode || amount === '') return;
    setSaving(true);
    try {
      const entry = await saveAiBudget({
        scope,
        ...(scope === 'role' ? { role: who as AiBudgetRole } : { member_id: who }),
        monthly_usd: Math.round(amount * 100) / 100,
      });
      onSaved(entry);
    } catch (failure) {
      setError(budgetErrorText(failure, 'Could not save the budget'));
    } finally {
      setSaving(false);
    }
  };

  // Discard puts an edit back as it was; a new budget has nothing to keep, so the panel closes.
  const discard = () => {
    if (!editing) { onClose(); return; }
    setAmount(editing.monthly_usd ?? '');
    setError(null);
    setAttempted(false);
  };

  const message = isDemoMode ? 'Changes are off in the demo'
    : error ?? (attempted && problemCount ? `${problemCount} ${problemCount === 1 ? 'thing' : 'things'} to fix` : 'Unsaved changes');

  return (
    <TaskPanelShell
      labelledBy="ai-budget-title"
      onClose={requestClose}
      after={guard.dialog}
      header={<PanelHeader id="ai-budget-title" title="Budget" detail={editing ? editing.target.name : 'A monthly limit on AI use'} onClose={requestClose} />}
      footer={(
        <SaveBar
          placement="panel"
          // A day or week agent budget can be saved as is to make it monthly; closing without it loses nothing.
          dirty={dirty || isDemoMode || (!!editing && editing.period !== 'month')}
          saving={saving}
          disabled={isDemoMode}
          saveLabel={saving ? 'Saving' : editing ? 'Save changes' : 'Set budget'}
          onDiscard={discard}
          onSave={() => void save()}
          message={message}
        />
      )}
    >
      <form
        id="ai-budget-form"
        className="space-y-5 px-5 py-4"
        onSubmit={(event) => { event.preventDefault(); void save(); }}
      >
        <RadioGroup
          label="Applies to"
          value={scope}
          onChange={(next) => { setScope(next); setWho(''); }}
          options={SCOPE_OPTIONS.map((o) => ({ ...o, disabled: !!editing && o.value !== scope }))}
          disabled={saving || !!editing}
        />
        <Select
          label={whoLabel}
          value={who}
          onChange={setWho}
          options={options}
          searchable={scope !== 'role'}
          visibleLabel={whoLabel}
          placeholder={`Choose ${scope === 'role' ? 'a role' : scope === 'family' ? 'a person' : 'an agent'}`}
          emptyText={scope === 'role' ? 'Every role has a budget' : scope === 'family' ? 'Everyone has a budget' : 'Every agent has a budget'}
          error={attempted ? problems.who : undefined}
          helperText={editing ? 'To move a budget to someone else, remove it and add another.' : undefined}
          disabled={saving || !!editing}
        />
        <NumberInput
          label="Monthly amount"
          disabled={saving}
          prefix="$"
          min={0.01}
          step={5}
          precision={2}
          value={amount}
          onChange={(next) => { setAmount(next); if (error) setError(null); }}
          error={attempted ? problems.amount : undefined}
          description={editing && editing.period !== 'month' ? `Now ${budgetAmount(editing.monthly_usd ?? 0, editing.period)}, set on the agent's Rules. Saving here makes it monthly.` : undefined}
        />
        <p className="text-xs text-zinc-400">
          If more than one budget applies, the lowest one counts. Amounts are about: priced from the tokens used.
        </p>
        {error && <p role="alert" className="rounded-lg bg-red-500/[0.12] px-3.5 py-2.5 text-sm text-red-300">{error}</p>}
      </form>
    </TaskPanelShell>
  );
}
