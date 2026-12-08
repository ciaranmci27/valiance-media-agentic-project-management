'use client';

import { Pill, type PillTone } from '@/components/ui/Pill';
import { CircleHelp, Flame, FolderCheck, ListChecks, Loader2, MoreHorizontal, PenLine, Plus, Reply, ShieldAlert, ShieldCheck, Undo2, X, type LucideIcon } from 'lucide-react';
import { ICONS } from '@/lib/icons';
import { useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Tooltip } from '@/components/ui/Tooltip';
import { appLocale } from '@/lib/region';
import { trustWords } from '@/lib/communications/trust-words';
import { isAgentChoice, type InboxMessage, type InboxThreadSummary, type SenderStanding, type SenderWarning, type ThreadProject, type ThreadState } from '@/lib/communications/inbox-types';
import { suspiciousLabel, UNVERIFIED_LINE, warningText } from '@/lib/communications/sender-standing';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';

/** A project the member cannot open: the server sends no name for it. */
export const OTHER_PROJECT = 'Another project';

const STATE: Record<ThreadState, { label: string; variant: 'danger' | 'info' | 'warning' | 'success' | 'default'; hint: string; icon?: LucideIcon }> = {
  needs_you: { label: 'Needs you', variant: 'warning', hint: 'A decision only you can make', icon: CircleHelp },
  new: { label: 'New', variant: 'info', hint: 'Waiting for the agent to read it' },
  needs_reply: { label: 'Needs reply', variant: 'warning', hint: 'Someone is waiting on your reply', icon: Reply },
  handled: { label: 'Handled', variant: 'success', hint: 'Dealt with' },
  ignored: { label: 'Filtered', variant: 'default', hint: 'Nobody needs to read it: your mail rules, bulk mail, usage alerts, promotions, auto-replies' },
};

export function ThreadStateBadge({ state, tooltip = true }: { state: ThreadState; tooltip?: boolean }) {
  const config = STATE[state];
  const Icon = config.icon;
  return (
    <Tooltip content={config.hint} disabled={!tooltip}>
      <Badge variant={config.variant} className="gap-1">
        {Icon && <Icon size={11} aria-hidden="true" />}
        {config.label}
      </Badge>
    </Tooltip>
  );
}

/** A list row's one status (DESIGN.md Rule 7): what it is, in a few words, and why on hover. */
export interface RowStatus {
  tone: PillTone;
  label: string;
  hint: string;
  icon: LucideIcon;
}

/**
 * The one Pill a list row shows, most pressing first: urgent, a sender who
 * may not be who they say, what waits on you (the reply owed, the draft to
 * copy, the suggestions to review, or a decision), then a project the agent
 * chose for you to confirm. Nothing for the rest: bold says it waits, and
 * the project shows as plain text.
 */
export function rowStatus(row: InboxThreadSummary, waits: boolean, agentName: string): RowStatus | null {
  if (row.urgent && waits) return { tone: 'problem', label: 'Urgent', hint: `${agentName} marked this urgent`, icon: Flame };
  if (row.sender_warning) return { tone: 'problem', label: row.sender_warning.label, hint: row.sender_warning.reason, icon: ShieldAlert };
  if (waits) {
    if (row.needs_reply && !row.needs_you) return { tone: 'waiting', label: 'Needs reply', hint: 'Someone is waiting on your reply', icon: Reply };
    if (row.draft_ready && !row.needs_you) return { tone: 'waiting', label: 'Draft ready', hint: `${agentName} wrote the reply you asked for. Open it to copy it into your own mail.`, icon: PenLine };
    if (row.suggestion_count > 0) {
      const n = row.suggestion_count;
      return { tone: 'waiting', label: `${n} to review`, hint: `${n} ${n === 1 ? 'suggestion' : 'suggestions'} from ${agentName} waiting for you to add or skip`, icon: ListChecks };
    }
    if (row.needs_you) return { tone: 'waiting', label: 'Needs you', hint: 'A decision only you can make', icon: CircleHelp };
  }
  if (row.confirm_project) return { tone: 'info', label: 'Confirm project', hint: `${agentName} chose the project. Open the thread to confirm it or pick another.`, icon: FolderCheck };
  return null;
}

