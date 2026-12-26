'use client';

import { useEffect, useEffectEvent, useId, useState, type FormEvent } from 'react';
import { Copy, ExternalLink, Eye, EyeOff, Loader2, Pencil, Trash2 } from 'lucide-react';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { AvatarGroup } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { MultiSelect } from '@/components/ui/inputs/MultiSelect';
import { PasswordInput } from '@/components/ui/inputs/PasswordInput';
import { Select } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { toast } from '@/components/ui/Toast';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { credentialFieldLabel, isSensitiveKey, type CredentialFieldDef } from '@/lib/credential-fields';
import { safeLinkHref } from '@/lib/security/safe-url';
import { useApp } from '@/lib/store';
import { copyText } from '@/lib/task-copy';
import { formatAgo } from '@/lib/time-format';
import type { CredentialPayload, ProjectCredentialListItem, TeamMember } from '@/lib/types';
import { KEY_TYPE_KEYS, keyFields, keyType } from './key-types';

/** One saved value: hidden until asked for when it is a secret, and one tap to copy either way. */
function KeyValue({ label, value, secret, multiline }: { label: string; value: string; secret: boolean; multiline: boolean }) {
  const [shown, setShown] = useState(!secret);
  const href = !secret && /^https?:\/\//i.test(value) ? safeLinkHref(value) : null;
  return (
    <div className="flex items-start gap-2 px-4 py-3">
      <div className="min-w-0 flex-1">
        <dt className="text-xs text-zinc-400">{label}</dt>
        <dd className={`mt-0.5 text-sm text-zinc-100 ${multiline && shown ? 'max-h-48 overflow-y-auto whitespace-pre-wrap' : ''} ${secret ? 'break-all font-mono' : 'wrap-anywhere'}`}>
          {shown ? value : <span aria-label="Hidden">••••••••••••</span>}
        </dd>
      </div>
      <div className="flex flex-shrink-0 items-center gap-0.5 pt-1.5">
        {secret && <IconButton size="sm" icon={shown ? <EyeOff /> : <Eye />} label={`${shown ? 'Hide' : 'Show'} ${label.toLowerCase()}`} onClick={() => setShown(!shown)} />}
        {href && (
          <a href={href} target="_blank" rel="noopener noreferrer" aria-label={`Open ${label}`}
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
            <ExternalLink size={14} aria-hidden="true" />
          </a>
        )}
        <IconButton size="sm" icon={<Copy />} label={`Copy ${label.toLowerCase()}`} onClick={() => void copyText(value, label)} />
      </div>
    </div>
  );
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id) => b.includes(id));

/**
 * The form for a new key or an edit. A saved secret is never put back in its
 * field: left blank it stays as it is. Only what changed is sent, so an edit
 * made elsewhere meanwhile is not undone.
 */
