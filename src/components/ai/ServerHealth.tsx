import { Pill } from '@/components/ui/Pill';
import { heartbeatFresh, type AiServerCapacity, type AiServerHeartbeat } from '@/lib/ai-server';
import { formatAgo, formatElapsed } from '@/lib/time-format';

const pressureLabels: Record<AiServerCapacity['pressure'], string | null> = {
  none: null,
  memory: 'Low memory',
  cpu: 'High CPU use',
  provider: 'Provider rate limit',
};

/** Job counts describe the latest report, separate from how many agents the server hosts. */
export function ServerHealth({ heartbeat }: { heartbeat: AiServerHeartbeat | null }) {
  if (!heartbeat) return null;
  const capacity = heartbeat.capacity;
  const stale = heartbeat.down_since || !heartbeatFresh(heartbeat);
  if (!capacity || stale) {
    return (
      <p className="px-4 py-3 text-sm text-zinc-400 lg:px-5">
        <span className="font-medium text-white">Server health</span>{' '}
        {stale ? 'Waiting for a fresh report.' : 'This server did not report job counts.'}
      </p>
    );
  }

  const { running, target, limit, queued, oldest_wait_seconds, skipped_late, interrupted, pressure } = capacity;
  const wait = oldest_wait_seconds < 60 ? `${oldest_wait_seconds} sec` : formatElapsed(oldest_wait_seconds * 1000);
  const status = pressureLabels[pressure] ?? (target === 0 ? 'New jobs paused'
    : queued ? 'Jobs waiting' : running >= limit ? 'At capacity' : running ? 'Working' : 'Idle');
  return (
    <details className="text-sm text-zinc-300">
      <summary className="cursor-pointer px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 lg:px-5">
        <span className="mr-2 font-medium text-white">Server health</span>
        <Pill tone={pressure !== 'none' || !target || queued ? 'waiting' : 'neutral'} dot>{status}</Pill>
        <span className="ml-2 inline-block text-xs text-zinc-400">{running} running, {queued} waiting</span>
      </summary>
      <div className="space-y-2 px-4 pb-4 text-xs text-zinc-300 lg:px-5">
        <p>
          {target ? `Current capacity is ${target} ${target === 1 ? 'job' : 'jobs'} at a time, with a maximum of ${limit}.` : `New jobs are paused. The server allows a maximum of ${limit}.`}
          {running > target && ' Running jobs can finish.'}
          {queued > 0 && ` Longest wait is ${wait}.`}
        </p>
        {skipped_late || interrupted ? (
          <p>Since the server started, {skipped_late} {skipped_late === 1 ? 'job was' : 'jobs were'} skipped for being late and {interrupted} {interrupted === 1 ? 'was' : 'were'} interrupted.</p>
        ) : (
          <p>No jobs skipped or interrupted since startup.</p>
        )}
        <p className="text-zinc-400">Reported {formatAgo(heartbeat.reported_at, { midSentence: true })}</p>
      </div>
    </details>
  );
}
