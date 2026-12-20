'use client';

import { useState } from 'react';

/**
 * Keep a dirty form's local state through an access check. Its inputs must
 * render nothing until a current answer arrives. A confirmed denial (null)
 * or a new viewer or resource discards the previous form.
 */
export function useFormSnapshot<T>(identity: string, current: T | null | undefined) {
  const [last, setLast] = useState({ identity, value: current });
  if (last.identity !== identity || (current !== undefined && current !== last.value)) {
    setLast({ identity, value: current });
    return current;
  }
  return current === undefined ? last.value : current;
}
