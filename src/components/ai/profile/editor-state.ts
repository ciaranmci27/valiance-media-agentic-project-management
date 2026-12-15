import type { ProfileDraft, ProfileView } from '@/lib/agent-personalization';

export type EditorState = {
  base: ProfileView;
  draft: ProfileDraft;
  picture?: Blob | null;
};

export function startEditing(base: ProfileView): EditorState {
  return { base, draft: base.draft };
}

function keys(draft: ProfileDraft) {
  return Object.keys(draft) as (keyof ProfileDraft)[];
}

export function hasChanges({ base, draft, picture }: EditorState) {
  return !!picture || (picture === null && !!base.avatar_url)
    || keys(draft).some((key) => draft[key] !== base.draft[key]);
}

// Accept server formatting only for values that still match what we sent.
export function afterSave(current: EditorState, submitted: EditorState, saved: ProfileView): EditorState {
  const next = startEditing(saved);
  const edited = keys(current.draft).filter((key) => current.draft[key] !== submitted.draft[key]);
  if (edited.length) {
    next.draft = { ...saved.draft, ...Object.fromEntries(edited.map((key) => [key, current.draft[key]])) };
  }
  if (current.picture !== submitted.picture) next.picture = current.picture;
  return next;
}
