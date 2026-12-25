'use client';

import type { ReactNode } from 'react';
import { GuidedFrame } from '@/components/setup/GuidedFrame';
import type { WizardStepId } from '@/lib/setup/gate';

export const STEP_NAMES: Record<WizardStepId, string> = {
  account: 'Your account',
  workspace: 'Your workspace',
  usage: 'How you will use it',
  billing: 'Billing details',
  email: 'Email',
  team: 'Your team',
  projects: 'First projects',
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
    <GuidedFrame steps={steps.slice(0, questionCount).map(key => ({ key, label: STEP_NAMES[key] }))} current={index}
      headerAction={headerAction} banner={banner} hideProgress={hideProgress || current === 'done'}>
      {children}
    </GuidedFrame>
  );
}
