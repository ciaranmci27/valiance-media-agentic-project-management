'use client';

import { updateDelivers } from '@/lib/notification-defaults';

import { Bell, Mail, MessageCircle, Send, Zap } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { isModuleEnabled } from '@/lib/access-control';
import { addOptimistic, loadRead, peekReadBase, readSession, setReadData, useRead } from '@/lib/query-cache';
import { notificationPreferencesRead } from '@/lib/reads';
import { sendJson } from '@/lib/needs-you-actions';
import { demoUpdateNotificationPreferences } from '@/lib/demo-notifications';
import { AI_SECTION_HREFS } from '@/lib/ai-home';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { Button } from '@/components/ui/Button';
import { CardRow } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { toast } from '@/components/ui/Toast';
import { GroupLabel } from '@/components/projects/TabLayout';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import type { NotificationPreferencesPatch, NotificationPreferencesView } from '@/lib/api/notification-preferences';
import type { DeliveryKey } from '@/lib/notification-defaults';
import type { NotificationCategory } from '@/lib/types';
import type { ModuleId } from '@/lib/modules/registry';

/**
 * The module each category belongs to; one missing here is core. A category
 * of a switched-off module has nothing to notify about, so its row is hidden,
 * and a group left with no rows goes with it. Stored choices stay as they are.
 */
const CATEGORY_MODULE: Partial<Record<NotificationCategory, ModuleId>> = {
  project_contacts: 'contacts',
  portal_settings: 'portal',
  portal_updates: 'portal',
  time_entries: 'time',
  invoice_drafts: 'billing',
  contact_created: 'contacts',
  contact_deleted: 'contacts',
  contact_updates: 'contacts',
  lead_created: 'sales',
  lead_deleted: 'sales',
  lead_status: 'sales',
  lead_updates: 'sales',
  lead_interactions: 'sales',
  lead_proposals: 'sales',
  lead_contacts: 'sales',
  lead_conversions: 'sales',
  agent_suggestions: 'agents',
  agent_goals: 'agents',
  agent_autonomous: 'agents',
  agent_activity: 'agents',
};

