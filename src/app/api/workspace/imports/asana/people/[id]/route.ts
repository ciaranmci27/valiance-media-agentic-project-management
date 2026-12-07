import { readWorkspaceBody } from '@/lib/api/workspace-route';
import { importRoute } from '@/lib/import/asana/session-route';
import { clearImportPerson, personId, pickSchema, setImportPerson } from '@/lib/import/asana/people';

export const dynamic = 'force-dynamic';

/** Picks a teammate, or Nobody, for one Asana person; every later import uses it. */
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return importRoute(request, async ({ service, memberId }) => {
    const body = await readWorkspaceBody(request, pickSchema);
    return setImportPerson(service, personId(id), body.member_id, memberId);
  });
}

/** Drops the pick: back to email matching only. */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return importRoute(request, ({ service }) => clearImportPerson(service, personId(id)));
}
