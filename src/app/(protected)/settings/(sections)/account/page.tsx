'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { ProfileSection } from '@/components/settings/ProfileSection';
import { SignInSection } from '@/components/settings/SignInSection';
import { useSettingsAccess } from '@/components/settings/settings-groups';
import { AI_SECTION_HREFS } from '@/lib/ai-home';

/** Your account. Your AI tools and chat accounts live in AI > Your assistant; an old #anchor here lands there. */
export default function AccountSettingsPage() {
  const { show } = useSettingsAccess();
  const router = useRouter();
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (Object.hasOwn(AI_SECTION_HREFS, id)) router.replace(AI_SECTION_HREFS[id]);
  }, [router]);
  return (
    <>
      <ProfileSection />
      {/* Your password and Google link. The demo shows a sample with nothing to change. */}
      {show.signIn && <SignInSection />}
    </>
  );
}
