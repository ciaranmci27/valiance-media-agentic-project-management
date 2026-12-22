'use client';

import { EmptyState } from '@/components/ui/EmptyState';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { agentDetailRead } from '@/lib/reads';
import { useFormSnapshot } from '@/lib/use-form-snapshot';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import type { AssistantSection, ManagementView } from '@/lib/agent-sections';
import { AgentProfile } from './AgentProfile';
import { ManagementSkeleton } from './ManagementSkeleton';
import { ProfileSession } from './ProfileSession';

/** Only the assistant's own manager opens these panels here. A new assignment or a
 * confirmed refusal removes the session, even if an editor was hidden at the time. */
export default function ManagedAssistant({ agentId, view, visible, checkingAssignment, onChange }: {
  agentId: string; view: ManagementView; visible: boolean; checkingAssignment?: boolean; onChange: (view: AssistantSection) => void;
}) {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const allowed = !!teamMemberId && access?.status === 'active' && access.role !== 'guest'
    && isModuleEnabled(access, 'agents') && hasPermission(access, 'agents.manage')
    && (view !== 'billing' || (isModuleEnabled(access, 'billing') && hasPermission(access, 'billing.manage')));
  const detail = useRead(allowed ? agentDetailRead(agentId, isDemoMode) : null);
  const identity = [teamMemberId, access?.role, hasPermission(access, 'api_keys.manage_all'), isDemoMode, agentId].join('/');
  const last = useFormSnapshot(identity, allowed ? detail.data : null);
  const own = !!last && last.agent.id === agentId && last.agent.delegate_of === teamMemberId;
  const checking = detail.data === undefined;
  if (!allowed || (!checking && !own)) {
    // Keep the personal sections when their optional management cards are unavailable.
    if (view === 'history' || view === 'agent-runs' || view === 'rules') return null;
    return <EmptyState framed title="Agent settings unavailable"
      description="You no longer have access to these settings." />;
  }
  return <>
    {own && <ProfileSession key={identity} current={checking ? { ...detail, data: last, loading: false, failed: false } : detail} checking={checking || !!checkingAssignment} visible={visible}>
      <AgentProfile agentId={agentId} embedded={{ view, onChange }} />
    </ProfileSession>}
    {checking && (detail.failed
      ? <EmptyState framed variant="error" title="Could not check agent access" onRetry={detail.reload} />
      : <ManagementSkeleton view={view} />)}
  </>;
}
