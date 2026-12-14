'use client';

import { BrandSection } from '@/components/settings/workspace/BrandSection';
import { FeaturesSection } from '@/components/settings/workspace/FeaturesSection';
import { RegionSection } from '@/components/settings/workspace/RegionSection';
import { ProjectExperienceSection } from '@/components/settings/workspace/ProjectExperienceSection';
import { ProjectsModeSection } from '@/components/settings/workspace/ProjectsModeSection';
import { SidebarSection } from '@/components/settings/workspace/SidebarSection';
import { CompanyKnowledge } from '@/components/ai/CompanyKnowledge';
import { useSettingsAccess } from '@/components/settings/settings-groups';

/**
 * Workspace: the parts of the app the workspace uses, whether it has a home
 * project, what the sidebar shows, its brand (set once, so it sits below the
 * settings people come back to) and its region (Owners only). Company
 * knowledge lives in AI Agents > Company AI > Knowledge and shows here only
 * while the AI agents module is off. Sign-in methods and the encryption key
 * are in Security; AI provider plans in AI Agents > Company AI > Analytics.
 */
export default function WorkspaceSettingsPage() {
  const { show } = useSettingsAccess();
  return (
    <>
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
      {show.sidebar && (
        <div id="sidebar" className="scroll-mt-6">
          <SidebarSection />
        </div>
      )}
      {show.brand && (
        <div id="brand" className="scroll-mt-6">
          <BrandSection />
        </div>
      )}
      {show.region && (
        <div id="region" className="scroll-mt-6">
          <RegionSection />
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
