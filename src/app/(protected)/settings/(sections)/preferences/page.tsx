'use client';

import { AppearanceSection } from '@/components/settings/AppearanceSection';
import { ProjectPreferencesSection } from '@/components/settings/ProjectPreferencesSection';
import { TimezoneSection } from '@/components/settings/TimezoneSection';
import { CardRow } from '@/components/ui/Card';

/** How the app works for you, wherever that may differ from the workspace's own choices. */
export default function PreferencesSettingsPage() {
  return (
    <>
      <ProjectPreferencesSection />
      {/* Two short personal choices side by side on wide screens (Rule 9). */}
      <CardRow className="lg:grid-cols-2">
        <TimezoneSection />
        <AppearanceSection />
      </CardRow>
    </>
  );
}
