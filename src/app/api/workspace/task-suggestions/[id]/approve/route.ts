import { requireAgentsEnabled } from '@/lib/api/agents';
import { appApproveSuggestionSchema, approveSuggestion, assertCanReviewSuggestions } from '@/lib/api/suggestion-approve';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { kickWebhooks } from '@/lib/webhooks/kick';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };

/**
 * Approves a suggestion from the app in one call, all or nothing
 * (lib/api/suggestion-approve.ts): the approval, the task with its assignee,
 * criteria, blockers and parent, and the link back are one transaction. By
 * the API's rules (POST /api/v1/task-suggestions/{id}/approve):
 * - the agent it would go to is checked for them (403 when they may not give
 *   it work);
 * - while it waits on its managers, one approval is asked of them and the
 *   suggestion stays pending: answers { status: 'awaiting_approval',
 *   approval_id, agent_name, message };
 * - otherwise answers { suggestion, task } (task with its url).
 * 409 when someone reviewed it first. Someone who may not assign others
 * (no tasks.manage_all in the app) gets the task unassigned. Body: priority,
 * assigned_to, due_date, project_id, task_type, ai_readiness, all optional.
 * Takes an Idempotency-Key. Needs suggestions.manage in the app.
 */
export async function POST(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    requireAgentsEnabled(access);
    assertCanReviewSuggestions(access, 'app');
    const { id } = await params;
    const body = await readWorkspaceBody(request, appApproveSuggestionSchema);
    const outcome = await approveSuggestion({ service, access, memberId, channel: 'app' }, id, body);
    if (!('status' in outcome)) kickWebhooks(access);
    return outcome;
  }, { idempotent: true });
}
