import type { InboxSortingState } from './inbox-types';

/** Configuration is independent of delivery. Never infer a running job
 * from a request, an unread message or an agent's general availability. */
const issues = {
  off: { label: 'Sorting is off', message: 'Sort inbox is off for your assistant. You can still read and handle mail yourself.', action: 'Review Sort inbox' },
  missing_access: { label: 'Access needed', message: 'The sorting agent has no access to this inbox. Review its access before asking it to sort mail.', action: 'Review inbox access' },
  missing_handler: { label: 'Setup incomplete', message: 'Your assistant is missing from the people who sort this inbox.', action: 'Review Sort inbox' },
  no_assistant: { label: 'Manual review', message: 'You handle this mail yourself. Set up a personal assistant to use automatic sorting.', action: 'Set up assistant' },
  no_handler: { label: 'No agent assigned', message: 'This inbox has no agent assigned to sort its mail.', action: 'Inbox settings' },
  unavailable: { label: 'Agent unavailable', message: 'The sorting agent is unavailable. Review its status or handle the mail yourself.', action: 'Check setup' },
} as const;

export function sortIssue(state: InboxSortingState | undefined) {
  return state && state !== 'unknown' && state !== 'configured' ? issues[state] : null;
}

export function waitingForSort(state: InboxSortingState | undefined) {
  return sortIssue(state)?.label ?? (state === 'configured' ? 'Waiting for review' : 'Not reviewed yet');
}

/** Don't introduce an agent on every new message when the inbox is manual or setup is unknown. */
export function showWaitingCard(state: InboxSortingState | undefined) {
  return state === 'configured';
}
