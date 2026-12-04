import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { groupReadSchema, markGroupRead, notificationGroupRows, notificationPage, notificationUnreadCount, unreadAgentNoticeSubjects } from '@/lib/api/notifications';
import { NOTIFICATION_FEED_VIEWS, notificationScopeFrom, type NotificationFeedView } from '@/lib/notifications';

export const dynamic = 'force-dynamic';

/**
 * The signed-in member's Updates: view updates (default), unread or done,
 * newest first, a page of up to 100 (before: the previous page's
 * next_cursor). Answers { items, unread, next_cursor }. Notices that announce
 * a Needs you item (receipts), cleared, done and snoozed ones are left out
 * of updates and unread. count=1 answers { unread } alone, for the badge;
 * subjects=1 answers { subjects }, the Needs you keys of unread agent notices
 * (noticeHubKey), so the AI Agents badge counts each thing once.
 * scope=team leaves agent notices out (Notifications for someone with the AI
 * Agents home), scope=agents lists them alone (that home); left out, all.
 */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, memberId }) => {
    const params = new URL(request.url).searchParams;
    const scope = notificationScopeFrom(params.get('scope'));
    if (params.get('count') === '1') return { unread: await notificationUnreadCount(service, memberId, scope) };
    if (params.get('subjects') === '1') return { subjects: await unreadAgentNoticeSubjects(service, memberId) };
    // One group's rows, as a grouped row expands: { items, next_cursor }.
    const group = params.get('group');
    if (group !== null) return notificationGroupRows(service, memberId, group, { limit: Number(params.get('limit')) || undefined, before: params.get('before'), scope });
    const asked = params.get('view');
    const view: NotificationFeedView = NOTIFICATION_FEED_VIEWS.includes(asked as NotificationFeedView) ? asked as NotificationFeedView : 'updates';
    const limit = Number(params.get('limit')) || undefined;
    return notificationPage(service, memberId, { view, limit, before: params.get('before'), scope });
  }, { noStore: true });
}

/** Marks one group's unread notifications read ({ group_key }, in ?scope=), as opening a grouped row does. Answers { marked_read }. */
export async function POST(request: Request) {
  return workspaceRoute(request, async ({ service, memberId }) => {
    const body = await readWorkspaceBody(request, groupReadSchema);
    return markGroupRead(service, memberId, body.group_key, notificationScopeFrom(new URL(request.url).searchParams.get('scope')));
  });
}
