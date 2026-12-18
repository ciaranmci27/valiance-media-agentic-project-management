'use client';

import { useLayoutEffect } from 'react';
import type { ProfileSave, ProfileView } from '@/lib/agent-personalization';
import { workspaceApi } from '@/lib/agent-workspace';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { invalidateTables, setReadData, useRead } from '@/lib/query-cache';
import { personalizationRead } from '@/lib/reads';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { EmptyState } from '@/components/ui/EmptyState';
import { ProfileEditor } from './profile/ProfileEditor';

export function AgentProfilePanel({ agentId, onDirtyChange, demo, allowEmail }: {
  agentId: string;
  onDirtyChange: (dirty: boolean) => void;
  demo?: ProfileView;
  allowEmail?: boolean;
}) {
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  const viewer = teamMemberId && access?.status === 'active' ? `${teamMemberId}/${access.role}` : null;
  const read = !isDemoMode && viewer ? personalizationRead(agentId, viewer) : null;
  const result = useRead(read);
  const view = isDemoMode ? demo : result.data;
  useLayoutEffect(() => () => onDirtyChange(false), [onDirtyChange, viewer, agentId, view?.can_edit]);

  async function save(body: ProfileSave) {
    if (!read) throw new Error('This profile is read only.');
    const updated = await workspaceApi<ProfileView>(`/api/workspace/agents/${encodeURIComponent(agentId)}/profile`, {
      method: 'PATCH', body,
    });
    setReadData(read, () => updated);
    invalidateTables(['team_members', 'assistant_preferences']);
    return updated;
  }

  if (result.loading) return (
    <Skeleton label="Loading profile" className="space-y-4">
      <Bone className="h-14 w-14 rounded-full" />
      <Bone className="h-4 w-1/3" />
      <Bone className="h-28 w-full" />
    </Skeleton>
  );
  if (!view) return <EmptyState framed variant="error" title={result.failed ? 'Could not load the profile' : 'Profile unavailable'}
    description={result.failed ? 'Check your connection and try again.' : 'You need access to this agent to open its profile.'}
    onRetry={read ? result.reload : undefined} retrying={result.revalidating} />;
  return <ProfileEditor key={viewer} view={view} allowEmail={!view.personal || !!allowEmail} onSave={save} onDirtyChange={onDirtyChange}
    onReload={result.reload} isDemo={isDemoMode} />;
}
