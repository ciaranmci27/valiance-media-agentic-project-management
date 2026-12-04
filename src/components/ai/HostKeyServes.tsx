'use client';

import { useRead } from '@/lib/query-cache';
import { hostKeyAgentsRead } from '@/lib/reads';
import { hostServesSummary } from '@/lib/host-keys-ui';

/**
 * Under an AI server key in Settings > Developers (Owners): "Serves
 * Alexa, Jeff and John", read from GET /api/workspace/api-keys/{id}/agents.
 * Edit agents in the key's menu opens the same checklist as AI > Setup > AI server.
 */
export function HostKeyServes({ keyId }: { keyId: string }) {
  const read = useRead(hostKeyAgentsRead(keyId));
  if (read.failed && !read.data) {
    return (
      <p className="mt-1 text-xs text-zinc-400">
        Could not read the agents it serves.{' '}
        <button type="button" onClick={read.reload} className="rounded font-medium text-zinc-200 underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Try again</button>
      </p>
    );
  }
  if (!read.data) return <span className="mt-1.5 block h-3 w-40 animate-pulse rounded bg-white/[0.05] motion-reduce:animate-none" aria-hidden="true" />;
  const agents = read.data.agents;
  return <p className="mt-1 text-xs text-zinc-300">{agents.length ? hostServesSummary(agents, 'Serves') : 'Serves no agents yet. Use Edit agents in its menu.'}</p>;
}
