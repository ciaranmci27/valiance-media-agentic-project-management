'use client';

import { useState } from 'react';

type CommentDraft = {
  id?: string;
  memberId?: string | null;
  original?: string;
  text: string;
  status: 'editing' | 'saving' | 'failed';
};

const empty: CommentDraft = { text: '', status: 'editing' };

/** Keep replies and corrections with their task while the panel changes tasks.
 * Late completions only affect the exact submission that started the write. */
export function useCommentDraft(taskId: string | undefined, memberId: string | null | undefined) {
  const key = JSON.stringify([memberId, taskId]);
  const [drafts, setDrafts] = useState<Record<string, CommentDraft>>({});
  const draft = drafts[key] ?? empty;
  // A confirmed discard clears even edits hidden by a subtask.
  const dirty = Object.values(drafts).some((item) =>
    item.memberId === memberId && (item.status !== 'editing' || item.text !== (item.original ?? '')));
  const change = (text: string, id?: string) => {
    const original = id ? text : draft.original;
    setDrafts((current) => ({ ...current, [key]: { memberId, id: id ?? draft.id, original, text, status: 'editing' } }));
  };
  const discard = () => setDrafts((current) => ({ ...current, [key]: empty }));

  const save = async (write: (text: string) => Promise<boolean>) => {
    if (!draft.text.trim() || draft.status === 'saving') return;
    const submitted: CommentDraft = { ...draft, status: 'saving' };
    setDrafts((current) => ({ ...current, [key]: submitted }));
    const saved = await write(submitted.text.trim()).catch(() => false);
    const result: CommentDraft = saved ? empty : { ...submitted, status: 'failed' };
    setDrafts((current) => current[key] === submitted ? { ...current, [key]: result } : current);
  };

  return { ...draft, dirty, change, discard, discardAll: () => setDrafts({}), save, saving: draft.status === 'saving', failed: draft.status === 'failed' };
}

/** The peek host keeps these across Back, dock changes and unavailable tasks.
 * A full task page owns its own drafts. Neither writes to browser storage. */
export function useTaskDrafts(taskId: string | undefined, memberId: string | null) {
  const reply = useCommentDraft(taskId, memberId);
  const edit = useCommentDraft(taskId, memberId);
  return {
    reply, edit,
    discardAll() {
      reply.discardAll();
      edit.discardAll();
    },
  };
}
