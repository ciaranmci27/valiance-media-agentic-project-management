import { z } from 'zod';
import { delayInputSchema } from '@/lib/task-delays';
import { AI_READINESS } from '@/lib/types';
import { calendarDate, clearableDate, commentText, criterionText, longText, tagList, titleText } from './shared';

const taskTypeEnum = z.enum(['engineering', 'research', 'audit', 'marketing', 'copywriting', 'operations', 'general']);
const aiReadinessEnum = z.enum(AI_READINESS);

const planFields = {
  start_date: clearableDate.nullable().optional(),
  milestone: z.boolean().optional(),
  fixed_date: z.boolean().optional(),
  buffer_days: z.number().int().min(0).max(365).optional(),
};
export const createTaskSchema = z.object({
  ...planFields,
  project_id: z.string().uuid('project_id must be a UUID'),
  title: titleText(),
  description: longText().default(''),
  status: z.enum(['backlog', 'todo', 'in_progress', 'in_review', 'done']).default('todo'),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).default('medium'),
  due_date: clearableDate.nullable().default(null),
  tags: tagList.default([]),
  assignee_ids: z.array(z.string().uuid()).default([]),
  project_goal_id: z.string().uuid().nullable().optional(),
  // The section it belongs to, in the same project (a subtask takes its parent's).
  initiative_id: z.string().uuid().nullable().optional(),
  task_type: taskTypeEnum.nullable().optional(),
  ai_readiness: aiReadinessEnum.nullable().optional(),
  acceptance_criteria: z.array(criterionText()).max(100).optional(),
  blocked_by_ids: z.array(z.string().uuid()).optional(),
  // Why this key is creating the task ("from Brennan's email"); shown as the
  // caller's own words on the task. Set once, never changed.
  source_note: z.string().trim().min(1).max(200).optional(),
});

// POST /api/v1/inbox/messages/:id/tasks: project_id and assignee_ids may be
// left out, and the email's inbox defaults fill them (left out is not []).
export const createEmailTaskSchema = createTaskSchema.extend({
  project_id: z.string().uuid('project_id must be a UUID').optional(),
  assignee_ids: z.array(z.string().uuid()).optional(),
});

// POST /api/v1/tasks: a subtask names its parent, and its project comes from
// there (if both are sent they must agree).
export const createApiTaskSchema = createTaskSchema.extend({
  project_id: z.string().uuid('project_id must be a UUID').optional(),
  parent_task_id: z.string().uuid('parent_task_id must be a UUID').optional(),
  // An incident key: while an open task in the project holds it, the create
  // counts a repeat there instead of making a second task.
  dedupe_key: z.string().trim().min(1).max(200).optional(),
  // A repeat's note, added to the open task as a comment.
  occurrence_note: commentText('occurrence_note').optional(),
}).refine((body) => body.project_id || body.parent_task_id, {
  message: 'project_id is required (or parent_task_id, for a subtask)',
  path: ['project_id'],
});

export const updateTaskSchema = z.object({
  reviewer_id: z.string().uuid().nullable().optional(),
  ...planFields,
  delay_note: z.string().trim().min(1).max(1000).nullable().optional(),
  // The day a finished task was really finished. The day it was marked done unless someone says otherwise.
  finished_on: calendarDate.optional(),
  title: titleText().optional(),
  description: longText().optional(),
  status: z.enum(['backlog', 'todo', 'in_progress', 'in_review', 'done']).optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  due_date: clearableDate.nullable().optional(),
  tags: tagList.optional(),
  assignee_ids: z.array(z.string().uuid()).optional(),
  project_id: z.string().uuid().optional(),
  project_goal_id: z.string().uuid().nullable().optional(),
  // The section it belongs to, in its project; null takes it out. A subtask follows its parent's.
  initiative_id: z.string().uuid().nullable().optional(),
  task_type: taskTypeEnum.nullable().optional(),
  ai_readiness: aiReadinessEnum.nullable().optional(),
  // Full replace: existing criteria rows are deleted and recreated, which
  // resets satisfied flags. Intended for retrofitting specs before work starts.
  acceptance_criteria: z.array(criterionText()).max(100).optional(),
  blocked_by_ids: z.array(z.string().uuid()).optional(),
  // A task id makes it a subtask of that task; null makes it top-level.
  parent_task_id: z.string().uuid('parent_task_id must be a UUID').nullable().optional(),
  // A move to another project: what happens to people on it who cannot open
  // the new project. Left out, the move is refused and names them.
  lost_access: z.enum(['refuse', 'unassign', 'add_to_project']).optional(),
  // Why it is late, with a later due_date or status done. A later date that
  // moves other steps of its work later is refused without it.
  delay: delayInputSchema.optional(),
});
