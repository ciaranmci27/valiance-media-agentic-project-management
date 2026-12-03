'use client';

import { EncryptionSection } from '@/components/settings/workspace/EncryptionSection';
import { BrandSection } from '@/components/settings/workspace/BrandSection';
import { FeaturesSection } from '@/components/settings/workspace/FeaturesSection';
import { RegionSection } from '@/components/settings/workspace/RegionSection';
import { SignInMethodsSection } from '@/components/settings/workspace/SignInMethodsSection';
import { ProjectsModeSection } from '@/components/settings/workspace/ProjectsModeSection';
import { SidebarSection } from '@/components/settings/workspace/SidebarSection';
import { ProviderPlansSection } from '@/components/settings/workspace/ProviderPlansSection';
import { CompanyKnowledge } from '@/components/ai/CompanyKnowledge';
import { useSettingsAccess } from '@/components/settings/settings-groups';

/**
 * Workspace: the parts of the app the workspace uses, whether it has a home
 * project, what the sidebar shows, its brand (set once, so it sits below the
 * settings people come back to), how people sign in, its region, AI
 * provider plans and, while it needs attention, its encryption key (Owners
 * only). Company knowledge lives in AI Agents > Company AI > Knowledge and
 * shows here only while the AI agents module is off.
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
      {show.signInMethods && (
        <div id="sign-in-methods" className="scroll-mt-6">
          <SignInMethodsSection />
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
      {show.providerPlans && (
        <div id="provider-plans" className="scroll-mt-6">
          <ProviderPlansSection />
        </div>
      )}
      {/* Carries its own anchor: it renders nothing while there is nothing to do. */}
      {show.encryption && <EncryptionSection />}
    </>
  );
}
