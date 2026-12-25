'use client';

import { useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { initialColors } from '@/components/ai/profile/ProfileLayout';
import { AVATAR_TONE_BG } from '@/components/ui/Avatar';
import { AvatarUpload } from '@/components/ui/AvatarUpload';
import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { StepFrame } from '@/components/welcome/StepFrame';
import type { MyAssistantView } from '@/lib/assistant';
import { ASSISTANT_VS_COMPANY } from '@/lib/assistant-setup';
import { useAuth } from '@/lib/auth-context';
import { useRead } from '@/lib/query-cache';
import { personalizationRead } from '@/lib/reads';
import type { NameEdit } from './save-name';

const NAME_MAX = 60;

/** Step 1: its name and picture. What it is called now is known already, so the step never waits to show. */
export function NameStep({ assistant, isDemo, onNext }: {
  assistant: NonNullable<MyAssistantView['assistant']>;
  isDemo: boolean;
  /** With what they changed, if anything: it saves while the next step shows. */
  onNext: (edit?: NameEdit) => void;
}) {
  const { access, teamMemberId } = useAuth();
  const read = teamMemberId && !isDemo ? personalizationRead(assistant.id, `${teamMemberId}/${access?.role}`) : null;
  const { data: profile } = useRead(read);
  const [edits, setEdits] = useState<{ name?: string; color?: number | null }>({});
  /** A new photo, null to remove it, undefined to leave it. */
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>();
  const [nameError, setNameError] = useState<string>();
  const photoUrl = photo?.url;
  useEffect(() => () => { if (photoUrl) URL.revokeObjectURL(photoUrl); }, [photoUrl]);

  const name = edits.name ?? profile?.draft.name ?? assistant.name;
  const color = edits.color === undefined ? profile?.draft.color ?? assistant.avatar_tone ?? null : edits.color;
  const saved = profile?.avatar_url ?? assistant.avatar_url ?? null;
  const picture = photo === undefined ? saved ?? undefined : photo?.url;
  // Whether they may change it arrives a moment later; it is their own, so nearly always yes.
  const editable = profile === undefined || !!profile?.can_edit;

  const submit = () => {
    const next = name.trim();
    if (!next) { setNameError('Give it a name.'); return; }
    const before = profile?.draft ?? { name: assistant.name, color: assistant.avatar_tone ?? null };
    const changed = editable && !isDemo && (next !== before.name || color !== before.color || photo !== undefined);
    onNext(changed ? { name: next, color, photo: photo && photo.blob } : undefined);
  };

  return (
    <StepFrame title="Name your assistant" description={ASSISTANT_VS_COMPANY} onSubmit={submit}>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center gap-2">
          <AvatarUpload key={editable ? 'edit' : 'view'} name={name || assistant.name} tone={color} currentSrc={picture} size="md"
            onCropped={blob => setPhoto({ blob, url: URL.createObjectURL(blob) })}
            chooseLabel={editable && !isDemo ? picture ? 'Change photo' : 'Upload photo' : undefined} />
          {picture && editable && !isDemo && <Button type="button" variant="ghost" size="sm" onClick={() => setPhoto(null)}>Remove photo</Button>}
        </div>
        <div className="max-w-md">
          <TextInput label="Name" value={name} maxLength={NAME_MAX} disabled={!editable} autoComplete="off" error={nameError}
            onChange={value => { setEdits(all => ({ ...all, name: value })); setNameError(undefined); }} />
        </div>
        {!picture && editable && (
          <fieldset>
            <legend className="mb-2 text-xs font-medium text-zinc-400">Color</legend>
            <div className="flex flex-wrap gap-2">
              {initialColors.map((label, i) => (
                <button key={label} type="button" aria-label={label} aria-pressed={color === i + 1}
                  onClick={() => setEdits(all => ({ ...all, color: i + 1 }))}
                  className={`flex h-8 w-8 items-center justify-center rounded-full ${AVATAR_TONE_BG[i + 1]} transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface)]`}>
                  {color === i + 1 && <Check size={16} aria-hidden className="text-white" />}
                </button>
              ))}
            </div>
          </fieldset>
        )}
      </div>
    </StepFrame>
  );
}
