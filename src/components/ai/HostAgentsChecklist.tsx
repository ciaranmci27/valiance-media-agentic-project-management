'use client';

import { useMemo } from 'react';
import { Network } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { Pill } from '@/components/ui/Pill';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { agentTreeRead } from '@/lib/reads';
import type { HostKeyAgents } from '@/lib/host-keys-ui';

/**
 * The agents an agent server runs, to tick: every active company agent (the
 * org chart's), plus any agent the key already runs that is not on it (a
 * personal one), so saving never drops one silently. Suspended agents
 * cannot be served: they are not offered, and one the key was serving shows
 * below as "Suspended, not served", so an Owner sees why it drops. Used by the Agent
 * server card and Settings > Developers.
 */
export function HostAgentsChecklist({ selected, onChange, bound = [], disabled = false, loading = false }: {
  selected: readonly string[];
  onChange: (ids: string[]) => void;
  /** The agents the key runs now, named. */
  bound?: HostKeyAgents['agents'];
  disabled?: boolean;
  /** The key's own agents are still loading. */
  loading?: boolean;
}) {
  const { isDemoMode } = useDemo();
  const tree = useRead(agentTreeRead(isDemoMode));

  const agents = useMemo(() => {
    const active = (tree.data?.agents ?? []).filter((a) => a.status === 'active').map((a) => ({ id: a.id, name: a.name, title: a.title }));
    const known = new Set(active.map((a) => a.id));
    // Only active agents can be served: a suspended one drops off when this is saved.
    const others = bound.filter((a) => !known.has(a.id) && a.status === 'active').map((a) => ({ id: a.id, name: a.name || 'Unnamed agent', title: null }));
    return [...active, ...others];
  }, [tree.data, bound]);
  const suspended = bound.filter((a) => a.status !== 'active');

  if (tree.failed && !tree.data) {
    return <EmptyState variant="error" compact title="Could not load your agents" description="Check your connection and try again." onRetry={tree.reload} />;
  }
  if (!tree.data || loading) {
    return (
      <ul className="space-y-3" aria-busy="true">
        <span className="sr-only" role="status">Loading agents</span>
        {[0, 1, 2].map((i) => (
          <li key={i} className="flex items-center gap-3" aria-hidden="true">
            <span className="h-[18px] w-[18px] animate-pulse rounded bg-white/[0.05] motion-reduce:animate-none" />
            <span className="h-3 w-32 animate-pulse rounded bg-white/[0.05] motion-reduce:animate-none" />
          </li>
        ))}
      </ul>
    );
  }
  if (agents.length === 0 && suspended.length === 0) {
    return <EmptyState compact icon={<Network />} title="No company agents yet" description="Hire an agent first, then tick it here." />;
  }

  const toggle = (id: string, on: boolean) => onChange(on ? [...new Set([...selected, id])] : selected.filter((x) => x !== id));

  return (
    <fieldset disabled={disabled}>
      <legend className="sr-only">Agents this server runs</legend>
      <ul className="grid gap-3 sm:grid-cols-2">
        {agents.map((agent) => (
          <li key={agent.id}>
            <Checkbox
              checked={selected.includes(agent.id)}
              onChange={(on) => toggle(agent.id, on)}
              label={agent.name}
              description={agent.title ?? undefined}
              disabled={disabled}
            />
          </li>
        ))}
      </ul>
      {suspended.length > 0 && (
        <ul aria-label="Suspended agents this server served" className="mt-3 space-y-2 border-t border-white/[0.06] pt-3">
          {suspended.map((agent) => (
            <li key={agent.id} className="flex flex-wrap items-center gap-2 text-sm text-zinc-400">
              <span className="truncate">{agent.name || 'Unnamed agent'}</span>
              <Pill tone="neutral">Suspended, not served</Pill>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
