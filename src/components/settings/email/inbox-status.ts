import { relativeTime } from '@/components/settings/EmailConnectChecklist';
import type { InboxSettings } from '@/lib/communications/inbox-types';

/**
 * One line on whether an inbox gets mail, shared by the team inboxes and
 * personal inbox pages: on (mail has come in), waiting (nothing yet), off, or a
 * last error that no email has come through since.
 */
export interface InboxStatus {
  tone: 'on' | 'waiting' | 'off' | 'error';
  text: string;
}

/** What the status line reads: a shared inbox's settings, or a personal inbox's health. */
type StatusFields = Pick<InboxSettings, 'enabled' | 'verified_at' | 'last_received_at' | 'last_error' | 'last_error_at'>;

/** The inbox's last error, while no email has arrived since it. */
export function currentError(inbox: StatusFields): string | null {
  if (!inbox.last_error) return null;
  if (inbox.last_error_at && inbox.last_received_at && inbox.last_received_at > inbox.last_error_at) return null;
  return inbox.last_error;
}

export function inboxStatus(inbox: StatusFields): InboxStatus {
  if (!inbox.enabled) return { tone: 'off', text: 'Off. Mail sent to it is dropped, not queued.' };
  if (inbox.last_received_at) return { tone: 'on', text: `Connected, last email ${relativeTime(inbox.last_received_at)}` };
  if (inbox.verified_at) return { tone: 'on', text: 'Connected, no email yet' };
  return { tone: 'waiting', text: 'Waiting for the first email' };
}

/** The dot beside a status line, in the colors the connect checklist uses. */
export const STATUS_DOT: Record<InboxStatus['tone'], string> = {
  on: 'bg-emerald-500',
  waiting: 'bg-zinc-400 motion-safe:animate-pulse',
  off: 'bg-zinc-500',
  error: 'bg-red-400',
};

/** True while an enabled inbox waits for its first email (the page polls). */
export const isWaiting = (inbox: StatusFields) => inbox.enabled && !inbox.verified_at && !inbox.last_received_at;