/** The row's one status as a Pill, with why on hover and for screen readers. */
export function RowStatusPill({ status }: { status: RowStatus }) {
  const Icon = status.icon;
  return (
    <Tooltip content={status.hint}>
      <Pill tone={status.tone} icon={<Icon />} className="max-w-[200px] truncate">
        {status.label}
        <span className="sr-only">: {status.hint}</span>
      </Pill>
    </Tooltip>
  );
}

/** How the thread's project was chosen, in a sentence (the chip's tooltip and the project dialog). */
export function projectSourceHint(project: ThreadProject, agentName: string): string {
  switch (project.source) {
    case 'mapped': return 'Matched by a client contact, domain or email address.';
    case 'inferred': return `${agentName} chose this project. Confirm it or pick another.`;
    case 'guessed': return `${agentName} guessed this project: nothing in the email matched one. Confirm it or pick another.`;
    case 'address': return project.address ? `Sent to ${project.address}, this project's own address.` : "Sent to this project's own email address.";
    default: return 'Chosen or confirmed by a person.';
  }
}

const STATE_DOT: Record<ThreadState, string> = {
  needs_you: 'bg-amber-400',
  new: 'bg-sky-400',
  needs_reply: 'bg-amber-300',
  handled: 'bg-emerald-400',
  ignored: 'bg-zinc-500',
};

/** The thread's state as a dot and a word, for a quiet meta line. `hint` replaces the generic tooltip. */
export function ThreadStateDot({ state, hint }: { state: ThreadState; hint?: string }) {
  const config = STATE[state];
  return (
    <Tooltip content={hint ?? config.hint}>
      {/* Focusable so a keyboard reaches the hint; screen readers hear it with the label. */}
      <span tabIndex={0} className="inline-flex items-center gap-1.5 rounded text-xs font-medium text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
        <span className={`h-1.5 w-1.5 rounded-full ${STATE_DOT[state]}`} aria-hidden="true" />
        {config.label}
        <span className="sr-only">. {hint ?? config.hint}</span>
      </span>
    </Tooltip>
  );
}

const CHIP = 'inline-flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs font-medium';
const CHIP_BUTTON = 'transition-colors hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

/**
 * A thread on no project: an amber "Set project" (or "Pick a project" when
 * its sender maps to several) that opens the project dialog.
 */
function NoProjectChip({ candidates, onEdit }: {
  candidates: { name: string | null }[];
  /** Absent for members who can only view the inbox. */
  onEdit?: () => void;
}) {
  const hint = candidates.length > 1 ? `Matched ${candidates.length} projects: ${candidates.map((c) => c.name ?? OTHER_PROJECT).join(', ')}` : 'No project yet.';
  const label = candidates.length > 1 ? `Pick a project (${candidates.length} match)` : 'Set project';
  return (
    <Tooltip content={hint}>
      {onEdit ? (
        <button type="button" onClick={onEdit} className={`${CHIP} text-amber-300 ${CHIP_BUTTON}`}>
          <span className="truncate">{label}</span>
          <span className="sr-only">. {hint}</span>
        </button>
      ) : (
        <span className={`${CHIP} text-amber-300`}><span className="truncate">{label}</span><span className="sr-only">. {hint}</span></span>
      )}
    </Tooltip>
  );
}

/**
 * Every project a thread is filed on, strongest first, each a chip: the
 * agent's own choice reads amber with a "Confirm" button, and a member who
 * can triage removes one with its X and adds another with "+ Project". With
 * no project at all it is the single "Set project" chip.
 */
