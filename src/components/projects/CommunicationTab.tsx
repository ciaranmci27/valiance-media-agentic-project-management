'use client';

import type { InboxLink } from '@/components/inbox/InboxView';
import { useState } from 'react';
import { ExternalLink, Route } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { budgetAlertsEnabled } from '@/lib/api/budget-alerts';
import { ProjectEmailsPanel } from '@/components/inbox/ProjectEmailsPanel';
import { ProjectEmailRoutingModal } from '@/components/inbox/ProjectEmailRoutingModal';
import { CommunicationHistory } from './ClientCommunicationsLogPanel';
import { CommunicationAutomationCard, SendClientEmailButtons } from './ClientCommunicationsPanel';
import { RailLayout, SubNav, TabToolbar, ToolbarButton, useKeptViews, type SubNavItem } from './TabLayout';

type CommunicationView = 'inbox' | 'sent';

interface CommunicationTabProps {
  projectId: string;
  /** The URL's ?view=; anything unknown falls back to the first view. */
  view: string | null;
  onViewChange: (view: CommunicationView) => void;
  canReadInbox: boolean;
  canReadSent: boolean;
  /** Absent when the viewer cannot open the Client portal (under Settings). */
  onOpenPortal?: () => void;
  /** A link into the inbox from elsewhere in the project: a thread to open, or a task to filter by. */
  emailLink?: InboxLink;
}

/**
 * Everything said with the client: email that came in (Inbox) and email that
 * went out (Sent), with the sending tools and alert automation beside it.
 */
export function CommunicationTab({ projectId, view, onViewChange, canReadInbox, canReadSent, onOpenPortal, emailLink }: CommunicationTabProps) {
  const { access } = useAuth();
  // Budget alerts are portal settings about a budget, emailed to the client
  // contact, so they need the same modules the send does.
  const showAutomation = budgetAlertsEnabled(access);
  const [routingOpen, setRoutingOpen] = useState(false);
  const [sentRefresh, setSentRefresh] = useState(0);
  // Each view keeps its own search, so switching back finds it as it was.
  const [inboxQuery, setInboxQuery] = useState('');
  const [sentQuery, setSentQuery] = useState('');

  const views: SubNavItem<CommunicationView>[] = [
    ...(canReadInbox ? [{ key: 'inbox' as const, label: 'Inbox' }] : []),
    ...(canReadSent ? [{ key: 'sent' as const, label: 'Sent' }] : []),
  ];
  const active = views.find((v) => v.key === view)?.key ?? views[0]?.key;
  const kept = useKeptViews<CommunicationView>(active ?? 'inbox');
  if (!active) return null;

  return (
    <>
      <TabToolbar
        search={{
          value: active === 'inbox' ? inboxQuery : sentQuery,
          onChange: active === 'inbox' ? setInboxQuery : setSentQuery,
          placeholder: active === 'inbox' ? 'Search email' : 'Search sent email',
        }}
        filters={views.length > 1 && <SubNav label="Communication views" items={views} active={active} onChange={onViewChange} />}
        actions={
          active === 'inbox' ? (
            <>
              <ToolbarButton variant="secondary" icon={<Route />} label="Routing" onClick={() => setRoutingOpen(true)} />
              <ToolbarButton variant="secondary" icon={<ExternalLink />} label="Open in Inbox" href={`/inbox?project=${projectId}`} />
            </>
          ) : (
            <SendClientEmailButtons projectId={projectId} onSent={() => setSentRefresh((n) => n + 1)} />
          )
        }
      />

      {canReadInbox && kept.has('inbox') && (
        <div hidden={active !== 'inbox'}>
          <ProjectEmailsPanel projectId={projectId} onSetUpRouting={() => setRoutingOpen(true)} searchQuery={inboxQuery} link={emailLink} />
        </div>
      )}

      {canReadSent && kept.has('sent') && (
        <div hidden={active !== 'sent'}>
          {showAutomation ? (
            <RailLayout rail={<CommunicationAutomationCard projectId={projectId} onOpenPortal={onOpenPortal} />}>
              <CommunicationHistory projectId={projectId} refreshSignal={sentRefresh} query={sentQuery} />
            </RailLayout>
          ) : (
            <CommunicationHistory projectId={projectId} refreshSignal={sentRefresh} query={sentQuery} />
          )}
        </div>
      )}

      <ProjectEmailRoutingModal isOpen={routingOpen} onClose={() => setRoutingOpen(false)} projectId={projectId} />
    </>
  );
}
