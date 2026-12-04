import { readWorkspaceBody, workspaceRoute } from '@/lib/api/workspace-route';
import { z } from 'zod';
import { GROUP_KEY } from '@/lib/notifications';
import { markGroupRead, markNotificationsRead, notificationGroupRows, notificationPage, notificationUnreadCount, unreadAgentNoticeSubjects } from '@/lib/api/notifications';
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

const readSchema = z.union([
  z.object({ group_key: z.string().regex(GROUP_KEY, 'group_key must be a group_key from a list of groups') }).strict(),
  z.object({ ids: z.array(z.string().uuid()).min(1).max(500) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);

/**
 * Marks the signed-in member's notifications read: one group's ({ group_key },
 * as opening a grouped row does), the ones named ({ ids }), or every unread
 * one ({ all: true }); a group and all stay in ?scope= (team or agents).
 * Answers { marked_read }.
 */
export async function POST(request: Request) {
  return workspaceRoute(request, async ({ service, memberId }) => {
    const body = await readWorkspaceBody(request, readSchema);
    const scope = notificationScopeFrom(new URL(request.url).searchParams.get('scope'));
    if ('group_key' in body) return markGroupRead(service, memberId, body.group_key, scope);
    return markNotificationsRead(service, memberId, 'ids' in body ? body.ids : 'all', scope);
  });
}
