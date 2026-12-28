'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { EmptyState } from '@/components/ui/EmptyState';
import Modal, { ModalAdvanced } from '@/components/ui/Modal';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { toast } from '@/components/ui/Toast';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { NumberInput } from '@/components/ui/inputs/NumberInput';
import { Select } from '@/components/ui/inputs/Select';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { WorkTypeSwitch } from '@/components/time/WorkTypeSwitch';
import RetainersModal from '@/components/projects/RetainersModal';
import { BudgetFields } from '@/components/projects/BudgetFields';
import { HourlyRateSchedule, displayDate, localMidnightIso, scheduleClientRate } from '@/components/projects/HourlyRateSchedule';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { moneyAffix } from '@/lib/format';
import { invalidateTables, optimistic, setReadData, useRead } from '@/lib/query-cache';
import { projectBillingPlanRead, projectRatesRead, projectRetainersRead, refreshBilling, useBillingToday } from '@/lib/reads';
import { useMoney } from '@/lib/region/context';
import { ActionError } from '@/lib/send-json';
import { useApp } from '@/lib/store';
import { createClient } from '@/lib/supabase/client';
import { saveBillingPlan, saveProjectRetainer, type ProjectRetainerBundle } from '@/lib/supabase/queries';
import { profileTimeZone } from '@/lib/time-zone';
import type { Project, ProjectBillingPlan } from '@/lib/types';
import {
  activeFees, billingDraftOf, billingErrors, billingRights, billingSave, budgetChanged, currentRate, fixedProgress, liveFees, nextRate,
  nothingToSave, plainMoney, rateStart, saveProblem, termsText, trackingImplied, type BillingDraft, type BillingSave, type PartResult, type PlanDraft, type SavePart,
} from './billing-setup';
import { BillsNext } from './BillsNext';
import { HoursPlanFields } from './HoursPlanFields';

const TERMS = [0, 7, 14, 15, 30, 45, 60];
const NO_FEES: ProjectRetainerBundle = { retainers: [], amounts: [], periods: [], shares: [] };

/** One card of the window: a title, and what belongs to it. A switch in its title shows the rest only while it is on. */
function Panel({ title, description, action, titleFor, children }: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  /** The switch the title turns on and off. */
  titleFor?: string;
  children?: ReactNode;
}) {
  return (
    <section aria-label={title} className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-white">{titleFor ? <label htmlFor={titleFor}>{title}</label> : title}</h3>
          {description && <p id={titleFor && `${titleFor}-about`} className="mt-0.5 text-xs text-zinc-400">{description}</p>}
        </div>
        {action}
      </div>
      {children && <div className="mt-4 space-y-4">{children}</div>}
    </section>
  );
}

