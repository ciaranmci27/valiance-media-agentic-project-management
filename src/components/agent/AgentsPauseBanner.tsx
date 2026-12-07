'use client';

import { useState } from 'react';
import { PauseCircle, PlayCircle } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { workspaceApi } from '@/lib/agent-workspace';
import { invalidateTables, optimistic, setReadData, useRead } from '@/lib/query-cache';
import { agentsPauseDemoRead, agentsPauseRead } from '@/lib/reads';
import type { AgentsPauseState } from '@/lib/audit-log';
import { Button } from '@/components/ui/Button';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { toast } from '@/components/ui/Toast';
import { formatAgo } from '@/lib/time-format';

/** What the kill switch stops, in plain words: personal assistants and company chat agents too. */
export const AGENTS_PAUSE_WHAT_STOPS = "Stops every agent at once, including people's personal assistants and company chat agents. They keep reading and reporting their heartbeat and usage, so you can still watch them; every other change they try is refused.";

/** Pauses or resumes every agent (Owner only), with the confirm step for a pause. */
export function useAgentsPause() {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  // The demo has its own switch, flipped in the browser only, so the roster's paused state can be seen.
  const read = useRead(isDemoMode ? agentsPauseDemoRead : agentsPauseRead);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const canSwitch = access?.role === 'owner';

  const setPaused = async (paused: boolean) => {
    if (isDemoMode) {
      setReadData(agentsPauseDemoRead, () => ({ paused_at: paused ? new Date().toISOString() : null, paused_by: null }));
      setConfirming(false);
      return;
    }
    // The banner and every roster card switch at once; a refusal switches them back.
    setBusy(true);
    setConfirming(false);
    const shown: AgentsPauseState = { paused_at: paused ? new Date().toISOString() : null, paused_by: null };
    try {
      const next = await optimistic(
        { applies: (key) => key === agentsPauseRead.key, apply: (data) => ((data as AgentsPauseState | undefined)?.paused_at ? !paused : paused) ? shown : data },
        () => workspaceApi<AgentsPauseState>('/api/workspace/agents-pause', { method: 'PUT', body: { paused } }),
      );
      setReadData(agentsPauseRead, () => next);
      invalidateTables(['business_settings']);
      toast('success', paused ? 'Every agent is paused' : 'Agents are working again. Ones paused one by one stay paused.');
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not change it. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const confirm = (
    <ConfirmDialog
      isOpen={confirming}
      onClose={() => setConfirming(false)}
      onConfirm={() => void setPaused(true)}
      title="Pause every agent?"
      message="Every agent stops changing anything until you resume them, including people's personal assistants and company chat agents: they cannot reply, make tasks or answer. They keep reading and reporting their heartbeat and usage. People's own sign-ins and API keys keep working."
      confirmLabel="Pause every agent"
      variant="danger"
    />
  );

  return { state: read.data ?? null, loading: read.loading, failed: read.failed, busy, canSwitch, pause: () => setConfirming(true), resume: () => void setPaused(false), confirm };
}

export function pausedLine(state: AgentsPauseState): string {
  return `Every agent is paused${state.paused_by ? ` by ${state.paused_by.name}` : ''}${state.paused_at ? `, ${formatAgo(state.paused_at, { midSentence: true })}` : ''}.`;
}

/**
 * The Agents home's line while every agent is paused, with Resume for an
 * Owner. Nothing shows while agents work: the switch to pause lives in
 * Settings > Security and on this page's header menu for an Owner.
 */
export function AgentsPauseBanner() {
  const pause = useAgentsPause();
  if (!pause.state?.paused_at) return pause.confirm;
  return (
    <div role="status" className="flex flex-col gap-3 rounded-xl bg-amber-500/[0.08] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="flex items-start gap-2 text-sm text-zinc-200">
        <PauseCircle size={17} className="mt-0.5 flex-shrink-0 text-amber-300" aria-hidden="true" />
        <span>{pausedLine(pause.state)} They read and report only; every other change they try is refused.</span>
      </p>
      {pause.canSwitch && (
        <Button size="sm" variant="secondary" icon={<PlayCircle size={14} aria-hidden="true" />} onClick={pause.resume} disabled={pause.busy}>
          Resume agents
        </Button>
      )}
      {pause.confirm}
    </div>
  );
}

/** The Agents header's Pause all button (Owner only, while agents work). */
export function PauseAllButton() {
  const pause = useAgentsPause();
  // Its place is held while the switch loads, so Hire an agent beside it never moves under the cursor.
  if (pause.canSwitch && !pause.state && pause.loading) {
    return (
      <Skeleton label="Loading actions" className="relative">
        <span aria-hidden="true" className="invisible block">
          <Button variant="secondary" icon={<PauseCircle size={16} aria-hidden="true" />} tabIndex={-1}>Pause all</Button>
        </span>
        <Bone className="absolute inset-0 rounded-lg" />
      </Skeleton>
    );
  }
  if (!pause.canSwitch || !pause.state || pause.state.paused_at) return null;
  return (
    <>
      <Button variant="secondary" icon={<PauseCircle size={16} aria-hidden="true" />} onClick={pause.pause} disabled={pause.busy}>
        Pause all
      </Button>
      {pause.confirm}
    </>
  );
}
