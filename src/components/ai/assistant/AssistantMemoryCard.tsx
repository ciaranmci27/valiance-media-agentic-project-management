'use client';

import { useState } from 'react';
import { BookHeart } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { Bone, SkeletonRows } from '@/components/ui/Skeleton';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { UndoLine } from '@/components/ui/UndoLine';
import { toast } from '@/components/ui/Toast';
import { workspaceApi } from '@/lib/agent-workspace';
import { useAuth } from '@/lib/auth-context';
import { invalidateTables, peekRead, useRead } from '@/lib/query-cache';
import { MEMORY_GROUP_LABELS, MEMORY_UNDO_HOURS, NO_FORGOTTEN, type AssistantMemoryView } from '@/lib/assistant-setup';
import { formatAgo, formatFull } from '@/lib/time-format';
import { assistantMemoryRead, changeAssistantMemory } from './assistant-setup-client';

const forgetCall = (body: { entry_ids: string[] } | { all: true }) =>
  workspaceApi<{ forgotten: string[] }>('/api/workspace/assistant/memory/forget', { method: 'POST', body });
const restoreCall = (ids: string[]) =>
  workspaceApi<{ restored: string[] }>('/api/workspace/assistant/memory/restore', { method: 'POST', body: { entry_ids: ids } });

const notes = (n: number) => `${n} ${n === 1 ? 'note' : 'notes'}`;

type View = AssistantMemoryView;
type GroupKey = View['groups'][number]['key'];

/** The view with these notes moved out of the list and into Forgotten, as the server will answer. */
function withForgotten(view: View, ids: string[]): View {
  const gone = new Set(ids);
  const moved = view.groups.flatMap((group) => group.entries.filter((entry) => gone.has(entry.id)).map((entry) => ({ key: group.key, id: entry.id })));
  if (!moved.length) return view;
  const now = new Date().toISOString();
  const byKey = new Map(view.forgotten.groups.map((group) => [group.key, [...group.ids]]));
  for (const { key, id } of moved) byKey.set(key, [id, ...(byKey.get(key) ?? [])]);
  const allIds = [...moved.map((m) => m.id), ...view.forgotten.ids];
  return {
    ...view,
    total: view.total - moved.length,
    groups: view.groups.map((group) => ({ ...group, entries: group.entries.filter((entry) => !gone.has(entry.id)) })).filter((group) => group.entries.length > 0),
    forgotten: {
      count: allIds.length,
      ids: allIds,
      forgotten_at: now,
      gone_at: view.forgotten.gone_at ?? new Date(Date.now() + MEMORY_UNDO_HOURS * 3_600_000).toISOString(),
      groups: (Object.keys(MEMORY_GROUP_LABELS) as GroupKey[]).filter((key) => byKey.has(key))
        .map((key) => ({ key, label: MEMORY_GROUP_LABELS[key], ids: byKey.get(key)! })),
    },
  };
}

/** The view with these notes out of Forgotten (they come back to the list on the next read). */
function withoutForgotten(view: View, ids: string[]): View {
  const back = new Set(ids);
  const left = view.forgotten.ids.filter((id) => !back.has(id));
  const groups = view.forgotten.groups.map((group) => ({ ...group, ids: group.ids.filter((id) => !back.has(id)) })).filter((group) => group.ids.length > 0);
  return { ...view, forgotten: left.length ? { ...view.forgotten, count: left.length, ids: left, groups } : NO_FORGOTTEN };
}

const privacy = 'Only you can see these notes in the app. Whoever runs the AI server can read them.';

export function MemorySkeleton({ assistantName, isDemo }: { assistantName?: string; isDemo: boolean }) {
  return (
    <Card id="assistant-memory" title={assistantName ? `What ${assistantName} knows about you` : <Bone className="h-5 w-48 max-w-full" />}
      description={privacy} icon={<BookHeart />}>
      <Bone className="mb-1.5 h-4 w-24" />
      <SkeletonRows label="Loading what it remembers" action={!isDemo} className="-mx-4 lg:-mx-5" />
    </Card>
  );
}

type Props = {
  assistantName: string;
  canWrite: boolean;
  isDemo: boolean;
  onOpenSettings: () => void;
};

/**
 * "What <name> knows about you": everything the app holds as the assistant's
 * memory of this person (the app is its only memory), grouped, each note with
 * Forget (at once) and Forget everything behind a confirm. What was forgotten
 * in the last day comes from the server, so "N forgotten. Undo" survives a
 * reload and a second Forget, overall and per group. Only the person sees it;
 * never an Owner.
 */
export function AssistantMemoryCard(props: Props) {
  const { access, teamMemberId } = useAuth();
  const memberId = props.isDemo ? 'demo' : teamMemberId;
  if (!memberId || (!props.isDemo && (access?.status !== 'active' || access.member_id !== memberId))) return null;
  return <Memory key={memberId} {...props} memberId={memberId} />;
}

