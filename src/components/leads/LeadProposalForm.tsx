'use client';

import { PeopleEditor } from '@/components/contacts/PeopleEditor';
import { useState } from 'react';
import { LeadProposal } from '@/lib/types';
import { useApp } from '@/lib/store';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/inputs/Select';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { moneyAffix } from '@/lib/format';
import { useRegion } from '@/lib/region/context';

interface LeadProposalFormProps {
  isOpen: boolean;
  onClose: () => void;
  leadId: string;
  proposal?: LeadProposal | null;
}

const statusOptions = [
  { value: 'draft', label: 'Draft' },
  { value: 'sent', label: 'Sent' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'rejected', label: 'Rejected' },
];

export function LeadProposalForm(props: LeadProposalFormProps) {
  return props.isOpen ? <LeadProposalEditor key={props.proposal?.id ?? 'new'} {...props} /> : null;
}

function LeadProposalEditor({ onClose, leadId, proposal }: LeadProposalFormProps) {
  const { addLeadProposal, updateLeadProposal } = useApp();
  const region = useRegion();
  const currencySymbol = moneyAffix(region).symbol;

  const [initial] = useState(proposal);
  const initialValue = initial?.estimated_value == null ? '' : String(initial.estimated_value);
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [estimatedValue, setEstimatedValue] = useState(initialValue);
  const [status, setStatus] = useState<LeadProposal['status']>(initial?.status ?? 'draft');
  const dirty = title !== (initial?.title ?? '') || description !== (initial?.description ?? '') ||
    estimatedValue !== initialValue || status !== (initial?.status ?? 'draft');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const validate = () => {
    const errs: Record<string, string> = {};
    if (!title.trim()) errs.title = 'Title is required';
    if (estimatedValue && isNaN(parseFloat(estimatedValue))) errs.estimatedValue = 'Invalid amount';
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !dirty || !validate()) return;

    setSaving(true);
    const data = {
      lead_id: leadId,
      title: title.trim(),
      description: description.trim(),
      estimated_value: estimatedValue ? parseFloat(estimatedValue) : null,
      status,
      sent_at:
        status === 'sent' && !proposal?.sent_at
          ? new Date().toISOString()
          : proposal?.sent_at || null,
    };

    const saved = proposal
      ? await updateLeadProposal(proposal.id, data)
      : await addLeadProposal(data);
    setSaving(false);
    if (saved) onClose();
    else setErrors({ form: 'Could not save this proposal. Try again.' });
  };

  return (
    <PeopleEditor
      onClose={onClose}
      title={proposal ? 'Edit proposal' : 'Add proposal'}
      saveLabel={proposal ? 'Save proposal' : 'Add proposal'}
      form="lead-proposal-form"
      dirty={dirty}
      saving={saving}
    >
      <form id="lead-proposal-form" onSubmit={handleSubmit} className="space-y-4">
        {errors.form && <p role="alert" className="text-sm text-input-error">{errors.form}</p>}
        <Input
          label="Title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Proposal title"
          required
          error={errors.title}
        />

        <Textarea
          label="Description"
          value={description}
          onChange={setDescription}
          placeholder="Proposal details"
          rows={3}
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input
            label={`Estimated value (${currencySymbol})`}
            type="number"
            value={estimatedValue}
            onChange={(e) => setEstimatedValue(e.target.value)}
            placeholder="0"
            min="0"
            step="0.01"
            error={errors.estimatedValue}
          />
          <Select
            label="Status"
            value={status}
            onChange={(value) => setStatus(value as LeadProposal['status'])}
            options={statusOptions}
          />
        </div>

      </form>
    </PeopleEditor>
  );
}
