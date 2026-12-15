'use client';

import { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, Mail, MessagesSquare, UserRound } from 'lucide-react';
import { Avatar, AVATAR_TONE_BG } from '@/components/ui/Avatar';
import { AvatarUpload } from '@/components/ui/AvatarUpload';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Select } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { applyProfilePreset, type ProfileDraft, type ProfileView } from '@/lib/agent-personalization';
import { roleLabel, roleSuggestions } from '@/lib/agents-ui';
import { useRead } from '@/lib/query-cache';
import { agentRolesRead } from '@/lib/reads';
import { timeZoneChoices, timeZoneKeywords } from '@/lib/time-zone-labels';

type Fields = {
  view: ProfileView;
  draft: ProfileDraft;
  set: (values: Partial<ProfileDraft>) => void;
  errors: Record<string, string>;
};

function Picture({ picture, src, change, name, color, disabled }: {
  picture?: Blob | null;
  src: string | null;
  change: (value: Blob | null) => void;
  name: string;
  color: number | null;
  disabled: boolean;
}) {
  const [local, setLocal] = useState<string>();
  const previewUrl = picture ? local : undefined;
  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);
  const currentSrc = picture === undefined ? src || undefined : previewUrl;
  if (disabled) return <Avatar name={name} tone={color} src={currentSrc} size="lg" />;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <AvatarUpload name={name} tone={color} currentSrc={currentSrc} size="md" onCropped={(blob) => {
          setLocal(URL.createObjectURL(blob));
          change(blob);
        }}
        chooseLabel={currentSrc ? 'Change photo' : 'Upload photo'} />
      {currentSrc && <Button type="button" variant="ghost" size="sm" onClick={() => change(null)}>Remove photo</Button>}
    </div>
  );
}

const colors = ['Teal', 'Purple', 'Green', 'Orange', 'Blue', 'Pink', 'Olive', 'Red'];

