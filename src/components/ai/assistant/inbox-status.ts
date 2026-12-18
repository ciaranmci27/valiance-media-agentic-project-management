import type { AssistantState, MyAssistantView } from '@/lib/assistant';

type Assistant = NonNullable<MyAssistantView['assistant']>;
type Sorting = NonNullable<Assistant['inbox_sorting']>;
type Facts = {
  connected: boolean;
  enabled: boolean;
  state: AssistantState;
  inboxes: readonly Sorting['inboxes'][number]['state'][];
};

export function sortingFor(assistant: Assistant) {
  const rows = assistant.inbox_sorting?.inboxes ?? [];
  const selected = rows.filter(row => row.selected !== false);
  if (rows.length && !selected.length) {
    return { accessReady: false, action: null, summary: 'No inbox selected', message: 'Choose a personal inbox to let your assistant help with mail.' };
  }
  if (selected.some(row => row.selected && row.state === 'missing_access')) {
    return { accessReady: false, action: null, summary: 'Inbox access removed', message: 'Choose the inbox again to restore access.' };
  }
  if (assistant.has_personal_inbox && !assistant.preferences.switches.sort_inbox && !selected.some(row => row.selected)) {
    return { accessReady: false, action: null, summary: 'Inbox sorting off', message: 'Choose which inboxes to share before allowing sorting.' };
  }
  return personalSorting({
    connected: assistant.has_personal_inbox,
    enabled: assistant.preferences.switches.sort_inbox,
    state: assistant.state,
    inboxes: selected.map(({ state }) => state),
  });
}

/** Only inboxes included in sorting need a working handler and access. */
export function personalSorting({ connected, enabled, state, inboxes }: Facts): {
  action: 'connect' | 'repair' | 'review' | null;
  summary: string;
  message: string;
  /** Permission and handler readiness only. The routine has its own schedule. */
  accessReady: boolean;
} {
  if (!connected) return { accessReady: false, action: 'connect', summary: 'No inbox connected', message: enabled ? 'Sorting needs a personal inbox.' : 'Connect your own inbox before turning on sorting.' };
  if (!enabled) return { accessReady: false, action: null, summary: 'Inbox sorting off', message: 'Off. Your assistant won’t sort incoming mail.' };
  if (inboxes.some((value) => value === 'missing_access' || value === 'missing_handler')) {
    return { accessReady: false, action: 'repair', summary: 'Inbox needs repair', message: 'An inbox is missing access or a handler. Repair restores access and assignments.' };
  }
  if (state !== 'working') {
    const reason = { paused: 'paused by you', on_hold: 'on hold', broken: 'unavailable', getting_ready: 'still getting ready' };
    return { accessReady: false, action: null, summary: 'Inbox sorting paused', message: `Sorting waits while your assistant is ${reason[state]}.` };
  }
  if (inboxes.includes('unavailable')) {
    return { accessReady: false, action: 'review', summary: 'Inbox sorting unavailable', message: 'Ask an admin to check whether your assistant can read and sort your mail.' };
  }
  if (!inboxes.length || inboxes.some((value) => value !== 'configured')) {
    return { accessReady: false, action: 'review', summary: 'Check inbox access', message: 'Inbox access could not be confirmed. Check who handles your mail.' };
  }
  return { accessReady: true, action: null, summary: 'Sorting allowed', message: 'Your assistant may read and sort shared mail. Check Routines for automatic sorting. This never sends email.' };
}

export function sharedSorting(scopes: string[], liveKeys?: { scopes: string[] }[]): string | null {
  const read = scopes.includes('inbound_email.read');
  const triage = scopes.includes('inbound_email.triage');
  if (!read && !triage) return null;
  if (!read) return 'Sorting also needs View inbox to read incoming mail.';
  if (!triage) return 'Read only. Sorting also needs Triage inbox email.';
  if (liveKeys?.length && !liveKeys.some((key) => key.scopes.includes('inbound_email.read') && key.scopes.includes('inbound_email.triage'))) {
    return 'Sorting needs View inbox and Triage inbox email on the same key. Check both powers before saving.';
  }
  return 'To sort mail, the agent also needs access to a shared inbox and must be a handler there.';
}
