'use client';

import type { ReactNode } from 'react';
import { Stepper } from '@/components/ui/Stepper';
import { Logo } from '@/components/ui/Logo';
import type { WizardStepId } from '@/lib/setup/gate';

export const STEP_NAMES: Record<WizardStepId, string> = {
  account: 'Your account',
  workspace: 'Your workspace',
  usage: 'How you will use it',
  billing: 'Billing details',
  email: 'Email',
  team: 'Your team',
  projects: 'First projects',
  ai: 'AI setup',
  done: 'Done',
};

/**
 * The setup wizard's frame: the logo, an optional action on the right, the
 * progress through the questions and the
 * step itself. Shared by the account step (before signing in) and the rest
 * of the wizard, so the two read as one flow.
 */
export function WizardChrome({
  steps,
  current,
  headerAction,
  banner,
  hideProgress = false,
  children,
}: {
  steps: readonly WizardStepId[];
  current: WizardStepId;
  headerAction?: ReactNode;
  banner?: ReactNode;
  /** For what comes before the questions (Connect your server): no step count. */
  hideProgress?: boolean;
  children: ReactNode;
}) {
  const index = steps.indexOf(current);
  const questionCount = steps.length - 1;
  return (
    <div className="flex min-h-screen flex-col">
      <header className="mx-auto flex w-full max-w-[46rem] flex-wrap items-center justify-between gap-4 px-4 pb-2 pt-5 sm:px-8 sm:pt-8">
        <div className="flex h-8 items-center">
          <Logo className="h-7 w-auto max-w-[180px] dark:hidden" />
          <Logo variant="dark" className="hidden h-7 w-auto max-w-[180px] dark:block" />
        </div>
        {headerAction}
      </header>

      <div className="mx-auto w-full max-w-[46rem] flex-1 px-4 pb-16 pt-6 sm:px-8 sm:pt-10">
        <div className="mx-auto max-w-2xl">
          {banner}
          {!hideProgress && current !== 'done' && (
            <div className="mb-10">
              <Stepper
                label="Setup progress"
                steps={steps.slice(0, questionCount).map(key => ({ key, label: STEP_NAMES[key] }))}
                current={index}
                reached={index}
              />
            </div>
          )}
          {children}
        </div>
      </div>
    </div>
  );
}
