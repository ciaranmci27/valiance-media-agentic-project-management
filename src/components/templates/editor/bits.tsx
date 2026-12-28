'use client';

/** Small shared pieces of the template page. */

export const FIELD_LABEL = 'mb-1.5 text-sm font-medium text-zinc-200';
export const ADD_LINK = 'inline-flex min-h-7 items-center gap-1.5 rounded-md px-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

export function ErrorLine({ message }: { message?: string | null }) {
  if (!message) return null;
  return <p role="alert" className="mt-1 text-xs text-red-300">{message}</p>;
}

/** Something that may not be meant: said where it is, never stopping a save. */
export function WarningLine({ message }: { message?: string | null }) {
  if (!message) return null;
  return <p role="status" className="mt-1 text-xs text-amber-300">{message}</p>;
}
