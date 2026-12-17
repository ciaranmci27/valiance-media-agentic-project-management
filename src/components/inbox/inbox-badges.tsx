'use client';

import type { sortIssue } from '@/lib/communications/inbox-waiting';
import { Pill, type PillTone } from '@/components/ui/Pill';
import { CircleHelp, Flame, FolderCheck, ListChecks, Loader2, PenLine, Plus, Reply, ShieldAlert, ShieldCheck, Undo2, X, type LucideIcon } from 'lucide-react';
import { ICONS } from '@/lib/icons';
import { useRef, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Tooltip } from '@/components/ui/Tooltip';
import { appLocale } from '@/lib/region';
import { trustWords } from '@/lib/communications/trust-words';
import { INBOX_TAB_LABELS, isAgentChoice, type InboxMessage, type InboxThreadSummary, type SenderStanding, type SenderWarning, type ThreadProject, type ThreadState } from '@/lib/communications/inbox-types';
import { Button } from '@/components/ui/Button';
import { Popover } from '@/components/ui/Popover';
import type { SenderShield as SenderShieldWords } from './thread-parts';

/** A project the member cannot open: the server sends no name for it. */
export const OTHER_PROJECT = 'Another project';

const STATE: Record<ThreadState, { label: string; variant: 'danger' | 'info' | 'warning' | 'success' | 'default'; hint: string; icon?: LucideIcon }> = {
  needs_you: { label: INBOX_TAB_LABELS.needs_you, variant: 'warning', hint: 'A decision only you can make', icon: CircleHelp },
  new: { label: 'New', variant: 'info', hint: 'Received and awaiting review' },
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
export function rowStatus(row: InboxThreadSummary, waits: boolean, agentName: string, issue?: ReturnType<typeof sortIssue>): RowStatus | null {
  if (row.urgent && waits) return { tone: 'problem', label: 'Urgent', hint: `${agentName} marked this urgent`, icon: Flame };
  if (row.sender_warning) return { tone: 'problem', label: row.sender_warning.label, hint: row.sender_warning.reason, icon: ShieldAlert };
  if (waits) {
    if (row.needs_reply && !row.needs_you) return { tone: 'waiting', label: 'Needs reply', hint: 'Someone is waiting on your reply', icon: Reply };
    if (row.draft_ready && !row.needs_you) return { tone: 'waiting', label: 'Draft ready', hint: `${agentName} wrote the reply you asked for. Open it to copy it into your own mail.`, icon: PenLine };
    if (row.suggestion_count > 0) {
      const n = row.suggestion_count;
      return { tone: 'waiting', label: `${n} to review`, hint: `${n} ${n === 1 ? 'suggestion' : 'suggestions'} from ${agentName} waiting for you to add or skip`, icon: ListChecks };
    }
    if (row.needs_you) return { tone: 'waiting', label: INBOX_TAB_LABELS.needs_you, hint: 'A decision only you can make', icon: CircleHelp };
  }
  if (row.has_new && issue) return { tone: 'neutral', label: issue.label, hint: issue.message, icon: CircleHelp };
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

const SHIELD_TONE: Record<SenderShieldWords['tone'], string> = {
  problem: 'text-red-300 hover:bg-red-500/[0.12]',
  muted: 'text-zinc-400 hover:bg-white/[0.06]',
  confirmed: 'text-zinc-400 hover:bg-white/[0.06]',
};

/**
 * One small shield after the name it is about (senderShield says when): red
 * for a suspicious email that leaves something to act on, grey for one that
 * does not, a quiet check for a sender a person confirmed. The reason is its
 * tooltip; a tap opens Details: the reason, the email check's own result,
 * and, for people who may act on the thread, "This is really them", "Report
 * as fake" and Undo of either (onCheck). No pill, no extra rows.
 */
export function SenderShield({ shield, trust, onCheck, checking = false }: {
  shield: SenderShieldWords;
  trust: InboxMessage['trust'];
  onCheck?: (verdict: 'real' | 'fake' | 'undo') => void;
  /** A verdict is saving: the shield shows the spinner until the server answers. */
  checking?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const check = trust.check ?? null;
  const detail = trustWords(trust.level, trust.reason)?.detail ?? null;
  const Icon = shield.tone === 'confirmed' ? ShieldCheck : ShieldAlert;
  const choose = (verdict: 'real' | 'fake' | 'undo') => {
    setOpen(false);
    onCheck?.(verdict);
  };
  return (
    <>
      <Tooltip position="bottom" content={<span className="block max-w-xs whitespace-normal"><span className="font-medium">{shield.headline}.</span> {shield.reason}</span>}>
        <button
          ref={anchorRef}
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label={`${shield.tone === 'confirmed' ? 'Sender confirmed' : 'Sender warning'}: ${shield.headline}. ${shield.reason} Details`}
          className={`inline-flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${SHIELD_TONE[shield.tone]}`}
        >
          {checking ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Icon size={14} aria-hidden="true" />}
        </button>
      </Tooltip>
      <Popover
        anchorRef={anchorRef}
        open={open}
        onClose={() => setOpen(false)}
        align="start"
        width={320}
        className="rounded-xl border border-white/[0.08] bg-surface-raised p-3.5 shadow-2xl"
      >
        <div role="dialog" aria-label="Sender details" className="space-y-1.5 text-xs">
          <p className={`flex items-center gap-1.5 font-semibold ${shield.tone === 'problem' ? 'text-red-300' : 'text-zinc-100'}`}>
            <Icon size={13} className="flex-shrink-0" aria-hidden="true" />
            {shield.headline}
          </p>
          <p className="break-words text-zinc-300">{shield.reason}</p>
          {shield.notAbout && <p className="break-words text-zinc-400">Not about {shield.notAbout}, who wrote the original email.</p>}
          {check && <p className="text-zinc-400">{check.verdict === 'real' ? 'Confirmed' : 'Reported as fake'} by {check.by} on {formatDay(check.at)}.</p>}
          {detail && <p className="break-words text-zinc-400">{detail}</p>}
          {onCheck && (
            <div className="flex flex-wrap justify-end gap-1.5 pt-1.5">
              {check ? (
                <Button size="sm" variant="ghost" icon={<Undo2 size={12} aria-hidden="true" />} onClick={() => choose('undo')}>
                  {check.verdict === 'real' ? 'Undo confirmation' : 'Undo report'}
                </Button>
              ) : (
                <>
                  <Button size="sm" variant="ghost" icon={<ShieldAlert size={12} aria-hidden="true" />} onClick={() => choose('fake')}>Report as fake</Button>
                  <Button size="sm" variant="secondary" icon={<ShieldCheck size={12} aria-hidden="true" />} onClick={() => choose('real')}>This is really them</Button>
                </>
              )}
            </div>
          )}
        </div>
      </Popover>
    </>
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
