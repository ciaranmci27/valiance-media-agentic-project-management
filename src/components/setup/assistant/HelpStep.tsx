'use client';

import { useId, useState } from 'react';
import { saveAgentAutonomy } from '@/components/agent/autonomy-api';
import { useAutonomyChange } from '@/components/agent/useAutonomyChange';
import { assistantAccessRead } from '@/components/ai/assistant/AssistantAccessCard';
import { saveMyAssistant } from '@/components/assistant/assistant-api';
import { OutcomeLine } from '@/components/settings/workspace/OutcomeLine';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Select } from '@/components/ui/inputs/Select';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { Pill } from '@/components/ui/Pill';
import { Bone, Skeleton, SkeletonRows } from '@/components/ui/Skeleton';
import { StepFrame } from '@/components/welcome/StepFrame';
import { SWITCH_WORDS, type AssistantSwitch, type MyAssistantView } from '@/lib/assistant';
import { abilitiesLoaded } from '@/lib/assistant-setup';
import { useAuth } from '@/lib/auth-context';
import { AUTONOMY_FIELD_LABEL, AUTONOMY_WORDS, autonomyChoices, mayChangeAutonomy, type AutonomyLevel, type AutonomyView } from '@/lib/autonomy-levels';
import { instantSave } from '@/lib/instant-save';
import { useRead } from '@/lib/query-cache';
import { agentAutonomyRead } from '@/lib/reads';
import { helpItems, type HelpItem } from '@/lib/setup/personal-goals';
import { chooseAbility } from './choose-ability';

type Assistant = NonNullable<MyAssistantView['assistant']>;

/** Step 2: what it helps with. Every switch saves at once, the same way its Abilities tab does. */
export function HelpStep({ view, assistant, isDemo, onEmail, onBack, onNext }: {
  view: MyAssistantView;
  assistant: Assistant;
  isDemo: boolean;
  /** Whether they want help with email: shown at once, rejects when it was not saved. */
  onEmail: (wanted: boolean) => Promise<void>;
  onBack: () => void;
  onNext: () => void;
}) {
  const { access, teamMemberId } = useAuth();
  const loaded = abilitiesLoaded(view);
  const read = teamMemberId && loaded && !isDemo ? assistantAccessRead(teamMemberId, assistant.id) : null;
  const offers = useRead(read);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const items = helpItems(access, view, offers.data);

  const choose = async (item: HelpItem, on: boolean) => {
    const { key, option } = item;
    setErrors(all => ({ ...all, [key]: '' }));
    const grants = option && (item.state === 'grant' || item.state === 'ask');
    if (grants) setBusy(all => new Set([...all, key]));
    try {
      if (grants && read && offers.data) await chooseAbility(read, offers.data, option);
      // Asked, not allowed yet: nothing is on until an Owner says yes.
      if (item.state === 'ask') return;
      if (key === 'email') {
        await onEmail(on);
        if (!on && !isDemo && assistant.preferences.switches.sort_inbox) await saveMyAssistant(false, { switches: { sort_inbox: false } });
      } else if (!grants) await saveMyAssistant(false, { switches: { [key]: on } });
    } catch (failure) {
      setErrors(all => ({ ...all, [key]: failure instanceof Error ? failure.message : 'Could not save. Try again.' }));
      if (grants) offers.reload();
    } finally {
      setBusy(all => new Set([...all].filter(each => each !== key)));
    }
  };

  return (
    <StepFrame title={`What should ${assistant.name} help with?`}
      description={isDemo ? 'Changing these is off in the demo.' : loaded ? 'Each switch saves right away. There are more on its Abilities tab, any time.'
        : `You can turn these on as soon as ${assistant.name} is online. Setup brings you back here then.`}
      onSubmit={onNext} onBack={onBack}>
      {items.length > 0 && (
        <ul className="divide-y divide-white/[0.06]">
          {items.map(item => <HelpRow key={item.key} item={item} error={errors[item.key]} busy={busy.has(item.key)}
            disabled={isDemo} switches={assistant.preferences.switches} onChoose={on => void choose(item, on)} />)}
        </ul>
      )}
      {read && offers.loading && !offers.data && <SkeletonRows label="Checking what else it can do" rows={2} action className="-mx-4 lg:-mx-5" />}
      {read && offers.failed && !offers.data && (
        <EmptyState compact variant="error" title="Couldn’t check what else it can do" description="You can continue, and look again later on its Abilities tab." onRetry={offers.reload} />
      )}
      {!items.length && (!read || !!offers.data) && (
        <EmptyState compact title="Nothing to turn on yet" description={`${assistant.name} can only do what you can. An Owner can give you more access.`} />
      )}
      {!isDemo && <AsksFirst assistant={assistant} />}
    </StepFrame>
  );
}