const NOTIF_GROUPS: {
  group: string;
  adminOnly?: boolean;
  items: { key: NotificationCategory; label: string; desc: string }[];
}[] = [
  {
    group: 'Tasks',
    items: [
      { key: 'task_created', label: 'Task created', desc: 'A new task is created' },
      { key: 'task_deleted', label: 'Task deleted', desc: 'A task is deleted' },
      {
        key: 'task_status',
        label: 'Status changes',
        desc: 'A task moves to In progress, Done or another status',
      },
      { key: 'task_assignments', label: 'Assignments', desc: 'Someone is assigned to a task' },
      {
        key: 'task_updates',
        label: 'General updates',
        desc: 'Priority, title, and other task changes',
      },
      { key: 'task_subtasks', label: 'Subtasks', desc: 'Subtasks added, completed, or removed' },
      { key: 'task_comments', label: 'Comments', desc: 'Comments added, edited, or removed' },
    ],
  },
  {
    group: 'Projects',
    items: [
      { key: 'project_created', label: 'Project created', desc: 'A new project is created' },
      {
        key: 'project_deleted',
        label: 'Project archived',
        desc: 'A project is archived or deleted',
      },
      { key: 'project_updates', label: 'Project updates', desc: 'Project details changed' },
      { key: 'project_contacts', label: 'Project contacts', desc: 'Contacts linked or removed' },
      {
        key: 'portal_settings',
        label: 'Portal settings',
        desc: 'Portal enabled, disabled, or configured',
      },
      {
        key: 'portal_updates',
        label: 'Portal updates',
        desc: 'Timeline updates posted, edited, or removed',
      },
      {
        key: 'time_entries',
        label: 'Time tracking',
        desc: 'Time entries logged, updated, or deleted',
      },
      {
        key: 'invoice_drafts',
        label: 'Invoice drafts',
        desc: 'An invoice was drafted for you to review and send (retainers and scheduled hours). Email is a morning summary.',
      },
      {
        key: 'entity_files',
        label: 'File attachments',
        desc: 'Files attached or removed from entities',
      },
    ],
  },
  {
    group: 'Contacts',
    items: [
      { key: 'contact_created', label: 'Contact created', desc: 'A new contact is added' },
      { key: 'contact_deleted', label: 'Contact deleted', desc: 'A contact is removed' },
      { key: 'contact_updates', label: 'Contact updates', desc: 'Contact details changed' },
    ],
  },
  {
    group: 'Team',
    items: [
      { key: 'team_members', label: 'Team changes', desc: 'Members added, invited, or removed' },
      { key: 'api_keys', label: 'API keys', desc: 'API keys created, edited or revoked' },
    ],
  },
  {
    group: 'Leads',
    items: [
      { key: 'lead_created', label: 'Lead created', desc: 'A new lead is created' },
      { key: 'lead_deleted', label: 'Lead archived', desc: 'A lead is archived or deleted' },
      { key: 'lead_status', label: 'Status changes', desc: 'Lead moved between pipeline stages' },
      { key: 'lead_updates', label: 'General updates', desc: 'Field changes and detail updates' },
      {
        key: 'lead_interactions',
        label: 'Interactions',
        desc: 'Calls, emails, meetings added or updated',
      },
      { key: 'lead_proposals', label: 'Proposals', desc: 'Proposals added, updated, or removed' },
      { key: 'lead_contacts', label: 'Contacts', desc: 'Contacts linked or removed from leads' },
      { key: 'lead_conversions', label: 'Conversions', desc: 'Lead converted to a project' },
    ],
  },
  {
    group: 'Agent',
    adminOnly: true,
    items: [
      {
        key: 'agent_suggestions' as NotificationCategory,
        label: 'Suggestions',
        desc: 'AI agent submits or resubmits suggestions',
      },
      {
        key: 'agent_goals' as NotificationCategory,
        label: 'Goals',
        desc: 'Agent goals created, updated, or archived',
      },
      {
        key: 'agent_autonomous' as NotificationCategory,
        label: 'Autonomous toggle',
        desc: 'Autonomous agents enabled or disabled on a project',
      },
      {
        key: 'agent_activity' as NotificationCategory,
        label: 'Activity',
        desc: 'General AI agent activity and status updates',
      },
    ],
  },
];

type Channel = 'in_app' | 'email' | 'chat';

// The cache outlives a settings page visit, so its pending saves must too.
const preferenceSaves = new Map<string, Promise<void>>();

// Keep pending choices layered over confirmed preferences. Each PATCH returns
// the whole view, so wait for the previous response before sending the next.
export function notificationSaver(isDemoMode: boolean, memberId: string | null) {
  const session = readSession();
  const read = notificationPreferencesRead(isDemoMode);
  const key = `${session}:${read.key}:${memberId}`;
  const active = () => session === readSession() && !!peekReadBase(read);
  return (patch: NotificationPreferencesPatch, words: string) => {
    if (!memberId || !active()) return Promise.resolve();
    const pending = addOptimistic({
      applies: (key) => key === read.key,
      apply: (data) => {
        const before = data as NotificationPreferencesView;
        return {
          ...before,
          in_app: { ...before.in_app, ...patch.in_app },
          email: { ...before.email, ...patch.email },
          chat: { ...before.chat, ...patch.chat },
          email_enabled: patch.email_enabled ?? before.email_enabled,
          chat_enabled: patch.chat_enabled ?? before.chat_enabled,
        };
      },
    });
    const previous = preferenceSaves.get(key) ?? Promise.resolve();
    const save = previous.then(async () => {
      try {
        if (!active()) return;
        const after = isDemoMode
          ? demoUpdateNotificationPreferences(patch)
          : await sendJson<NotificationPreferencesView>('/api/workspace/notification-preferences', patch, 'PATCH');
        if (!active()) return;
        setReadData(read, () => after);
        toast('success', words);
      } catch (error) {
        if (!active()) return;
        toast('error', error instanceof Error && error.message ? error.message : 'Could not save that');
        await loadRead(read, { force: true }).catch(() => undefined);
      } finally {
        // The confirmed response now owns this choice. Keep later layers.
        pending.rollback();
        if (preferenceSaves.get(key) === save) preferenceSaves.delete(key);
      }
    });
    preferenceSaves.set(key, save);
    return save;
  };
}

