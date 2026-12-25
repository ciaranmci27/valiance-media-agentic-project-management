'use client';

import type { ReactNode } from 'react';
import { Logo } from '@/components/ui/Logo';
import { Stepper, type FlowStep } from '@/components/ui/Stepper';

/**
 * The frame every full-screen guided setup shares (first-run setup, company
 * AI, a personal assistant), so they read as one product: the logo, one
 * action on the right, the progress through the questions, then the step.
 * Each step is a StepFrame (components/welcome/StepFrame).
 */
export function GuidedFrame({ steps, current, reached = current, onJump, headerAction, banner, hideProgress = false, children }: {
  /** The questions only; the finish screen is not one. */
  steps: readonly FlowStep[];
  current: number;
  reached?: number;
  onJump?: (index: number) => void;
  headerAction?: ReactNode;
  banner?: ReactNode;
  /** Before the questions and on the finish screen. */
  hideProgress?: boolean;
  children: ReactNode;
}) {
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
          {!hideProgress && (
            <div className="mb-10">
              <Stepper label="Setup progress" steps={steps} current={current} reached={reached} onJump={onJump} />
            </div>
          )}
          {children}
        </div>
      </div>
    </div>
  );
}
