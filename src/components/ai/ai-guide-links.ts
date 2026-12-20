import { findGuide, guideHref, type GuideWorkspace } from '@/components/guides/registry';
import type { AccessContext } from '@/lib/access-control';
import type { AiTab } from '@/lib/ai-home';

/** Guides for the personal assistant and company agents. Setup has its own instructions. */
export const AI_TAB_GUIDES: Partial<Record<AiTab, { slug: string; label: string }>> = {
  assistant: { slug: 'your-assistant', label: 'How your assistant works' },
  agents: { slug: 'company-ai', label: 'How company AI works' },
};

/**
 * The section's guide link for this viewer, or null when the tab has no
 * guide or they may not read it (the registry's rule): then there is no link.
 */
export function aiGuideFor(tab: AiTab, access: AccessContext | null | undefined, workspace: GuideWorkspace | null | undefined, options?: { fromAgents: boolean }): { href: string; label: string } | null {
  const guide = AI_TAB_GUIDES[tab];
  if (!guide || !findGuide(guide.slug, access, workspace)) return null;
  return { href: guideHref(guide.slug, options), label: guide.label };
}
