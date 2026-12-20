'use client';

import { useState, useId } from 'react';
import { saveLeadEdit } from './lead-editor';
import { Lead } from '@/lib/types';
import { useApp } from '@/lib/store';
import { PeopleEditor } from '@/components/contacts/PeopleEditor';
import { ModalAdvanced } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/inputs/Select';
import { RichTextEditor } from '@/components/ui/RichTextEditor';
import { MultiSelect } from '@/components/ui/inputs/MultiSelect';
import { formatPhone } from '@/lib/format-phone';

interface LeadFormProps {
  isOpen: boolean;
  onClose: () => void;
  lead?: Lead | null;
  onConvertRequested?: (lead: Lead) => void;
}

const sourceOptions = [
  { value: 'referral', label: 'Referral' },
  { value: 'website', label: 'Website' },
  { value: 'social', label: 'Social' },
  { value: 'cold_outreach', label: 'Cold outreach' },
  { value: 'event', label: 'Event' },
  { value: 'network', label: 'Network' },
  { value: 'other', label: 'Other' },
];

const statusOptions = [
  { value: 'new', label: 'New' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'qualified', label: 'Qualified' },
  { value: 'proposal', label: 'Proposal' },
  { value: 'won', label: 'Won' },
  { value: 'lost', label: 'Lost' },
];

export function LeadForm(props: LeadFormProps) {
  return props.isOpen ? <LeadEditor key={props.lead?.id ?? 'new'} {...props} /> : null;
}

function LeadEditor({ onClose, lead, onConvertRequested }: LeadFormProps) {
  const { team, addLead, updateLead } = useApp();
  const formId = useId();
  const [initial] = useState(lead);
  const [name, setName] = useState(initial?.name ?? '');
  const [email, setEmail] = useState(initial?.email ?? '');
  const [phone, setPhone] = useState(formatPhone(initial?.phone ?? ''));
  const [company, setCompany] = useState(initial?.company ?? '');
  const [source, setSource] = useState<string>(initial?.source ?? '');
  const [status, setStatus] = useState<string>(initial?.status ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');
  const [memberIds, setMemberIds] = useState<string[]>(initial?.member_ids ?? []);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const dirty = name !== (initial?.name ?? '') || email !== (initial?.email ?? '') ||
    phone !== formatPhone(initial?.phone ?? '') || company !== (initial?.company ?? '') ||
    source !== (initial?.source ?? '') || status !== (initial?.status ?? '') ||
    notes !== (initial?.notes ?? '') || JSON.stringify(memberIds) !== JSON.stringify(initial?.member_ids ?? []);

  const validate = () => {
    const errs: Record<string, string> = {};
    if (!name.trim()) errs.name = 'Name is required';
    if (!source) errs.source = 'Source is required';
    if (!status) errs.status = 'Status is required';
    if (email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      errs.email = 'Invalid email format';
    }
    if (phone.trim() && !/^[+\d\s\-().]{7,20}$/.test(phone.trim())) {
      errs.phone = 'Invalid phone number';
    }
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !dirty || !validate()) return;
    setSaving(true);
    const leadData = {
      name: name.trim(),
      email: email.trim(),
      phone: phone.trim(),
      company: company.trim(),
      source: source as Lead['source'],
      status: status as Lead['status'],
      notes,
      assigned_to: memberIds.length > 0 ? memberIds[0] : null,
      member_ids: memberIds,
      contact_id: lead?.contact_id || null,
    };

    const saved = lead
      ? await saveLeadEdit(lead, leadData, updateLead, onClose, onConvertRequested)
      : await addLead(leadData);
    setSaving(false);
    if (!saved) {
      setErrors({ form: lead
        ? 'Could not save the lead. Check your connection and try again.'
        : 'Could not confirm the new lead. Check Leads before trying again.' });
      return;
    }
    if (!lead) onClose();
  };

  return (
    <PeopleEditor title={lead ? 'Edit lead' : 'New lead'} form={formId} dirty={dirty} saving={saving}
      onClose={onClose} saveLabel={lead ? 'Save lead' : 'Add lead'}>
      <form id={formId} onSubmit={handleSubmit} className="space-y-4">
        {errors.form && <p role="alert" className="text-sm text-input-error">{errors.form}</p>}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input
            label="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Contact name"
            required
            error={errors.name}
          />
          <Input
            label="Company"
            value={company}
            onChange={(e) => setCompany(e.target.value)}
            placeholder="Company name"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input
            label="Email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email address"
            error={errors.email}
          />
          <Input
            label="Phone"
            value={phone}
            onChange={(e) => setPhone(formatPhone(e.target.value))}
            placeholder="(555) 555-5555"
            error={errors.phone}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Select
            label="Source"
            value={source}
            onChange={(value) => setSource(value)}
            options={sourceOptions}
            placeholder="Pick a source"
            error={errors.source}
          />
          <Select
            label="Status"
            value={status}
            onChange={(value) => setStatus(value)}
            options={statusOptions}
            placeholder="Pick a status"
            error={errors.status}
          />
        </div>

        <ModalAdvanced label="Team and notes" defaultOpen={!!(lead?.member_ids?.length || lead?.notes)}>
        <MultiSelect
          label="Team members"
          options={team.map((m) => ({ value: m.id, label: m.name }))}
          value={memberIds}
          onChange={setMemberIds}
          placeholder="Pick team members"
          selectAll
          searchable={team.length > 4}
        />

        <div className="space-y-1.5">
          <label className="block text-sm font-medium text-zinc-300">Notes</label>
          <RichTextEditor
            value={notes}
            onChange={setNotes}
            placeholder="Additional notes"
            rows={3}
          />
        </div>
        </ModalAdvanced>
      </form>
    </PeopleEditor>
  );
}
