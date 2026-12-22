'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { heartbeatFresh, type AiServerCapacity, type AiServerHeartbeat } from '@/lib/ai-server';
import { formatAgo, formatElapsed } from '@/lib/time-format';
import { AiServerLine } from './AiServerLine';

const pressureLabels: Record<AiServerCapacity['pressure'], string | null> = {
  none: null,
  memory: 'Low memory',
  cpu: 'High CPU use',
  provider: 'Provider rate limit',
};

/** Job counts describe the latest report, separate from how many agents the server hosts. */
export function ServerHealth({ heartbeat }: { heartbeat: AiServerHeartbeat | null }) {
  const [expanded, setExpanded] = useState(false);
  if (!heartbeat) return null;
  const capacity = heartbeat.capacity;
  const stale = heartbeat.down_since || !heartbeatFresh(heartbeat);
  if (!capacity || stale) {
    return (
      <div className="px-4 py-4 lg:px-5">
        <AiServerLine title="Workload" headingId="ai-server-workload" status={null}
          line={stale ? 'Waiting for a fresh report. Check the server connection above.' : 'This server did not report job counts.'} />
      </div>
    );
  }

  const { running, target, limit, queued, oldest_wait_seconds, skipped_late, interrupted, pressure } = capacity;
  const wait = oldest_wait_seconds < 60 ? `${oldest_wait_seconds} sec` : formatElapsed(oldest_wait_seconds * 1000);
  const status = pressureLabels[pressure] ?? (target === 0 ? 'New jobs paused'
    : queued ? 'Jobs waiting' : running >= limit ? 'At capacity' : running ? 'Working' : 'Idle');
  const reason = pressure === 'provider' ? 'Your AI provider is limiting requests.'
    : pressure !== 'none' ? 'Check available resources on the server if this continues.'
    : target === 0 ? 'The server is not starting new jobs.'
    : queued || running ? '' : 'No jobs are running or waiting. This is normal between requests.';
  return (
    <div className="px-4 py-4 lg:px-5">
      <AiServerLine title="Workload" headingId="ai-server-workload" status={null}
        badge={<Pill tone={pressure !== 'none' || !target || queued ? 'waiting' : 'neutral'} dot>{status}</Pill>}
        line={<>
          {(running > 0 || queued > 0 || !target || pressure !== 'none') && `${running} running, ${queued} waiting. `}
          {reason}
          {queued > 0 && ` Longest wait is ${wait}.`}
        </>}
        action={<Button size="sm" variant="secondary" aria-expanded={expanded} aria-controls="ai-server-capacity"
          onClick={() => setExpanded(!expanded)}>{expanded ? 'Hide capacity' : 'View capacity'}</Button>} />
      <div hidden={!expanded} id="ai-server-capacity" className="mt-3 space-y-2 text-xs text-zinc-300">
        <p>
          {target ? `Current capacity is ${target} ${target === 1 ? 'job' : 'jobs'} at a time, with a maximum of ${limit}.` : `New jobs are paused. The server allows a maximum of ${limit}.`}
          {running > target && ' Running jobs can finish.'}
        </p>
        {skipped_late || interrupted ? (
          <p>Since the server started, {skipped_late} {skipped_late === 1 ? 'job was' : 'jobs were'} skipped for being late and {interrupted} {interrupted === 1 ? 'was' : 'were'} interrupted.</p>
        ) : (
          <p>No jobs skipped or interrupted since startup.</p>
        )}
        <p className="text-zinc-400">Reported {formatAgo(heartbeat.reported_at, { midSentence: true })}</p>
      </div>
    </div>
  );
}
