'use client';

import { useMemo, useState } from 'react';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { apiScopesFor, isModuleEnabled, permissionLabel } from '@/lib/access-control';
import { invalidateTables } from '@/lib/query-cache';
import { useApp } from '@/lib/store';
import type { AgentPowersView } from '@/lib/api/agent-powers';
import type { GrantLimits } from '@/lib/permission-grid';
import { InboxPowersNote } from '@/components/agent/InboxPowersNote';
import { PermissionGrid } from '@/components/access/PermissionGrid';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { SaveBar } from '@/components/ui/SaveBar';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { toast } from '@/components/ui/Toast';
import { DEMO_NOTICE } from '@/components/agent/profile/LimitsPanel';

// Bind the draft and the save to the same key, even through a rotation.
export function AgentPowersPanel({ agentName, powers, connection, onClose }: {
  connection: AgentPowersView['live_keys'][number];
  agentName: string;
  powers: AgentPowersView;
  onClose: () => void;
}) {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const { updateApiKey } = useApp();
  const [initial] = useState(connection);
  const [value, setValue] = useState(initial.scopes);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = value.length !== initial.scopes.length || value.some((scope) => !initial.scopes.includes(scope));
  const stale = initial.scopes.length !== connection.scopes.length || initial.scopes.some(scope => !connection.scopes.includes(scope));
  const grants = value.filter(scope => !initial.scopes.includes(scope) && !powers.held.includes(scope));
  const dropsGrant = initial.scopes.some(scope => !value.includes(scope) && powers.given.includes(scope)
    && !powers.live_keys.some(other => other.id !== initial.id && other.scopes.includes(scope)));
  const guard = useDiscardGuard(changed && !saving, () => { if (!saving) onClose(); }, `What ${agentName} may do is not saved. Leaving discards it.`);
  const limits = useMemo<GrantLimits>(() => ({
    channel: 'api',
    holderIsAgent: true,
    // An Owner gives what the role lacks with the save; anyone else gives only what it holds.
    holderHolds: powers.can_give_beyond_role ? null : powers.held,
    holderName: agentName,
    editorHolds: isDemoMode ? null : apiScopesFor(access),
  }), [access, agentName, isDemoMode, powers.can_give_beyond_role, powers.held]);

  const save = async () => {
    if (saving || stale) return;
    if (value.length === 0) { setError(`Choose at least one thing ${agentName} may do.`); return; }
    if (isDemoMode) { toast('info', DEMO_NOTICE); onClose(); return; }
    setSaving(true);
    setError(null);
    try {
      await updateApiKey(initial.id, { scopes: value });
      invalidateTables(['api_keys', 'team_member_permissions']);
      toast('success', `Saved access for ${connection.name}`);
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save');
    } finally {
      setSaving(false);
    }
  };

  return (
    <TaskPanelShell
      labelledBy="agent-powers-title"
      onClose={guard.requestClose}
      after={guard.dialog}
      header={<PanelHeader id="agent-powers-title" title={`What ${agentName} may do`} onClose={guard.requestClose} />}
      footer={(
        <SaveBar
          placement="panel"
          dirty={changed}
          disabled={stale}
          saving={saving}
          onDiscard={onClose}
          onSave={() => void save()}
          message={error ?? undefined}
          saveLabel="Apply access"
        />
      )}
    >
      <div className="space-y-4 px-5 py-4">
        <p className="text-sm text-zinc-300">
          Editing <strong>{connection.name}</strong> only. Other keys keep their own access.
        </p>
        {stale && <p role="alert" className="text-sm text-amber-300">This key changed. Close and reopen it to see the latest access.</p>}
        {grants.length > 0 && <p role="status" className="text-sm text-amber-300">
          Saving also gives {agentName} access to {grants.map(permissionLabel).join(', ')}.
        </p>}
        {dropsGrant && <p role="status" className="text-sm text-amber-300">
          Removing a permission from its last key also removes any grant made through a key. Permissions set in Team stay in place.
        </p>}
        {error && <p role="alert" className="rounded-lg bg-red-500/[0.12] px-3.5 py-2.5 text-sm text-red-300">{error}</p>}
        <InboxPowersNote scopes={value} />
        <PermissionGrid
          value={value}
          readOnly={saving || stale}
          onChange={(next) => { setValue(next); if (error) setError(null); }}
          limits={limits}
          label={`What ${agentName} may do`}
          isAreaVisible={(area) => area.module === 'core' || isDemoMode || isModuleEnabled(access, area.module)}
        />
      </div>
    </TaskPanelShell>
  );
}