export function ProjectChips({ projects, candidates, agentName, colorOf, onAdd, onConfirm, onRemove }: {
  projects: ThreadProject[];
  candidates: { name: string | null }[];
  agentName: string;
  colorOf: (projectId: string) => string | undefined;
  /** These three are absent for members who can only view the inbox. */
  onAdd?: () => void;
  onConfirm?: (project: ThreadProject) => void;
  onRemove?: (project: ThreadProject) => void;
}) {
  if (projects.length === 0) {
    return <NoProjectChip candidates={candidates} onEdit={onAdd} />;
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-1" aria-label="Projects">
      {projects.map((project) => {
        const agentChoice = isAgentChoice(project.source);
        const hint = projectSourceHint(project, agentName);
        const color = colorOf(project.id);
        return (
          <span key={project.id} className={`${CHIP} ${agentChoice ? 'text-amber-300' : 'text-zinc-200'} bg-white/[0.03] pr-0.5`}>
            <Tooltip content={hint}>
              {/* Focusable so a keyboard reaches how the project was chosen. */}
              <span tabIndex={0} className="inline-flex min-w-0 items-center gap-1.5 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                {color && <span className="h-2 w-2 flex-shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />}
                {agentChoice && <ICONS.ai size={11} className="flex-shrink-0" aria-hidden="true" />}
                <span className="truncate">{project.name}</span>
                <span className="sr-only">. {hint}</span>
              </span>
            </Tooltip>
            {agentChoice && onConfirm && (
              <button
                type="button"
                onClick={() => onConfirm(project)}
                className={`ml-0.5 rounded px-1 font-normal text-amber-300/90 ${CHIP_BUTTON}`}
              >
                Confirm<span className="sr-only"> {project.name}</span>
              </button>
            )}
            {onRemove && (
              <button
                type="button"
                onClick={() => onRemove(project)}
                aria-label={`Remove ${project.name} from this thread`}
                className={`rounded p-0.5 text-zinc-500 hover:text-white ${CHIP_BUTTON}`}
              >
                <X size={11} aria-hidden="true" />
              </button>
            )}
          </span>
        );
      })}
      {onAdd && (
        <button type="button" onClick={onAdd} className={`${CHIP} text-zinc-400 hover:text-white ${CHIP_BUTTON}`}>
          <Plus size={11} aria-hidden="true" />
          Project
          <span className="sr-only"> (add another project to this thread)</span>
        </button>
      )}
    </span>
  );
}

/**
 * A suspicious thread's red pill, the only red sender state: "May not be
 * from Dana Lee", the reason on hover and for screen readers. Verified,
 * known and unverified senders show nothing in the list.
 */
export function SenderWarningPill({ warning }: { warning: SenderWarning }) {
  return (
    <Tooltip content={warning.reason}>
      <Pill tone="problem" icon={<ShieldAlert />} className="max-w-[220px] truncate">
        {warning.label}
        <span className="sr-only">: {warning.reason}</span>
      </Pill>
    </Tooltip>
  );
}

/** An email's standing, or for one from an older server or the demo, its check read as one. */
export function messageStanding(trust: InboxMessage['trust']): SenderStanding {
  return trust.standing ?? (trust.level === 'trusted' ? 'verified' : 'unverified');
}

/**
 * Who sent an email, under the sender. Verified and known: nothing, unless a
 * person vouched (then a quiet "Confirmed by <name> on <date>" with Undo).
 * Unverified: one quiet grey line, the email check's own result behind
 * Details. Suspicious: the red pill and, under it, the reason in plain words
 * (visible on phones too). People who may act on the thread get "This is
 * really them", "Report as fake" and Undo of either (onCheck).
 */
