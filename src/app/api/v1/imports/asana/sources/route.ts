import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { getServiceClient } from '@/lib/api/supabase-service';
import { previewAsana } from '@/lib/import/asana/service';
import { workspaceQuery } from '@/lib/import/asana/route-helpers';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * What the saved Asana token sees: its workspaces, and in one of them
 * (workspace_id, else the first) every project with its task count and
 * whether it was imported before, and every person with the member their
 * email matches. Changes nothing.
 */
export const GET = withApi(async ({ searchParams }) => success(await previewAsana(getServiceClient(), workspaceQuery(searchParams.get('workspace_id')))), { permission: 'data.import' });
