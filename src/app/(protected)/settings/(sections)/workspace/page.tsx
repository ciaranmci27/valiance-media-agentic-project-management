'use client';

import { useState } from 'react';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';

import { BrandSection } from '@/components/settings/workspace/BrandSection';
import { FeaturesSection } from '@/components/settings/workspace/FeaturesSection';
import { RegionSection } from '@/components/settings/workspace/RegionSection';
import { ProjectExperienceSection } from '@/components/settings/workspace/ProjectExperienceSection';
import { ProjectsModeSection } from '@/components/settings/workspace/ProjectsModeSection';
import { WorkingDaysSection } from '@/components/settings/workspace/WorkingDaysSection';
import { SidebarSection } from '@/components/settings/workspace/SidebarSection';
import { CompanyKnowledge } from '@/components/ai/CompanyKnowledge';
import { useSettingsAccess } from '@/components/settings/settings-groups';

/**
 * Workspace: the parts of the app the workspace uses, whether it has a home
 * project, what the sidebar shows, its brand (set once, so it sits below the
 * settings people come back to) and its region (Owners only). Company
 * knowledge lives in AI Agents > Company AI > Knowledge and shows here only
 * while the AI agents module is off. Sign-in methods and the encryption key
 * are in Security; AI provider plans in AI Agents > Analytics.
 */
export default function WorkspaceSettingsPage() {
  const { show } = useSettingsAccess();
  const [dirtyBrand, setDirtyBrand] = useState(false);
  const [dirtyRegion, setDirtyRegion] = useState(false);
  const [dirtyDays, setDirtyDays] = useState(false);
  const edits = [dirtyDays && 'Working days', dirtyBrand && 'Brand', dirtyRegion && 'Region'].filter(Boolean);
  const guard = useDiscardGuard(edits.length > 0, () => {}, `You have unsaved edits in ${edits.join(' and ')}. Leaving discards them.`, { links: true, autoSave: true });
  return (
    <>
      {guard.dialog}
      {show.features && (
        <div id="features" className="scroll-mt-6">
          <FeaturesSection />
        </div>
      )}
      {show.projectsMode && (
        <div id="projects-mode" className="scroll-mt-6">
          <ProjectsModeSection />
        </div>
      )}
      {show.projectsMode && (
        <div id="project-experience" className="scroll-mt-6">
          <ProjectExperienceSection />
        </div>
      )}
      {show.projectsMode && (
        <div id="working-days" className="scroll-mt-6">
          <WorkingDaysSection onDirty={setDirtyDays} />
        </div>
      )}
      {show.sidebar && (
        <div id="sidebar" className="scroll-mt-6">
          <SidebarSection />
        </div>
      )}
      {show.brand && (
        <div id="brand" className="scroll-mt-6">
          <BrandSection onDirty={setDirtyBrand} />
        </div>
      )}
      {show.region && (
        <div id="region" className="scroll-mt-6">
          <RegionSection onDirty={setDirtyRegion} />
        </div>
      )}
      {show.companyKnowledge && (
        <div id="company-knowledge" className="scroll-mt-6">
          <CompanyKnowledge inSettings />
        </div>
      )}
    </>
  );
}
