import { workspaceApi } from '@/lib/agent-workspace';
import { invalidateTables } from '@/lib/query-cache';
import { PROJECT_SECTION_TABLES, TEMPLATE_DRAFT_TABLES } from '@/lib/reads';
import { demoTemplateDrafts } from '@/lib/demo-data';
import type { TemplateDraftView } from '@/lib/template-ui';

/** Deciding a template draft, for the screens that show one. In the demo its rows change in place. */

/** What deciding a draft answers (the session routes' { draft, run, template_changed_since }). */
export interface DraftDecision {
  draft: TemplateDraftView;
  run: { run: { id: string }; tasks: unknown[]; initiative?: { id: string; project_id: string; name: string } | null } | null;
}

/** Approves or rejects a draft by deciding its approval; an optional note goes with the decision. */
export async function decideDraft(draftId: string, decision: 'approve' | 'reject', note: string, isDemo: boolean): Promise<DraftDecision> {
  const refresh = () => invalidateTables([...TEMPLATE_DRAFT_TABLES, ...PROJECT_SECTION_TABLES, 'task_template_runs', 'tasks', 'team_member_notifications']);
  if (isDemo) {
    const draft = demoTemplateDrafts.find((d) => d.id === draftId);
    if (!draft) throw new Error('This draft is not in the demo.');
    if (draft.status !== 'pending') throw new Error(`This draft is ${draft.status}.`);
    Object.assign(draft, { status: decision === 'approve' ? 'approved' : 'rejected', decided_by_name: 'You', decided_at: new Date().toISOString() });
    refresh();
    return { draft, run: null };
  }
  const result = await workspaceApi<DraftDecision>(`/api/workspace/task-templates/drafts/${encodeURIComponent(draftId)}/${decision}`, {
    method: 'POST', body: note.trim() ? { note: note.trim() } : {},
  });
  refresh();
  return result;
}
