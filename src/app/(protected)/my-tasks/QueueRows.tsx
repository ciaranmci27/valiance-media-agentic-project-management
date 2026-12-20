import { useState, type ReactNode } from 'react';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';

/** Limit rendering only after the queue has assigned every item to its band. */
export function QueueRows<T>({ rows, renderRow, noun }: {
  rows: T[];
  renderRow: (row: T) => ReactNode;
  noun: string;
}) {
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  return (
    <>
      {rows.slice(0, shown).map(renderRow)}
      <ShowMore shown={shown} total={rows.length} noun={noun} onMore={() => setShown(n => n + SHOW_MORE_STEP)} />
    </>
  );
}
