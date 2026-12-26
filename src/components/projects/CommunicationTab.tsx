'use client';

import type { InboxLink } from '@/components/inbox/InboxView';
import { useState } from 'react';
import { ExternalLink, Route } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { portalActions } from './portal-actions';
import { ProjectEmailsPanel } from '@/components/inbox/ProjectEmailsPanel';
import { ProjectEmailRoutingModal } from '@/components/inbox/ProjectEmailRoutingModal';
import { CommunicationHistory } from './ClientCommunicationsLogPanel';
import { CommunicationAutomationCard, SendClientEmailButtons } from './ClientCommunicationsPanel';
import { RailLayout, SubNav, TabToolbar, ToolbarButton, useKeptViews, type SubNavItem } from './TabLayout';

type CommunicationView = 'inbox' | 'sent';

export function communicationViews(view: string | null, canReadInbox: boolean, canReadSent: boolean) {
  const views: SubNavItem<CommunicationView>[] = [
    ...(canReadInbox ? [{ key: 'inbox' as const, label: 'Received' }] : []),
    ...(canReadSent ? [{ key: 'sent' as const, label: 'Sent' }] : []),
  ];
  const active = views.find((v) => v.key === view)?.key ?? views[0]?.key;
  return { views, active };
}

interface CommunicationTabProps {
  projectId: string;
  /** A visited project tab stays mounted after the URL switches to another tab. */
  visible?: boolean;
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
 * A project's Inbox tab: email that came in (Received) and email that went out
 * to the client (Sent), with the sending tools and alert automation beside it.
 */
export function CommunicationTab({ projectId, visible = true, view, onViewChange, canReadInbox, canReadSent, onOpenPortal, emailLink }: CommunicationTabProps) {
  const { access } = useAuth();
  // Budget alerts are portal settings about a budget, emailed to the client
  // contact, so they need the same modules the send does.
  const showAutomation = portalActions(access).automate;
  const [routingOpen, setRoutingOpen] = useState(false);
  const [sentRefresh, setSentRefresh] = useState(0);
  // Each view keeps its own search, so switching back finds it as it was.
  const [inboxQuery, setInboxQuery] = useState('');
  const [sentQuery, setSentQuery] = useState('');

  const { views, active } = communicationViews(view, canReadInbox, canReadSent);
  // Leaving a direct Sent link removes ?view=. Its Received fallback is not a visit.
  const kept = useKeptViews<CommunicationView | 'hidden'>(visible && active ? active : 'hidden');
  if (!active) return null;

  return (
    <>
      <TabToolbar
        search={{
          value: active === 'inbox' ? inboxQuery : sentQuery,
          onChange: active === 'inbox' ? setInboxQuery : setSentQuery,
          placeholder: active === 'inbox' ? 'Search email' : 'Search sent email',
        }}
        filters={views.length > 1 && <SubNav label="Inbox views" items={views} active={active} onChange={onViewChange} />}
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
          <ProjectEmailsPanel projectId={projectId} onSetUpRouting={() => setRoutingOpen(true)} searchQuery={inboxQuery} onClearSearch={() => setInboxQuery('')} link={emailLink} />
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
