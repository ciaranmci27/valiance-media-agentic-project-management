'use client';

import { useState } from 'react';
import { saveMyAssistant } from '@/components/assistant/assistant-api';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { Button } from '@/components/ui/Button';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { SWITCH_WORDS, type MyAssistantView } from '@/lib/assistant';
import { aiHomeHref } from '@/lib/ai-home';
import { useAuth } from '@/lib/auth-context';
import { sortingFor } from './inbox-status';

export function InboxSorting({ assistant, isDemo, anchored, onChoose, className = '' }: {
  assistant: NonNullable<MyAssistantView['assistant']>;
  isDemo: boolean;
  anchored?: boolean;
  onChoose?: (enabled: boolean) => void;
  className?: string;
}) {
  const { access } = useAuth();
  // Turning on assigns the mail handlers. Until that answer, missing ones are expected.
  const [starting, setStarting] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const available = isModuleEnabled(access, 'inbox');
  const manage = available && hasPermission(access, 'inbound_email.personal');
  const enabled = assistant.preferences.switches.sort_inbox;
  const status = sortingFor(assistant);
  const settling = enabled && starting > 0;
  const message = settling ? 'Turning on sorting for your shared inboxes.' : status.message;
  const action = settling ? null : status.action;
  const needsChoice = !enabled && !assistant.inbox_sorting?.inboxes.some(row => row.selected === true);
  const disabled = isDemo || needsChoice;
  const save = async (value: boolean) => {
    if (disabled) return;
    setError(null);
    onChoose?.(value);
    if (value) setStarting(count => count + 1);
    try {
      // Sending true again explicitly restores missing access and handler assignments.
      await saveMyAssistant(false, { switches: { sort_inbox: value } });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save inbox sorting. Try again.');
    } finally {
      if (value) setStarting(count => count - 1);
    }
  };
  if (!manage || !assistant.has_personal_inbox) return null;
  return (
    <div id={anchored ? undefined : 'sort-inbox'} tabIndex={anchored ? undefined : -1} className={`scroll-mt-24 space-y-2 ${className}`}>
      <Toggle
        label={SWITCH_WORDS.sort_inbox.label}
        checked={enabled}
        onChange={(value) => void save(value)}
        disabled={disabled}
        description={<span role="status">{message}</span>}
        error={error ?? undefined}
      />
      {needsChoice && !anchored && !isDemo && (
        <Button size="sm" variant="secondary" href={aiHomeHref('assistant', { view: 'settings' }, 'sort-inbox')}>Choose inboxes</Button>
      )}
      {action === 'repair' && (
        <Button size="sm" variant="secondary" disabled={disabled} onClick={() => void save(true)}>{assistant.inbox_sorting?.inboxes.some(row => row.selected) ? 'Repair inbox access' : 'Restore all personal inboxes'}</Button>
      )}
      {action === 'review' && !isDemo && (
        <Button size="sm" variant="secondary" href={EMAIL_PAGES.mine}>Check inbox settings</Button>
      )}
    </div>
  );
}
