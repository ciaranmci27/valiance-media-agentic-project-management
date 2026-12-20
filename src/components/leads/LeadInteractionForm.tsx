'use client';

import { PeopleEditor } from '@/components/contacts/PeopleEditor';
import { useState } from 'react';
import { LeadInteraction } from '@/lib/types';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { toLocalDatetimeString } from '@/lib/date-utils';
import { ModalAdvanced } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/inputs/Select';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { TimeInput } from '@/components/ui/inputs/TimeInput';
import { profileTimeZone } from '@/lib/time-zone';

interface LeadInteractionFormProps {
  isOpen: boolean;
  onClose: () => void;
  leadId: string;
  interaction?: LeadInteraction | null;
}

const typeOptions = [
  { value: 'call', label: 'Call' },
  { value: 'email', label: 'Email' },
  { value: 'meeting', label: 'Meeting' },
  { value: 'note', label: 'Note' },
  { value: 'follow_up', label: 'Follow-up' },
];

export function LeadInteractionForm(props: LeadInteractionFormProps) {
  return props.isOpen ? <LeadInteractionEditor key={props.interaction?.id ?? 'new'} {...props} /> : null;
}

function LeadInteractionEditor({ onClose, leadId, interaction }: LeadInteractionFormProps) {
  const { addLeadInteraction, updateLeadInteraction, team } = useApp();
  const { teamMemberId } = useAuth();
  const tz = profileTimeZone(team.find((m) => m.id === teamMemberId));

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const splitDateTime = (iso: string | null | undefined): [string, string] => {
    if (!iso) return ['', ''];
    const local = toLocalDatetimeString(iso, tz);
    const [d, t] = local.split('T');
    return [d || '', t || ''];
  };

  const joinDateTime = (date: string, time: string): string | null => {
    if (!date) return null;
    return `${date}T${time || '09:00'}`;
  };

  const [initial] = useState(() => ({
    type: interaction?.type ?? 'note',
    title: interaction?.title ?? '',
    description: interaction?.description ?? '',
    occurred: splitDateTime(interaction ? interaction.occurred_at : new Date().toISOString()),
    scheduled: splitDateTime(interaction?.scheduled_at),
  }));
  const [type, setType] = useState(initial.type);
  const [title, setTitle] = useState(initial.title);
  const [description, setDescription] = useState(initial.description);
  const [occurredDate, setOccurredDate] = useState(initial.occurred[0]);
  const [occurredTime, setOccurredTime] = useState(initial.occurred[1]);
  const [scheduledDate, setScheduledDate] = useState(initial.scheduled[0]);
  const [scheduledTime, setScheduledTime] = useState(initial.scheduled[1]);
  const dirty = type !== initial.type || title !== initial.title || description !== initial.description ||
    occurredDate !== initial.occurred[0] || occurredTime !== initial.occurred[1] ||
    scheduledDate !== initial.scheduled[0] || scheduledTime !== initial.scheduled[1];

  const validate = () => {
    const errs: Record<string, string> = {};
    if (!title.trim()) errs.title = 'Title is required';
    if (type === 'follow_up' && !scheduledDate)
      errs.scheduledAt = 'Scheduled date is required for follow-ups';
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !dirty || !validate()) return;

    setSaving(true);
    const occurredLocal = joinDateTime(occurredDate, occurredTime);
    const scheduledLocal = joinDateTime(scheduledDate, scheduledTime);
    const data = {
      lead_id: leadId,
      type,
      title: title.trim(),
      description: description.trim(),
      occurred_at: occurredLocal ? new Date(occurredLocal).toISOString() : new Date().toISOString(),
      scheduled_at: scheduledLocal ? new Date(scheduledLocal).toISOString() : null,
      completed: interaction?.completed ?? false,
    };

    const saved = interaction
      ? await updateLeadInteraction(interaction.id, data)
      : await addLeadInteraction(data);
    setSaving(false);
    if (saved) onClose();
    else setErrors({ form: 'Could not save this interaction. Try again.' });
  };

  return (
    <PeopleEditor
      onClose={onClose}
      title={interaction ? 'Edit interaction' : 'Add interaction'}
      saveLabel={interaction ? 'Save interaction' : 'Add interaction'}
      form="lead-interaction-form"
      dirty={dirty}
      saving={saving}
    >
      <form id="lead-interaction-form" onSubmit={handleSubmit} className="space-y-4">
        {errors.form && <p role="alert" className="text-sm text-input-error">{errors.form}</p>}
        <Select
          label="Type"
          value={type}
          onChange={(value) => setType(value as LeadInteraction['type'])}
          options={typeOptions}
        />

        <Input
          label="Title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Interaction title"
          required
          error={errors.title}
        />

        <Textarea
          label="Description"
          value={description}
          onChange={setDescription}
          placeholder="Details about this interaction"
          rows={3}
        />

        <ModalAdvanced label="When it happened" defaultOpen={!!interaction}>
          <div className="grid grid-cols-2 gap-2">
            <DateInput label="Date" value={occurredDate} onChange={setOccurredDate} clearable />
            <TimeInput label="Time" value={occurredTime} onChange={setOccurredTime} minuteStep={5} />
          </div>
        </ModalAdvanced>

        {type === 'follow_up' && (
          <div>
            <label className="block text-sm font-medium text-input-text-label mb-1.5">
              Follow up on
            </label>
            <div className="grid grid-cols-2 gap-2">
              <DateInput value={scheduledDate} onChange={setScheduledDate} clearable />
              <TimeInput value={scheduledTime} onChange={setScheduledTime} minuteStep={5} />
            </div>
            {errors.scheduledAt && (
              <p className="text-xs text-red-500 mt-1">{errors.scheduledAt}</p>
            )}
          </div>
        )}

      </form>
    </PeopleEditor>
  );
}
