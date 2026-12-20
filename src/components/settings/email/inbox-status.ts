import { MAIL_STATE_PILL, mailState } from '@/lib/email-home';
import { relativeTime } from '@/components/settings/EmailConnectChecklist';
import type { InboxSettings } from '@/lib/communications/inbox-types';

/** What the status line reads: a shared inbox's settings, or a personal inbox's health. */
type StatusFields = Pick<InboxSettings, 'enabled' | 'verified_at' | 'last_received_at' | 'last_error' | 'last_error_at'>;

/** The inbox's last error, while no email has arrived since it. */
export function currentError(inbox: StatusFields): string | null {
  if (!inbox.last_error) return null;
  if (inbox.last_error_at && inbox.last_received_at && inbox.last_received_at > inbox.last_error_at) return null;
  return inbox.last_error;
}

export function inboxStatus(inbox: StatusFields & { id: string; needs_repair?: boolean }, demo = false) {
  const state = inbox.enabled && inbox.needs_repair ? 'problem' : mailState(inbox, demo);
  const detail = !inbox.enabled ? 'Mail sent to it is dropped, not queued.'
    : inbox.needs_repair ? 'Ask the inbox owner to select Use workspace relay in their inbox settings.'
    : inbox.last_received_at ? `Last email ${relativeTime(inbox.last_received_at)}`
    : state === 'receiving' ? 'Forwarding verified. No email yet.' : null;
  return { ...MAIL_STATE_PILL[state], detail };
}

/** True while an enabled inbox waits for its first email (the page polls). */
export const isWaiting = (inbox: StatusFields) => inbox.enabled && !inbox.verified_at && !inbox.last_received_at;

