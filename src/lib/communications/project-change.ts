/**
 * What a conversation's waiting suggestions do when it moves to another
 * project (inbox-change-project.ts), shared with the screen that shows it
 * before the server answers. Pure and client-safe.
 */
import type { PlanItemType } from './triage-policy';

/** What they would make sits on the project itself: they go along to the new one. */
export const PROJECT_ITEM_TYPES: readonly PlanItemType[] = ['create_task', 'add_reminder', 'create_contact', 'add_context', 'propose_mapping'];
/** About a task that stays where it is: the new project has no task like that, so they lapse. */
export const TASK_ITEM_TYPES: readonly PlanItemType[] = ['update_task', 'comment', 'attach_file', 'link_task'];