export function IdentityCard({ view, draft, set, errors, picture, onPicture, isDemo }: Fields & {
  picture?: Blob | null;
  onPicture: (picture: Blob | null) => void;
  isDemo: boolean;
}) {
  const disabled = !view.can_edit;
  const [now] = useState(Date.now);
  const [showRoles, setShowRoles] = useState(false);
  const roles = useRead(!view.personal && showRoles && !disabled ? agentRolesRead(isDemo) : null);
  const suggestions = roleSuggestions(draft.role, roles.data ?? []);
  const zones = useMemo(() => timeZoneChoices(now, draft.timezone).map((choice) => ({
    value: choice.id,
    label: choice.label,
    detail: [choice.longName, choice.region].filter(Boolean).join(' · ') || undefined,
    keywords: timeZoneKeywords(choice),
  })), [draft.timezone, now]);
  return (
    <Card title="Identity" icon={<UserRound />} fill
      description={isDemo ? 'Try changes here. Saving is off in the demo.'
        : disabled ? 'You can view this profile. Only an editor can change it.'
        : 'Your team can see the name and title. Anyone with the photo link can view it.'}>
      <div className={view.can_edit_style ? 'space-y-3' : 'grid gap-3 lg:grid-cols-2'}>
        <Picture picture={picture} src={view.avatar_url} name={draft.name} color={draft.color} disabled={disabled} change={onPicture} />
        {view.can_edit_style && (
          <fieldset disabled={disabled}>
            <legend className="mb-2 text-xs font-medium text-zinc-400">Initials color</legend>
            <div className="flex flex-wrap gap-2">
              {colors.map((label, i) => (
                <button key={label} type="button" aria-label={label} aria-pressed={draft.color === i + 1}
                  onClick={() => set({ color: i + 1 })}
                  className={`flex h-8 w-8 items-center justify-center rounded-full ${AVATAR_TONE_BG[i + 1]} transition-transform enabled:hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface)]`}>
                  {draft.color === i + 1 && <Check size={16} aria-hidden className="text-white" />}
                </button>
              ))}
              <Button type="button" variant="ghost" size="sm" aria-pressed={draft.color === null}
                icon={draft.color === null ? <Check size={14} aria-hidden /> : undefined} onClick={() => set({ color: null })}>Auto</Button>
            </div>
          </fieldset>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <TextInput label="Name" value={draft.name} maxLength={view.personal ? 60 : 80} disabled={disabled}
            error={errors.name} onChange={(name) => set({ name })} />
          <TextInput label="Title" value={draft.title} maxLength={80} disabled={disabled}
            placeholder="Research assistant" error={errors.title} onChange={(title) => set({ title })} />
        </div>
        <div className={view.personal ? '' : 'grid gap-3 sm:grid-cols-2'}>
          {!view.personal && (
            <div onFocus={() => setShowRoles(true)}>
              <TextInput label="Role" value={draft.role} maxLength={40} disabled={disabled}
                placeholder="Research" error={errors.role} onChange={(role) => set({ role })} />
              {suggestions.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1" aria-label="Roles in use">
                  {suggestions.map((role) => <Button key={role} type="button" size="sm" variant="ghost"
                    onClick={() => set({ role })}>{roleLabel(role)}</Button>)}
                </div>
              )}
            </div>
          )}
          <Select visibleLabel="Time zone" searchable value={draft.timezone} options={zones}
            disabled={disabled || !view.can_edit_timezone} error={errors.timezone} onChange={(timezone) => set({ timezone })}
            description={view.personal && view.can_edit_style ? 'Follows your account time zone.' : undefined} />
        </div>
        {view.can_edit_style && (
          <p className="text-xs leading-relaxed text-zinc-400">
            {view.personal ? 'Workspace Owners can see your preferences. Memory and chats are private in the app. Whoever runs the AI server can read both.'
              : 'The team can see the purpose. Managers can see the writing preferences. Leave out secrets.'}
          </p>
        )}
        {view.can_edit_style && <Textarea label="Purpose" value={draft.purpose} maxLength={2000} rows={3}
          disabled={disabled} placeholder="Keep projects moving and flag deadlines at risk" error={errors.purpose}
          onChange={(purpose) => set({ purpose })} />}
      </div>
    </Card>
  );
}

const tones = [
  { value: 'warm', label: 'Warm' }, { value: 'professional', label: 'Professional' },
  { value: 'analytical', label: 'Analytical' }, { value: 'casual', label: 'Casual' }, { value: 'formal', label: 'Formal' },
];
const lengths = [
  { value: 'short', label: 'Short' }, { value: 'balanced', label: 'Balanced' }, { value: 'detailed', label: 'Detailed' },
];
const match = { value: 'match', label: 'Match chat' };

export function PersonalityCard({ view, draft, set, errors }: Fields) {
  const disabled = !view.can_edit;
  const [expanded, setExpanded] = useState(false);
  const showDetails = expanded || !!(errors.initiative || errors.decisions);
  return (
    <Card title="Personality and chat" icon={<MessagesSquare />} fill
      description="A preset sets your tone, length and approach. Permissions and approvals stay the same.">
      <div className="space-y-3">
        {view.preview.delivery && <p className="text-xs leading-relaxed text-zinc-400">{view.preview.delivery}</p>}
        <Select label="Preset" disabled={disabled} value={draft.preset} options={[
          { value: 'executive', label: 'Executive assistant', detail: 'Brief, professional recommendations' },
          { value: 'chief', label: 'Chief of staff', detail: 'Analytical, flags blockers early' },
          { value: 'organizer', label: 'Personal organizer', detail: 'Warm, concise reminders' },
          { value: 'creative', label: 'Creative partner', detail: 'Casual, detailed ideas' },
          { value: 'custom', label: 'Custom', detail: 'Keep your own choices' },
        ]} onChange={(preset) => set(applyProfilePreset(draft, preset as ProfileDraft['preset']))} />
        <div className="grid gap-3 sm:grid-cols-2">
          <Select label="Chat tone" disabled={disabled} value={draft.tone} options={tones}
            onChange={(tone) => set({ tone: tone as ProfileDraft['tone'], preset: 'custom' })} />
          <Select label="Reply length" disabled={disabled} value={draft.length} options={lengths}
            onChange={(length) => set({ length: length as ProfileDraft['length'], preset: 'custom' })} />
        </div>
        <Textarea label="Working preferences" value={draft.note} onChange={(note) => set({ note })} rows={3}
          error={errors.note} disabled={disabled} placeholder="Lead with the answer. Put deadlines first." maxLength={1000} />
        <Button type="button" variant="ghost" size="sm" aria-expanded={showDetails} onClick={() => setExpanded(!expanded)}
          icon={<ChevronDown size={14} className={showDetails ? 'rotate-180' : ''} />}>Advanced chat settings</Button>
        {showDetails && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Select label="Initiative" disabled={disabled} value={draft.initiative} options={[
              { value: 'respond', label: 'Focus on my request' },
              { value: 'suggest', label: 'Suggest next steps' },
              { value: 'proactive', label: 'Flag blockers and deadlines early' },
            ]} onChange={(initiative) => set({ initiative: initiative as ProfileDraft['initiative'], preset: 'custom' })} />
            <Select label="Decisions" disabled={disabled} value={draft.decisions} options={[
              { value: 'ask', label: 'Ask about important choices' },
              { value: 'recommend', label: 'Recommend a direction' },
              { value: 'act', label: 'Proceed when already authorized' },
            ]} onChange={(decisions) => set({ decisions: decisions as ProfileDraft['decisions'], preset: 'custom' })} />
          </div>
        )}
      </div>
    </Card>
  );
}

