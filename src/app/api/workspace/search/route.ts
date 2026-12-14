import { NextResponse } from 'next/server';
import { requireSessionAccess } from '@/lib/api/access';
import { searchWorkspace } from '@/lib/api/workspace-search';

export const dynamic = 'force-dynamic';

/**
 * Quick search (Ctrl K) for the signed-in member: up to five tasks,
 * projects, people, contacts and email conversations they may open, each
 * group gated as its own list is (lib/api/workspace-search.ts). Read only.
 * The same search for keys: GET /api/v1/search, MCP search_workspace.
 */
export async function GET(request: Request) {
  const auth = await requireSessionAccess();
  if (auth.error) return auth.error;
  const { service, access, memberId } = auth.data;
  const q = new URL(request.url).searchParams.get('q');
  const data = await searchWorkspace({ service, access, memberId, session: auth.data.client, channel: 'app' }, q);
  return NextResponse.json({ data });
}