function KeyForm({ formId, record, saved, people, sharedNow, saving, onSave, onDirty }: {
  formId: string;
  record: ProjectCredentialListItem | null;
  saved: CredentialPayload;
  people: TeamMember[];
  sharedNow: string[];
  saving: boolean;
  onSave: (edit: { label: string; category: string; fields: Record<string, string>; shared: string[] }) => void;
  onDirty: (dirty: boolean) => void;
}) {
  const [label, setLabel] = useState(record?.label ?? '');
  const [category, setCategory] = useState<string>(record?.category ?? 'login');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [shared, setShared] = useState(sharedNow);
  const [noName, setNoName] = useState(false);
  const nameId = useId();
  const type = keyType(category);

  const stored = (key: string) => saved[key] ?? '';
  const valueOf = (def: Pick<CredentialFieldDef, 'key' | 'sensitive'>) => fields[def.key] ?? (def.sensitive ? '' : stored(def.key));
  // Fields of the chosen type only: what was typed under another type is not saved.
  const changedFields = () => Object.fromEntries([...keyFields(category), { key: 'notes', sensitive: false }].flatMap((def) => {
    const value = valueOf(def).trim();
    return (def.sensitive ? value !== '' : value !== stored(def.key)) ? [[def.key, value]] : [];
  }));
  const dirty = label.trim() !== (record?.label ?? '') || (!!record && category !== record.category)
    || Object.keys(changedFields()).length > 0 || !sameSet(shared, sharedNow);
  const tellDirty = useEffectEvent(onDirty);
  useEffect(() => tellDirty(dirty), [dirty]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    if (!label.trim()) {
      setNoName(true);
      document.getElementById(nameId)?.focus();
      return;
    }
    onSave({ label: label.trim(), category, fields: changedFields(), shared });
  };

  const field = (def: CredentialFieldDef) => {
    const kept = !!def.sensitive && stored(def.key) !== '';
    const props = {
      label: def.label, value: valueOf(def), placeholder: kept ? 'Leave blank to keep' : def.placeholder,
      onChange: (value: string) => setFields((prev) => ({ ...prev, [def.key]: value })),
    };
    if (def.options) return <Select {...props} options={def.options.map((option) => ({ value: option, label: option }))} />;
    if (def.multiline) return <Textarea {...props} rows={4} />;
    if (def.sensitive) return <PasswordInput {...props} autoComplete="new-password" showIcon={false} />;
    return <TextInput {...props} autoComplete="off" />;
  };

  return (
    <form id={formId} onSubmit={submit} noValidate inert={saving} aria-busy={saving} className="space-y-4 px-5 pb-5 pt-1">
      <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-3">
        <TextInput id={nameId} label="Name" value={label} autoFocus={!record} autoComplete="off" placeholder={type.example}
          error={noName && !label.trim() ? 'Give it a name.' : undefined} onChange={setLabel} />
        <Select label="Type" value={category} onChange={setCategory}
          options={[...(type.current ? [] : [{ value: category, label: type.label }]), ...KEY_TYPE_KEYS.map((key) => ({ value: key as string, label: keyType(key).label }))]} />
      </div>
      <div className="grid grid-cols-2 gap-x-3 gap-y-4">
        {keyFields(category).map((def) => <div key={def.key} className={def.half ? 'min-w-0' : 'col-span-2 min-w-0'}>{field(def)}</div>)}
      </div>
      <Textarea label="Notes" rows={2} placeholder="Optional" value={valueOf({ key: 'notes' })} onChange={(notes) => setFields((prev) => ({ ...prev, notes }))} />
      {people.length > 0 ? (
        <MultiSelect label="Shared with" description="People who manage keys can always open it." placeholder="Nobody else"
          options={people.map((person) => ({ value: person.id, label: person.name }))} value={shared} onChange={setShared} />
      ) : (
        <p className="text-xs text-zinc-400">Add people to this project to share keys with them.</p>
      )}
    </form>
  );
}

/**
 * One key in the side panel: its values to show and copy, then the same panel
 * to edit it, or a blank one to add. Opening it reads the values once (every
 * read is logged) and closing it forgets them.
 */
