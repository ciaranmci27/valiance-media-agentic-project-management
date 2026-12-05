import { forgetMemory } from '@/lib/api/assistant-setup';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { forgetMemorySchema } from '@/lib/assistant-setup';

export const dynamic = 'force-dynamic';

/** Forgets the person's own memories: entry_ids, or all true. Answers { forgotten } for Undo. */
export async function POST(request: Request) {
  return workspaceRoute(request, async ({ service, memberId, access }) => {
    const body = await readWorkspaceBody(request, forgetMemorySchema);
    return forgetMemory(service, memberId, access, body);
  }, { noStore: true });
}
