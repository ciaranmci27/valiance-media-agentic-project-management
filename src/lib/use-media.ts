'use client';

import { useCallback, useSyncExternalStore } from 'react';

export const PHONE_QUERY = '(max-width: 639px)';

export function useMedia(query: string): boolean {
  const subscribe = useCallback((notify: () => void) => {
    const media = window.matchMedia(query);
    media.addEventListener('change', notify);
    return () => media.removeEventListener('change', notify);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
}
