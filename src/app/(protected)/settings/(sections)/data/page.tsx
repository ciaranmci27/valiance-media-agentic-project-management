'use client';

import { TrashEntrySection } from '@/components/settings/TrashEntrySection';
import { DemoModeSection } from '@/components/settings/DemoModeSection';
import { AsanaImportSection } from '@/components/settings/import/AsanaImportSection';
import { CardRow } from '@/components/ui/Card';
import { useSettingsAccess } from '@/components/settings/settings-groups';

/**
 * Data: Trash, Import from Asana for whoever holds Import data, and Demo mode
 * for Owners. Portal analytics exclusions live under Settings > Client portal.
 */
export default function DataSettingsPage() {
  const { show } = useSettingsAccess();
  const cards = 1 + Number(show.asanaImport) + Number(show.demoMode);
  return (
    <>
      {/* Side by side on wide screens, one row for all of them (Rule 9). Demo mode: Owners only, hidden when env-forced. */}
      <CardRow className={cards === 3 ? 'lg:grid-cols-3' : cards === 2 ? 'lg:grid-cols-2' : ''}>
        <TrashEntrySection />
        {show.asanaImport && <AsanaImportSection />}
        {show.demoMode && <DemoModeSection />}
      </CardRow>
    </>
  );
}
