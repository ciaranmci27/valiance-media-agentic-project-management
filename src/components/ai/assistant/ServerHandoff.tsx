'use client';

import { useEffect, useState } from 'react';
import { Server, UserRoundCog } from 'lucide-react';
import { CopyButton } from '@/components/agent/ConnectPanel';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton, Bone, SkeletonRows } from '@/components/ui/Skeleton';
import { Select } from '@/components/ui/inputs/Select';
import { workspaceApi, WorkspaceApiError } from '@/lib/agent-workspace';
import type { ServerHandoffView } from '@/lib/api/server-handoff';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { setReadData, useRead, type Read } from '@/lib/query-cache';
import { useApp } from '@/lib/store';
import { formatDateTime } from '@/lib/time-format';

const path = '/api/workspace/ai-server/handoff';
const checklist = [
  'Prepare an always-on computer with persistent storage and a private folder for the owner.',
  'Check that Docker and Compose v2 can pull the AI server image.',
  'For linked updates, provide Linux, Python 3.9 or newer and cron for the same Docker user.',
  'Allow outbound HTTPS to PM, the container registry and the chosen AI provider.',
  'Give the owner private access to the machine. The owner installs and connects the software.',
  'Never request or share setup files, API keys, login codes or backup passphrases.',
];

function Checklist() {
  return (
    <ol className="list-decimal space-y-2 pl-5 text-sm text-zinc-300">
      {checklist.map((step) => <li key={step}>{step}</li>)}
    </ol>
  );
}

function useHandoff(id?: string) {
  const { teamMemberId, access, loading } = useAuth();
  const { isDemoMode } = useDemo();
  const allowed = !!teamMemberId && !isDemoMode && access?.status === 'active' && (id === undefined
    ? access.role === 'owner' : !!id && ['owner', 'admin', 'member'].includes(access.role));
  const query: Read<ServerHandoffView> | null = allowed ? {
    key: `server-handoff:${teamMemberId}:${id === undefined ? 'owner' : 'recipient:' + id}`,
    tables: ['ai_server_handoffs', 'team_member_notifications', 'team_members'],
    ttlMs: 15_000,
    load: async () => {
      if (id === undefined) return workspaceApi<ServerHandoffView>(path);
      try {
        return await workspaceApi<ServerHandoffView>(`${path}?id=${encodeURIComponent(id)}`);
      } catch (cause) {
        // A revoked or expired link must replace a previously cached checklist.
        if (cause instanceof WorkspaceApiError && [403, 404, 410].includes(cause.status)) return { state: 'none' };
        throw cause;
      }
    },
  } : null;
  const { data, failed, reload } = useRead(query);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const expires = data?.state === 'pending' ? data.expires_at : null;
  useEffect(() => {
    if (!expires) return;
    const delay = Date.parse(expires) - Date.now();
    if (delay <= 0) return;
    const timer = setTimeout(reload, delay + 1000);
    return () => clearTimeout(timer);
  }, [expires, reload]);

  const act = async (body: { action: 'invite'; technician: string } | { action: 'revoke' | 'ready'; id: string }) => {
    if (!query || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await workspaceApi<ServerHandoffView>(path, { method: 'POST', body });
      setReadData(query, () => result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not confirm the change. Check again.');
      reload();
    } finally {
      setBusy(false);
    }
  };
  return { allowed, loading, data, failed, reload, busy, error, act };
}

/** Owners only. The copy action is plain public instructions for an external technician. */
export function ServerHandoff({ connected }: { connected: boolean | null }) {
  const { team } = useApp();
  const { teamMemberId } = useAuth();
  const [chosen, setChosen] = useState('');
  const [showChecklist, setShowChecklist] = useState(false);
  const { allowed, data, failed, reload, busy, error, act } = useHandoff();
  // An existing invitation can be managed even before the server check finishes.
  if (!allowed || (connected !== false && data?.state !== 'pending')) return null;
  const options = team.filter((member) => member.id !== teamMemberId && member.status === 'active'
    && ['owner', 'admin', 'member'].includes(member.role)).map((member) => ({ value: member.id, label: member.name, detail: member.email }));
  const recipient = team.find((member) => member.id === data?.technician)?.name ?? 'Your teammate';
  const open = data?.state === 'pending';
  const ready = data?.state === 'ready';

  return (
    <Card title="Ask IT to prepare the server" icon={<UserRoundCog />}
      description="Optional. A teammate can prepare the computer and report when it’s ready. Only you connect it to this workspace."
      action={<>
        {open && <Button size="sm" variant="secondary" disabled={busy} onClick={reload}>Check status</Button>}
        <Button size="sm" variant="secondary" aria-expanded={showChecklist} aria-controls="external-it-checklist" onClick={() => setShowChecklist(!showChecklist)}>
          {showChecklist ? 'Hide IT checklist' : 'View IT checklist'}
        </Button>
      </>}>
      {failed ? (
        <EmptyState variant="error" title="Couldn’t check the invitation" description="Refresh before making another invitation." onRetry={reload} />
      ) : !data ? <Skeleton label="Checking invitations"><Bone className="h-5 w-40 max-w-full" /></Skeleton>
        : open ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p role="status" className="text-sm text-zinc-300">{recipient} can report readiness until {formatDateTime(data.expires_at!)}.</p>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act({ action: 'revoke', id: data.id! })}>
              {busy ? 'Revoking' : 'Revoke invitation'}
            </Button>
          </div>
        ) : (
          <>
            {ready && <p role="status" className="mb-3 text-sm text-zinc-200">{recipient} reported the host is ready. Check your private access, then choose “I have a server” above to connect it.</p>}
            {(data.state === 'expired' || data.state === 'revoked') && <p role="status" className="mb-3 text-sm text-zinc-300">Invitation {data.state}. A new invitation lasts 24 hours.</p>}
            <div className="text-sm text-zinc-300">
              {options.length > 0 ? (
                <div className="mt-3 flex flex-wrap items-end gap-3">
                  <Select className="min-w-0 flex-auto sm:max-w-sm" visibleLabel="Teammate" value={chosen} onChange={setChosen}
                    options={options} placeholder="Choose a teammate" disabled={busy} searchable={options.length > 8}
                    helperText="PM sends a notification using their delivery preferences. Only this person can use it, once, within 24 hours." />
                  <Button size="sm" disabled={busy || !options.some((option) => option.value === chosen)}
                    onClick={() => void act({ action: 'invite', technician: chosen })}>{busy ? 'Inviting' : 'Invite teammate'}</Button>
                </div>
              ) : <p className="mt-3">No other active staff yet. Use the checklist for external IT.</p>}
            </div>
          </>
        )}
      {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
      <div id="external-it-checklist" hidden={!showChecklist} className="mt-3 space-y-3 text-sm text-zinc-300">
        <Checklist />
        <CopyButton text={checklist.map((line, i) => `${i + 1}. ${line}`).join('\n')} what="Checklist" label="Copy checklist" />
      </div>
    </Card>
  );
}