export function EmailCard({ view, draft, set, errors }: Fields) {
  const disabled = !view.can_edit;
  const [expanded, setExpanded] = useState(false);
  const showDetails = expanded || !!(errors.greeting || errors.signature || errors.example);
  return (
    <Card title="External email" icon={<Mail />} fill description="Choose how email drafts sound when writing to other people.">
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Select label="Email tone" value={draft.emailTone} options={[match, ...tones]} disabled={disabled}
            onChange={(emailTone) => set({ emailTone: emailTone as ProfileDraft['emailTone'] })} />
          <Select label="Email length" value={draft.emailLength} options={[match, ...lengths]} disabled={disabled}
            onChange={(emailLength) => set({ emailLength: emailLength as ProfileDraft['emailLength'] })} />
        </div>
        <Textarea label="Phrases to avoid" value={draft.avoid} maxLength={300} rows={2} disabled={disabled}
          description="Separate phrases with commas or new lines." placeholder="Just checking in, circling back"
          error={errors.avoid} onChange={(avoid) => set({ avoid })} />
        <Button type="button" variant="ghost" size="sm" aria-expanded={showDetails} onClick={() => setExpanded(!expanded)}
          icon={<ChevronDown size={14} className={showDetails ? 'rotate-180' : ''} />}>Sign-off and writing sample</Button>
        {showDetails && (
          <div className="space-y-3">
            <TextInput label="Greeting" value={draft.greeting} maxLength={100} placeholder="Hi Sam," disabled={disabled}
              error={errors.greeting} onChange={(greeting) => set({ greeting })} />
            <Textarea label="Sign-off" value={draft.signature} maxLength={240} rows={2} placeholder="Best," disabled={disabled}
              error={errors.signature} onChange={(signature) => set({ signature })} />
            <Textarea label="Writing sample" value={draft.example} maxLength={400} rows={3} disabled={disabled}
              description="Remove client names and private details before pasting an example."
              placeholder="Paste a short example" error={errors.example} onChange={(example) => set({ example })} />
          </div>
        )}
      </div>
    </Card>
  );
}
