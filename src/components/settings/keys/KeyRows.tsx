'use client';

import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Pill } from '@/components/ui/Pill';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { permissionLabel } from '@/lib/access-control';
import { keyExpiry, type KeyHolder } from '@/lib/developers-settings';
import { appLocale } from '@/lib/region';
import { formatAgo } from '@/lib/time-format';
import type { ApiKey } from '@/lib/types';

/**
 * The rows of the API keys lists (ApiKeysSection): a working key, an ended
 * key, and a person or agent who has keys. Every list ends with ShowMore
 * (DESIGN.md Rule 4), so a workspace with hundreds of keys stays calm.
 */

/** For "Last used ...": never, just now, 5m ago, 3d ago, then the date. */
const formatRelativeTime = (dateStr: string | null) => {
  if (!dateStr) return 'never';
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  return formatDate(dateStr);
};

export function formatDate(iso: string): string {
  const date = new Date(iso);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(appLocale(), { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

const EXPIRY_TONES = { muted: 'text-zinc-400', warning: 'text-amber-300', danger: 'text-red-300' } as const;

/** The first SHOW_MORE_STEP items, then ShowMore for the rest. */
function usePaged<T>(items: readonly T[]) {
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  return {
    visible: items.slice(0, shown),
    more: <ShowMore shown={Math.min(shown, items.length)} total={items.length} onMore={() => setShown((n) => n + SHOW_MORE_STEP)} />,
  };
}

/** Working keys, one row each, in a bordered list. */
export function KeyList<K extends ApiKey>({ label, keys, renderRow }: { label: string; keys: readonly K[]; renderRow: (key: K) => ReactNode }) {
  const { visible, more } = usePaged(keys);
  return (
    <div className="rounded-lg border border-white/[0.08]">
      <ul aria-label={label} className="divide-y divide-white/[0.06]">
        {visible.map(renderRow)}
      </ul>
      {more}
    </div>
  );
}

/** Revoked, expired or switched-off keys, for the record. */
export function EndedKeyList({ keys, ownerOf }: { keys: readonly ApiKey[]; ownerOf?: (key: ApiKey) => string | null }) {
  const { visible, more } = usePaged(keys);
  return (
    <div className="rounded-lg border border-white/[0.06]">
      <ul aria-label="Revoked and expired API keys" className="divide-y divide-white/[0.06]">
        {visible.map((key) => {
          const owner = ownerOf?.(key);
          return (
            <li key={key.id} className="flex items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-zinc-300">{key.name}</p>
                <p className="truncate text-xs text-zinc-500">
                  <code className="font-mono">{key.key_prefix}...</code>
                  {owner ? ` · ${owner}` : ''}
                </p>
              </div>
              <span className="flex-shrink-0 text-xs text-zinc-400">
                {key.revoked_at ? `Revoked ${formatDate(key.revoked_at)}` : key.disabled_at ? `Switched off ${formatDate(key.disabled_at)}` : `Expired ${formatDate(key.expires_at!)}`}
              </span>
            </li>
          );
        })}
      </ul>
      {more}
    </div>
  );
}

/**
 * One working key: name, access (the count opens the list of what it may
 * do, in plain words), prefix, then created, last used and expiry. A key a
 * rotation replaced says so beside when it ends.
 */
export function KeyRow({ apiKey, owner, actions, trailing, notice, replaced = false }: { apiKey: ApiKey; owner?: string; actions?: RowAction[]; trailing?: ReactNode; notice?: ReactNode; replaced?: boolean }) {
  const scopes = apiKey.scopes ?? [];
  const scopeCount = scopes.length;
  const expiry = keyExpiry(apiKey.expires_at, new Date(), formatDate);
  const [showScopes, setShowScopes] = useState(false);
  const listId = `key-scopes-${apiKey.id}`;
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="min-w-0 truncate text-sm font-medium text-white">{apiKey.name}</p>
          <button
            type="button"
            onClick={() => setShowScopes((open) => !open)}
            aria-expanded={showScopes}
            aria-controls={listId}
            disabled={scopeCount === 0}
            className="flex flex-shrink-0 items-center gap-1 rounded bg-brand-500/15 px-1.5 py-0.5 text-[11px] font-medium text-brand-300 transition-colors hover:bg-brand-500/25 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-default disabled:hover:bg-brand-500/15"
          >
            {scopeCount} {scopeCount === 1 ? 'permission' : 'permissions'}
            {scopeCount > 0 && <ChevronDown size={10} aria-hidden="true" className={`transition-transform duration-200 ${showScopes ? 'rotate-180' : ''}`} />}
          </button>
          {apiKey.paused_at && <Pill tone="waiting" dot>Paused</Pill>}
          {replaced && (
            <span className="flex-shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-medium text-zinc-300">Replaced</span>
          )}
          {owner && (
            <span className="flex-shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 text-[11px] font-medium text-zinc-300">{owner}</span>
          )}
        </div>
        <code className="mt-0.5 block font-mono text-xs text-zinc-400">{apiKey.key_prefix}...</code>
        <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-zinc-400">
          <span>Created {formatDate(apiKey.created_at)}</span>
          <span>Last used {formatRelativeTime(apiKey.last_used_at)}</span>
          <span className={EXPIRY_TONES[expiry.tone]}>{replaced ? `Replaced by a newer key. ${expiry.label}` : expiry.label}</span>
        </p>
        {showScopes && scopeCount > 0 && (
          <ul id={listId} aria-label={`What ${apiKey.name} may do`} className="mt-2 flex flex-wrap gap-1.5">
            {scopes.map((scope) => (
              <li key={scope} className="rounded bg-white/[0.05] px-1.5 py-0.5 text-[11px] text-zinc-300">{permissionLabel(scope)}</li>
            ))}
          </ul>
        )}
        {notice}
      </div>
      <div className="flex flex-shrink-0 items-center">
        {trailing}
        {actions && actions.length > 0 && <RowActionsMenu actions={actions} label={`Actions for ${apiKey.name}`} />}
      </div>
    </li>
  );
}

/** "2 keys · used 5 min ago", or "No working keys" for someone whose keys have all ended. */
export function holderSummary(holder: Pick<KeyHolder<unknown>, 'working' | 'lastUsedAt'>): string {
  const count = holder.working === 0 ? 'No working keys' : `${holder.working} ${holder.working === 1 ? 'key' : 'keys'}`;
  return holder.lastUsedAt ? `${count} · used ${formatAgo(holder.lastUsedAt, { midSentence: true })}` : `${count} · never used`;
}

/**
 * People or agents who have keys, a row each (avatar, name, key count, last
 * use), to pick one and see their keys. The picked one is marked.
 */
export function KeyHolderList<K>({ label, holders, selectedId, avatarOf, onSelect }: {
  label: string;
  holders: readonly KeyHolder<K>[];
  selectedId: string | null | undefined;
  avatarOf: (memberId: string | null) => string | undefined;
  onSelect: (holder: KeyHolder<K>) => void;
}) {
  const { visible, more } = usePaged(holders);
  return (
    <div className="rounded-lg border border-white/[0.08]">
      <ul aria-label={label} className="divide-y divide-white/[0.06]">
        {visible.map((holder) => {
          const selected = selectedId !== undefined && holder.memberId === selectedId;
          return (
            <li key={holder.memberId ?? 'unknown'}>
              <button
                type="button"
                onClick={() => onSelect(holder)}
                aria-current={selected ? 'true' : undefined}
                className={`flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.04] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 ${selected ? 'lg:bg-white/[0.06]' : ''}`}
              >
                <Avatar name={holder.name} src={avatarOf(holder.memberId)} id={holder.memberId ?? undefined} size="md" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-white">{holder.name}</span>
                  <span className="block truncate text-xs text-zinc-400">{holderSummary(holder)}</span>
                </span>
                <ChevronRight size={16} className="flex-shrink-0 text-zinc-500" aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
      {more}
    </div>
  );
}
