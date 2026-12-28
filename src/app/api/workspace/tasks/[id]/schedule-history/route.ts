import { taskDateHistory } from '@/lib/api/project-schedule';
import { parsePagination } from '@/lib/api/pagination';
import { workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

/** A task's date changes with why each happened, for someone who may know: the words are never sent to anyone else. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return workspaceRoute(request, async ({ service, caller }) => taskDateHistory(service, caller, (await params).id, parsePagination(new URL(request.url).searchParams)), { noStore: true });
}