export function ServerPreparation({ id }: { id: string }) {
  const { allowed, loading, data, failed, reload, busy, error, act } = useHandoff(id.trim());
  if (!id.trim()) return <EmptyState framed title="Incomplete invitation link" icon={<Server />}
    description="Open the full link from your invitation." />;
  if (!loading && !allowed) return <EmptyState framed title="Invitation unavailable" icon={<Server />}
    description="Sign in with the active workspace account that received this invitation." />;
  if (failed) return <EmptyState framed variant="error" title="Could not check your invitation"
    description="Check your connection and try again." onRetry={reload} />;
  if (!data) return (
    <Card title="Checking your invitation" icon={<Server />} bodyClassName="border-t border-white/[0.06]">
      <SkeletonRows label="Checking your invitation" rows={1} action />
    </Card>
  );
  if (data.state !== 'pending' && data.state !== 'ready') return (
    <EmptyState framed title="Invitation unavailable" icon={<Server />}
      description="This link is unavailable for this account. Check the invited account or ask the owner for another invitation." />
  );
  if (data.state === 'ready') return <Card title="Owner notified" icon={<Server />}>
    <p role="status" className="text-sm text-zinc-300">You reported the computer is ready. The owner will connect and check it privately.</p>
  </Card>;
  return (
    <Card title="Prepare the computer" icon={<Server />}
      description={`This invitation lets you report readiness once, until ${formatDateTime(data.expires_at!)}. The owner handles the connection.`}>
      <Checklist />
      {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
      <Button className="mt-4" disabled={busy} onClick={() => void act({ action: 'ready', id })}>
        {busy ? 'Reporting' : 'Tell owner it’s ready'}
      </Button>
    </Card>
  );
}
