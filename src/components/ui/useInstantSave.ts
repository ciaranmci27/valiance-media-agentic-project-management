'use client';

import { useRef, useState } from 'react';
import { toast } from '@/components/ui/Toast';
import { inLane } from '@/lib/instant-save';

/**
 * Choices that save themselves on a screen that keeps its own data. Show
 * `value(key, saved)` and call `save(key, next, write)`: the choice shows at
 * once, its write runs after earlier ones in the same lane, and a failure
 * puts back only that choice. `write` puts the server's answer in place.
 * For data in the read cache that other screens share, use instantSave.
 */
export function useInstantSave<V>(lane: string, failed = 'Could not save. Try again.') {
  const [choices, setChoices] = useState<ReadonlyMap<string, { value: V; id: number }>>(new Map());
  const latest = useRef(new Map<string, number>());
  const count = useRef(0);

  const save = async (key: string, value: V, write: () => Promise<unknown>, onError?: (message: string) => void): Promise<boolean> => {
    const id = ++count.current;
    latest.current.set(key, id);
    setChoices(all => new Map(all).set(key, { value, id }));
    try {
      return await inLane(lane, async () => {
        // Changed again while an earlier write ran: only the last choice is worth sending.
        if (latest.current.get(key) !== id) return true;
        return await write() !== false;
      });
    } catch (error) {
      // A newer choice is already on its way, and it reports for itself.
      if (latest.current.get(key) !== id) return false;
      const message = error instanceof Error && error.message ? error.message : failed;
      if (onError) onError(message);
      else toast('error', message);
      return false;
    } finally {
      setChoices(all => {
        if (all.get(key)?.id !== id) return all;
        const next = new Map(all);
        next.delete(key);
        return next;
      });
    }
  };

  return {
    value: (key: string, saved: V): V => choices.get(key)?.value ?? saved,
    saving: (key: string) => choices.has(key),
    save,
  };
}
