import { Check } from 'lucide-react';

/**
 * The numbered circle before a step in a guided list (an AI setup part, a
 * connect guide, an assistant's setup steps): the same circle the Stepper
 * draws for a step already passed. A done step shows a tick in the brand
 * tone. Decorative: the step's own text says what it is (and whether it is
 * done) to a screen reader.
 */
export function StepNumber({ n, done = false, size = 'md', className = '' }: {
  n: number;
  done?: boolean;
  /** md (24px) beside a step with a title; sm (20px) beside a one-line instruction. */
  size?: 'sm' | 'md';
  className?: string;
}) {
  const box = size === 'sm' ? 'h-5 w-5' : 'h-6 w-6';
  return (
    <span
      aria-hidden="true"
      className={`flex ${box} flex-shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums ${
        done ? 'bg-brand-500/20 text-brand-200' : 'bg-white/[0.06] text-zinc-300'
      } ${className}`}
    >
      {done ? <Check size={size === 'sm' ? 11 : 12} strokeWidth={3} /> : n}
    </span>
  );
}
