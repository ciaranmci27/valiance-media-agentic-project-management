'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { INBOX_PLAN_KIND, INBOX_ITEMS_PATCHED_EVENT, announceInboxChange, patchThreadItems, type InboxItemsPatched, type PlanItemPatch } from '@/lib/communications/inbox-client';
import { useOutboxEntries } from '@/lib/action-outbox';
import { answerSeq, loadRead, peekReadBase, setReadData, useOptimisticVersion, withOptimistic } from '@/lib/query-cache';
import { inboxThreadRead } from '@/lib/reads';
import { changeThread } from '@/lib/communications/inbox-actions';
import type { ThreadChange } from '@/lib/communications/inbox-optimistic';
import type { InboxThreadDetail } from '@/lib/communications/inbox-types';
import { toast } from '@/components/ui/Toast';
import { useInboxUpdates } from '../use-inbox-updates';

/** While a reply is being written the conversation is read again this often, for this long at most. */
const DRAFT_LOOK_MS = 8000;
const DRAFT_LOOK_FOR_MS = 10 * 60_000;

export type ChangeNow = <T>(change: ThreadChange, write: () => Promise<T>, failed: string) => Promise<{ ok: true; value: T } | { ok: false }>;

/**
 * The open conversation: read through the cache (one pointed at in the list
 * paints at once), kept fresh quietly, with the person's own changes still on
 * their way laid over what the server last said.
 */
export function useThread(threadId: string, isDemo: boolean, onMissing?: () => void): {
  detail: InboxThreadDetail | null;
  error: string;
  /** Reads it again; silent keeps what shows, and says nothing when it fails. */
  load: (silent?: boolean) => Promise<void>;
  changeNow: ChangeNow;
} {
  const [loaded, setLoaded] = useState<InboxThreadDetail | null>(() => peekReadBase(inboxThreadRead(threadId, isDemo)) ?? null);
  // When it was read: a change whose write was in before then is already in it, so it is not laid over it again.
  const [loadedSeq, setLoadedSeq] = useState<number | undefined>(() => answerSeq(loaded));
  const [error, setError] = useState('');
  const optimisticVersion = useOptimisticVersion();
  const outbox = useOutboxEntries();
  const detail = useMemo(() => {
    if (!loaded) return null;
    const now = withOptimistic(inboxThreadRead(loaded.id, isDemo).key, loaded, loadedSeq);
    const patches: PlanItemPatch[] = [];
    for (const entry of outbox) {
      if (entry.kind !== INBOX_PLAN_KIND || entry.state === 'failed' || entry.scope !== now.id || !entry.patch) continue;
      for (const [id, fields] of Object.entries(entry.patch)) patches.push({ ...fields, id } as PlanItemPatch);
    }
    return patchThreadItems(now, patches);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- optimisticVersion: a change laid on or taken off
  }, [loaded, loadedSeq, isDemo, optimisticVersion, outbox]);
  const detailRef = useRef(detail);
  useEffect(() => { detailRef.current = detail; });
  useEffect(() => {
    if (loaded) setReadData(inboxThreadRead(loaded.id, isDemo), () => loaded);
  }, [loaded, isDemo]);

  // Only the newest request may write: a slow answer never overwrites a newer one.
  const requests = useRef(0);
  // Held in a ref so a parent's new callback never reads the conversation again.
  const onMissingRef = useRef(onMissing);
  useEffect(() => { onMissingRef.current = onMissing; }, [onMissing]);
  const load = useCallback(async (silent = false) => {
    const request = ++requests.current;
    if (!silent) setError('');
    try {
      const next = await loadRead(inboxThreadRead(threadId, isDemo), { force: silent });
      if (requests.current !== request) return;
      setLoaded(next);
      setLoadedSeq(answerSeq(next));
      setError('');
    } catch (err) {
      if (requests.current !== request) return;
      const message = err instanceof Error ? err.message : 'Could not open this email';
      if (/not found/i.test(message) && onMissingRef.current) {
        toast('info', 'That email is no longer available');
        onMissingRef.current();
        return;
      }
      if (!silent) setError(message);
    }
  }, [threadId, isDemo]);
  useEffect(() => {
    const latest = requests;
    void load();
    // Answers that land after it closed are dropped.
    return () => { latest.current++; };
  }, [load]);
  // It already read its own changes again; anything else reads it now.
  useInboxUpdates((change) => {
    if (change?.threadId !== threadId) void load(true);
  });
  // A suggestion's answer patches it in place; one quiet read follows a burst of them, for what they changed around it.
  useEffect(() => {
    let timer: number | undefined;
    const onPatched = (event: Event) => {
      const patched = (event as CustomEvent<InboxItemsPatched>).detail;
      if (patched.threadId && patched.threadId !== threadId) return;
      setLoaded((current) => (current ? patchThreadItems(current, patched.items) : current));
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void load(true), 300);
    };
    window.addEventListener(INBOX_ITEMS_PATCHED_EVENT, onPatched);
    return () => {
      window.removeEventListener(INBOX_ITEMS_PATCHED_EVENT, onPatched);
      window.clearTimeout(timer);
    };
  }, [threadId, load]);

  const draft = detail?.reply_draft ?? null;
  const askedAt = draft?.status === 'requested' && !detail?.draft_replies_off ? draft.created_at : null;
  useEffect(() => {
    if (!askedAt) return;
    const timer = window.setInterval(() => {
      if (Date.now() - Date.parse(askedAt) > DRAFT_LOOK_FOR_MS) window.clearInterval(timer);
      else void load(true);
    }, DRAFT_LOOK_MS);
    return () => window.clearInterval(timer);
  }, [askedAt, load]);
  // A reply that comes back, or is copied, changes its row in the list too.
  const draftId = draft?.id ?? null;
  const draftState = draft ? `${draft.status}:${draft.copied_at ?? ''}` : null;
  const seenDraft = useRef<{ id: string | null; state: string | null }>({ id: null, state: null });
  useEffect(() => {
    const before = seenDraft.current;
    seenDraft.current = { id: draftId, state: draftState };
    if (draftId && before.id === draftId && before.state !== draftState) announceInboxChange({ threadId });
  }, [draftId, draftState, threadId]);

  /**
   * A change to it, at once everywhere (here, its row, the counts, the badge);
   * the write runs behind it, and a failure puts everything back and says why.
   */
  const changeNow = useCallback<ChangeNow>(async (change, write, failed) => {
    // From it as shown, so a second action before the first returns starts where the first left it.
    const base = detailRef.current;
    if (!base) return { ok: false };
    try {
      return { ok: true, value: await changeThread(isDemo, base, change, write) };
    } catch (err) {
      toast('error', err instanceof Error && err.message ? err.message : failed);
      return { ok: false };
    }
  }, [isDemo]);

  return { detail, error, load, changeNow };
}