/** One way to bill: its switch, and its settings only while it is on. */
function Way({ on, onChange, label, description, disabled, error, children }: {
  on: boolean;
  onChange: (on: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
  error?: string;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <Panel
      title={label}
      description={description}
      titleFor={id}
      action={(
        <Toggle id={id} checked={on} onChange={onChange} disabled={disabled} className="shrink-0"
          aria-describedby={[description && `${id}-about`, error && `${id}-error`].filter(Boolean).join(' ') || undefined} />
      )}
    >
      {(error || (on && children)) && (
        <>
          {error && <p id={`${id}-error`} role="alert" className="text-xs text-input-error">{error}</p>}
          {on && children}
        </>
      )}
    </Panel>
  );
}

/** Mount it only while open: each opening starts from what is saved. */
export default function ProjectBillingModal({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const { getProject } = useApp();
  const project = getProject(projectId);
  return project ? <BillingWindow project={project} onClose={onClose} /> : null;
}

function BillingWindow({ project, onClose }: { project: Project; onClose: () => void }) {
  const projectId = project.id;
  const { team, updateProject, refreshData, getInvoicesByProject, getPrimaryClient } = useApp();
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const money = useMoney();
  const today = useBillingToday();
  const timezone = profileTimeZone(team.find((member) => member.id === teamMemberId));
  const rights = billingRights(access);
  const invoices = getInvoicesByProject(projectId);

  const planRead = projectBillingPlanRead(projectId, isDemoMode);
  const feesRead = projectRetainersRead(projectId, false);
  const plan = useRead(rights.read ? planRead : null);
  const fees = useRead(!isDemoMode && rights.readFees ? feesRead : null);
  const rates = useRead(!isDemoMode && rights.rate ? projectRatesRead(projectId) : null);
  const feeData = isDemoMode ? NO_FEES : fees.data;
  const active = feeData ? activeFees(feeData, today) : null;

  // Only what was changed is held, over the project as it is now.
  const base = billingDraftOf(project, currentRate(project, rates.data), Boolean(active?.length));
  const [edits, setEdits] = useState<Partial<BillingDraft>>({});
  const [planEdits, setPlanEdits] = useState<Partial<PlanDraft>>({});
  const draft: BillingDraft = { ...base, ...edits };
  const shownPlan = plan.data && { ...plan.data, ...planEdits };
  const [customTerms, setCustomTerms] = useState(false);
  const [feeForm, setFeeForm] = useState({ open: false, dirty: false });
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // While a save runs the window is out of sight: the card already shows the result. A refusal brings it back with the edits.
  const [saving, setSaving] = useState(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const state = {
    project, base, draft, plan: plan.data ?? null, planEdits, activeFeeIds: active?.map((fee) => fee.id) ?? null, rights, today,
  };
  const save = billingSave(state);
  const errors = tried ? billingErrors(state) : {};
  const dirty = !nothingToSave(save) || feeForm.dirty;
  const { requestClose, dialog } = useDiscardGuard(dirty || saving, onClose, 'Your billing edits are not saved. Discarding them cannot be undone.');

  const set = (patch: Partial<BillingDraft>) => { setProblem(null); setEdits((current) => ({ ...current, ...patch })); };
  const setPlan = (patch: Partial<PlanDraft>) => { setProblem(null); setPlanEdits((current) => ({ ...current, ...patch })); };

  const content = useRef<HTMLDivElement>(null);
  const [errorTick, setErrorTick] = useState(0);
  useEffect(() => {
    if (!errorTick) return;
    const first = content.current?.querySelector<HTMLElement>('[aria-invalid="true"], [role="alert"]');
    first?.scrollIntoView({ block: 'center' });
    if (first?.matches('input, textarea')) first.focus({ preventScroll: true });
  }, [errorTick]);

  const submit = async () => {
    if (saving) return;
    setTried(true);
    if (feeForm.open && draft.bills && draft.fees) {
      setProblem('Save or cancel the fee you have open first.');
      setErrorTick((n) => n + 1);
      return;
    }
    if (Object.keys(billingErrors(state)).length > 0) {
      setErrorTick((n) => n + 1);
      return;
    }
    setSaving(true);
    const results = await write(save);
    const refused = saveProblem(results);
    if (!refused) {
      onClose();
      return;
    }
    if (!mounted.current) {
      toast('error', refused);
      return;
    }
    setProblem(refused);
    setSaving(false);
    setErrorTick((n) => n + 1);
  };

  /** Each part on its own, so one refusal never hides what was saved. The rate goes first: the project row copies it. */
  const write = async (parts: BillingSave): Promise<PartResult[]> => {
    const results: PartResult[] = [];
    const run = async (part: SavePart, action: () => Promise<unknown>) => {
      try {
        // updateProject shows its own error and answers false.
        results.push(await action() === false ? { part, error: '' } : { part });
      } catch (error) {
        results.push({ part, error: reasonOf(error) });
      }
    };
    let row = parts.project;
    if (parts.rate !== null) {
      const rate = parts.rate;
      await run('rate', async () => {
        if (isDemoMode) return;
        const midnight = localMidnightIso(today, timezone);
        try {
          await scheduleClientRate(projectId, rate, rateStart(rates.data, midnight));
        } catch (error) {
          // Another rate started today since this window loaded: this one starts now.
          if (!(error instanceof ActionError) || error.status !== 409) throw error;
          await scheduleClientRate(projectId, rate, new Date().toISOString());
        }
      });
      if (results[0].error !== undefined && row) {
        const { hourly_rate: _unsaved, ...rest } = row;
        void _unsaved;
        row = Object.keys(rest).length ? rest : null;
      }
      invalidateTables(['project_hourly_rates']);
    }
    await Promise.all([
      row && run('project', () => updateProject(projectId, row)),
      parts.plan && run('plan', () => writePlan(parts.plan!)),
      parts.pauseFees.length > 0 && run('fees', () => pauseFees(parts.pauseFees)),
      // Without the right to change the project, its copy of the rate comes from the server.
      parts.rate !== null && !row && !isDemoMode && refreshData(['projects']),
    ]);
    // The forecast follows the project as well as the plan.
    if (!isDemoMode) refreshBilling();
    return results;
  };

  const writePlan = async (patch: Partial<PlanDraft>) => {
    if (isDemoMode) {
      setReadData<ProjectBillingPlan>(planRead, (current) => ({ ...current!, ...patch }));
      return;
    }
    const saved = await optimistic(
      { applies: (key) => key === planRead.key, apply: (data) => ({ ...(data as ProjectBillingPlan), ...patch }) },
      () => saveBillingPlan(createClient(), projectId, patch),
    );
    setReadData(planRead, () => saved);
  };

  const pauseFees = (ids: string[]) => optimistic(
    {
      applies: (key) => key === feesRead.key,
      apply: (data) => {
        const bundle = data as ProjectRetainerBundle;
        return { ...bundle, retainers: bundle.retainers.map((fee) => (ids.includes(fee.id) ? { ...fee, status: 'paused' as const } : fee)) };
      },
    },
    () => Promise.all(ids.map((id) => saveProjectRetainer(createClient(), id, { status: 'paused' }))),
    { tables: ['project_retainers'] },
  );

  const affix = moneyAffix({ currency: money.currency, locale: money.locale });
  const moneyField = affix.position === 'prefix' ? { prefix: affix.symbol } : { suffix: affix.symbol };
  const locked = !rights.project;
  // Adding a fee bills the project by itself, so whoever manages fees can reach them before it is billed.
  const feesOnly = !draft.bills && locked && rights.fees;
  const paused = feeData ? liveFees(feeData, today).length - (active?.length ?? 0) : 0;
  const progress = draft.fixed && Number(draft.fixedPrice) > 0 ? fixedProgress(project, Number(draft.fixedPrice), invoices, money.currency) : null;
  const terms = shownPlan ? shownPlan.payment_terms_days : 0;
  const termsMode = customTerms || !TERMS.includes(terms) ? 'custom' : String(terms);
  const clientEmail = getPrimaryClient(projectId)?.contact?.email;
  const previewing = Boolean(save.project && ('bills_client' in save.project || 'client_time_billing' in save.project))
    || Boolean(save.plan && Object.keys(save.plan).some((key) => key !== 'payment_terms_days'));
  const preview = previewing
    ? { ...shownPlan, ...save.plan, bills_client: draft.bills, client_time_billing: draft.hours ? 'hourly' as const : 'included' as const } : null;
  const continues = Boolean(active?.some((fee) => !fee.end_date))
    || Boolean(draft.hours && shownPlan && shownPlan.hours_trigger !== 'manual' && !shownPlan.ends_on && !shownPlan.paused);

  const planState = (label: string) => plan.failed
    ? <EmptyState compact variant="error" title={`Could not load ${label}`} onRetry={plan.reload} />
    : <SkeletonRows label={`Loading ${label}`} rows={1} />;

  const feeEditor = (
    <RetainersModal
      key={`${projectId}:${rights.splits}`}
      plainRead={fees}
      projectId={projectId}
      invoices={invoices}
      team={team}
      today={today}
      canManage={rights.fees}
      canManageSplits={rights.splits}
      onEditing={setFeeForm}
      onChanged={() => {
        // The editor refreshes its own answer; splits use a different one. The project may have become billed.
        if (rights.splits) fees.reload();
        void refreshData(['projects']);
        refreshBilling();
      }}
    />
  );

  const upcoming = nextRate(rates.data);
  const rateSchedule = rights.seeRate && rights.rate && base.hours && (
    <HourlyRateSchedule
      projectId={projectId}
      fallbackRate={project.hourly_rate ?? 0}
      today={today}
      timezone={timezone}
      isDemoMode={isDemoMode}
      onCurrentRateChange={(rate) => {
        setEdits(({ rate: _replaced, ...rest }) => { void _replaced; return rest; });
        void (rights.project ? updateProject(projectId, { hourly_rate: rate }) : refreshData(['projects']));
      }}
    />
  );
  const showTrack = rights.project && rights.timeOn && !trackingImplied(base, draft);
  const showNext = rights.read && !isDemoMode;
  const showDetails = rights.read || rights.seeDetails;
  const twoSides = draft.bills && (showNext || showDetails);

  return (
    <>
      <Modal
        isOpen={!saving}
        onClose={requestClose}
        title="Project billing"
        size={twoSides ? '5xl' : '2xl'}
        cancelLabel={dirty ? 'Cancel' : 'Close'}
        primaryAction={{ label: 'Save billing', onClick: () => void submit(), disabled: nothingToSave(save) && !feeForm.open }}
      >
        <div ref={content} className="space-y-4">
          {problem && (
            <p role="alert" className="rounded-lg border border-red-500/25 bg-red-500/[0.08] px-3 py-2 text-sm text-red-300">{problem}</p>
          )}
          {locked && (
            <p className="text-xs text-zinc-400">
              You can change {[rights.rate && 'the client rate', rights.plan && 'when drafts are made and payment terms', rights.fees && 'regular fees'].filter(Boolean).join(', ')} here. Someone who manages projects and billing changes the rest.
            </p>
          )}
          <div className={twoSides ? 'grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]' : ''}>
            <div className="min-w-0 space-y-4">
              <Way
                on={draft.bills}
                onChange={(bills) => set({ bills })}
                label="Bill a client for this project"
                description={draft.bills ? undefined : base.bills ? 'Drafts stop. Rates and fees are kept.' : 'Time on it is non-billable and nothing is drafted.'}
                disabled={locked}
              />

              {feesOnly && (
                <Panel title="Regular fee" description="Adding a fee bills this project to the client.">{feeEditor}</Panel>
              )}

              {draft.bills && (
              <>
                <Way
                  on={draft.hours}
                  onChange={(hours) => set({ hours })}
                  label="Tracked hours"
                  description={draft.hours && !base.hours && rights.timeOn && !base.track && !draft.track
                    ? 'The client pays for time people log. Saving also turns on time tracking.' : 'The client pays for time people log.'}
                  disabled={locked}
                >
                  <div className="grid grid-cols-1 items-start gap-4 sm:grid-cols-2">
                    {rights.seeRate && (
                      <NumberInput
                        label="Client rate per hour"
                        description={upcoming ? `${money.exact(Number(upcoming.hourly_rate))}/hr from ${displayDate(upcoming.effective_at, timezone)}.` : 'A change counts from today.'}
                        value={draft.rate}
                        onChange={(rate) => set({ rate })}
                        min={0}
                        step={5}
                        precision={2}
                        {...(affix.position === 'prefix' ? { prefix: affix.symbol, suffix: '/hr' } : { suffix: `${affix.symbol}/hr` })}
                        error={errors.rate}
                        disabled={!rights.rate}
                      />
                    )}
                    {rights.timeOn && (
                      <WorkTypeSwitch
                        label="New time starts as"
                        description="Can be changed on any session."
                        value={draft.workType}
                        onChange={(workType) => set({ workType })}
                        disabled={locked}
                      />
                    )}
                  </div>
                  {rights.read && (shownPlan ? (
                    <HoursPlanFields
                      plan={shownPlan}
                      onChange={setPlan}
                      hasFee={draft.fees && Boolean(active?.length)}
                      today={today}
                      currency={shownPlan.currency}
                      error={errors.plan}
                      disabled={!rights.plan}
                      rateSchedule={rateSchedule}
                    />
                  ) : planState('when drafts are made'))}
                  {/* With the drafts' own options, unless those are not to be had. */}
                  {rateSchedule && (!rights.read || (plan.failed && !shownPlan)) && <ModalAdvanced label="Rate schedule">{rateSchedule}</ModalAdvanced>}
                </Way>

                {(rights.readFees || isDemoMode) && (
                  <Way
                    on={draft.fees}
                    onChange={(on) => set({ fees: on })}
                    label="Regular fee"
                    description={isDemoMode ? 'A fixed amount every month. Not part of the demo.'
                      : !draft.fees && base.fees ? 'Saving pauses it. Turn it on and resume it at any time.'
                      : !draft.fees && paused > 0 ? `${paused} paused ${paused === 1 ? 'fee' : 'fees'}. Turn this on to resume.`
                      : 'A fixed amount every month.'}
                    disabled={isDemoMode || !rights.fees || !feeData}
                    error={errors.fees}
                  >
                    {feeEditor}
                  </Way>
                )}
                {fees.failed && !draft.fees && <EmptyState compact variant="error" title="Could not load regular fees" onRetry={fees.reload} />}

                <Way
                  on={draft.fixed}
                  onChange={(fixed) => set({ fixed })}
                  label="Fixed price"
                  description="One agreed price for the project. You make the invoices."
                  disabled={locked}
                >
                  <NumberInput
                    label="Price before tax"
                    description={progress ? (progress.invoiced > 0
                      ? `${plainMoney(progress.invoiced)} invoiced so far, ${progress.left > 0 ? `${plainMoney(progress.left)} left` : 'nothing left'}.`
                      : 'Nothing invoiced yet.') : undefined}
                    className="sm:max-w-[calc(50%-0.5rem)]"
                    {...moneyField}
                    value={draft.fixedPrice}
                    onChange={(fixedPrice) => set({ fixedPrice })}
                    min={0}
                    step={100}
                    precision={2}
                    error={errors.fixedPrice}
                    disabled={locked}
                  />
                </Way>
              </>
              )}

              {showTrack && (
                <Way
                  on={draft.track}
                  onChange={(track) => set({ track })}
                  label="Track time"
                  description={draft.bills && draft.hours ? 'Off, so there are no hours to bill.' : 'People log hours here. They are not billed.'}
                />
              )}

              {rights.project && (
                <Way
                  on={draft.budgetType !== ''}
                  onChange={(on) => set({ budgetType: on ? base.budgetType || 'amount' : '' })}
                  label="Budget"
                  description={budgetChanged(base, draft) ? 'A new budget can notify the team and client.' : 'The most this project should use, in money or hours.'}
                >
                  <BudgetFields chosen type={draft.budgetType} value={draft.budgetValue} onChange={set} projectId={projectId} error={errors.budget} />
                </Way>
              )}
            </div>

              {twoSides && (
                <div className="min-w-0 space-y-4">
                  {showNext && (
                    <Panel title="What bills next" description="Drafts only. You review and send each one.">
                      {save.pauseFees.length > 0 ? (
                        // The forecast cannot preview a fee that is about to be paused.
                        <p className="text-sm text-zinc-400">Save to see what bills next without the regular fee.</p>
                      ) : (
                        <BillsNext projectId={projectId} today={today} preview={preview} continues={continues} currency={plan.data?.currency} />
                      )}
                    </Panel>
                  )}

                  {showDetails && (
                    <Panel title="Invoice details">
                      <div className="grid grid-cols-1 items-start gap-4 min-[480px]:grid-cols-2">
                        {rights.read && (shownPlan ? (
                          <>
                            <Select
                              label="Payment terms"
                              value={termsMode}
                              onChange={(value) => {
                                setCustomTerms(value === 'custom');
                                if (value !== 'custom') setPlan({ payment_terms_days: Number(value) });
                              }}
                              options={[...TERMS.map((days) => ({ value: String(days), label: termsText(days) })), { value: 'custom', label: 'Custom' }]}
                              disabled={!rights.plan}
                            />
                            {termsMode === 'custom' && (
                              <NumberInput label="Days" value={terms} min={0} max={120} precision={0}
                                onChange={(days) => setPlan({ payment_terms_days: days === '' ? 0 : Math.min(120, Math.max(0, days)) })} disabled={!rights.plan} />
                            )}
                          </>
                        ) : planState('payment terms'))}
                        {rights.seeDetails && (
                          <>
                            <NumberInput
                              label="Tax rate"
                              suffix="%"
                              value={draft.taxRate}
                              onChange={(taxRate) => set({ taxRate })}
                              min={0}
                              max={100}
                              precision={2}
                              placeholder="0"
                              error={errors.taxRate}
                              disabled={locked}
                            />
                            <TextInput
                              label="Bill to email"
                              type="email"
                              className="col-span-full"
                              value={draft.email}
                              onChange={(email) => set({ email })}
                              placeholder={clientEmail || 'billing@client.com'}
                              error={errors.email}
                              disabled={locked}
                            />
                            <Textarea
                              label="Bill to name and address"
                              description="Left empty, both come from the primary client."
                              className="col-span-full"
                              value={draft.address}
                              onChange={(address) => set({ address: address.slice(0, 300) })}
                              placeholder={'Client name or company\nStreet address\nCity, State 12345'}
                              rows={3}
                              maxLength={300}
                              disabled={locked}
                            />
                          </>
                        )}
                      </div>
                    </Panel>
                  )}
                </div>
              )}
          </div>
        </div>
      </Modal>
      {dialog}
    </>
  );
}

function reasonOf(error: unknown): string {
  const message = (error as { message?: string } | null)?.message;
  return message && message.length < 140 ? message : '';
}
