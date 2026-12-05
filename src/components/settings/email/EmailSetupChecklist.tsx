'use client';

import { Mail } from 'lucide-react';
import { StepNumber } from '@/components/ui/StepNumber';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Pill } from '@/components/ui/Pill';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { SETUP_STEP_WORDS, type EmailHomeState, type SetupStepKey } from '@/lib/email-home';


const STEP_ACTION: Record<SetupStepKey, { href: string; label: string }> = {
  receiving: { href: EMAIL_PAGES.receiving, label: 'Set up' },
  my_inbox: { href: EMAIL_PAGES.mine, label: 'Connect' },
  team_inbox: { href: EMAIL_PAGES.newShared, label: 'Add inbox' },
};

/**
 * Settings > Email for whoever sets up mail, on a first run (emailHomeState
 * setup 'checklist'): receiving, your own inbox and your first team inbox,
 * each ticking itself off as it happens. The last two can be skipped; once
 * every step is done or skipped, the page shows the one health line instead.
 */
export function EmailSetupChecklist({ state, onSkip }: { state: EmailHomeState; onSkip: (key: SetupStepKey) => void }) {
  const total = state.steps.length;
  const handled = state.steps.filter((step) => step.done || step.skipped).length;

  return (
    <Card title={`Set up email in ${total} ${total === 1 ? 'step' : 'steps'}`} icon={<Mail />} id="email-setup"
      afterTitle={state.loading ? null : <span className="text-xs font-normal tabular-nums text-zinc-400">{handled} of {total} done</span>}
      description="Each step ticks itself off as it happens." bodyClassName="pb-1">
      <ol aria-busy={state.loading || undefined} className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
        {state.steps.map((step, i) => {
          const words = SETUP_STEP_WORDS[step.key];
          const next = state.next === step.key;
          const action = STEP_ACTION[step.key];
          return (
            <li key={step.key} className="px-4 py-3 lg:px-5">
              <div className="flex items-start gap-3">
                <StepNumber n={i + 1} done={step.done} />
                <span className="sr-only">{step.done ? 'Done:' : `Step ${i + 1}:`}</span>
                <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-white">
                      {words.title}
                      {step.done && <Pill tone="good" dot>Done</Pill>}
                      {!step.done && step.skipped && <Pill tone="neutral">Skipped</Pill>}
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-400">{step.done ? words.done : words.line}</p>
                  </div>
                  {!step.done && !state.loading && (
                    <div className="flex flex-shrink-0 items-center gap-2">
                      {step.key !== 'receiving' && !step.skipped && (
                        <Button size="sm" variant="ghost" onClick={() => onSkip(step.key)}>Skip</Button>
                      )}
                      <Button size="sm" variant={next ? 'primary' : 'secondary'} href={action.href}>{action.label}</Button>
                    </div>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </Card>
  );
}
