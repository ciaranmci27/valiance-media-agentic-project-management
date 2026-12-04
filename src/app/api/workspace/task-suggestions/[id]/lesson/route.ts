import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { accessAllows, accessAllowsProject } from '@/lib/api/access';
import { auditAppWrite } from '@/lib/api/app-audit';
import { notFound } from '@/lib/api/errors';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ id: string }> };
type Suggestion = { id: string; project_id: string; title: string; status: string };

const lessonSchema = z.object({ reason: z.string().trim().max(2000).optional() }).strict();

const lessonPrefix = (title: string) => `Rejected suggestion: "${title}"`;

/**
 * The suggestion, when the member reviews suggestions on a project they
 * open; null when they may not write its project's context
 * (project_context.manage), so nothing is recorded, as before.
 */
async function suggestionFor(service: SupabaseClient, access: AccessContext, id: string): Promise<Suggestion | null> {
  const { data, error } = await service.from('task_suggestions').select('id, project_id, title, status').eq('id', id).maybeSingle();
  if (error) throw error;
  const row = data as Suggestion | null;
  if (!row || !accessAllows(access, 'suggestions.manage') || !accessAllowsProject(access, row.project_id)) throw notFound('Suggestion');
  return accessAllows(access, 'project_context.manage') ? row : null;
}

/**
 * A rejected suggestion becomes a lesson in its project's context (History):
 * "Rejected suggestion: <title> - <reason>", written here from the
 * suggestion itself, audited. Answers { recorded }.
 */
export async function POST(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    const { id } = await params;
    const body = await readWorkspaceBody(request, lessonSchema);
    const suggestion = await suggestionFor(service, access, id);
    if (!suggestion || suggestion.status !== 'rejected') return { recorded: false };
    const content = body.reason ? `${lessonPrefix(suggestion.title)} - ${body.reason}` : lessonPrefix(suggestion.title);
    const { data, error } = await service.from('project_context')
      .insert({ project_id: suggestion.project_id, category: 'lesson_learned', content, source: 'human' })
      .select('id').single();
    if (error) throw error;
    auditAppWrite(service, memberId, { method: 'POST', endpoint: `/api/workspace/task-suggestions/${id}/lesson`, entityType: 'project_context', entityId: (data as { id: string }).id, body, after: { content }, statusCode: 201 });
    return { recorded: true };
  }, { status: 201 });
}

/** A rejected suggestion reopened: its lessons leave the context (archived, not deleted). Audited. Answers { withdrawn }. */
export async function DELETE(request: Request, { params }: Params) {
  return workspaceRoute(request, async ({ service, access, memberId }) => {
    const { id } = await params;
    const suggestion = await suggestionFor(service, access, id);
    if (!suggestion) return { withdrawn: 0 };
    const { data, error } = await service.from('project_context')
      .update({ is_active: false })
      .eq('project_id', suggestion.project_id)
      .eq('category', 'lesson_learned')
      .eq('source', 'human')
      .eq('is_active', true)
      .like('content', `${lessonPrefix(suggestion.title).replace(/[%_\\]/g, '\\$&')}%`)
      .select('id');
    if (error) throw error;
    const withdrawn = (data ?? []).length;
    if (withdrawn) auditAppWrite(service, memberId, { method: 'DELETE', endpoint: `/api/workspace/task-suggestions/${id}/lesson`, entityType: 'project_context', after: { withdrawn } });
    return { withdrawn };
  });
}