function Memory({ assistantName, canWrite, isDemo, onOpenSettings, memberId }: Props & { memberId: string }) {
  const read = assistantMemoryRead(isDemo, memberId);
  const { data, loading, failed, reload } = useRead(read);
  const [busy, setBusy] = useState(false);
  const [confirmAll, setConfirmAll] = useState(false);

  if (loading && !data) return <MemorySkeleton assistantName={assistantName} isDemo={isDemo} />;
  const groups = data?.groups ?? [];
  const shown = groups.reduce((sum, group) => sum + group.entries.length, 0);
  const forgotten = data?.forgotten ?? NO_FORGOTTEN;
  const perGroup = forgotten.groups.length > 1;
  const forgottenIn = new Map(forgotten.groups.map((group) => [group.key, group.ids]));
  const keys = (Object.keys(MEMORY_GROUP_LABELS) as GroupKey[])
    .filter((key) => groups.some((group) => group.key === key) || (perGroup && forgottenIn.has(key)));

  const change = async (optimistic: (view: View) => View, call: () => Promise<unknown>, failure: string) => {
    setBusy(true);
    try {
      await changeAssistantMemory(read, optimistic, call);
    } catch (error) {
      if (!peekRead(read)) return;
      invalidateTables(['project_context']);
      toast('error', error instanceof Error ? error.message : failure);
    } finally {
      setBusy(false);
    }
  };

  const forget = (body: { entry_ids: string[] } | { all: true }) => change(
    (view) => withForgotten(view, 'entry_ids' in body ? body.entry_ids : view.groups.flatMap((group) => group.entries.map((entry) => entry.id))),
    () => forgetCall(body), 'Could not forget that. Try again.');
  const bringBack = (ids: string[]) => change((view) => withoutForgotten(view, ids), () => restoreCall(ids), 'Could not bring it back. Try again.');
  const settings = data?.remembering === false
    ? <Button variant="secondary" size="sm" onClick={onOpenSettings}>Open settings</Button>
    : undefined;
  const until = forgotten.gone_at ? `Undo works until ${formatFull(forgotten.gone_at)}.` : '';

  return (
    <Card
      id="assistant-memory"
      title={`What ${assistantName} knows about you`}
      icon={<BookHeart size={16} />}
      description={privacy}
      action={shown > 0 && !isDemo ? (
        <Button size="sm" variant="ghost" onClick={() => setConfirmAll(true)} disabled={busy}>Forget everything</Button>
      ) : undefined}
    >
      {data?.remembering === false && shown > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <p className="text-xs text-zinc-400">Remember things for me is off. Your assistant won’t use these notes until you turn it on.</p>
          {settings}
        </div>
      )}
      {forgotten.count > 0 && !isDemo && (
        <UndoLine className="mb-3" onUndo={() => void bringBack(forgotten.ids)} busy={busy}>
          {notes(forgotten.count)} forgotten. <span className="text-zinc-500">{until}</span>
        </UndoLine>
      )}
      {failed && !data ? (
        <EmptyState variant="error" title="Couldn't load what it remembers" description="Check your connection and try again." onRetry={reload} compact />
      ) : shown === 0 ? (
        <EmptyState
          compact
          icon={<BookHeart />}
          title="It doesn't remember anything about you yet"
          description={data?.remembering && !canWrite
            ? 'New notes will appear here when your assistant can save them.'
            : data?.remembering
            ? `Tell ${assistantName} what to remember, like "Remember that I prefer short updates".`
            : 'Turn on Remember things for me in Abilities, then tell your assistant what to remember.'}
          action={settings}
        />
      ) : (
        <div className="space-y-4">
          {keys.map((key) => {
            const entries = groups.find((group) => group.key === key)?.entries ?? [];
            const gone = perGroup ? forgottenIn.get(key) ?? [] : [];
            return (
              <div key={key}>
                <GroupLabel>{MEMORY_GROUP_LABELS[key]}</GroupLabel>
                {gone.length > 0 && (
                  <UndoLine className="mt-1" onUndo={() => void bringBack(gone)} busy={busy}>{notes(gone.length)} forgotten here.</UndoLine>
                )}
                {entries.length > 0 && (
                  <ul className="mt-1 divide-y divide-white/[0.04]">
                    {entries.map((entry) => (
                      <li key={entry.id} className="flex items-start gap-3 py-2.5">
                        <div className="min-w-0 flex-1">
                          <p className="whitespace-pre-wrap break-words text-sm text-zinc-200">{entry.content}</p>
                          <p className="mt-0.5 text-[11px] text-zinc-500" title={formatFull(entry.updated_at)}>
                            {entry.written_by === 'assistant' ? `Saved by ${assistantName}` : 'Added by you'} · {formatAgo(entry.updated_at, { midSentence: false })}
                          </p>
                        </div>
                        {!isDemo && (
                          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void forget({ entry_ids: [entry.id] })}
                            aria-label={`Forget: ${entry.content.slice(0, 60)}`}>
                            Forget
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}
      <ConfirmDialog
        isOpen={confirmAll}
        onClose={() => setConfirmAll(false)}
        onConfirm={() => { setConfirmAll(false); void forget({ all: true }); }}
        title="Forget everything?"
        message={`${assistantName} forgets all ${shown} ${shown === 1 ? 'note' : 'notes'} about you. You can undo this for a day, then they are gone for good.`}
        confirmLabel="Forget everything"
      />
    </Card>
  );
}

