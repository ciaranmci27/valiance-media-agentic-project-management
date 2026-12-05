import { requireAgentsEnabled } from '@/lib/api/agents';
import { assertCanReviewSuggestions, bulkSuggestions, bulkSuggestionsSchema } from '@/lib/api/suggestion-approve';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { kickWebhooks } from '@/lib/webhooks/kick';

export const dynamic = 'force-dynamic';

/**
 * Approves or declines up to 100 suggestions at once:
 * { action: 'approve' | 'dismiss', ids }. Each goes through the single
 * approve (its own checks, its own transaction) or decline; answers 200 with
 * { results: [{ id, ok: true, suggestion, task? } | { id, ok: false, status, error, reason?, approval_id? }] }
 * even when some fail (status 202 with reason ask_first: waiting on the
 * agent's managers, nothing made). Takes an Idempotency-Key. Needs
 * suggestions.manage in the app.
 */
export async function POST(request: Request) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    assertCanReviewSuggestions(access, 'app');
    const body = await readWorkspaceBody(request, bulkSuggestionsSchema);
    const outcome = await bulkSuggestions({ service, access, memberId, channel: 'app' }, body);
    if (outcome.results.some((result) => result.ok)) kickWebhooks(access);
    return outcome;
  }, { idempotent: true });
}
