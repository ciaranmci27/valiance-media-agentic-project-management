import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { readTemplateRun } from '@/lib/api/template-runs';

/**
 * One piece of work started from a template, as it stands: its steps and what
 * dates each, key dates, lead times, who fills each role, when it finishes
 * and when it was meant to, and the dates that wait for its owner. Someone
 * who does not read every task gets their own steps and how many others
 * there are.
 *
 * Permission: tasks.read, tasks.read_assigned or tasks.manage_all (and the project).
 */
export const GET = withApi<unknown, { runId: string }>(async ({ supabase, params, teamMemberId, access, scopes }) =>
  success((await readTemplateRun(supabase, { memberId: teamMemberId, access, scopes }, params.runId)).run),
{ permission: ['tasks.read', 'tasks.read_assigned', 'tasks.manage_all'] });