function HelpRow({ item, error, busy, disabled, switches, onChoose }: {
  item: HelpItem;
  error?: string;
  busy: boolean;
  disabled: boolean;
  switches: Assistant['preferences']['switches'];
  onChoose: (on: boolean) => void;
}) {
  const id = useId();
  const { state } = item;
  const also = (state === 'grant' || state === 'ask') && item.option?.includes.filter((key: AssistantSwitch) => !switches[key]) || [];
  return (
    <li className="py-3.5 first:pt-0">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-zinc-100">{item.label}</p>
          <p id={id} className="mt-0.5 text-xs leading-relaxed text-zinc-400">
            {item.help}
            {also.length > 0 && ` Also turns on: ${also.map(key => SWITCH_WORDS[key].label).join(', ')}.`}
            {state === 'ask' && (item.declined ? ' An Owner said not now. You can ask again.' : ' An Owner has to allow this first.')}
          </p>
        </div>
        {state === 'waiting' ? <Pill tone="waiting">Waiting for an Owner</Pill>
          : state === 'ask' ? (
            <Button type="button" size="sm" variant="secondary" disabled={busy || disabled} aria-describedby={id} className="flex-shrink-0" onClick={() => onChoose(true)}>
              {busy ? 'Asking' : item.declined ? 'Ask again' : 'Ask an Owner'}
            </Button>
          ) : state !== 'later' && (
            // Agreed to and being granted: it already shows on.
            <Toggle checked={state === 'on' || busy} disabled={disabled || busy} onChange={onChoose} aria-label={item.label} aria-describedby={id} className="mt-0.5 flex-shrink-0" />
          )}
      </div>
      {error && <OutcomeLine outcome={{ tone: 'error', text: error }} className="mt-2" />}
    </li>
  );
}

/** Whether it asks before it acts, when this person may choose. */
function AsksFirst({ assistant }: { assistant: Assistant }) {
  const read = agentAutonomyRead(assistant.id, false);
  const { data: autonomy, loading } = useRead(read);
  const [error, setError] = useState('');
  const level = autonomy?.level ?? null;
  const save = async (to: AutonomyLevel) => {
    setError('');
    try {
      await instantSave({
        read, apply: (view: AutonomyView | null, next: AutonomyLevel) => view && { ...view, level: next },
        send: next => saveAgentAutonomy(assistant.id, next), merge: (_, next) => next,
      }, to);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save. Try again.');
    }
  };
  const { choose, dialog } = useAutonomyChange(assistant.id, level, autonomy, false, to => void save(to));
  if (loading) return (
    <Skeleton label="Checking how much it asks" className="mt-6 max-w-md space-y-2 border-t border-white/[0.06] pt-6">
      <Bone className="h-4 w-32" /><Bone className="h-9 rounded-lg" /><Bone className="h-4 w-3/4" />
    </Skeleton>
  );
  if (!autonomy || !level || !mayChangeAutonomy(autonomy)) return null;
  return (
    <div className="mt-6 max-w-md border-t border-white/[0.06] pt-6">
      {dialog}
      <Select label={AUTONOMY_FIELD_LABEL} value={level} onChange={value => choose(value as AutonomyLevel)}
        options={autonomyChoices(autonomy)} description={AUTONOMY_WORDS[level].description} error={error || undefined} />
    </div>
  );
}
