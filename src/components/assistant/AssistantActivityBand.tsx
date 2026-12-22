'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CheckCircle2, History, Inbox, ListPlus, Workflow } from 'lucide-react';
import { ICONS } from '@/lib/icons';
import { Bone, SkeletonRows } from '@/components/ui/Skeleton';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { ShowMore } from '@/components/ui/ShowMore';
import { Pill } from '@/components/ui/Pill';
import { Button } from '@/components/ui/Button';
import { toast } from '@/components/ui/Toast';
import { workspaceApi } from '@/lib/agent-workspace';
import { invalidateTables, setReadData, useRead } from '@/lib/query-cache';
import { myAssistantActivityRead } from '@/lib/reads';
import { timeAgo } from '@/lib/task-times';
import type { ActivityKind, AssistantActivityItem } from '@/lib/assistant';

const KIND_ICON: Record<ActivityKind, typeof History> = {
  task_created: ListPlus,
  task_completed: CheckCircle2,
  inbox_sorted: Inbox,
  run: Workflow,
  event: ICONS.ai,
};

const UNDO_WORDS: Record<string, string> = {
  task_created: 'Moved to Trash',
  task_completed: 'Reopened',
  inbox_sorted: 'Sort undone',
};

const WINDOW = 10;

/**
 * What the assistant did, newest first, one plain line each. Undo acts at
 * once (no confirm: each can be done again) and the line then says what
 * happened: a task it made goes to Trash (with Restore beside it), a task it
 * finished goes back to the status it had, an email it sorted is put back
 * through the Inbox's own undo.
 */
export function AssistantActivityBand({ assistantName, showInbox, isDemo = false, paired = false }: { paired?: boolean; assistantName: string; showInbox: boolean; isDemo?: boolean }) {
  const read = useRead(myAssistantActivityRead(isDemo));
  const [shown, setShown] = useState(WINDOW);
  const [undoing, setUndoing] = useState<string | null>(null);
  const [undone, setUndone] = useState<Record<string, string>>({});
  const [restored, setRestored] = useState<Record<string, true>>({});
  const items = read.data?.items.filter(item => showInbox || item.kind !== 'inbox_sorted') ?? [];

  const restore = async (item: AssistantActivityItem, restoreUndo: NonNullable<AssistantActivityItem['restore']>) => {
    setUndoing(item.id);
    try {
      await workspaceApi('/api/workspace/assistant/undo', { method: 'POST', body: restoreUndo });
      invalidateTables(['tasks']);
      setRestored((current) => ({ ...current, [item.id]: true }));
      setUndone((current) => { const next = { ...current }; delete next[item.id]; return next; });
      setReadData(myAssistantActivityRead(isDemo), (current) => (current
        ? { ...current, items: current.items.map((row) => (row.id === item.id ? { ...row, undone: false, restore: null, undo: { kind: 'task_created' as const, id: restoreUndo.id } } : row)) }
        : current as never));
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not restore it. Try again.');
    } finally {
      setUndoing(null);
    }
  };

  const undo = async (item: AssistantActivityItem) => {
    if (!item.undo) return;
    setUndoing(item.id);
    try {
      if (item.undo.kind === 'inbox_sorted') {
        await workspaceApi(`/api/workspace/inbox/plans/${encodeURIComponent(item.undo.id)}/undo`, { method: 'POST' });
        invalidateTables(['communications.plans', 'communications.plan_items', 'tasks']);
      } else {
        await workspaceApi('/api/workspace/assistant/undo', { method: 'POST', body: item.undo });
        invalidateTables(['tasks']);
      }
      setUndone((current) => ({ ...current, [item.id]: UNDO_WORDS[item.undo!.kind] }));
      const restoreUndo = item.undo.kind === 'task_created' ? { kind: 'task_restore' as const, id: item.undo.id } : null;
      setReadData(myAssistantActivityRead(isDemo), (current) => (current
        ? { ...current, items: current.items.map((row) => (row.id === item.id ? { ...row, undo: null, undone: true, restore: restoreUndo } : row)) }
        : current as never));
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not undo. Try again.');
    } finally {
      setUndoing(null);
    }
  };

  if (!read.data && read.loading) return <ActivitySkeleton assistantName={assistantName} />;
  if (!read.data && read.failed) {
    return <EmptyState framed variant="error" title="Could not load activity" description="Check your connection and try again." onRetry={read.reload} />;
  }
  return (
    <Card id="assistant-did-heading" title="Recent activity" icon={<History />} description={`The latest actions by ${assistantName} in the last 30 days.`} scrollBody={paired} bodyClassName={paired ? '@[52rem]:max-h-[clamp(20rem,55dvh,40rem)] @[52rem]:overflow-y-auto' : ''}>
      {!items.length && <EmptyState compact icon={<History />} title="No recent activity"
        description={`Work ${assistantName} does for you in the last 30 days will appear here.`} />}
      <ul hidden={!items.length} className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
        {items.slice(0, shown).map((item) => {
          const Icon = KIND_ICON[item.kind];
          const doneWords = undone[item.id] ?? (item.undone ? (item.kind === 'task_created' ? 'In Trash' : 'Undone') : null);
          const canRestore = !!item.restore && !restored[item.id];
          const line = <span className="text-sm text-zinc-200 break-words">{item.text}</span>;
          return (
            <li key={item.id} className="flex items-start gap-3 px-4 py-3 lg:px-5">
              <Icon size={15} className="mt-0.5 flex-shrink-0 text-zinc-500" aria-hidden="true" />
              <div className="min-w-0 flex-1 wrap-anywhere">
                {item.href && !doneWords ? (
                  <Link href={item.href} className="rounded hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">{line}</Link>
                ) : line}
                <p className="text-[11px] text-zinc-500 tabular-nums">{timeAgo(item.at)}</p>
              </div>
              {doneWords ? (
                <span className="flex flex-shrink-0 items-center gap-1.5">
                  <Pill>{doneWords}</Pill>
                  {canRestore && item.restore && (
                    <Button size="sm" variant="ghost" disabled={undoing === item.id} onClick={() => void restore(item, item.restore!)}>
                      {undoing === item.id ? 'Restoring' : 'Restore'}
                    </Button>
                  )}
                </span>
              ) : item.undo ? (
                <Button size="sm" variant="ghost" disabled={undoing === item.id} onClick={() => void undo(item)}>
                  {undoing === item.id ? 'Undoing' : 'Undo'}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <ShowMore shown={Math.min(items.length, shown)} total={items.length} step={WINDOW} onMore={() => setShown((count) => count + WINDOW)}
        noun="actions" className="border-t border-white/[0.06]" />
    </Card>
  );
}

export function ActivitySkeleton({ assistantName }: { assistantName?: string }) {
  return (
    <Card id="assistant-did-heading" title="Recent activity" icon={<History />} description={assistantName ? `The latest actions by ${assistantName} in the last 30 days.` : <Bone className="h-4 w-60 max-w-full" />} bodyClassName="">
      <SkeletonRows label="Loading activity" leading="check" className="border-t border-white/[0.06]" />
    </Card>
  );
}