/**
 * Settings > Notifications: everything shows in the app; each person chooses
 * what also reaches them by email or in their own chat. The needs_you delivery key (questions,
 * approvals, stuck agents) leads, on for both by default once a channel is
 * on; then each kind of update. Switches save at once (Rule 8).
 */
export function NotificationPreferencesSection({ canManageAgents }: { canManageAgents: boolean }) {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const prefs = useRead(notificationPreferencesRead(isDemoMode));
  const save = notificationSaver(isDemoMode, teamMemberId);

  if (prefs.failed) {
    return <EmptyState framed variant="error" title="Could not load your notification settings" description="Check your connection, then try again." onRetry={prefs.reload} />;
  }
  const view = prefs.data;
  if (!view) {
    return <div className="glass-card h-64 animate-pulse rounded-xl motion-reduce:animate-none" role="status" aria-label="Loading notification settings" />;
  }

  const emailOn = view.email_enabled && view.email_available;
  const chatOn = view.chat_enabled && view.chat_available;
  const flip = (channel: Channel, key: DeliveryKey, label: string) => {
    const now = channel === 'in_app' ? view.in_app[key as NotificationCategory] : view[channel][key];
    const where = channel === 'in_app' ? 'in the app' : channel === 'email' ? 'by email' : 'in chat';
    void save({ [channel]: { [key]: !now } } as NotificationPreferencesPatch, `${label} ${now ? 'off' : 'on'} ${where}`);
  };
  const groups = NOTIF_GROUPS.filter((g) => !g.adminOnly || canManageAgents).map((g) => ({
    ...g,
    items: g.items.filter(({ key }) => {
      const mod = CATEGORY_MODULE[key];
      return !mod || isModuleEnabled(access, mod);
    }),
  })).filter((g) => g.items.length > 0);

  const columns = (
    <div className="flex flex-shrink-0 items-center gap-3 text-[11px] text-zinc-500" aria-hidden="true">
      <span className="w-11 text-center">App</span>
      <span className={`w-11 text-center ${emailOn ? '' : 'text-zinc-600'}`}>Email</span>
      <span className={`w-11 text-center ${chatOn ? '' : 'text-zinc-600'}`}>Chat</span>
    </div>
  );

  // One switch per channel, in the same three columns on every row.
  const switches = (key: DeliveryKey | null, label: string, inApp: boolean, email: boolean, chat: boolean) => (
    <div className="ml-auto flex flex-shrink-0 items-center gap-3">
      <span className="flex w-11 justify-center">
        {key === null
          // Questions, approvals and blockers are always on in the app: shown as an on switch that cannot be turned off.
          ? <Toggle checked disabled onChange={() => undefined} aria-label={`${label} in the app, always on`} />
          : <Toggle checked={inApp} onChange={() => flip('in_app', key, label)} aria-label={`${label} in the app`} />}
      </span>
      <span className="flex w-11 justify-center"><Toggle checked={email} disabled={!emailOn || !inApp} onChange={() => flip('email', key ?? 'needs_you', label)} aria-label={`${label} by email`} /></span>
      <span className="flex w-11 justify-center"><Toggle checked={chat} disabled={!chatOn || !inApp} onChange={() => flip('chat', key ?? 'needs_you', label)} aria-label={`${label} in chat`} /></span>
    </div>
  );

  return (
    <div className="space-y-6">
      {/* The channels and the one thing that always reaches you, side by side on wide screens (Rule 9). */}
      <CardRow className="lg:grid-cols-2">
        <section id="notifications" className="glass-card card-fill scroll-mt-6 rounded-xl p-4 lg:p-5">
          <SettingsSectionHeader icon={Send} title="How you hear" description="Everything shows here in the app. Choose what also reaches you by email or in your chat." />
          <div className="divide-y divide-white/[0.06]">
            <ChannelRow
              icon={<Mail size={16} />}
              title="Email"
              line={view.email_available ? 'To the address you sign in with.' : 'Email sending is not set up yet. An Owner sets it up in Settings > Email.'}
              checked={emailOn}
              disabled={!view.email_available}
              onChange={() => void save({ email_enabled: !view.email_enabled }, view.email_enabled ? 'Email notifications off' : 'Email notifications on')}
            />
            <ChannelRow
              icon={<MessageCircle size={16} />}
              title="Chat"
              line={view.chat_available
                ? 'A message from your workspace bot on your linked account, with a link back here.'
                : 'Link a chat account first, so the bot can reach you.'}
              action={view.chat_available ? undefined : <Button size="sm" variant="secondary" href={AI_SECTION_HREFS['chat-accounts']}>Link an account</Button>}
              checked={chatOn}
              disabled={!view.chat_available}
              onChange={() => void save({ chat_enabled: !view.chat_enabled }, view.chat_enabled ? 'Chat notifications off' : 'Chat notifications on')}
            />
          </div>
        </section>

        <section className="glass-card card-fill rounded-xl p-4 lg:p-5" aria-labelledby="needs-you-delivery">
          <SettingsSectionHeader icon={Zap} headingId="needs-you-delivery" title="Questions, approvals and blockers" description="These always appear in My Tasks. Choose whether to get them by email or chat too." />
          <div className="flex justify-end pb-2">{columns}</div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4 border-t border-white/[0.06] py-2.5">
            <p className="min-w-0 text-sm text-zinc-300">Everything waiting on you</p>
            {switches(null, 'Questions, approvals and blockers', true, emailOn && view.email.needs_you, chatOn && view.chat.needs_you)}
          </div>
        </section>
      </CardRow>

      <section className="glass-card rounded-xl p-4 lg:p-5" aria-labelledby="updates-delivery">
        <SettingsSectionHeader icon={Bell} headingId="updates-delivery" title="Updates" description="Alerts from people go to Notifications. Agent alerts go to AI Agents > Activity > Updates. Off in the app means off everywhere." />
        {/* Two columns of kinds on wide screens, so each label sits beside its switches (Rule 19). */}
        <div className="xl:columns-2 xl:gap-10">
          {groups.map(({ group, items }) => (
            <div key={group} className="break-inside-avoid pb-6 last:pb-0">
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                <GroupLabel as="h3">{group}</GroupLabel>
                {columns}
              </div>
              <div className="divide-y divide-white/[0.06]">
                {items.map(({ key, label, desc }) => (
                  <div key={key} className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm text-zinc-300">{label}</p>
                      <p className="mt-0.5 text-xs text-zinc-400">{view.in_app[key] ? desc : 'Off in the app, so it is not sent anywhere.'}</p>
                    </div>
                    {switches(
                      key,
                      `${group}: ${label}`,
                      view.in_app[key],
                      updateDelivers({ inApp: view.in_app[key], channelOn: emailOn, choice: view.email[key] }),
                      updateDelivers({ inApp: view.in_app[key], channelOn: chatOn, choice: view.chat[key] }),
                    )}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

/** One way to hear: what it is, where it goes (or the step to set it up), and its switch. */
function ChannelRow({ icon, title, line, action, checked, disabled, onChange }: {
  icon: React.ReactNode; title: string; line: string; action?: React.ReactNode; checked: boolean; disabled: boolean; onChange: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="flex min-w-0 items-start gap-3">
        <span className="mt-0.5 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-zinc-300" aria-hidden="true">{icon}</span>
        <div className="min-w-0">
          <p className="text-sm font-medium text-zinc-200">{title}</p>
          <p className="mt-0.5 text-xs text-zinc-400">{line}</p>
          {action && <div className="mt-2">{action}</div>}
        </div>
      </div>
      <Toggle checked={checked} disabled={disabled} onChange={onChange} aria-label={`${title} notifications`} />
    </div>
  );
}
