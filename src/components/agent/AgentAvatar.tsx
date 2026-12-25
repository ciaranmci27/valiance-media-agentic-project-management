'use client';

import { PRESENCE_LABELS, type Presence } from '@/lib/agents-ui';
import { avatarFace, avatarPicture } from '@/components/ui/Avatar';
import { Pill } from '@/components/ui/Pill';
import { AGENT_STATE, PRESENCE_STATE, type AgentState } from '@/lib/agent-state';

/**
 * An agent's face, with presence: initials on its own tone (avatarFace, the
 * one tone and initials function Avatar uses too, picked from the name so the
 * hire flow's preview wears the tone the agent keeps) or its picture, and a status dot. A working
 * agent's ring breathes softly; reduced motion keeps the ring still. The
 * dot's colours are the one agent vocabulary (lib/agent-state): green working
 * or online, amber needs you, red offline, grey paused.
 */

const SIZES = {
  xs: { box: 'h-5 w-5 text-[11px]', dot: 'h-1.5 w-1.5 ring-1' },
  sm: { box: 'h-7 w-7 text-[11px]', dot: 'h-2 w-2 ring-[1.5px]' },
  md: { box: 'h-10 w-10 text-sm', dot: 'h-2.5 w-2.5 ring-2' },
  lg: { box: 'h-14 w-14 text-lg', dot: 'h-3 w-3 ring-2' },
  xl: { box: 'h-[72px] w-[72px] text-2xl', dot: 'h-4 w-4 ring-[3px]' },
} as const;

/** Text colour for each presence, read by the dot (bg-current) and the breathing ring (currentColor). */
export const PRESENCE_TEXT: Record<Presence, string> = {
  working: 'text-emerald-400',
  reviewing: 'text-emerald-400',
  shipped: 'text-emerald-400',
  idle: 'text-emerald-400',
  blocked: 'text-amber-400',
  offline: 'text-red-500',
  suspended: 'text-zinc-500',
  paused: 'text-zinc-500',
};

const LIVE: ReadonlySet<Presence> = new Set(['working', 'reviewing']);

export function AgentAvatar({ id, name, src, presence, presenceColor, size = 'md', label, tone, className = '' }: {
  id: string;
  name: string;
  src?: string | null;
  /** Leave out for an avatar without a status (a picker row). */
  presence?: Presence | null;
  /** A surface's own colour for the dot (chat: green available, grey paused, red offline); left out, the agent vocabulary's. */
  presenceColor?: string;
  size?: keyof typeof SIZES;
  /** The status in words for screen readers; defaults to the presence label. */
  label?: string;
  /** One of the eight avatar tones, chosen by a person for their assistant; left out, the name picks it. */
  tone?: number | null;
  className?: string;
}) {
  const s = SIZES[size];
  const picture = avatarPicture(src);
  const face = avatarFace(name, id, tone);
  const live = !!presence && LIVE.has(presence);
  const off = presence === 'suspended' || presence === 'paused';
  const color = presence ? presenceColor ?? PRESENCE_TEXT[presence] : '';
  return (
    <span className={`relative inline-flex h-fit w-fit flex-none self-start ${className}`}>
      <span
        className={`${s.box} ${color} ${live ? 'presence-breathe' : ''} inline-flex items-center justify-center overflow-hidden rounded-full font-semibold tracking-tight select-none ${off ? 'opacity-60 grayscale' : ''}`}
        aria-hidden="true"
      >
        {picture ? (
          // eslint-disable-next-line @next/next/no-img-element -- agent pictures are arbitrary https links
          <img src={picture} alt="" className="h-full w-full object-cover" />
        ) : (
          <span className={`flex h-full w-full items-center justify-center text-white ${face.toneClass}`}>{face.initials}</span>
        )}
      </span>
      {presence && (
        <span
          role="img"
          aria-label={label ?? PRESENCE_LABELS[presence]}
          className={`absolute -bottom-0.5 -right-0.5 ${s.dot} rounded-full bg-current ring-surface-raised ${color}`}
        />
      )}
    </span>
  );
}

/** The status word beside a dot, for rows and headers: the same words and colours everywhere. */
export function AgentStatePill({ state, children }: { state: AgentState; children?: React.ReactNode }) {
  const { label, tone, live } = AGENT_STATE[state];
  return <Pill tone={tone} dot live={live}>{children ?? label}</Pill>;
}

export function PresencePill({ presence, children }: { presence: Presence; children?: React.ReactNode }) {
  return <AgentStatePill state={PRESENCE_STATE[presence]}>{children}</AgentStatePill>;
}

/** Up to three small faces of the people who own an agent, then a count. */
export function OwnerStack({ owners, max = 3 }: { owners: { id: string; name: string; avatar_url?: string | null }[]; max?: number }) {
  if (owners.length === 0) return null;
  const shown = owners.slice(0, max);
  const more = owners.length - shown.length;
  return (
    <span className="inline-flex items-center" aria-label={`Owned by ${owners.map((o) => o.name).join(', ')}`} role="img">
      <span className="flex -space-x-1.5">
        {shown.map((o) => (
          <AgentAvatar key={o.id} id={o.id} name={o.name} src={o.avatar_url} size="xs" className="rounded-full ring-2 ring-surface-raised" />
        ))}
      </span>
      {more > 0 && <span className="ml-1 text-[11px] tabular-nums text-zinc-400">+{more}</span>}
    </span>
  );
}
