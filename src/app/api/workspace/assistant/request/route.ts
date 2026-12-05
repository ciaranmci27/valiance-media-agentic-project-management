import { assistantRequestView, requestAssistant } from '@/lib/api/assistant-setup';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

/**
 * Where the signed-in person's ask for an assistant stands: state none,
 * pending, declined or unavailable (with reason: has_assistant,
 * assistants_off, owner, no_owner, agents_off, guest).
 */
export async function GET(request: Request) {
  return workspaceRoute(request, ({ service, memberId, access }) => assistantRequestView(service, memberId, access), { noStore: true });
}

/**
 * Asks every active Owner for the person's own assistant: each gets an
 * approval in Needs you, and approving gives it. Asking again while an ask
 * is open changes nothing (created false). Answers the ask's view.
 */
export async function POST(request: Request) {
  return workspaceRoute(request, ({ service, memberId, access }) => requestAssistant(service, memberId, access), { noStore: true });
}
