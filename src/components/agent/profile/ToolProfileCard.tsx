'use client';

import { useState } from 'react';
import { Wrench } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { agentProfilesRead } from '@/lib/reads';
import { AGENT_PROFILES } from '@/lib/mcp/profiles';
import { Card } from '@/components/ui/Card';
import { Select } from '@/components/ui/inputs/Select';
import { UndoLine } from '@/components/ui/UndoLine';
import { toast } from '@/components/ui/Toast';
import { DEMO_NOTICE } from '@/components/agent/profile/LimitsPanel';

/**
 * Which MCP tools an agent sees (team_members.agent_profile), on its Access
 * tab beside what it may do. Moved here from Team > Edit member, with the
 * same rule and save: a workspace Owner picks it, saved at once through the
 * member update (PATCH /api/workspace/team-members/{id}, Owner only, agents
 * only), with Undo in place. Anyone else who sees the tab reads it.
 */
export function ToolProfileCard({ agentId, name }: { agentId: string; name: string }) {
  const { team, updateTeamMember } = useApp();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const isOwner = access?.role === 'owner';
  const saved = team.find((m) => m.id === agentId)?.agent_profile ?? 'generic';
  // Code's profiles at once; the workspace's own join them when the read lands. A stored value no registry knows still shows, as itself.
  const loaded = useRead(isDemoMode ? null : agentProfilesRead).data ?? AGENT_PROFILES;
  const profiles = loaded.some((p) => p.value === saved)
    ? loaded
    : [...loaded, { value: saved, label: saved, description: 'Not a profile any more: it sees only pm_guide until you pick another.' }];
  const current = profiles.find((p) => p.value === saved);
  const [busy, setBusy] = useState(false);
  const [changed, setChanged] = useState<{ from: string; to: string } | null>(null);

  const save = async (value: string, undo: { from: string; to: string } | null) => {
    if (value === saved) return;
    if (isDemoMode) { toast('info', DEMO_NOTICE); return; }
    setBusy(true);
    const ok = await updateTeamMember(agentId, { agent_profile: value });
    setBusy(false);
    if (ok) setChanged(undo);
  };

  return (
    <Card
      title="Available tools"
      icon={<Wrench />}
      id="access-tools"
      description={`The tool profile controls which tools ${name} sees. Permissions still limit what it can do.`}
    >
      <div className="space-y-3">
        {isOwner ? (
          <Select
            label="Tool profile"
            value={saved}
            onChange={(value) => void save(value, { from: saved, to: value })}
            ariaDisabled={busy}
            options={profiles.map((p) => ({ value: p.value, label: p.label, detail: p.description }))}
          />
        ) : (
          <p className="text-sm text-zinc-200">
            <span className="font-medium">{current?.label ?? saved}</span>
            {current?.description && <span className="text-zinc-400">: {current.description}</span>}
          </p>
        )}
        {!isOwner && <p className="text-xs text-zinc-500">Only a workspace Owner can change the tool profile.</p>}
        {changed && (
          <UndoLine busy={busy} onUndo={() => void save(changed.from, null)}>
            Now sees the {profiles.find((p) => p.value === changed.to)?.label ?? changed.to} tools.
          </UndoLine>
        )}
      </div>
    </Card>
  );
}
