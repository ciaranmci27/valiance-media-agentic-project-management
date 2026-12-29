import { inboxRoute, readBody } from '@/lib/communications/inbox-route';
import { changeProject, changeProjectSchema, changeProjectUndoSchema, undoChangeProject } from '@/lib/communications/inbox-change-project';

export const dynamic = 'force-dynamic';

/** Another project in place of the one shown first: the waiting plan follows it. Answers what happened and the receipt its Undo sends back. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute(async (ctx) => changeProject(ctx, id, (await readBody(request, changeProjectSchema)).project_id));
}

/** Undo the change with its receipt. */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute(async (ctx) => undoChangeProject(ctx, id, await readBody(request, changeProjectUndoSchema)));
}
