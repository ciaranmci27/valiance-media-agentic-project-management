'use client';

import { BookOpen } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { ContextBrief } from '@/components/projects/BriefTab';

const WORKSPACE_SCOPE = { scope_type: 'workspace' as const, scope_id: null };

const TITLE = 'Company knowledge';
const DESCRIPTION = 'What everyone here, people and agents, should know: who you are, how you work, the words you use. Every agent always sees the newest 5 pinned entries and finds the rest by search.';

/**
 * Company knowledge: what every member and agent here should know, in the
 * project brief's sections. Pinned entries go into every agent's context
 * (the newest few); the rest are found by search. Owners and settings
 * managers write it; every member but a guest reads it (read only for the
 * rest), as lib/api/context-scopes.ts decides.
 *
 * It lives in AI Agents > Company AI > Knowledge. While the AI agents
 * module is off the AI home is hidden, so Settings > Workspace shows it
 * instead (`inSettings`, with the Settings header), because connected AI
 * tools still read it.
 */
export function CompanyKnowledge({ inSettings = false }: { inSettings?: boolean }) {
  const brief = <ContextBrief scope={WORKSPACE_SCOPE} label="company knowledge" emptyText="Nothing here yet. Add what someone new to the company should know." />;
  if (inSettings) {
    return (
      <section className="glass-card rounded-xl p-4 lg:p-5">
        <SettingsSectionHeader icon={BookOpen} title={TITLE} description={DESCRIPTION} />
        {brief}
      </section>
    );
  }
  return (
    <Card id="company-knowledge-title" icon={<BookOpen />} title={TITLE} description={DESCRIPTION}>
      {brief}
    </Card>
  );
}