export function SenderStandingNote({ trust, sender, onCheck, checking = false }: {
  trust: InboxMessage['trust'];
  sender: { name?: string | null; address?: string | null } | null;
  onCheck?: (verdict: 'real' | 'fake' | 'undo') => void;
  /** A verdict is saving: the menu's place shows the spinner until the server answers. */
  checking?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const standing = messageStanding(trust);
  const check = trust.check ?? null;
  const confirmed = check?.verdict === 'real';
  if ((standing === 'verified' || standing === 'known') && !confirmed) return null;
  const detail = trustWords(trust.level, trust.reason)?.detail ?? null;
  const reason = warningText(trust.signals ?? []);
  const real: RowAction = { label: 'This is really them', icon: <ShieldCheck size={14} aria-hidden="true" />, onClick: () => onCheck?.('real') };
  const fake: RowAction = { label: 'Report as fake', icon: <ShieldAlert size={14} aria-hidden="true" />, onClick: () => onCheck?.('fake'), variant: 'danger' };
  const undo: RowAction = { label: confirmed ? 'Undo confirmation' : 'Undo report', icon: <Undo2 size={14} aria-hidden="true" />, onClick: () => onCheck?.('undo') };
  const actions: RowAction[] = !onCheck ? []
    : confirmed ? [undo, fake]
      : check?.verdict === 'fake' ? [undo, real]
        : [real, fake];
  const menu = checking ? (
    <Loader2 size={14} className="mx-0.5 animate-spin text-zinc-400 motion-reduce:animate-none" role="status" aria-label="Saving" />
  ) : actions.length > 0 && (
    <Tooltip content="Is this really them?">
      <RowActionsMenu
        actions={actions}
        label="Is this really them?"
        icon={<MoreHorizontal size={14} aria-hidden="true" />}
        triggerClassName="!p-0.5 text-zinc-400"
      />
    </Tooltip>
  );
  return (
    <div className="mt-1 text-[11px]">
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
        {standing === 'suspicious' ? (
          <Pill tone="problem" icon={<ShieldAlert />}>{suspiciousLabel(sender)}</Pill>
        ) : confirmed ? (
          <span className="inline-flex items-center gap-1 break-words text-zinc-400">
            <ShieldCheck size={11} aria-hidden="true" />
            Confirmed by {check!.by} on {formatDay(check!.at)}
          </span>
        ) : (
          <span className="break-words text-zinc-400">{UNVERIFIED_LINE}</span>
        )}
        {standing === 'unverified' && detail && (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="rounded text-zinc-400 underline decoration-dotted underline-offset-2 hover:text-zinc-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            {open ? 'Hide details' : 'Details'}
          </button>
        )}
        {menu}
      </div>
      {standing === 'suspicious' && reason && <p className="mt-1 break-words text-red-300">{reason}</p>}
      {open && detail && <p className="mt-0.5 break-words text-zinc-400">{detail}</p>}
    </div>
  );
}

export function formatListTime(value: string): string {
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return new Intl.DateTimeFormat(appLocale(), { hour: 'numeric', minute: '2-digit' }).format(date);
  }
  return new Intl.DateTimeFormat(appLocale(), { month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) }).format(date);
}

export function formatFullTime(value: string): string {
  return new Intl.DateTimeFormat(appLocale(), { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value));
}

/** A day in a sentence: "Nov 17", with the year when it is not this one. */
export function formatDay(value: string): string {
  const date = new Date(value);
  return new Intl.DateTimeFormat(appLocale(), { month: 'short', day: 'numeric', ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) }).format(date);
}

/**
 * When a meeting ran, in the viewer's time: "Tue, Nov 11, 3:00 to 4:00 PM".
 * A meeting past midnight names both days; one with no start says nothing.
 */
export function formatMeetingTime(startsAt: string | null, endsAt: string | null): string | null {
  if (!startsAt) return null;
  const start = new Date(startsAt);
  const sameYear = start.getFullYear() === new Date().getFullYear();
  const day = (date: Date) => new Intl.DateTimeFormat(appLocale(), { weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) }).format(date);
  const time = (date: Date, period = true) => {
    // The workspace locale's clock: 12-hour drops a shared AM/PM, 24-hour has none to drop.
    const text = new Intl.DateTimeFormat(appLocale(), { hour: 'numeric', minute: '2-digit' }).format(date);
    return period ? text : text.replace(/\s?[AP]\.?\s?M\.?$/i, '');
  };
  if (!endsAt) return `${day(start)}, ${time(start)}`;
  const end = new Date(endsAt);
  if (start.toDateString() !== end.toDateString()) return `${day(start)}, ${time(start)} to ${day(end)}, ${time(end)}`;
  // "3:00 to 4:00 PM" when both share the half of the day, else "11:30 AM to 12:30 PM".
  const samePeriod = (start.getHours() < 12) === (end.getHours() < 12);
  return `${day(start)}, ${time(start, !samePeriod)} to ${time(end)}`;
}

export function formatBytes(bytes: number | null): string {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
