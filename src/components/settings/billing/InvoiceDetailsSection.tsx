'use client';

import { useState } from 'react';
import { Receipt } from 'lucide-react';
import type { BusinessSettings } from '@/lib/types';
import { useApp } from '@/lib/store';
import { AutoSaveInput as Input, AutoSaveTextarea as Textarea } from '@/components/ui/AutoSaveFields';
import { useDemo } from '@/lib/demo-context';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { AutoSave } from '@/components/ui/AutoSave';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';

const PAYMENT_INSTRUCTIONS_MAX = 500;
const DEFAULT_NOTES_MAX = 300;

/**
 * Settings > Billing > Invoice details (Client invoicing only): the "From"
 * block, payment terms, instructions and the fallback note every invoice
 * PDF carries. Only edited fields are patched. With Client invoicing off
 * the section is hidden and its stored values stay as they are.
 */
export function InvoiceDetailsSection() {
  const { businessSettings, updateBusinessSettings } = useApp();
  const { isDemoMode } = useDemo();

  type Field = keyof Pick<BusinessSettings, 'business_name' | 'business_address' | 'business_email' |
    'business_phone' | 'payment_terms' | 'payment_instructions' | 'default_invoice_notes'>;
  type Changes = Partial<Record<Field, string>>;
  const [draft, setDraft] = useState<{ id: string; fields: Changes } | null>(null);
  const [saving, setSaving] = useState(false);
  const [editingTerms, setEditingTerms] = useState(false);
  const normalized = (field: Field, text: string) => text.trim() || (field === 'payment_terms' ? 'Upon receipt' : '');
  const disabled = isDemoMode || !businessSettings;
  const fields = draft && draft.id === businessSettings?.id ? draft.fields : {};
  const value = (field: Field) => fields[field] ?? businessSettings?.[field] ?? '';
  const edit = (field: Field, text: string) => {
    if (!businessSettings || disabled) return;
    const next = { ...fields, [field]: text };
    if (!saving && normalized(field, text) === businessSettings[field]) delete next[field];
    setDraft({ id: businessSettings.id, fields: next });
  };

  const changes: Changes = {};
  for (const field of Object.keys(fields) as Field[]) {
    const text = normalized(field, value(field));
    if (text !== businessSettings?.[field]) changes[field] = text;
  }
  const dirty = Object.keys(changes).length > 0;
  const emailError = changes.business_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(changes.business_email)
    ? 'Enter a full email address, like billing@company.com.'
    : undefined;
  const reset = () => setDraft(null);
  const guard = useDiscardGuard((dirty || saving) && !disabled, reset, undefined, { links: true, autoSave: true });

  const handleSave = async () => {
    if (!dirty || disabled || emailError) return false;
    setSaving(true);
    try {
      const saved = await updateBusinessSettings(changes);
      if (saved) setDraft((current) => {
        if (!current || current.id !== draft?.id) return current;
        // Release fields accepted by this write. Preserve edits made in flight.
        const next = { ...current.fields };
        for (const field of Object.keys(fields) as Field[]) {
          if (next[field] === fields[field]) delete next[field];
        }
        return Object.keys(next).length ? { ...current, fields: next } : null;
      });
      return saved;
    } finally {
      setSaving(false);
    }
  };

  return (
    <section key={businessSettings?.id} className="glass-card rounded-xl p-4 lg:p-5">
      <SettingsSectionHeader
        icon={Receipt}
        title="Invoice details"
        description="Who the invoice is from, when it is due and how to pay. Every invoice PDF shows these."
      />

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Input
          id="invoice-business-name"
          label="Business name"
          value={value('business_name')}
          onChange={(e) => edit('business_name', e.target.value)}
          placeholder="Your business or LLC name"
          disabled={disabled}
        />
        <Input
          id="invoice-billing-email"
          label="Billing email"
          type="email"
          error={emailError}
          value={value('business_email')}
          onChange={(e) => edit('business_email', e.target.value)}
          placeholder="billing@yourbusiness.com"
          disabled={disabled}
        />
        <Input
          id="invoice-phone"
          label="Phone"
          value={value('business_phone')}
          onChange={(e) => edit('business_phone', e.target.value)}
          placeholder="(555) 555-5555"
          disabled={disabled}
        />
        <Input
          id="invoice-payment-terms"
          label="Payment terms"
          onFocus={() => setEditingTerms(true)}
          onBlur={() => setEditingTerms(false)}
          value={value('payment_terms')}
          onChange={(e) => edit('payment_terms', e.target.value)}
          placeholder="Upon receipt"
          disabled={disabled}
        />
      </div>

      <div className="mt-4">
        <Textarea
          label="Address"
          value={value('business_address')}
          onChange={(text) => edit('business_address', text)}
          placeholder="123 Main St&#10;Suite 100&#10;City, State 12345"
          rows={3}
          disabled={disabled}
        />
      </div>

      {/* The two lines every invoice ends with, side by side on wide screens (Rule 9). */}
      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
        <Textarea
          label="Payment instructions"
          description="Wire details, a payment link or an address."
          value={value('payment_instructions')}
          onChange={(text) => edit('payment_instructions', text)}
          placeholder="Pay online at https://...&#10;Make checks payable to"
          rows={3}
          maxLength={PAYMENT_INSTRUCTIONS_MAX}
          showCharCount
          disabled={disabled}
        />
        <Textarea
          label="Invoice notes"
          description="Used when an invoice has no notes of its own."
          value={value('default_invoice_notes')}
          onChange={(text) => edit('default_invoice_notes', text)}
          placeholder="Thank you for your business!"
          rows={3}
          maxLength={DEFAULT_NOTES_MAX}
          showCharCount
          disabled={disabled}
        />
      </div>

      {guard.dialog}
      {!isDemoMode && (
        <AutoSave
          dirty={dirty}
          value={fields}
          paused={editingTerms && changes.payment_terms !== undefined}
          delay={changes.payment_terms !== undefined ? 0 : 700}
          saving={saving}
          disabled={disabled || !!emailError}
          onDiscard={reset}
          onSave={handleSave}
        />
      )}
    </section>
  );
}
