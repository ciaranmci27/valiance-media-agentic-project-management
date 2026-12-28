'use client';

import { useMemo, useState } from 'react';
import { inputValueError } from '@/lib/template-dates';
import type { ChangeTemplateRunInput } from '@/lib/template-run-view';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { DelayFields, useDelayForm } from '@/components/delays/DelayFields';
import { RunEffects } from './RunEffects';
import { RunFormPanel } from './RunFormPanel';
import { count, takenEarlier, whyToUpdate } from './run-words';
import { useRunSave } from './useRunSave';
import { useRunPreview, type LoadedRun } from './useTemplateRun';

/**
 * Moving started work: its key dates, its lead times and the dates that are
 * out of date, with every step that moves shown before it is saved. Only what
 * the person changed is kept here, so someone else's change meanwhile is
 * taken in and the rest worked out again.
 */
export function RunDatesPanel({ loaded, update = false, reload, onClose }: { loaded: LoadedRun; update?: boolean; reload: () => void; onClose: () => void }) {
  const { run } = loaded;
  const [dates, setDates] = useState<Record<string, string>>({});
  const [leads, setLeads] = useState<Record<string, number | ''>>({});
  const [updating, setUpdating] = useState(update);
  const [following, setFollowing] = useState<ReadonlySet<string>>(new Set());
  const { busy, error, save, dialog } = useRunSave(run, reload);
  const outOfDate = run.can.accept ? run.dates_to_update.length : 0;

  const input = useMemo((): ChangeTemplateRunInput | null => {
    const key_dates = Object.fromEntries(run.key_dates.filter((keyDate) => dates[keyDate.key] && dates[keyDate.key] !== keyDate.date).map((keyDate) => [keyDate.key, dates[keyDate.key]]));
    const inputs = Object.fromEntries(run.inputs.filter((lead) => lead.key in leads && (leads[lead.key] === '' ? null : leads[lead.key]) !== lead.value).map((lead) => [lead.key, leads[lead.key] === '' ? null : leads[lead.key] as number]));
    const change: ChangeTemplateRunInput = {
      ...(Object.keys(key_dates).length ? { key_dates } : {}), ...(Object.keys(inputs).length ? { inputs } : {}),
      ...(updating && outOfDate ? { update_dates: true } : {}), ...(following.size ? { follow_again: [...following] } : {}),
    };
    return Object.keys(change).length ? change : null;
  }, [run, dates, leads, updating, outOfDate, following]);
  const leadProblem = (lead: (typeof run.inputs)[number]) => { const value = leads[lead.key]; return typeof value === 'number' ? inputValueError(lead, value) ?? undefined : undefined; };
  const leadsFine = !run.inputs.some(leadProblem);
  const preview = useRunPreview(loaded, leadsFine ? input : null);
  // New key dates that put a step before one it waits on are not saved.
  const conflicts = !!input?.key_dates && !!preview.result?.date_warnings.some((warning) => !warning.existing);

  const taken = updating || !preview.result ? 0 : takenEarlier(run, preview.result.moved);
  const late = !!preview.result?.late;
  const why = useDelayForm({ on: late });
  const [told, setTold] = useState(false);

  const submit = async () => {
    if (!input || !preview.result) return;
    if (late && why.missing) { setTold(true); return; }
    if (await save({ ...input, ...(late && why.input ? { delay: why.input } : {}), expected_revision: run.revision }, input.key_dates || input.inputs ? 'New dates saved' : 'Dates updated')) onClose();
  };
  return (
    <RunFormPanel id="run-dates-title" title="Change dates" detail={run.name} dirty={!!input && !(update && !input.key_dates && !input.inputs && !following.size)} busy={busy}
      canSave={!!input && leadsFine && !!preview.result && !conflicts} saveLabel="Save new dates" error={error} after={dialog} onSave={() => void submit()} onClose={onClose}>
      {(run.key_dates.length > 0 || run.inputs.length > 0) && run.can.dates && (
        <div className="space-y-4">
          {run.key_dates.map((keyDate) => (
            <DateInput key={keyDate.key} label={keyDate.label} value={dates[keyDate.key] ?? keyDate.date ?? ''} disabled={busy}
              onChange={(value) => setDates((current) => ({ ...current, [keyDate.key]: value || keyDate.date || '' }))} />
          ))}
          {run.inputs.map((lead) => (
            <NumberInput key={lead.key} label={lead.label} value={lead.key in leads ? leads[lead.key] : lead.value ?? ''} disabled={busy} showButtons={false} suffix={lead.unit}
              error={leadProblem(lead)} precision={lead.unit === 'weeks' ? 2 : 0} onChange={(value) => setLeads((current) => ({ ...current, [lead.key]: value }))} />
          ))}
        </div>
      )}
      {outOfDate > 0 && (
        <Checkbox checked={updating} disabled={busy} onChange={setUpdating} label={`Update ${count(outOfDate, 'date')} that ${outOfDate === 1 ? 'is' : 'are'} out of date`}
          description={whyToUpdate(run)} />
      )}
      {late && (
        <section aria-labelledby="run-dates-why">
          <h3 id="run-dates-why" className="mb-3 text-sm font-semibold text-white">Why is it later?</h3>
          <DelayFields form={why} run={run} disabled={busy} told={told} />
        </section>
      )}
      <section aria-labelledby="run-dates-what">
        <h3 id="run-dates-what" className="mb-3 text-sm font-semibold text-white">What changes</h3>
        {input && !leadsFine ? <p className="text-sm text-zinc-400">Put the time right to see what moves.</p> : input ? (
          <RunEffects run={run} preview={preview} following={following} inOrder={!!input.key_dates}
            onFollow={(step, on) => setFollowing((current) => { const next = new Set(current); if (on) next.add(step); else next.delete(step); return next; })}>
            {taken > 0 && <p className="text-xs text-zinc-400">Also takes {count(taken, 'earlier date')} that {taken === 1 ? 'was' : 'were'} waiting.</p>}
          </RunEffects>
        ) : <p className="text-sm text-zinc-400">{run.can.dates ? 'Pick a new date to see what moves.' : 'Tick what to update to see what moves.'}</p>}
      </section>
    </RunFormPanel>
  );
}
