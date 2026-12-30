import {
  DEFAULT_DELAY_SETTINGS, delayProblem,
  type CreateDelayReasonInput, type DelayInput, type DelayReason, type DelayReasonsView, type DelaySettings, type DelaySettingsInput, type LateBy, type TaskDelay, type UpdateDelayReasonInput,
} from './task-delays';
import type { TemplateRole } from './task-templates';

/** Why work is late, in the demo: the server's part (lib/api/task-delays.ts) over a list of its own. It starts with the reasons a new workspace has. */

const NAMES = [
  'Waiting on a supplier or vendor', 'Waiting on a customer or client', 'Waiting on approval or a decision', 'Waiting on another team or an earlier step', 'Rework or quality problem', 'Test or inspection result',
  'Scope or requirements changed', 'Shipping, freight or customs', 'Parts, materials or stock', 'Not enough people or time', 'Budget or payment', 'Legal or compliance', 'Holiday or closure', 'Started or ordered late',
  'Priority changed', 'Original date was wrong', 'Other',
];
const idOf = (n: number) => `de1a7000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let reasons: DelayReason[] = NAMES.map((name, i) => ({ id: idOf(i + 1), name, needs_details: name === 'Other', correction: name === 'Original date was wrong', archived: false }));
let settings: DelaySettings = DEFAULT_DELAY_SETTINGS;
const delays: TaskDelay[] = [];
let made = 0;

const inOrder = () => [...reasons.filter((reason) => !reason.archived), ...reasons.filter((reason) => reason.archived)];
export const demoDelayReasons = (): DelayReasonsView => ({ ready: true, reasons: inOrder(), settings });
const taken = (name: string, but?: string) => {
  if (reasons.some((reason) => !reason.archived && reason.id !== but && reason.name.toLowerCase() === name.toLowerCase())) throw new Error(`"${name}" is already on the list.`);
};
export function demoCreateDelayReason(input: CreateDelayReasonInput): DelayReason {
  taken(input.name);
  const reason: DelayReason = { id: idOf(reasons.length + 1), name: input.name, needs_details: input.needs_details === true, correction: input.correction === true, archived: false };
  const open = reasons.filter((entry) => !entry.archived);
  // Other stays last, as on the server.
  const above = open.at(-1)?.needs_details && !reason.needs_details ? open.length - 1 : open.length;
  reasons = [...open.slice(0, above), reason, ...open.slice(above), ...reasons.filter((entry) => entry.archived)];
  return reason;
}
export function demoUpdateDelayReason(id: string, { position, ...input }: UpdateDelayReasonInput): DelayReason {
  const was = reasons.find((reason) => reason.id === id);
  if (!was) throw new Error('That reason is not in the demo.');
  const next = { ...was, ...input };
  if (!next.archived) taken(next.name, id);
  const open = inOrder().filter((reason) => !reason.archived || reason.id === id);
  const at = position ? position - 1 : was.archived && !next.archived ? open.length - 1 : open.findIndex((reason) => reason.id === id);
  const others = reasons.filter((reason) => reason.id !== id && !reason.archived);
  const list = next.archived ? others : [...others.slice(0, at), next, ...others.slice(at)];
  reasons = [...list, ...reasons.filter((reason) => reason.archived && reason.id !== id), ...(next.archived ? [next] : [])];
  return next;
}
export const demoUpdateDelaySettings = (input: DelaySettingsInput): DelaySettings => (settings = { ...settings, ...input });

export interface DemoDelayContext { nameOf: (id: string) => string | null; me: string | null; roles?: readonly TemplateRole[]; roleMembers?: Readonly<Record<string, string | null>> }

/** Keeps what someone said. from/to are null when it says nothing about dates. */
export function demoDelay(input: DelayInput, context: DemoDelayContext, facts: Omit<LateBy, 'from' | 'to' | 'days'> & { from: string | null; to: string | null; days: number | null; run_id: string | null; change_id: string | null }): TaskDelay {
  const problem = delayProblem(input, reasons, settings);
  if (problem) throw new Error(problem.message);
  const reason = reasons.find((entry) => entry.id === input.reason_id);
  const waiting = input.waiting_on;
  const role = waiting && 'role' in waiting ? context.roles?.find((entry) => entry.key === waiting.role) : null;
  const delay: TaskDelay = {
    id: `demo-delay-${++made}`, task_id: facts.task_id, run_id: facts.run_id, change_id: facts.change_id,
    reason: reason ? { id: reason.id, name: reason.name, correction: reason.correction } : null,
    waiting_on: !waiting ? null : 'name' in waiting ? { kind: 'other', member_id: null, role: null, name: waiting.name }
      : 'role' in waiting ? { kind: 'role', member_id: context.roleMembers?.[waiting.role] ?? null, role: waiting.role, name: role?.label ?? waiting.role }
        : { kind: 'member', member_id: waiting.member_id, role: null, name: context.nameOf(waiting.member_id) ?? 'Someone' },
    details: input.details || null, has_details: !!input.details, due_from: facts.from, due_to: facts.to, days: facts.days,
    by: context.me ? { id: context.me, name: context.nameOf(context.me) } : null, created_at: new Date().toISOString(), undone: false, first_said_at: null,
  };
  delays.unshift(delay);
  return delay;
}

/** Says it again: the dates it was about stay. */
export function demoCorrectDelay(id: string, input: DelayInput, context: DemoDelayContext): TaskDelay {
  const at = delays.findIndex((delay) => delay.id === id);
  if (at < 0) throw new Error('That is not in the demo.');
  const old = delays[at];
  const next = demoDelay(input, context, { task_id: old.task_id, from: old.due_from, to: old.due_to, days: old.days, run_id: old.run_id, change_id: old.change_id });
  delays.splice(delays.indexOf(old), 1);
  return Object.assign(next, { first_said_at: old.first_said_at ?? old.created_at });
}
/** What was said about tasks that are not steps of started work. */
export const demoPlainDelays = (): TaskDelay[] => delays.filter((delay) => !delay.run_id);
export const demoTaskDelays = (taskId: string): TaskDelay[] => delays.filter((delay) => delay.task_id === taskId);
export const demoChangeDelay = (changeId: string): TaskDelay | null => delays.find((delay) => delay.change_id === changeId) ?? null;
export const demoRunDelays = (runs: ReadonlySet<string>): TaskDelay[] => delays.filter((delay) => delay.run_id && runs.has(delay.run_id));
