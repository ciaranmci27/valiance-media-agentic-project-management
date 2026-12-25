import type { ReactNode } from 'react';

/**
 * Switches and fields in a full-width card: two columns once the card is wide
 * enough, one on a phone. It reads left to right, so any number of choices
 * stays even, whatever this person's access or the workspace leaves out.
 * The card (or a wrapper) is the `@container`.
 */
export function ChoiceGrid({ as: Tag = 'div', className = '', children }: { as?: 'div' | 'ul'; className?: string; children: ReactNode }) {
  return <Tag className={`grid gap-x-10 gap-y-5 @3xl:grid-cols-2 ${className}`}>{children}</Tag>;
}
