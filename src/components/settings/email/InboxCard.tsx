'use client';

import Link from 'next/link';
import { AlertTriangle, Loader2, Pencil, Users } from 'lucide-react';
import { IconButton } from '@/components/ui/IconButton';
import { Badge } from '@/components/ui/Badge';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { Tooltip } from '@/components/ui/Tooltip';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { CopyValueButton, relativeTime } from '@/components/settings/EmailConnectChecklist';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { HandlerNotice } from './HandlerNotice';
import { handlerIssue, type SortingAgents } from './handler-readiness';
import { TRIAGE_MODE_OPTIONS, handlerSentence } from '@/components/settings/email/InboxForm';
import { currentError, inboxStatus, STATUS_DOT } from '@/components/settings/email/inbox-status';
import { AUTO_APPLY_WORDS, type InboxSettings } from '@/lib/communications/inbox-types';
import type { TeamMember } from '@/lib/types';

/**
 * One inbox on Settings > Email > Shared inboxes: its name, who
 * handles it and what that means, who else handles it, its own address, how
 * many of your addresses deliver to it, who else can read it, the defaults a
 * request falls back on (when set), how long mail is kept, which triage runs,
 * whether mail is coming in, and the switch and edit button.
 * How to connect it lives under Setup on the same page.
 */
/** The id of an inbox's Edit button, where focus returns when its form closes. */
export const inboxEditButtonId = (inboxId: string) => `inbox-edit-${inboxId}`;
/** The id of an inbox's row, where a link to it (?inbox=<id>) lands. */
export const inboxRowId = (inboxId: string) => `inbox-${inboxId}`;

