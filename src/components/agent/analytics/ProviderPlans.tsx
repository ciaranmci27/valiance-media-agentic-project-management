'use client';

/**
 * AI Agents > Company AI > Analytics, under the report: AI provider plans
 * (Owners only, not in demo mode), what a provider's subscription costs a
 * month, per seat. Agents on a subscription report tokens with no price, so
 * their cost reads as unpriced; with a plan set, the AI cost stat and the
 * model breakdown above also show the subscription's monthly cost and an
 * estimate of the selection's share by unpriced tokens, always labelled as an
 * estimate and never added to measured model cost. The report reads the same
 * providerPlansRead, so a change here redraws the estimate at once.
 *
 * Saving a provider that is already listed changes its plan. Each change
 * saves at once and leaves one line. Was Settings > Workspace > AI provider
 * plans; old links to #provider-plans come here (PROVIDER_PLANS_HREF).
 */

import { useState } from 'react';
import { Loader2, Plus, Receipt, Trash2 } from 'lucide-react';
import { CardHeader } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { ProviderPicker } from '@/components/ui/ProviderPicker';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { toast } from '@/components/ui/Toast';
import { createClient } from '@/lib/supabase/client';
import { loadRead, useRead } from '@/lib/query-cache';
import { formatMoney } from '@/lib/format';
import { providerPlansRead, type ProviderPlanRow } from '@/lib/agent-analytics-reads';
import { AI_PROVIDER_CHOICES, logoLabel } from '@/lib/logos';

/** A plan's provider in words and logo: a listed one, else the name typed for Other. */
function planProvider(provider: string): { name: string; logo: string } {
  const choice = AI_PROVIDER_CHOICES.find((c) => c.value === provider.trim().toLowerCase());
  return choice ? { name: choice.label, logo: choice.logo ?? choice.value } : { name: logoLabel(provider), logo: provider };
}

export function ProviderPlans() {
  const read = useRead(providerPlansRead);
  const plans = read.data ?? [];
  const [provider, setProvider] = useState('');
  const [cost, setCost] = useState('');
  const [seats, setSeats] = useState('1');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [line, setLine] = useState<string | null>(null);

  const refresh = () => loadRead(providerPlansRead, { force: true });

  const save = async () => {
    const name = provider.trim();
    const monthly = Number(cost);
    const seatCount = Number(seats || '1');
    if (!name) return toast('error', 'Pick the provider, or choose Other and type its name as your agents report it');
    if (!Number.isFinite(monthly) || monthly < 0) return toast('error', 'Enter the monthly cost per seat in US dollars');
    if (!Number.isInteger(seatCount) || seatCount < 1) return toast('error', 'Seats is a whole number, 1 or more');
    setSaving(true);
    try {
      const supabase = createClient();
      const existing = plans.find((p) => p.provider.toLowerCase() === name.toLowerCase());
      const fields = { provider: name, monthly_cost_usd: monthly, seats: seatCount, notes: notes.trim() };
      const { error } = existing
        ? await supabase.from('provider_plans').update(fields).eq('id', existing.id)
        : await supabase.from('provider_plans').insert(fields);
      if (error) throw error;
      await refresh();
      setLine(`${existing ? 'Changed' : 'Added'} ${planProvider(name).name}: ${formatMoney(monthly * seatCount)} a month.`);
      setProvider('');
      setCost('');
      setSeats('1');
      setNotes('');
    } catch (error) {
      console.error('Failed to save provider plan', error);
      toast('error', 'Not saved. Only an Owner can change provider plans.');
    } finally {
      setSaving(false);
    }
  };

  const remove = async (plan: ProviderPlanRow) => {
    setSaving(true);
    try {
      const { error } = await createClient().from('provider_plans').delete().eq('id', plan.id);
      if (error) throw error;
      await refresh();
      setLine(`Removed ${planProvider(plan.provider).name}.`);
    } catch (error) {
      console.error('Failed to remove provider plan', error);
      toast('error', 'Not removed. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section id="provider-plans" className="glass-card scroll-mt-6 rounded-xl" aria-labelledby="provider-plans-heading">
      {/* h3: cards sit under the page's own headings. */}
      <CardHeader
        as="h3"
        id="provider-plans-heading"
        icon={<Receipt />}
        title="AI provider plans"
        description="What a provider's subscription costs a month. The AI cost stat and the model breakdown above show it beside measured model cost, as an estimate shared out by tokens, never added to it. Plans match your agents' usage by provider, in US dollars."
      />
      <div className="px-4 pb-4 lg:px-5 lg:pb-5">
        {plans.length > 0 && (
          <div className="rounded-lg border border-white/[0.08] divide-y divide-white/[0.06] mb-4 overflow-hidden">
            {plans.map((plan) => (
              <div key={plan.id} className="flex items-center justify-between gap-3 px-3 py-2 bg-surface-raised">
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2 text-sm text-zinc-100">
                    <ProviderLogo provider={planProvider(plan.provider).logo} label={planProvider(plan.provider).name} size="sm" decorative />
                    <span className="truncate">
                      {planProvider(plan.provider).name}
                      <span className="text-zinc-400"> · {formatMoney(plan.monthlyCostUsd * plan.seats)} a month</span>
                    </span>
                  </div>
                  <div className="text-xs text-zinc-400 truncate">
                    {formatMoney(plan.monthlyCostUsd)} per seat · {plan.seats} {plan.seats === 1 ? 'seat' : 'seats'}{plan.notes ? ` · ${plan.notes}` : ''}
                  </div>
                </div>
                <IconButton
                  icon={<Trash2 />}
                  tone="danger"
                  size="sm"
                  onClick={() => void remove(plan)}
                  disabled={saving}
                  label={`Remove ${planProvider(plan.provider).name}`}
                />
              </div>
            ))}
          </div>
        )}

        <ProviderPicker
          label="Provider"
          choices={AI_PROVIDER_CHOICES}
          value={provider}
          onChange={setProvider}
          disabled={saving}
          other={{ description: 'Any other provider', name: { label: 'Provider name', placeholder: 'As your agents report it, like mistral' } }}
        />
        {/* One row of fields and the add button on wide screens (Rule 9). */}
        <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-[9rem_6rem_minmax(0,1fr)_auto] md:items-end">
          <Input label="Per seat, a month" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="200" />
          <Input label="Seats" inputMode="numeric" value={seats} onChange={(e) => setSeats(e.target.value)} placeholder="1" />
          <div className="col-span-2 md:col-span-1">
            <Input label="Notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Max plan for the builder agent" maxLength={500} />
          </div>
          <div className="col-span-2 flex justify-end md:col-span-1">
            <Button onClick={() => void save()} disabled={saving || !provider.trim() || !cost.trim()} icon={saving ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}>
              {saving ? 'Adding' : 'Add plan'}
            </Button>
          </div>
        </div>

        {line && <p role="status" className="mt-3 text-xs text-zinc-400">{line}</p>}
      </div>
    </section>
  );
}
