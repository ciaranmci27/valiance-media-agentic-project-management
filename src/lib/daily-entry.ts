import { type AccessContext, canOpenInbox, hasPermission, isModuleEnabled } from './access-control';
import { canWatchAiServer } from './agent-setup-notice';
import { NO_UPDATE_FILTERS, type NotificationScope } from './notifications';
import type { Read } from './query-cache';
import { ASSISTANT_SETUP_PATH, COMPANY_AI_SETUP_PATH } from './setup/gate';
import {
  aiBudgetUsedUpRead, aiServerRead, assistantSettingsRead, blockedCommentsRead, blockedRunsRead, inboxLandingRead,
  myAssistantRead, mySnoozesRead, notificationGroupsRead, notificationsRead, openQuestionsRead,
} from './reads';

// The same permission checks and keys serve the sidebar count, the first
// visit during workspace startup and later intent. Never warm other tabs.
export function attentionReads(access: AccessContext | null, me: string | null, demo: boolean) {
  const agentsOn = !!me && !!access?.role && access.role !== 'agent' && isModuleEnabled(access, 'agents');
  const manageBudgets = agentsOn && access.role !== 'guest' && hasPermission(access, 'agents.budgets');
  return {
    questions: me ? openQuestionsRead(demo) : null,
    runs: agentsOn ? blockedRunsRead(demo) : null,
    comments: agentsOn && !demo ? blockedCommentsRead() : null,
    snoozes: me ? mySnoozesRead(demo) : null,
    server: canWatchAiServer(access, me, demo) ? aiServerRead : null,
    budgets: manageBudgets ? aiBudgetUsedUpRead(demo) : null,
  };
}

export function dailyReads(path: string, search: string, access: AccessContext | null, me: string | null,
  demo: boolean, scope: NotificationScope): Read<unknown>[] {
  if (!me || !access || access.status !== 'active' || me !== access.member_id) return [];
  if (path === '/my-tasks') return Object.values(attentionReads(access, me, demo)).filter(read => read !== null);
  if (path === '/inbox' && !search && canOpenInbox(access)) return [inboxLandingRead(null, demo)];
  if (path === '/notifications') {
    if (!search || search === '?view=updates') return [notificationGroupsRead(NO_UPDATE_FILTERS, demo, scope)];
    if (search === '?view=done') return [notificationsRead('done', demo, scope)];
  }
  // The setup wizards open on their step, not on a second wait after the workspace's own.
  if (isModuleEnabled(access, 'agents')) {
    if (path === ASSISTANT_SETUP_PATH && access.role !== 'guest' && access.role !== 'agent') return [myAssistantRead(demo)];
    if (path === COMPANY_AI_SETUP_PATH && access.role === 'owner' && !demo) return [aiServerRead, assistantSettingsRead];
  }
  return [];
}
