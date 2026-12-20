import { mergeDraft } from '../../lib/project-form';

/** After the project saves, keep edits made during the request and any unconfirmed client choice. */
export function remainingProjectDraft<T extends { clientId: string }>(sent: T, edits: Partial<T>, linked: boolean) {
  const pending = mergeDraft(null, edits, sent);
  return linked ? pending : { clientId: sent.clientId, ...pending };
}
