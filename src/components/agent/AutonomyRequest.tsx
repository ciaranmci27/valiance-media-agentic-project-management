'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { toast } from '@/components/ui/Toast';
import { REQUEST_AUTONOMY_LABEL, askedLine, type AutonomyView } from '@/lib/autonomy-levels';
import { requestFullAutonomy } from './autonomy-api';

/**
 * Beside "How much it asks", for someone who manages the agent but may not
 * choose Fully autonomous: a small Request full autonomy button, which asks
 * the people who may allow it at once. Once asked, a Requested pill and who
 * was asked ("Dana and Sam have been asked."). Nothing otherwise.
 */
export function AutonomyRequest({ agentId, view, isDemo }: { agentId: string; view: Pick<AutonomyView, 'can_request' | 'open_request'>; isDemo: boolean }) {
  const [busy, setBusy] = useState(false);
  if (view.open_request) {
    return (
      <div className="flex flex-col items-start gap-1">
        <Pill tone="waiting" dot>Requested</Pill>
        <p className="text-xs text-zinc-400">{askedLine(view.open_request.asked)}</p>
      </div>
    );
  }
  if (!view.can_request) return null;
  const ask = async () => {
    setBusy(true);
    try {
      await requestFullAutonomy(agentId);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not ask. Try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button type="button" size="sm" variant="secondary" onClick={() => void ask()} disabled={isDemo || busy}>
      {busy ? 'Asking' : REQUEST_AUTONOMY_LABEL}
    </Button>
  );
}
