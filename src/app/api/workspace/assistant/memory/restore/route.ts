import { restoreMemory } from '@/lib/api/assistant-setup';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { restoreMemorySchema } from '@/lib/assistant-setup';

export const dynamic = 'force-dynamic';

/** Brings the person's forgotten memories back (the Undo of Forget). Answers { restored }. */
export async function POST(request: Request) {
  return workspaceRoute(request, async ({ service, memberId, access }) => {
    const body = await readWorkspaceBody(request, restoreMemorySchema);
    return restoreMemory(service, memberId, access, body.entry_ids);
  }, { noStore: true });
}
