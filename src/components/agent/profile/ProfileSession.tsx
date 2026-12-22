'use client';

import { Activity, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { OverlayScope } from '@/components/ui/OverlayScope';
import { ProfileRead, type ProfileAnswer } from './ProfileRead';

/** Pausing the editor disconnects its effects. Protect its last reported
 * edits even while it is hidden. Losing access unmounts this guard too. */
export function ProfileSession({ current, checking, children }: {
  current: ProfileAnswer; checking: boolean; children: React.ReactNode;
}) {
  const [dirty, setDirty] = useState(false);
  const router = useRouter();
  const guard = useDiscardGuard(dirty, () => router.push('/ai?tab=agents'),
    'Leaving this agent discards your unsaved edits.', { links: true });
  return <>
    <Activity mode={checking ? 'hidden' : 'visible'}>
      <OverlayScope>
        <ProfileRead.Provider value={{ ...current, onDirtyChange: setDirty }}>{children}</ProfileRead.Provider>
      </OverlayScope>
    </Activity>
    {guard.dialog}
  </>;
}
