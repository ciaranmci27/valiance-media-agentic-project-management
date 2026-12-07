import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { getServiceClient } from '@/lib/api/supabase-service';
import { listImportPeople, peopleQuery } from '@/lib/import/asana/people';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Who is who for the chosen Asana projects, before an import: people with
 * work there whom no teammate's email matches, and everyone picked before,
 * each with how much work and their pick. Reads Asana only; changes nothing.
 */
export const GET = withApi(async ({ searchParams }) => success(await listImportPeople(getServiceClient(), peopleQuery(searchParams))), { permission: 'data.import' });
