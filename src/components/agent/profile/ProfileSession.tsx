'use client';

import { Activity, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { OverlayScope } from '@/components/ui/OverlayScope';
import { ProfileRead, type ProfileAnswer } from './ProfileRead';

/** Keep queued edits moving when switching tabs. Access checks always pause
 * the editor, including its effects. A refusal unmounts the whole session. */
export function ProfileSession({ current, checking, visible = true, children }: {
  current: ProfileAnswer; checking: boolean; visible?: boolean; children: React.ReactNode;
}) {
  const [dirty, setDirty] = useState(false);
  const router = useRouter();
  const guard = useDiscardGuard(dirty, () => router.push('/ai?tab=agents'),
    'Leaving this agent discards your unsaved edits.', { links: true, autoSave: true });
  return <>
    <Activity mode={checking || (!visible && !dirty) ? 'hidden' : 'visible'}>
      <OverlayScope visible={visible}>
        <ProfileRead.Provider value={{ ...current, onDirtyChange: setDirty }}>{children}</ProfileRead.Provider>
      </OverlayScope>
    </Activity>
    {guard.dialog}
  </>;
}
