'use client';

import { useLayoutEffect } from 'react';
import type { ProfileSave, ProfileView } from '@/lib/agent-personalization';
import { workspaceApi } from '@/lib/agent-workspace';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { invalidateTables, peekRead, setReadData, useRead } from '@/lib/query-cache';
import { useFormSnapshot } from '@/lib/use-form-snapshot';
import { personalizationRead } from '@/lib/reads';
import { ProfileSkeleton, type ProfileShape } from './profile/ProfileLayout';
import { EmptyState } from '@/components/ui/EmptyState';
import { ProfileEditor } from './profile/ProfileEditor';

export { ProfileSkeleton };

export function AgentProfilePanel({ agentId, onDirtyChange, demo, allowEmail, personal, canEditStyle, canEdit, checking, checkingEmail }: {
  agentId: string;
  onDirtyChange: (dirty: boolean) => void;
  demo?: ProfileView;
  checking?: boolean;
  checkingEmail?: boolean;
} & Omit<ProfileShape, 'isDemo'>) {
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  const viewer = teamMemberId && access?.status === 'active' ? `${teamMemberId}/${access.role}` : null;
  const read = !checking && !isDemoMode && viewer ? personalizationRead(agentId, viewer) : null;
  const result = useRead(read);
  const view = checking ? undefined : isDemoMode ? demo : result.data;
  const identity = `${isDemoMode}/${viewer}/${agentId}`;
  const form = useFormSnapshot(identity, view);
  useLayoutEffect(() => () => onDirtyChange(false), [onDirtyChange, identity, form?.can_edit]);

  async function save(body: ProfileSave) {
    if (!read || !view || peekRead(read) !== view) throw new Error('Check profile access and try again.');
    const updated = await workspaceApi<ProfileView>(`/api/workspace/agents/${encodeURIComponent(agentId)}/profile`, {
      method: 'PATCH', body,
    });
    // A delayed save must never cancel a new access check or undo a denial.
    if (peekRead(read) === view) setReadData(read, () => updated);
    invalidateTables(['team_members', 'assistant_preferences']);
    return updated;
  }

  return <>
    {form && <ProfileEditor key={identity} view={form} checking={!view || checkingEmail} allowEmail={!form.personal || !!allowEmail}
      onSave={save} onDirtyChange={onDirtyChange} onReload={result.reload} isDemo={isDemoMode} />}
    {!checking && (checkingEmail || (!view && result.loading) ? (
      <ProfileSkeleton personal={form?.personal ?? personal} allowEmail={allowEmail} canEdit={form?.can_edit ?? canEdit} canEditStyle={form?.can_edit_style ?? canEditStyle} isDemo={isDemoMode} />
    ) : !result.loading && !view && <EmptyState framed variant="error" title={result.failed ? 'Could not load the profile' : 'Profile unavailable'}
      description={result.failed ? 'Check your connection and try again.' : 'You need access to this agent to open its profile.'}
      onRetry={read ? result.reload : undefined} retrying={result.revalidating} />)}
  </>;
}
