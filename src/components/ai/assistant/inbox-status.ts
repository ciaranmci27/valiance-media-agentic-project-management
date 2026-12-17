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
  return personalSorting({
    connected: assistant.has_personal_inbox,
    enabled: assistant.preferences.switches.sort_inbox,
    state: assistant.state,
    inboxes: assistant.inbox_sorting?.inboxes.map(({ state }) => state) ?? [],
  });
}

/** All personal inboxes share one switch. One missing grant needs attention even if the rest are configured. */
export function personalSorting({ connected, enabled, state, inboxes }: Facts): {
  action: 'connect' | 'repair' | 'review' | null;
  summary: string;
  message: string;
  ready: boolean;
} {
  if (!connected) return { ready: false, action: 'connect', summary: 'No inbox connected', message: enabled ? 'On, but you have no personal inbox connected.' : 'Connect your own inbox before turning on sorting.' };
  if (!enabled) return { ready: false, action: null, summary: 'Inbox sorting off', message: 'Off. Your assistant won’t sort incoming mail. Turn this on to let it read and sort all your personal inboxes.' };
  if (inboxes.some((value) => value === 'missing_access' || value === 'missing_handler')) {
    return { ready: false, action: 'repair', summary: 'Inbox needs repair', message: 'On, but an inbox is missing access or a handler. Repair lets your assistant read and sort all your personal inboxes again.' };
  }
  if (state !== 'working') {
    const reason = { paused: 'paused by you', on_hold: 'on hold', broken: 'unavailable', getting_ready: 'still getting ready' };
    return { ready: false, action: null, summary: 'Inbox sorting paused', message: `On, but sorting waits while your assistant is ${reason[state]}.` };
  }
  if (inboxes.includes('unavailable')) {
    return { ready: false, action: 'review', summary: 'Inbox sorting unavailable', message: 'On, but sorting is unavailable. Ask an admin to check that your assistant can read and triage email with the same key.' };
  }
  if (!inboxes.length || inboxes.some((value) => value !== 'configured')) {
    return { ready: false, action: 'review', summary: 'Check inbox access', message: 'On, but inbox access could not be confirmed. Check who handles your mail.' };
  }
  return { ready: true, action: null, summary: 'Inbox sorting on', message: 'On. Your assistant can read and sort all your personal inboxes. This doesn’t send email.' };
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