export function InboxCard({
  inbox,
  team,
  sortingAgents,
  groups = [],
  projects = [],
  highlighted = false,
  toggling,
  editing,
  onEdit,
  onToggle,
  onMembers,
  moreActions = [],
}: {
  inbox: InboxSettings;
  team: TeamMember[];
  sortingAgents?: SortingAgents;
  groups?: { id: string; name: string }[];
  projects?: { id: string; name: string }[];
  /** A link opened it: marked until the page is left. */
  highlighted?: boolean;
  /** Its switch is saving: the switch and Edit keep focus but take no input. */
  toggling: boolean;
  /** Its edit form is open: the switch waits until the form is saved or closed. */
  editing: boolean;
  onEdit: () => void;
  onToggle: () => void;
  /** Opens its members (people and groups, member or handler). */
  onMembers?: () => void;
  /** Rarer actions, in its menu (an Owner's Make it personal). */
  moreActions?: RowAction[];
}) {
  const memberName = (id: string) => team.find((m) => m.id === id)?.name ?? 'Unknown member';
  const handler = inbox.handler_member_id ? team.find((m) => m.id === inbox.handler_member_id) ?? null : null;
  const issue = inbox.handler_member_id ? handlerIssue(handler ?? undefined, sortingAgents) : null;
  const handlerLabel = inbox.handler_member_id
    ? `${handler?.name ?? 'Unknown member'}${handler?.role === 'agent' ? ' (agent)' : ''}`
    : 'Nobody';
  const others = inbox.access_member_ids
    .filter((id) => id !== inbox.handler_member_id)
    .map(memberName)
    .sort((a, b) => a.localeCompare(b));
  const groupName = (id: string) => groups.find((g) => g.id === id)?.name ?? 'A group';
  const alsoHandled = (inbox.handlers ?? []).filter((h) => !h.is_primary)
    .map((h) => (h.group_id ? `${groupName(h.group_id)} (group)` : memberName(h.member_id as string)));
  const assignee = inbox.default_assignee_member_id
    ? memberName(inbox.default_assignee_member_id)
    : inbox.default_assignee_group_id ? `${groupName(inbox.default_assignee_group_id)} (its leads)` : null;
  const decider = inbox.decision_member_id
    ? memberName(inbox.decision_member_id)
    : inbox.decision_group_id ? `${groupName(inbox.decision_group_id)} (any member)` : null;
  const defaultProject = inbox.default_project_id ? projects.find((p) => p.id === inbox.default_project_id)?.name ?? 'A project' : null;
  const triage = TRIAGE_MODE_OPTIONS.find((option) => option.value === inbox.triage_mode)?.label ?? 'Current triage';
  const status = inboxStatus(inbox);
  const error = currentError(inbox);
  const count = inbox.project_address_count;
  const switchLocked = toggling || editing;

  return (
    <li id={inboxRowId(inbox.id)} tabIndex={-1}
      className={`px-4 py-4 space-y-3 scroll-mt-6 focus:outline-none ${highlighted ? 'bg-brand-500/[0.06] ring-1 ring-inset ring-brand-500/30 first:rounded-t-lg last:rounded-b-lg' : ''}`}>
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-medium text-white break-words">{inbox.name}</h3>
            <Badge variant={inbox.enabled ? 'success' : 'default'}>{inbox.enabled ? 'On' : 'Off'}</Badge>
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1 text-xs text-zinc-400">
            <span title={inbox.address} className="min-w-0 truncate font-mono">{inbox.address}</span>
            <CopyValueButton value={inbox.address} label={`Copy ${inbox.address}`} />
          </div>
        </div>
        <div className="flex items-center gap-2 flex-shrink-0">
          {toggling && (
            <Loader2 size={14} className="animate-spin text-zinc-400 motion-reduce:animate-none" role="status" aria-label={`Saving ${inbox.name}`} />
          )}
          {onMembers && <IconButton icon={<Users />} size="sm" label={`Who reads ${inbox.name}`} onClick={onMembers} />}
          <Tooltip content="Edit">
            <button
              type="button"
              id={inboxEditButtonId(inbox.id)}
              onClick={() => {
                if (!toggling) onEdit();
              }}
              aria-disabled={toggling || undefined}
              aria-label={`Edit ${inbox.name}`}
              className="p-1.5 text-zinc-400 hover:text-brand-300 hover:bg-brand-500/15 rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            >
              <Pencil size={14} aria-hidden="true" />
            </button>
          </Tooltip>
          <Tooltip content={editing ? 'Save or cancel the edit first' : inbox.enabled ? 'Turn off' : 'Turn on'}>
            <Toggle
              size="sm"
              checked={inbox.enabled}
              onChange={() => {
                if (!switchLocked) onToggle();
              }}
              aria-disabled={switchLocked || undefined}
              aria-label={`Receive mail for ${inbox.name}`}
            />
          </Tooltip>
          {moreActions.length > 0 && <RowActionsMenu actions={moreActions} label={`More for ${inbox.name}`} />}
        </div>
      </div>

      {inbox.enabled && (issue
        ? <HandlerNotice issue={issue} agentId={handler?.role === 'agent' ? handler.id : undefined} />
        : <p className="text-sm text-zinc-300">{handlerSentence(handler)}</p>)}

      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-xs">
        <div className="min-w-0">
          <dt className="text-zinc-400">Sorted by</dt>
          <dd className="text-zinc-200 break-words">{handlerLabel}</dd>
        </div>
        {alsoHandled.length > 0 && (
          <div className="min-w-0">
            <dt className="text-zinc-400">Also sorted by</dt>
            <dd className="text-zinc-200 break-words">{alsoHandled.join(', ')}</dd>
          </div>
        )}
        <div className="min-w-0">
          <dt className="text-zinc-400">Your addresses that deliver here</dt>
          <dd>
            <Link
              href={EMAIL_PAGES.addresses}
              className="rounded text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              {count === 0 ? 'None yet. Add one' : count === 1 ? '1 address' : `${count} addresses`}
            </Link>
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-zinc-400">{handler ? 'Also reads it' : 'Who reads it'}</dt>
          <dd className="text-zinc-200 break-words">
            {onMembers ? (
              <button type="button" onClick={onMembers} className="rounded text-left text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                {others.length ? others.join(', ') : 'Nobody else yet. Add people'}
              </button>
            ) : others.length ? others.join(', ') : 'Nobody else'}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-zinc-400">Keeps mail for</dt>
          <dd className="text-zinc-200">{inbox.retention_days === 1 ? '1 day' : `${inbox.retention_days} days`}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-zinc-400">Triage</dt>
          <dd className="text-zinc-200">{triage}</dd>
        </div>
        {handler?.role === 'agent' && (
          <div className="min-w-0">
            <dt className="text-zinc-400">The agent&apos;s changes</dt>
            <dd className="text-zinc-200">{inbox.auto_apply ? AUTO_APPLY_WORDS.on : AUTO_APPLY_WORDS.off}</dd>
          </div>
        )}
        {(assignee || defaultProject || decider) && (
          <div className="min-w-0 sm:col-span-2">
            <dt className="text-zinc-400">When a request leaves it out</dt>
            <dd className="text-zinc-200 break-words">
              {[
                assignee && `new work goes to ${assignee}`,
                defaultProject && `the project is ${defaultProject}`,
                decider && `decisions go to ${decider}`,
              ].filter(Boolean).join('; ').replace(/^./, (first) => first.toUpperCase())}
            </dd>
          </div>
        )}
      </dl>

      <p className="flex items-center gap-2 text-xs">
        <span aria-hidden="true" className={`h-2 w-2 flex-shrink-0 rounded-full ${STATUS_DOT[status.tone]}`} />
        <span className={status.tone === 'on' ? 'text-emerald-300' : 'text-zinc-400'}>{status.text}</span>
      </p>

      {error && (
        <p className="flex items-start gap-1.5 text-xs text-red-300">
          <AlertTriangle size={12} className="flex-shrink-0 mt-0.5" aria-hidden="true" />
          <span className="min-w-0 break-words">
            <span className="sr-only">Last error: </span>
            {error}
            {inbox.last_error_at && <span className="text-zinc-400"> ({relativeTime(inbox.last_error_at)})</span>}
          </span>
        </p>
      )}
    </li>
  );
}
