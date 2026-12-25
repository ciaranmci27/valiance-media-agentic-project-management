'use client';

import { useEffect, useState } from 'react';
import { Server } from 'lucide-react';
import { CopyButton } from '@/components/agent/ConnectPanel';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ModalAdvanced } from '@/components/ui/Modal';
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

/**
 * The setup's quiet side door (Owners only): someone else prepares the
 * computer, and says so once. A pending or finished request shows by itself;
 * otherwise it stays folded. Only the Owner ever holds the key.
 */
export function ServerHandoff() {
  const { team } = useApp();
  const { teamMemberId } = useAuth();
  const [chosen, setChosen] = useState('');
  const { allowed, data, failed, reload, busy, error, act } = useHandoff();
  if (!allowed) return null;
  const options = team.filter((member) => member.id !== teamMemberId && member.status === 'active'
    && ['owner', 'admin', 'member'].includes(member.role)).map((member) => ({ value: member.id, label: member.name, detail: member.email }));
  const recipient = team.find((member) => member.id === data?.technician)?.name ?? 'Your teammate';

  return (
    <div className="space-y-3">
      {data?.state === 'pending' && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-white/[0.04] px-3.5 py-3 text-sm text-zinc-300">
          <p className="min-w-0 flex-1 basis-56">{recipient} is getting the computer ready. They can tell you here until {formatDateTime(data.expires_at!)}.</p>
          <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void act({ action: 'revoke', id: data.id! })}>
            {busy ? 'Cancelling' : 'Cancel request'}
          </Button>
        </div>
      )}
      {data?.state === 'ready' && (
        <p role="status" className="rounded-lg bg-white/[0.04] px-3.5 py-3 text-sm text-zinc-200">{recipient} says the computer is ready. Make the connection key to carry on.</p>
      )}
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <ModalAdvanced label="Someone else looks after your servers?">
        <p className="text-sm leading-relaxed text-zinc-400">Ask them to prepare the computer. You still connect it yourself: the key only ever goes to you.</p>
        {failed ? (
          <EmptyState compact variant="error" title="Could not check for a request" description="Check your connection and try again." onRetry={reload} />
        ) : !data ? <Skeleton label="Checking for a request"><Bone className="h-9 w-full max-w-sm" /></Skeleton>
          : data.state !== 'pending' && options.length > 0 && (
            <div className="flex flex-wrap items-end gap-3">
              <Select className="min-w-0 flex-auto sm:max-w-xs" visibleLabel="Teammate" value={chosen} onChange={setChosen}
                options={options} placeholder="Choose a teammate" disabled={busy} searchable={options.length > 8} />
              <Button type="button" variant="secondary" disabled={busy || !options.some((option) => option.value === chosen)}
                onClick={() => void act({ action: 'invite', technician: chosen })}>{busy ? 'Asking' : 'Ask them'}</Button>
            </div>
          )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-zinc-400">
          <CopyButton text={checklist.map((line, i) => `${i + 1}. ${line}`).join('\n')} what="Checklist" label="Copy the checklist" />
          <span>for someone outside PM.</span>
        </div>
      </ModalAdvanced>
    </div>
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
