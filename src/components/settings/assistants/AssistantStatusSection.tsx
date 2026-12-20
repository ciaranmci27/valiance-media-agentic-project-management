'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Activity } from 'lucide-react';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { Button } from '@/components/ui/Button';
import { Pill, type PillTone } from '@/components/ui/Pill';
import { ShowMore, SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { aiHomeHref } from '@/lib/ai-home';
import { assistantStatusReadFor } from '@/lib/reads';
import { ASSISTANT_SERVICE_ANCHOR, HOST_DOWN_WORDS, reasonWords, type AssistantState, type AssistantStatusRow } from '@/lib/assistant';

const STATE_PILL: Record<AssistantState, { label: string; tone: PillTone }> = {
  working: { label: 'Working', tone: 'good' },
  getting_ready: { label: 'Getting ready', tone: 'waiting' },
  paused: { label: 'Paused by them', tone: 'neutral' },
  on_hold: { label: 'On hold', tone: 'neutral' },
  broken: { label: 'Not working', tone: 'problem' },
};

/**
 * Where a row's fix lives: the AI server card on this page for one that
 * is not working or whose host is down (it has no key, its key lapsed, or
 * its service stopped: the agent's own page cannot fix any of those), its
 * agent page for one paused there or by an admin, AI > Budgets for one
 * whose AI budget is used up (extended there), nowhere for the rest.
 */
function fixFor(row: AssistantStatusRow): { label: string; href: string } | null {
  if (row.state === 'broken' || row.host_down) return { label: 'Fix', href: `#${ASSISTANT_SERVICE_ANCHOR}` };
  if (row.state === 'on_hold' && (row.reason === 'paused_by_admin' || row.reason === 'agent_paused')) return { label: 'Open', href: `/ai/agents/${row.id}` };
  if (row.state === 'on_hold' && row.reason === 'budget_used_up') return { label: 'Open', href: aiHomeHref('budgets', { subject: row.person.id }) };
  return null;
}

/**
 * Who has an assistant and how each one is: those that need you first, with
 * why in plain words and where to fix it (the AI server card above, or
 * the agent's page for one paused there). Searchable and windowed, so a
 * hundred people stay one calm list.
 */
export function AssistantStatusSection() {
  const { isDemoMode } = useDemo();
  const read = useRead(assistantStatusReadFor(isDemoMode));
  const rows = useMemo(() => read.data ?? [], [read.data]);
  const [search, setSearch] = useState('');
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return term ? rows.filter((row) => row.person.name.toLowerCase().includes(term) || row.name.toLowerCase().includes(term)) : rows;
  }, [rows, search]);
  const broken = rows.filter((row) => row.state === 'broken' || row.host_down).length;

  return (
    <section className="glass-card rounded-xl p-4 lg:p-5" aria-labelledby="assistant-status-heading">
      <SettingsSectionHeader
        icon={Activity}
        headingId="assistant-status-heading"
        title="Assistant status"
        description={rows.length
          ? `${rows.length} ${rows.length === 1 ? 'assistant' : 'assistants'} assigned. ${broken ? `${broken} ${broken === 1 ? 'needs' : 'need'} attention.` : ''}`
          : 'Who has an assistant, and whether each one is working.'}
      />
      {read.loading && !read.data ? (
        <SkeletonRows label="Loading assistant status" action className="rounded-lg border border-white/[0.08]" />
      ) : read.failed && !read.data ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-zinc-300">
          Could not load assistants.
          <Button variant="secondary" size="sm" onClick={read.reload}>Try again</Button>
        </div>
      ) : rows.length === 0 ? (
        <p className="rounded-lg bg-white/[0.03] px-4 py-3 text-sm text-zinc-400">No assistants assigned yet. Try your own or review recipients above.</p>
      ) : (
        <>
          {rows.length > 10 && (
            <div className="mb-3 max-w-xs">
              <TextInput type="search" size="sm" placeholder="Search people" value={search} onChange={(value) => { setSearch(value); setShown(SHOW_MORE_STEP); }} aria-label="Search people" />
            </div>
          )}
          <ul className="divide-y divide-white/[0.06] overflow-hidden rounded-lg border border-white/[0.08]">
            {filtered.slice(0, shown).map((row) => (
              <li key={row.id} className="flex items-center justify-between gap-3 bg-surface-raised px-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-zinc-100">{row.person.name}</p>
                  <p className="text-xs text-zinc-500 sm:truncate">
                    {row.name}{row.host_down ? ` · ${HOST_DOWN_WORDS}` : row.reason ? ` · ${reasonWords(row.reason)}` : ''}
                  </p>
                </div>
                <div className="flex flex-shrink-0 items-center gap-2">
                  <Pill tone={STATE_PILL[row.state].tone}>{STATE_PILL[row.state].label}</Pill>
                  {(() => {
                    const fix = fixFor(row);
                    if (!fix) return null;
                    const className = `rounded-md px-2 py-1 text-xs font-medium hover:bg-white/[0.06] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${fix.label === 'Fix' ? 'text-brand-300' : 'text-zinc-400 hover:text-zinc-200'}`;
                    return fix.href.startsWith('#')
                      ? <a href={fix.href} className={className} aria-label={`Fix ${row.person.name}'s assistant: connect the AI server`}>{fix.label}</a>
                      : <Link href={fix.href} className={className} aria-label={`Open ${row.name}`}>{fix.label}</Link>;
                  })()}
                </div>
              </li>
            ))}
            {filtered.length === 0 && <li className="bg-surface-raised px-3 py-3 text-sm text-zinc-400">Nobody matches.</li>}
          </ul>
          <ShowMore shown={shown} total={filtered.length} onMore={() => setShown((count) => count + SHOW_MORE_STEP)} noun="assistants" />
        </>
      )}
    </section>
  );
}
