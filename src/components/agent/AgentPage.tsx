'use client';

import type { ReactNode } from 'react';
import { AgentAvatar, AgentStatePill } from '@/components/agent/AgentAvatar';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { Tabs } from '@/components/ui/Tabs';
import { AGENT_TAB_LABELS, agentTabOf, type AgentSection } from '@/lib/agent-sections';
import type { AgentState } from '@/lib/agent-state';

/**
 * What every agent page shares, company agent or personal assistant: who it
 * is and its status in the header, then the same tabs, each one page.
 */

/** The page title: its picture, name and status, on every tab. */
export function AgentPageTitle({ id, name, src, tone, status }: {
  id: string;
  name: string;
  src?: string | null;
  tone?: number | null;
  /** Its status pill, or its placeholder while that is unknown. */
  status?: ReactNode;
}) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <AgentAvatar id={id} name={name} src={src} tone={tone} size="md" className="self-center!" />
      <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 wrap-anywhere">{name}</span>
        {status && <span className="inline-flex text-sm font-normal tracking-normal">{status}</span>}
      </span>
    </span>
  );
}

/** The title's place while it loads, at its real height, so the page below never moves. */
export function AgentPageTitleSkeleton() {
  return (
    <span aria-hidden="true" className="flex min-w-0 items-center gap-3">
      <Bone className="h-10 w-10 shrink-0 rounded-full" />
      <Bone className="h-6 w-32 max-w-full" />
    </span>
  );
}

/** The header's buttons while they load. Reserves the menu only for someone known to have one. */
export function AgentPageActionsSkeleton({ more }: { more: boolean }) {
  return (
    <Skeleton label="Loading actions" className="flex flex-wrap items-center justify-end gap-2">
      {more && <Bone className="h-9 w-9 rounded-lg" />}
      <Bone className="h-9 w-24 rounded-lg" />
    </Skeleton>
  );
}

export function AgentPageStatus({ state, children }: { state: AgentState; children?: ReactNode }) {
  return <AgentStatePill state={state}>{children}</AgentStatePill>;
}

export function AgentNav<K extends string>({ parts, sectionOf, active, onChange, name, idPrefix, warm }: {
  /** The pages this viewer can open, in tab order. */
  parts: readonly K[];
  sectionOf: (part: K) => AgentSection;
  active: K;
  onChange: (part: K) => void;
  /** Names the navigation for screen readers. */
  name: string;
  idPrefix: string;
  warm?: (part: K) => void;
}) {
  const tabOf = (part: K) => agentTabOf(sectionOf(part));
  return (
    <Tabs label={`${name} sections`} idPrefix={idPrefix} active={tabOf(active)}
      tabs={parts.map(part => ({ key: tabOf(part), label: AGENT_TAB_LABELS[tabOf(part)], warm: warm && (() => warm(part)) }))}
      onChange={tab => { if (tab !== tabOf(active)) onChange(parts.find(part => tabOf(part) === tab)!); }} />
  );
}
