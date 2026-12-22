'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { ProfileRows } from './ProfileLayout';
import { AutoSave } from '@/components/ui/AutoSave';
import { profileDraftSchema, type ProfileSave, type ProfileView } from '@/lib/agent-personalization';
import { fieldErrorsFrom, WorkspaceApiError } from '@/lib/agent-workspace';
import { afterSave, hasChanges, startEditing } from './editor-state';
import { EmailCard, IdentityCard, PersonalityCard } from './ProfileFields';
import { ProfilePreview } from './ProfilePreview';

type Props = {
  view: ProfileView;
  checking?: boolean;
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

function ProfileForm({ view, checking, onSave, onDirtyChange, onReload, isDemo, allowEmail }: Props) {
  const [state, setState] = useState(() => startEditing(view));
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ message: string; conflict: boolean; fields: Record<string, string> }>();
  const available = useRef(false);
  const latest = useRef(state);
  useLayoutEffect(() => { latest.current = state; }, [state]);
  // Blobs serialize as {}, including when a failed upload is replaced.
  const [pictureVersion, setPictureVersion] = useState(0);
  const { draft, picture, base } = state;
  // If access changes mid-edit, keep the other fields and discard only the hidden edits.
  if (!checking && !allowEmail) {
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
    available.current = !checking;
    return () => { available.current = false; };
  }, [checking]);
  useLayoutEffect(() => { onDirtyChange(dirty || saving); }, [dirty, saving, onDirtyChange]);

  function clearError() {
    if (failure && !failure.conflict) setFailure(undefined);
  }

  async function save() {
    if (checking || !view.can_edit || isDemo || saving || !dirty || blocked) return false;
    setSaving(true);
    setFailure(undefined);
    try {
      const body: ProfileSave = { revision: base.revision, draft };
      if (picture !== undefined) body.picture = picture ? await pictureData(picture) : null;
      if (!available.current || latest.current !== state) return false;
      const saved = await onSave(body);
      setState((current) => afterSave(current, state, saved));
    } catch (error) {
      const conflict = error instanceof WorkspaceApiError && error.status === 409;
      const message = conflict ? 'This profile changed elsewhere. Copy any edits you need, then discard and reload.'
        : error instanceof Error ? error.message : 'Could not save the profile. Try again.';
      if (conflict || latest.current === state) {
        setFailure({ conflict, message, fields: fieldErrorsFrom(error) });
      }
      return false;
    } finally {
      // Activity can temporarily disconnect effects while access is rechecked.
      setSaving(false);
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
    <div className="space-y-6" hidden={checking}>
      {!checking && <ProfileRows
        identity={<IdentityCard {...fields} isDemo={isDemo} picture={picture} onPicture={(next) => {
          clearError();
          setPictureVersion((version) => version + 1);
          setState((current) => ({ ...current, picture: next }));
        }} />}
        personality={view.can_edit_style && <PersonalityCard {...fields} />}
        email={view.can_edit_style && allowEmail && <EmailCard {...fields} />}
        preview={view.can_edit_style && (
          <ProfilePreview key={String(allowEmail)} allowEmail={allowEmail} view={view} draft={draft} blocked={blocked} isDemo={isDemo} />
        )}
      />}
      <AutoSave value={{ draft, pictureVersion }} paused={checking} dirty={dirty || !!conflict} saving={saving} disabled={blocked || isDemo || !view.can_edit}
        onSave={save} onDiscard={discard} discardLabel={conflict ? 'Discard and reload' : 'Discard'}
        message={conflict ? 'This profile changed elsewhere. Copy any edits you need, then discard and reload.'
          : isDemo ? 'Demo only' : failure?.message} />
    </div>
  );
}
