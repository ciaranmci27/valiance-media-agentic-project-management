'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { CardRow } from '@/components/ui/Card';
import { SaveBar } from '@/components/ui/SaveBar';
import { toast } from '@/components/ui/Toast';
import { profileDraftSchema, type ProfileSave, type ProfileView } from '@/lib/agent-personalization';
import { fieldErrorsFrom, WorkspaceApiError } from '@/lib/agent-workspace';
import { afterSave, hasChanges, startEditing } from './editor-state';
import { EmailCard, IdentityCard, PersonalityCard } from './ProfileFields';
import { ProfilePreview } from './ProfilePreview';

type Props = {
  view: ProfileView;
  onSave: (body: ProfileSave) => Promise<ProfileView>;
  onDirtyChange: (dirty: boolean) => void;
  onReload: () => void;
  isDemo: boolean;
  allowEmail: boolean;
};

function pictureData(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the photo. Choose it again.'));
    reader.readAsDataURL(blob);
  });
}

export function ProfileEditor(props: Props) {
  const { agent_id, can_edit, can_edit_style, can_edit_timezone } = props.view;
  return <ProfileForm key={[agent_id, can_edit, can_edit_style, can_edit_timezone, props.isDemo].join('/')} {...props} />;
}

function ProfileForm({ view, onSave, onDirtyChange, onReload, isDemo, allowEmail }: Props) {
  const [state, setState] = useState(() => startEditing(view));
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ message: string; conflict: boolean; fields: Record<string, string> }>();
  const mounted = useRef(false);
  const { draft, picture, base } = state;
  // If access changes mid-edit, keep the other fields and discard only the hidden edits.
  if (!allowEmail) {
    const { emailTone, emailLength, greeting, signature, avoid, example } = base.draft;
    const saved = { emailTone, emailLength, greeting, signature, avoid, example };
    if (Object.entries(saved).some(([key, value]) => draft[key as keyof typeof saved] !== value)) {
      setState({ ...state, draft: { ...draft, ...saved } });
    }
  }
  const dirty = hasChanges(state);
  const changedElsewhere = view.revision !== base.revision && !saving;
  if (changedElsewhere && !dirty) setState(startEditing(view));
  const conflict = changedElsewhere || failure?.conflict;
  const checked = profileDraftSchema.safeParse(draft);
  const errors: Record<string, string> = { ...failure?.fields };
  if (!checked.success) {
    for (const issue of checked.error.issues) errors[String(issue.path[0])] = issue.message;
  }
  if (view.personal && draft.name.length > 60) errors.name = 'Keep the name to 60 characters.';
  const blocked = !!conflict || Object.keys(errors).length > 0;

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useLayoutEffect(() => { onDirtyChange(dirty || saving); }, [dirty, saving, onDirtyChange]);

  function clearError() {
    if (failure && !failure.conflict) setFailure(undefined);
  }

  async function save() {
    if (!view.can_edit || isDemo || saving || !dirty || blocked) return;
    setSaving(true);
    setFailure(undefined);
    try {
      const body: ProfileSave = { revision: base.revision, draft };
      if (picture !== undefined) body.picture = picture ? await pictureData(picture) : null;
      if (!mounted.current) return;
      const saved = await onSave(body);
      if (!mounted.current) return;
      setState((current) => afterSave(current, state, saved));
      toast('success', 'Profile saved');
    } catch (error) {
      if (!mounted.current) return;
      const conflict = error instanceof WorkspaceApiError && error.status === 409;
      const message = conflict ? 'This profile changed elsewhere. Copy any edits you need, then discard and reload.'
        : error instanceof Error ? error.message : 'Could not save the profile. Try again.';
      setFailure({ conflict, message, fields: fieldErrorsFrom(error) });
      toast('error', message);
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  function discard() {
    setFailure(undefined);
    setState(startEditing(view));
    if (conflict) onReload();
  }

  const fields = {
    view, draft, errors,
    set(values: Partial<typeof draft>) {
      clearError();
      setState((current) => ({ ...current, draft: { ...current.draft, ...values } }));
    },
  };
  return (
    <div className="space-y-6">
      <CardRow className={view.can_edit_style ? 'lg:grid-cols-2' : ''}>
        <IdentityCard {...fields} isDemo={isDemo} picture={picture} onPicture={(next) => {
          clearError();
          setState((current) => ({ ...current, picture: next }));
        }} />
        {view.can_edit_style && <PersonalityCard {...fields} />}
      </CardRow>
      {view.can_edit_style && (
        <CardRow className={allowEmail ? 'lg:grid-cols-2' : ''}>
          {allowEmail && <EmailCard {...fields} />}
          <ProfilePreview key={String(allowEmail)} allowEmail={allowEmail} view={view} draft={draft} blocked={blocked} isDemo={isDemo} />
        </CardRow>
      )}
      {(conflict || failure) && (
        <p role="alert" className="text-sm text-red-300">
          {conflict ? 'This profile changed elsewhere. Copy any edits you need, then discard and reload.' : failure?.message}
        </p>
      )}
      <SaveBar dirty={dirty} saving={saving} disabled={blocked || isDemo || !view.can_edit}
        onSave={save} onDiscard={discard} discardLabel={conflict ? 'Discard and reload' : 'Discard'}
        message={conflict ? 'Profile changed elsewhere' : isDemo ? 'Demo only' : blocked ? 'Check highlighted fields' : 'Unsaved changes'} />
    </div>
  );
}
