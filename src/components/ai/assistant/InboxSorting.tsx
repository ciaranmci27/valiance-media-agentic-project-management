'use client';

import { useState } from 'react';
import { saveMyAssistant } from '@/components/assistant/assistant-api';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { Button } from '@/components/ui/Button';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { SWITCH_WORDS, type MyAssistantView } from '@/lib/assistant';
import { useAuth } from '@/lib/auth-context';
import { invalidateTables } from '@/lib/query-cache';
import { sortingFor } from './inbox-status';

export function InboxSorting({ assistant, isDemo, busy, onSaving, anchored, className = '' }: {
  assistant: NonNullable<MyAssistantView['assistant']>;
  isDemo: boolean;
  busy?: boolean;
  anchored?: boolean;
  onSaving?: (saving: boolean) => void;
  className?: string;
}) {
  const { access } = useAuth();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const available = isModuleEnabled(access, 'inbox');
  const manage = available && hasPermission(access, 'inbound_email.personal');
  const enabled = assistant.preferences.switches.sort_inbox;
  const { message, action } = sortingFor(assistant);
  const disabled = isDemo || saving || busy;
  const save = async (value: boolean) => {
    if (disabled) return;
    setSaving(true);
    onSaving?.(true);
    setError(null);
    try {
      // Sending true again explicitly restores missing access and handler assignments.
      await saveMyAssistant(false, { switches: { sort_inbox: value } });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save inbox sorting. Try again.');
    } finally {
      invalidateTables(['communications.inbox_access', 'communications.inbox_handlers']);
      setSaving(false);
      onSaving?.(false);
    }
  };
  const blocked = !available ? 'Inbox is off for this workspace. Ask an owner to enable it.'
    : !manage ? 'Ask an admin for permission to connect your own inbox.' : null;
  const description = blocked && (!enabled || !available || action)
    ? enabled ? `On. ${blocked} You can still turn sorting off.` : blocked
    : message;
  return (
    <div id={anchored ? undefined : 'sort-inbox'} tabIndex={anchored ? undefined : -1} className={`scroll-mt-24 space-y-2 ${className}`}>
      <Toggle
        label={SWITCH_WORDS.sort_inbox.label}
        checked={enabled}
        onChange={(value) => void save(value)}
        disabled={disabled || (!enabled && (!manage || !assistant.has_personal_inbox))}
        description={<span role="status">{saving ? 'Saving inbox sorting…' : description}</span>}
        error={error ?? undefined}
      />
      {action === 'repair' && manage && (
        <Button size="sm" variant="secondary" disabled={disabled} onClick={() => void save(true)}>Repair inbox access</Button>
      )}
      {(action === 'review' || action === 'connect') && manage && !isDemo && (
        <Button size="sm" variant="secondary" href={EMAIL_PAGES.mine}>{action === 'connect' ? 'Connect your inbox' : 'Check inbox settings'}</Button>
      )}
    </div>
  );
}