export function KeyPanel({ projectId, record, startEditing = false, people, canManage, onClose, onTrash }: {
  projectId: string;
  /** Null adds a new key. */
  record: ProjectCredentialListItem | null;
  startEditing?: boolean;
  /** Who it can be shared with: people on the project who do not already have it. */
  people: TeamMember[];
  canManage: boolean;
  onClose: () => void;
  onTrash: (record: ProjectCredentialListItem) => void;
}) {
  const { addCredential, updateCredential, shareCredential, revealCredential, team } = useApp();
  const id = record?.id ?? null;
  const [editing, setEditing] = useState(!record || startEditing);
  const [values, setValues] = useState<CredentialPayload | 'loading' | 'failed'>(record ? 'loading' : {});
  const [attempt, setAttempt] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  // Someone taken off the project no longer opens its keys, so they are not listed, and a change of who can drops them.
  const sharedWith = people.filter((member) => record?.shared_member_ids?.includes(member.id));
  const sharedNow = sharedWith.map((member) => member.id);
  const headingId = useId();
  const formId = `${headingId}-form`;

  const reveal = useEffectEvent(revealCredential);
  useEffect(() => {
    if (!id) return;
    let live = true;
    void reveal(id).then((payload) => { if (live) setValues(payload ?? 'failed'); });
    return () => { live = false; };
  }, [id, attempt]);

  const guard = useDiscardGuard(editing && dirty, onClose, undefined, { links: true });
  const close = () => { if (!saving) guard.requestClose(); };
  const cancel = () => {
    if (!record) return onClose();
    setDirty(false);
    setEditing(false);
  };

  const save = async (edit: { label: string; category: string; fields: Record<string, string>; shared: string[] }) => {
    setSaving(true);
    const { label, category, fields, shared } = edit;
    try {
      if (!record) {
        const created = await addCredential(projectId, { label, category, fields });
        // Nothing typed is lost: the form stays open, and the store said why.
        if (!created) return;
        // The key is safe by now; only who else sees it is missing.
        if (shared.length && !await shareCredential(created.id, shared)) toast('error', 'The key is saved, but not shared. Open it to share it again.');
        else toast('success', 'Key saved');
        return onClose();
      }
      const patch = {
        ...(label !== record.label && { label }),
        // An old type stays until one of today's is picked.
        ...(category !== record.category && keyType(category).current && { category }),
        ...(Object.keys(fields).length > 0 && { fields }),
      };
      if (Object.keys(patch).length && !await updateCredential(record.id, patch)) return;
      setValues((now) => (typeof now === 'string' ? now : { ...now, ...fields }));
      if (!sameSet(shared, sharedNow) && !await shareCredential(record.id, shared)) {
        toast('error', 'Could not change who it is shared with. Try again.');
        return;
      }
      setDirty(false);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const type = record ? keyType(record.category) : null;
  const loaded = typeof values === 'string' ? null : values;
  const rows = record && loaded ? (() => {
    const defs = keyFields(record.category);
    const known = new Set(defs.map((def) => def.key));
    // Values kept from an earlier type follow the type's own; notes come last.
    const extra = Object.keys(loaded).filter((key) => key !== 'notes' && !known.has(key));
    return [
      ...defs.map((def) => ({ key: def.key, label: def.label, secret: !!def.sensitive, multiline: !!def.multiline })),
      ...extra.map((key) => ({ key, label: credentialFieldLabel(record.category, key), secret: isSensitiveKey(key), multiline: false })),
      { key: 'notes', label: 'Notes', secret: false, multiline: true },
    ].filter((row) => loaded[row.key]);
  })() : [];
  const by = record?.submitted_by_client ? record.submitted_by_name || 'the client' : team.find((member) => member.id === record?.created_by)?.name;

  return (
    <TaskPanelShell labelledBy={headingId} onClose={close} after={guard.dialog}
      header={(
        <PanelHeader id={headingId} title={!record ? 'New key' : editing ? 'Edit key' : record.label} onClose={close}
          detail={record && !editing ? `${type!.label}, added ${formatAgo(record.created_at, { midSentence: true })}${by ? ` by ${by}` : ''}` : undefined}
          actions={record && canManage && !editing && (
            <>
              <IconButton icon={<Pencil />} label="Edit" tooltipPosition="left" disabled={!loaded} onClick={() => setEditing(true)} />
              <RowActionsMenu label={`Actions for ${record.label}`} actions={[
                { label: 'Move to Trash', icon: <Trash2 size={14} />, variant: 'danger', onClick: () => onTrash(record) },
              ]} />
            </>
          )} />
      )}
      footer={editing && loaded && (
        <div role="group" aria-label="Form actions" className="flex flex-shrink-0 items-center justify-end gap-2 border-t border-surface-border px-5 py-3">
          <Button variant="ghost" size="sm" onClick={cancel} disabled={saving}>Cancel</Button>
          <Button type="submit" form={formId} size="sm" disabled={saving || (!!record && !dirty)}
            icon={saving ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : undefined}>
            {saving ? 'Saving' : 'Save key'}
          </Button>
        </div>
      )}>
      {values === 'failed' ? (
        <EmptyState variant="error" title="Could not open this key" description="Check your connection and try again."
          onRetry={() => { setValues('loading'); setAttempt((n) => n + 1); }} />
      ) : !loaded ? (
        <Skeleton label="Opening the key" className="px-5 pt-1">
          <div className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08]">
            {keyFields(record!.category).slice(0, 3).map((def) => (
              <div key={def.key} className="space-y-2 px-4 py-3.5"><Bone className="h-2.5 w-16" /><Bone className="h-3.5 w-1/2" /></div>
            ))}
          </div>
        </Skeleton>
      ) : editing ? (
        <KeyForm formId={formId} record={record} saved={loaded} people={people} sharedNow={sharedNow} saving={saving} onSave={(edit) => void save(edit)} onDirty={setDirty} />
      ) : (
        <div className="space-y-5 px-5 pb-5 pt-1">
          {rows.length > 0 ? (
            <dl className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.08]">
              {rows.map((row) => <KeyValue key={row.key} label={row.label} value={loaded[row.key]!} secret={row.secret} multiline={row.multiline} />)}
            </dl>
          ) : (
            <EmptyState compact title="Nothing saved in this key yet" description={canManage ? 'Edit it to add its details.' : undefined} />
          )}
          {canManage && (
            <div className="flex items-center justify-between gap-3 px-1 text-sm">
              <span className="text-zinc-400">Shared with</span>
              {sharedWith.length > 0 ? (
                <span className="flex min-w-0 items-center gap-2 text-zinc-200">
                  <AvatarGroup users={sharedWith} />
                  <span className="truncate">{sharedWith.length === 1 ? sharedWith[0].name : `${sharedWith.length} people`}</span>
                </span>
              ) : <span className="text-zinc-300">Nobody else</span>}
            </div>
          )}
        </div>
      )}
    </TaskPanelShell>
  );
}
