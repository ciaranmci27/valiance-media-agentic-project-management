import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import {
  AI_BUDGET_ROLE_LABELS, AI_BUDGET_ROLES, aiBudgetMonth, extendAiBudgetSchema, aiBudgetPercent, budgetState, extendStep, sortUsage,
  type AiBudgetRole, type AiBudgetState, type AiBudgetUsage, type ExtendAiBudget, type SetAiBudget,
} from '@/lib/ai-budgets';

export { extendAiBudgetSchema, type ExtendAiBudget };
import { priceTokens } from '@/lib/ai-prices';
import { formatUsd } from '@/lib/agent-limits';
import { ApiError, forbidden, notFound } from './errors';
import { agentLimitsRow, loadLimitState, missingLimitsSchema, setAgentLimits } from './agent-limits';
import { assertPersonCaller } from './people-only';
import { upsertNotification } from './notifications';
import { insertAuditRows } from './audit';
import { afterResponse } from './after-response';

/**
 * AI budgets on the server (20261206700000_ai_budgets.sql; rules in
 * src/lib/ai-budgets.ts): reading and setting budgets, this month's standing
 * of each, and evaluateAiBudgets, which after each usage report and each
 * budget change stores the standing (pm.ai_budget_periods) and tells people
 * once at 80% and once at 100%. At 100% the agents it covers stop: before a
 * turn (aiBudgetStop: GET /api/v1/agents/me/status, run start, task claim,
 * chat claim) they are refused, and chat for them is held until the budget
 * is extended (extendAiBudget), raised or removed, or the month ends. Writes
 * during a running turn are never refused by a budget here.
 *
 * A database before the migration reads as no budgets; setting one answers
 * 503 migration_pending.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

const PEOPLE_ROLES = new Set<string>(AI_BUDGET_ROLES);
const num = (value: unknown) => (Number.isFinite(Number(value)) ? Number(value) : 0);
const round2 = (value: number) => Math.round(value * 100) / 100;
const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

const migrationPending = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'AI budgets work once the database update 20261206700000_ai_budgets.sql is applied', { reason: 'migration_pending' });

/** Members of the team, as budgets need them. */
interface MemberRow { id: string; name: string; role: string; status: string; delegate_of: string | null; avatar_url: string | null; created_at?: string | null }
// team_members.avatar (the picture's address), read under its own name and answered as avatar_url (memberOf).
const MEMBER_COLUMNS = 'id, name, role, status, delegate_of, avatar, created_at';

function memberOf(row: Row): MemberRow {
  return {
    id: row.id, name: row.name ?? 'Someone', role: row.role, status: row.status ?? 'active',
    delegate_of: row.delegate_of ?? null, avatar_url: row.avatar ?? null, created_at: row.created_at ?? null,
  };
}

async function membersWhere(db: SupabaseClient, column: 'id' | 'delegate_of', ids: string[]): Promise<MemberRow[]> {
  if (!ids.length) return [];
  const { data, error } = await db.from('team_members').select(MEMBER_COLUMNS).in(column, [...new Set(ids)]);
  if (error) throw error;
  return ((data ?? []) as Row[]).map(memberOf);
}

/** Every budget row (a small table), or null on a database before it. */
async function budgetRows(db: SupabaseClient): Promise<Row[] | null> {
  const { data, error } = await db.from('ai_budgets').select('*');
  if (error) {
    if (missingLimitsSchema(error)) return null;
    throw error;
  }
  return (data ?? []) as Row[];
}

/**
 * What each agent used in [from, to), about: reported costs plus the tokens
 * of facts with no cost, priced per model. One call for every agent.
 */
export async function usedByAgent(db: SupabaseClient, agentIds: string[], from: Date, to: Date): Promise<Map<string, number>> {
  const used = new Map<string, number>();
  if (!agentIds.length) return used;
  const { data, error } = await db.rpc('agent_spend_by_model', { p_from: from.toISOString(), p_to: to.toISOString(), p_agent_ids: [...new Set(agentIds)] });
  if (error) {
    if (missingLimitsSchema(error)) return used;
    throw error;
  }
  for (const row of (data ?? []) as Row[]) {
    const cost = num(row.known_usd) + priceTokens(row.model, num(row.tin), num(row.tout), num(row.tcached));
    used.set(row.agent_id, (used.get(row.agent_id) ?? 0) + cost);
  }
  return used;
}

/** One budget subject computed now (not stored). */
interface Subject {
  member: MemberRow;
  kind: 'person' | 'agent';
  assistants: MemberRow[];
  binding: 'member' | 'family' | 'role';
  base_usd: number;
  /** Who set the budget that binds. */
  set_by: string | null;
  used_usd: number;
  stored: Row | null;
}

interface Computed {
  /** False on a database before the migration. */
  ready: boolean;
  period: { start: Date; end: Date };
  subjects: Subject[];
}

/**
 * The budgets that apply now and what was used against them this month:
 * all (every agent with a monthly budget of its own and every person with
 * assistants and a budget) or only the agents and people named. Reads only.
 */
async function computeSubjects(db: SupabaseClient, target: 'all' | { agentIds?: string[]; personIds?: string[] }, now = new Date()): Promise<Computed> {
  const period = aiBudgetMonth(now);
  const budgets = await budgetRows(db);
  if (budgets === null) return { ready: false, period, subjects: [] };

  let agents: MemberRow[];
  let personIds: string[];
  if (target === 'all') {
    const { data, error } = await db.from('team_members').select(MEMBER_COLUMNS).eq('role', 'agent');
    if (error) throw error;
    agents = ((data ?? []) as Row[]).map(memberOf);
    personIds = agents.map((agent) => agent.delegate_of).filter((id): id is string => !!id);
  } else {
    agents = await membersWhere(db, 'id', target.agentIds ?? []);
    agents = agents.filter((agent) => agent.role === 'agent');
    personIds = [...(target.personIds ?? []), ...agents.map((agent) => agent.delegate_of).filter((id): id is string => !!id)];
  }
  const people = (await membersWhere(db, 'id', personIds)).filter((person) => PEOPLE_ROLES.has(person.role));
  const families = new Map<string, MemberRow[]>();
  const familyAgents = target === 'all' ? agents : await membersWhere(db, 'delegate_of', people.map((p) => p.id));
  for (const agent of familyAgents) {
    if (agent.role !== 'agent' || !agent.delegate_of) continue;
    families.set(agent.delegate_of, [...(families.get(agent.delegate_of) ?? []), agent]);
  }

  // An agent's own monthly budget (pm.agent_limits; day and week budgets are the agent limits' own).
  const limits = new Map<string, Row>();
  if (agents.length) {
    const { data, error } = await db.from('agent_limits').select('agent_id, budget_usd, budget_period, updated_by')
      .in('agent_id', agents.map((agent) => agent.id)).not('budget_usd', 'is', null);
    if (error && !missingLimitsSchema(error)) throw error;
    for (const row of (data ?? []) as Row[]) if (row.budget_period === 'month') limits.set(row.agent_id, row);
  }
  const roleBudget = new Map<string, Row>(budgets.filter((b) => b.scope === 'role').map((b) => [b.role, b]));
  const familyBudget = new Map<string, Row>(budgets.filter((b) => b.scope === 'family').map((b) => [b.member_id, b]));

  const subjects: Subject[] = [];
  for (const agent of agents) {
    const own = limits.get(agent.id);
    if (!own) continue;
    subjects.push({ member: agent, kind: 'agent', assistants: [], binding: 'member', base_usd: num(own.budget_usd), set_by: own.updated_by ?? null, used_usd: 0, stored: null });
  }
  for (const person of people) {
    const assistants = families.get(person.id) ?? [];
    if (!assistants.length) continue;
    const family = familyBudget.get(person.id);
    const role = roleBudget.get(person.role);
    if (!family && !role) continue;
    // The lowest applies; between equal amounts the person's own.
    const binding = family && (!role || num(family.monthly_usd) <= num(role.monthly_usd)) ? family : role!;
    subjects.push({
      member: person, kind: 'person', assistants, binding: binding.scope === 'family' ? 'family' : 'role',
      base_usd: num(binding.monthly_usd), set_by: binding.updated_by ?? null, used_usd: 0, stored: null,
    });
  }
  if (!subjects.length) return { ready: true, period, subjects };

  const spendIds = subjects.flatMap((s) => (s.kind === 'agent' ? [s.member.id] : s.assistants.map((a) => a.id)));
  const [used, storedRows] = await Promise.all([
    usedByAgent(db, spendIds, period.start, period.end),
    db.from('ai_budget_periods').select('*').gte('period_start', period.start.toISOString()).lt('period_start', period.end.toISOString()).in('subject_id', subjects.map((s) => s.member.id)),
  ]);
  if (storedRows.error) throw storedRows.error;
  const stored = new Map<string, Row>(((storedRows.data ?? []) as Row[]).map((row) => [row.subject_id, row]));
  for (const subject of subjects) {
    subject.used_usd = subject.kind === 'agent'
      ? used.get(subject.member.id) ?? 0
      : subject.assistants.reduce((sum, a) => sum + (used.get(a.id) ?? 0), 0);
    subject.stored = stored.get(subject.member.id) ?? null;
  }
  return { ready: true, period, subjects };
}

function usageOf(subject: Subject, period: { start: Date; end: Date }, names: Map<string, string>): AiBudgetUsage {
  const extended = num(subject.stored?.extended_usd);
  const limit = round2(subject.base_usd + extended);
  const used = round4(subject.used_usd);
  const told = subject.stored?.told_member_id ?? null;
  return {
    subject: {
      id: subject.member.id, kind: subject.kind, name: subject.member.name, avatar_url: subject.member.avatar_url,
      role: subject.member.role, delegate_of: subject.member.delegate_of,
      assistants: subject.assistants.map((a) => ({ id: a.id, name: a.name })),
    },
    binding: subject.binding,
    base_usd: round2(subject.base_usd),
    extended_usd: round2(extended),
    limit_usd: limit,
    used_usd: used,
    percent: round4(aiBudgetPercent(used, limit)),
    state: budgetState(used, limit),
    period_start: period.start.toISOString(),
    period_end: period.end.toISOString(),
    warned_at: subject.stored?.warned_at ?? null,
    reached_at: subject.stored?.reached_at ?? null,
    told: told ? { id: told, name: names.get(told) ?? 'An Owner' } : null,
    extend_step_usd: extendStep(subject.base_usd),
    about: true,
  };
}

async function namesOf(db: SupabaseClient, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => !!id))];
  return new Map((await membersWhere(db, 'id', wanted)).map((m) => [m.id, m.name]));
}

// ── Who is told ──────────────────────────────────────────────────────────

/** Every active person who manages AI budgets (agents.budgets, module on). */
async function budgetManagers(db: SupabaseClient): Promise<MemberRow[]> {
  const { data, error } = await db.from('team_members').select(MEMBER_COLUMNS).eq('status', 'active').neq('role', 'agent');
  if (error) throw error;
  const people = ((data ?? []) as Row[]).map(memberOf);
  const holds = await Promise.all(people.map(async (person) => {
    const { data: held, error: holdError } = await db.rpc('member_has_permission', { p_member_id: person.id, p_permission_key: 'agents.budgets' });
    if (holdError) throw holdError;
    return held === true;
  }));
  return people.filter((_, i) => holds[i]);
}

/** Named as told: whoever set the budget while they still manage budgets, else the earliest active Owner. */
function toldOf(setBy: string | null, managers: MemberRow[]): string | null {
  if (setBy && managers.some((m) => m.id === setBy)) return setBy;
  const owners = managers.filter((m) => m.role === 'owner').sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')));
  return owners[0]?.id ?? null;
}

/** A company agent's active people owners, else the workspace's active Owners (as agent limits tell them). */
async function agentOwners(db: SupabaseClient, agentId: string): Promise<string[]> {
  const { data: owners, error } = await db.from('agent_owners').select('member_id').eq('agent_id', agentId);
  if (error) throw error;
  const ids = ((owners ?? []) as Row[]).map((row) => row.member_id as string);
  const query = ids.length
    ? db.from('team_members').select('id, role, status').in('id', ids)
    : db.from('team_members').select('id, role, status').eq('role', 'owner');
  const { data, error: membersError } = await query;
  if (membersError) throw membersError;
  return ((data ?? []) as Row[]).filter((row) => row.role !== 'agent' && (row.status ?? 'active') === 'active').map((row) => row.id as string);
}

const monthName = (start: Date) => start.toLocaleString('en-US', { month: 'long', timeZone: 'UTC' });
const nextMonthDay = (end: Date) => end.toLocaleString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const about = (used: number, limit: number) => `About ${formatUsd(used)} of ${formatUsd(limit)}`;

/**
 * Where a budget notice lands: a company agent's own budget is an agent
 * notice (agent_budget, as its limits' "spent its budget": the AI Agents
 * home), a person's budget or their assistant's own is theirs (ai_budgets:
 * the bell).
 */
export function budgetNoticeCategory(subject: { kind: 'person' | 'agent'; delegate_of: string | null }): 'agent_budget' | 'ai_budgets' {
  return subject.kind === 'agent' && !subject.delegate_of ? 'agent_budget' : 'ai_budgets';
}

async function notify(db: SupabaseClient, userIds: string[], notice: { title: string; message: string; link: string; subjectId: string; category: 'agent_budget' | 'ai_budgets' }): Promise<number> {
  let sent = 0;
  for (const userId of [...new Set(userIds)]) {
    await upsertNotification(db, {
      userId, title: notice.title.slice(0, 200), message: notice.message.slice(0, 500), link: notice.link,
      entityType: 'member', entityId: notice.subjectId, category: notice.category,
    });
    sent++;
  }
  return sent;
}

/** Who hears about a subject's own budget: the person, an assistant's person, or a company agent's owners. */
async function subjectAudience(db: SupabaseClient, subject: Subject): Promise<string[]> {
  if (subject.kind === 'person') return subject.member.status === 'active' ? [subject.member.id] : [];
  if (subject.member.delegate_of) {
    const [person] = await membersWhere(db, 'id', [subject.member.delegate_of]);
    return person && person.status === 'active' ? [person.id] : [];
  }
  return agentOwners(db, subject.member.id);
}

/**
 * After the standing is stored: 80% tells the subject's own people once a
 * month; 100% tells them, and every manager once ("Dana's AI budget is used
 * up"), and names who was told, once a month: back under 100% (extended
 * or raised), reached_at clears and held chat goes to its working agents;
 * used up again the same month holds chat again and tells nobody. Each step
 * is claimed first (compare and
 * swap on its column), so two reports at once tell once.
 */
async function transitions(db: SupabaseClient, subject: Subject, row: Row, period: { start: Date; end: Date }, managers: () => Promise<MemberRow[]>): Promise<void> {
  const limit = num(row.base_usd) + num(row.extended_usd);
  const used = num(row.used_usd);
  const state: AiBudgetState = budgetState(used, limit);
  // A range, never equality on a timestamp's text: the month is [start, end).
  const start = period.start.toISOString();
  const end = period.end.toISOString();
  const claim = async (patch: Row, nullColumn: 'warned_at' | 'reached_at') => {
    const { data, error } = await db.from('ai_budget_periods').update(patch)
      .eq('subject_id', subject.member.id).gte('period_start', start).lt('period_start', end).is(nullColumn, null).select('subject_id');
    if (error) throw error;
    return (data ?? []).length > 0;
  };
  const name = subject.member.name;
  const assistantOf = subject.kind === 'agent' && !!subject.member.delegate_of;
  const own = subject.kind === 'person' ? 'this month\'s AI budget' : `${name}'s AI budget this month`;
  const category = budgetNoticeCategory({ kind: subject.kind, delegate_of: subject.member.delegate_of });

  if (state === 'used_up' && !row.reached_at) {
    // Told once a month: used up again the same month (an Undo, or more use after an extension) is silent.
    // told_member_id is set when it is first used up and stays when it goes back under.
    const toldThisMonth = !!row.told_member_id;
    const everyone = await managers();
    const told = toldThisMonth ? row.told_member_id as string : toldOf(subject.set_by, everyone);
    const now = new Date().toISOString();
    if (!await claim({ reached_at: now, warned_at: row.warned_at ?? now, told_member_id: told }, 'reached_at')) return;
    // Its agents stop: chat waiting for them, not yet picked up, is held until the budget is back under.
    await holdPendingChat(db, agentsOfSubject(subject));
    if (toldThisMonth) return;
    // A company agent's owners hear once: here, or already from its limits' own check.
    const ownersHeard = subject.kind === 'agent' && !assistantOf && !await claimAgentAlert(db, subject.member.id);
    const toldName = everyone.find((m) => m.id === told)?.name ?? null;
    const audience = await subjectAudience(db, subject);
    const managerIds = new Set(everyone.map((m) => m.id));
    // The subject's own people: the dead end, or where to raise it when they manage budgets.
    for (const userId of ownersHeard ? [] : audience) {
      const manages = managerIds.has(userId);
      const title = subject.kind === 'person' ? 'This month\'s AI budget is used up' : `${name}'s AI budget for this month is used up`;
      const message = manages
        ? `${about(used, limit)} used in ${monthName(period.start)}. Extend it on AI > Budgets.`
        : `${about(used, limit)} used in ${monthName(period.start)}.${toldName ? ` ${toldName} has been told.` : ''} It starts again on ${nextMonthDay(period.end)}.`;
      await notify(db, [userId], { title, message, link: manages ? `/ai?tab=budgets&subject=${subject.member.id}` : '/ai', subjectId: subject.member.id, category });
    }
    const audienceSet = new Set(audience);
    await notify(db, everyone.map((m) => m.id).filter((id) => !audienceSet.has(id) && id !== subject.member.id), {
      title: `${name}'s AI budget is used up`,
      message: `${about(used, limit)} used in ${monthName(period.start)}.`,
      link: `/ai?tab=budgets&subject=${subject.member.id}`,
      subjectId: subject.member.id,
      category,
    });
    return;
  }
  if (state !== 'used_up' && row.reached_at) {
    const { data: cleared, error } = await db.from('ai_budget_periods').update({ reached_at: null })
      .eq('subject_id', subject.member.id).gte('period_start', start).lt('period_start', end).not('reached_at', 'is', null).select('subject_id');
    if (error) throw error;
    // Back under (extended, raised, or less used): what was held goes to its agents, unless another budget still stops them.
    if ((cleared ?? []).length) await releaseHeldChat(db, agentsOfSubject(subject));
  }
  if (state === 'near' && !row.warned_at) {
    if (!await claim({ warned_at: new Date().toISOString() }, 'warned_at')) return;
    const audience = await subjectAudience(db, subject);
    await notify(db, audience, {
      title: subject.kind === 'person' ? 'About 80% of this month\'s AI budget is used' : `About 80% of ${own} is used`,
      message: `${about(used, limit)} used this month. It starts again on ${nextMonthDay(period.end)}.`,
      link: assistantOf || subject.kind === 'person' ? '/ai' : `/ai/agents/${subject.member.id}?tab=limits`,
      subjectId: subject.member.id,
      category,
    });
  }
}

/**
 * A company agent's own budget used up: its limits' alert for the period is
 * claimed, so its owners hear once. False when the agent limits' own check
 * claimed it first (and told them already).
 */
async function claimAgentAlert(db: SupabaseClient, agentId: string): Promise<boolean> {
  const state = await loadLimitState(db, agentId);
  const period = state?.usage.period_start;
  if (!period) return true;
  if (state.alerted_period === period) return false;
  const claim = db.from('agent_limits').update({ budget_alerted_period: period }).eq('agent_id', agentId);
  const { data, error } = await (state.alerted_period === null ? claim.is('budget_alerted_period', null) : claim.eq('budget_alerted_period', state.alerted_period)).select('agent_id');
  if (error) throw error;
  return (data ?? []).length > 0;
}

/**
 * Stores this month's standing of the budgets of the agents and people named
 * (an agent brings its person), drops the standing of those no budget
 * applies to any more, and tells people at 80% and 100%. Never throws on a
 * database before the migration; other errors are the caller's (afterResponse
 * logs them). One spend query (pm.agent_spend_by_model) per evaluation.
 */
export async function evaluateAiBudgetsFor(db: SupabaseClient, target: { agentIds?: string[]; personIds?: string[] }, now = new Date()): Promise<void> {
  const computed = await computeSubjects(db, target, now);
  if (!computed.ready) return;
  const { period, subjects } = computed;
  const start = period.start.toISOString();
  const end = period.end.toISOString();

  // Named, but no budget applies now: its standing goes (an extension for a budget that is gone is moot).
  const candidates = new Set<string>([...(target.agentIds ?? []), ...(target.personIds ?? [])]);
  for (const s of subjects) candidates.delete(s.member.id);
  if (target.agentIds?.length) {
    const named = await membersWhere(db, 'id', target.agentIds);
    for (const agent of named) if (agent.delegate_of && !subjects.some((s) => s.member.id === agent.delegate_of)) candidates.add(agent.delegate_of);
  }
  if (candidates.size) {
    const { data: gone, error } = await db.from('ai_budget_periods').delete().gte('period_start', start).lt('period_start', end).in('subject_id', [...candidates]).select('subject_id, reached_at');
    if (error) throw error;
    // A budget removed while used up: its agents are back (unless another still stops them).
    const freed = ((gone ?? []) as Row[]).filter((row) => row.reached_at).map((row) => row.subject_id as string);
    if (freed.length) {
      const [subjects, assistants] = await Promise.all([membersWhere(db, 'id', freed), membersWhere(db, 'delegate_of', freed)]);
      await releaseHeldChat(db, [...subjects, ...assistants].filter((m) => m.role === 'agent').map((m) => m.id));
    }
  }
  if (!subjects.length) return;

  const rows = subjects.map((s) => ({
    subject_id: s.member.id, period_start: start, period_end: end,
    base_usd: round2(s.base_usd), used_usd: round4(s.used_usd), binding: s.binding, updated_at: new Date().toISOString(),
  }));
  const { data, error } = await db.from('ai_budget_periods').upsert(rows, { onConflict: 'subject_id,period_start' }).select('*');
  if (error) throw error;
  const saved = new Map<string, Row>(((data ?? []) as Row[]).map((row) => [row.subject_id, row]));
  let managers: Promise<MemberRow[]> | null = null;
  const loadManagers = () => (managers ??= budgetManagers(db));
  for (const subject of subjects) {
    const row = saved.get(subject.member.id);
    if (!row) continue;
    subject.stored = row;
    await transitions(db, subject, row, period, loadManagers);
  }
}

/** After an agent's usage report: its own budget and its person's. */
export async function evaluateAiBudgets(db: SupabaseClient, agentId: string): Promise<void> {
  await evaluateAiBudgetsFor(db, { agentIds: [agentId] });
}

// ── Reading and setting budgets ──────────────────────────────────────────

export interface AiBudgetEntry {
  scope: 'role' | 'family' | 'member';
  target: { id: string | null; role: AiBudgetRole | null; name: string; kind: 'role' | 'person' | 'agent'; avatar_url: string | null; delegate_of: string | null; assistants: { id: string; name: string }[] };
  monthly_usd: number | null;
  /** An agent's own budget may be per day or week (set on its Rules); budgets set here are monthly. */
  period: 'day' | 'week' | 'month';
  updated_at: string | null;
  updated_by: { id: string; name: string } | null;
}

export interface AiBudgetList {
  roles: AiBudgetEntry[];
  people: AiBudgetEntry[];
  agents: AiBudgetEntry[];
  /** True on a database before 20261206700000_ai_budgets.sql: nothing can be set yet. */
  migration_pending: boolean;
}

/** Every budget: one per role set, per person set, and every agent's own (agent limits). */
export async function listAiBudgets(db: SupabaseClient): Promise<AiBudgetList> {
  const budgets = await budgetRows(db);
  if (budgets === null) return { roles: [], people: [], agents: [], migration_pending: true };
  const { data: limitRows, error } = await db.from('agent_limits').select('agent_id, budget_usd, budget_period, updated_at, updated_by').not('budget_usd', 'is', null);
  if (error && !missingLimitsSchema(error)) throw error;
  const limits = (limitRows ?? []) as Row[];
  const familyIds = budgets.filter((b) => b.scope === 'family').map((b) => b.member_id as string);
  const agentIds = limits.map((l) => l.agent_id as string);
  const [members, assistants] = await Promise.all([
    membersWhere(db, 'id', [...familyIds, ...agentIds, ...budgets.map((b) => b.updated_by), ...limits.map((l) => l.updated_by)].filter(Boolean)),
    membersWhere(db, 'delegate_of', familyIds),
  ]);
  const byId = new Map(members.map((m) => [m.id, m]));
  const by = (id: string | null | undefined) => (id && byId.has(id) ? { id, name: byId.get(id)!.name } : null);
  const assistantsOf = (personId: string) => assistants.filter((a) => a.role === 'agent' && a.delegate_of === personId).map((a) => ({ id: a.id, name: a.name }));

  const roles = budgets.filter((b) => b.scope === 'role')
    .sort((a, b) => AI_BUDGET_ROLES.indexOf(a.role) - AI_BUDGET_ROLES.indexOf(b.role))
    .map((b): AiBudgetEntry => ({
      scope: 'role', target: { id: null, role: b.role, name: AI_BUDGET_ROLE_LABELS[b.role as AiBudgetRole] ?? b.role, kind: 'role', avatar_url: null, delegate_of: null, assistants: [] },
      monthly_usd: num(b.monthly_usd), period: 'month', updated_at: b.updated_at ?? null, updated_by: by(b.updated_by),
    }));
  const people = budgets.filter((b) => b.scope === 'family').map((b): AiBudgetEntry => {
    const person = byId.get(b.member_id);
    return {
      scope: 'family', target: { id: b.member_id, role: null, name: person?.name ?? 'Someone', kind: 'person', avatar_url: person?.avatar_url ?? null, delegate_of: null, assistants: assistantsOf(b.member_id) },
      monthly_usd: num(b.monthly_usd), period: 'month', updated_at: b.updated_at ?? null, updated_by: by(b.updated_by),
    };
  }).sort((a, b) => a.target.name.localeCompare(b.target.name));
  const agents = limits.filter((l) => byId.get(l.agent_id)?.role === 'agent').map((l): AiBudgetEntry => {
    const agent = byId.get(l.agent_id)!;
    return {
      scope: 'member', target: { id: agent.id, role: null, name: agent.name, kind: 'agent', avatar_url: agent.avatar_url, delegate_of: agent.delegate_of, assistants: [] },
      monthly_usd: num(l.budget_usd), period: (['day', 'week', 'month'].includes(l.budget_period) ? l.budget_period : 'month'), updated_at: l.updated_at ?? null, updated_by: by(l.updated_by),
    };
  }).sort((a, b) => a.target.name.localeCompare(b.target.name));
  return { roles, people, agents, migration_pending: false };
}

export interface BudgetCaller { memberId: string; access: AccessContext }

/**
 * Sets (monthly_usd) or removes (null) one budget, then re-checks whoever it
 * covers. People only (403 people_only): an agent never raises its own cap,
 * or anyone's. A person budget names a person (422 not_a_person); an agent
 * budget names an agent (422 not_an_agent) and is the agent's own budget on
 * its limits, monthly. Answers the budget as set, with monthly_usd null once
 * removed, and before (the amount it replaced).
 */
export async function setAiBudget(db: SupabaseClient, caller: BudgetCaller, body: SetAiBudget): Promise<{ budget: AiBudgetEntry; before: number | null }> {
  assertPersonCaller(caller.access);
  const now = new Date().toISOString();
  if (body.scope === 'member') {
    const [agent] = await membersWhere(db, 'id', [body.member_id!]);
    if (!agent) throw notFound('Member');
    if (agent.role !== 'agent') {
      throw new ApiError(422, 'VALIDATION_ERROR', 'An agent budget is for an agent. For a person, set a person budget (scope family).', { reason: 'not_an_agent', fields: { member_id: 'Choose an agent' } });
    }
    const current = await agentLimitsRow(db, agent.id);
    const period = body.budget_period ?? 'month';
    // budget_period is shared with budget_tokens: a different period would quietly change a day or week token budget.
    if (body.monthly_usd !== null && current && current.budget_tokens !== null && current.budget_period !== period) {
      throw new ApiError(422, 'VALIDATION_ERROR', `${agent.name} has a token budget per ${current.budget_period}, and an AI budget per ${period} would change it to per ${period} too. Change its budget period on the agent's Rules first.`, {
        reason: 'token_budget_period', budget_period: current.budget_period, budget_tokens: current.budget_tokens,
        fields: { monthly_usd: `Change ${agent.name}'s budget period on its Rules first` },
      });
    }
    const saved = await setAgentLimits(db, agent.id, body.monthly_usd === null ? { budget_usd: null } : { budget_usd: body.monthly_usd, budget_period: period }, caller.memberId);
    // setAgentLimits checks the agent's budgets again itself.
    const [setter] = await membersWhere(db, 'id', [caller.memberId]);
    return {
      before: current?.budget_usd ?? null,
      budget: {
        scope: 'member', target: { id: agent.id, role: null, name: agent.name, kind: 'agent', avatar_url: agent.avatar_url, delegate_of: agent.delegate_of, assistants: [] },
        monthly_usd: saved?.budget_usd ?? null, period: saved?.budget_period ?? 'month', updated_at: now, updated_by: setter ? { id: setter.id, name: setter.name } : null,
      },
    };
  }

  let person: MemberRow | null = null;
  if (body.scope === 'family') {
    [person] = await membersWhere(db, 'id', [body.member_id!]);
    if (!person) throw notFound('Member');
    if (!PEOPLE_ROLES.has(person.role)) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'A person budget is for a person. For an agent, set its own budget (scope member).', { reason: 'not_a_person', fields: { member_id: 'Choose a person' } });
    }
  }
  const match = (query: Row) => (body.scope === 'role' ? query.eq('scope', 'role').eq('role', body.role) : query.eq('scope', 'family').eq('member_id', body.member_id));
  const { data: existing, error: readError } = await match(db.from('ai_budgets').select('*')).maybeSingle();
  if (readError) {
    if (missingLimitsSchema(readError)) throw migrationPending();
    throw readError;
  }
  const before = existing ? num((existing as Row).monthly_usd) : null;
  if (body.monthly_usd === null) {
    if (existing) {
      const { error } = await db.from('ai_budgets').delete().eq('id', (existing as Row).id);
      if (error) throw error;
    }
  } else if (existing) {
    const { error } = await db.from('ai_budgets').update({ monthly_usd: body.monthly_usd, updated_at: now, updated_by: caller.memberId }).eq('id', (existing as Row).id);
    if (error) throw error;
  } else {
    const { error } = await db.from('ai_budgets').insert({
      scope: body.scope, role: body.scope === 'role' ? body.role : null, member_id: body.scope === 'family' ? body.member_id : null,
      monthly_usd: body.monthly_usd, updated_at: now, updated_by: caller.memberId,
    });
    // Set at the same moment by someone else: this one wins, as a second save would.
    if (error?.code === '23505') {
      const { error: again } = await match(db.from('ai_budgets').update({ monthly_usd: body.monthly_usd, updated_at: now, updated_by: caller.memberId }));
      if (again) throw again;
    } else if (error) {
      throw error;
    }
  }

  // Re-check whoever it covers: the person, or everyone with the role who has assistants (one spend query).
  let personIds: string[] = person ? [person.id] : [];
  if (body.scope === 'role') {
    const { data, error } = await db.from('team_members').select('delegate_of').eq('role', 'agent').not('delegate_of', 'is', null);
    if (error) throw error;
    const withAssistants = [...new Set(((data ?? []) as Row[]).map((row) => row.delegate_of as string))];
    personIds = (await membersWhere(db, 'id', withAssistants)).filter((p) => p.role === body.role).map((p) => p.id);
  }
  if (personIds.length) await evaluateAiBudgetsFor(db, { personIds }).catch((error) => console.error('[ai-budgets] re-check after a budget change failed', error));

  const [setter] = await membersWhere(db, 'id', [caller.memberId]);
  const assistants = person ? (await membersWhere(db, 'delegate_of', [person.id])).filter((a) => a.role === 'agent').map((a) => ({ id: a.id, name: a.name })) : [];
  return {
    before,
    budget: {
      scope: body.scope,
      target: body.scope === 'role'
        ? { id: null, role: body.role!, name: AI_BUDGET_ROLE_LABELS[body.role!], kind: 'role', avatar_url: null, delegate_of: null, assistants: [] }
        : { id: person!.id, role: null, name: person!.name, kind: 'person', avatar_url: person!.avatar_url, delegate_of: null, assistants },
      monthly_usd: body.monthly_usd, period: 'month', updated_at: now, updated_by: setter ? { id: setter.id, name: setter.name } : null,
    },
  };
}

/**
 * The audit row for a budget set in the app (AI > Budgets), as PUT
 * /api/v1/ai-budgets writes one with logAudit: who, the amount before and
 * after. Written after the response.
 */
export function auditBudgetChange(db: SupabaseClient, change: { memberId: string; body: SetAiBudget; before: number | null; budget: AiBudgetEntry }): void {
  afterResponse('ai budget audit', async () => {
    const { error } = await insertAuditRows(db, {
      method: 'PUT',
      endpoint: '/api/workspace/ai-budgets',
      entity_type: 'ai_budget',
      entity_id: change.budget.target.id ?? null,
      team_member_id: change.memberId,
      request_body: change.body,
      before_snapshot: { monthly_usd: change.before },
      after_snapshot: change.budget,
      status_code: 200,
      // Made in the app, by a signed-in person.
      via: 'app',
    });
    if (error) throw error;
  });
}

// ── This month's standing ───────────────────────────────────────────────

export interface UsageQuery { state?: 'near' | 'used_up' | null; memberId?: string | null; page: number; limit: number }

/**
 * This month's standing of every budget, worst first, computed now (about):
 * each agent with a monthly budget of its own, each person with assistants
 * and a person or role budget. state near keeps those from 80% (used up
 * too), used_up those at 100%; member_id keeps that person or agent (and a
 * person's assistants' own budgets).
 */
export async function aiBudgetUsage(db: SupabaseClient, query: UsageQuery): Promise<{ rows: AiBudgetUsage[]; total: number; migration_pending: boolean }> {
  const computed = await computeSubjects(db, 'all');
  if (!computed.ready) return { rows: [], total: 0, migration_pending: true };
  const names = await namesOf(db, computed.subjects.map((s) => s.stored?.told_member_id));
  let rows = sortUsage(computed.subjects.map((s) => usageOf(s, computed.period, names)));
  if (query.state === 'near') rows = rows.filter((r) => r.state !== 'under');
  if (query.state === 'used_up') rows = rows.filter((r) => r.state === 'used_up');
  if (query.memberId) rows = rows.filter((r) => r.subject.id === query.memberId || r.subject.delegate_of === query.memberId);
  const offset = (query.page - 1) * query.limit;
  return { rows: rows.slice(offset, offset + query.limit), total: rows.length, migration_pending: false };
}

export interface MyAiBudget {
  member_id: string;
  kind: 'person' | 'agent';
  /** The budget that binds the caller (a person: theirs; an agent: the least left of its own and its person's), or null. */
  budget: AiBudgetUsage | null;
  /** Every budget that applies: a person's own and each of their assistants' own; an agent's own and its person's. */
  budgets: AiBudgetUsage[];
  about: true;
}

/** The caller's own AI budget, computed now. Reading your own needs no permission. */
export async function myAiBudget(db: SupabaseClient, memberId: string, role: string): Promise<MyAiBudget> {
  const agent = role === 'agent';
  let target: { agentIds?: string[]; personIds?: string[] };
  if (agent) {
    target = { agentIds: [memberId] };
  } else {
    const assistants = (await membersWhere(db, 'delegate_of', [memberId])).filter((a) => a.role === 'agent');
    target = { personIds: [memberId], agentIds: assistants.map((a) => a.id) };
  }
  const computed = await computeSubjects(db, target);
  const names = await namesOf(db, computed.subjects.map((s) => s.stored?.told_member_id));
  const budgets = sortUsage(computed.subjects.map((s) => usageOf(s, computed.period, names)));
  const binds = agent
    ? budgets.reduce<AiBudgetUsage | null>((best, b) => (!best || b.limit_usd - b.used_usd < best.limit_usd - best.used_usd ? b : best), null)
    : budgets.find((b) => b.subject.id === memberId) ?? null;
  return { member_id: memberId, kind: agent ? 'agent' : 'person', budget: binds, budgets, about: true };
}

/** The session routes' gate for reading and setting budgets (the v1 routes check agents.budgets in withApi). */
export function assertBudgetManager(holds: boolean): void {
  if (!holds) throw forbidden('Managing AI budgets needs permission to manage AI budgets. Owners and Admins have it.', { reason: 'forbidden', needs: 'agents.budgets' });
}

// ── Stopped at 100% ─────────────────────────────────────────────────────

/** The agents a subject's budget covers: an agent itself, or a person's assistants. */
function agentsOfSubject(subject: Subject): string[] {
  return subject.kind === 'agent' ? [subject.member.id] : subject.assistants.map((a) => a.id);
}

/** A used-up budget that stops an agent this month. Amounts are about. */
export interface AiBudgetStop {
  /** The agent itself (scope member) or its person (family or role). */
  subject_id: string;
  subject_name: string;
  scope: 'member' | 'family' | 'role';
  base_usd: number;
  extended_usd: number;
  limit_usd: number;
  used_usd: number;
  period_start: string;
  period_end: string;
  reached_at: string;
  /** Who was told it ran out, or null. */
  told: { id: string; name: string } | null;
  about: true;
}

/**
 * Of these agents, the ones a used-up budget stops this month, each with the
 * budget that stops it (an agent's own, or its person's; of two, the one
 * furthest over). One read of this month's used-up standings (an index holds
 * only those), and the names only when something is used up. A database
 * before the migration stops nobody.
 */
export async function aiBudgetStopsOf(db: SupabaseClient, agents: { id: string; delegate_of?: string | null }[], now = new Date()): Promise<Map<string, AiBudgetStop>> {
  const out = new Map<string, AiBudgetStop>();
  if (!agents.length) return out;
  const period = aiBudgetMonth(now);
  const { data, error } = await db.from('ai_budget_periods').select('subject_id, period_start, period_end, base_usd, extended_usd, used_usd, binding, reached_at, told_member_id')
    .gte('period_start', period.start.toISOString()).lt('period_start', period.end.toISOString()).not('reached_at', 'is', null);
  if (error) {
    if (missingLimitsSchema(error)) return out;
    throw error;
  }
  const rows = new Map(((data ?? []) as Row[]).map((row) => [row.subject_id as string, row]));
  if (!rows.size) return out;
  const relevant = agents.flatMap((a) => [a.id, a.delegate_of ?? null]).filter((sid): sid is string => !!sid && rows.has(sid));
  if (!relevant.length) return out;
  const names = await namesOf(db, [...relevant, ...relevant.map((sid) => rows.get(sid)!.told_member_id)]);
  const stopOf = (row: Row): AiBudgetStop => {
    const limit = round2(num(row.base_usd) + num(row.extended_usd));
    return {
      subject_id: row.subject_id, subject_name: names.get(row.subject_id) ?? 'Someone',
      scope: row.binding === 'member' ? 'member' : row.binding === 'role' ? 'role' : 'family',
      base_usd: round2(num(row.base_usd)), extended_usd: round2(num(row.extended_usd)), limit_usd: limit, used_usd: round4(num(row.used_usd)),
      period_start: new Date(row.period_start).toISOString(), period_end: new Date(row.period_end).toISOString(), reached_at: new Date(row.reached_at).toISOString(),
      told: row.told_member_id ? { id: row.told_member_id, name: names.get(row.told_member_id) ?? 'An Owner' } : null,
      about: true,
    };
  };
  for (const agent of agents) {
    const own = rows.get(agent.id);
    const person = agent.delegate_of ? rows.get(agent.delegate_of) : undefined;
    const stops = [own, person].filter((row): row is Row => !!row).map(stopOf);
    if (!stops.length) continue;
    out.set(agent.id, stops.reduce((worst, stop) => (aiBudgetPercent(stop.used_usd, stop.limit_usd) > aiBudgetPercent(worst.used_usd, worst.limit_usd) ? stop : worst)));
  }
  return out;
}

/**
 * The used-up budget that stops this agent now, or null. With only its id,
 * its person is read only when some person's budget is used up this month.
 */
export async function aiBudgetStopOf(db: SupabaseClient, agent: string | { id: string; delegate_of?: string | null }): Promise<AiBudgetStop | null> {
  if (typeof agent !== 'string') return (await aiBudgetStopsOf(db, [agent])).get(agent.id) ?? null;
  const first = (await aiBudgetStopsOf(db, [{ id: agent }])).get(agent);
  if (first) return first;
  const { data, error } = await db.from('team_members').select('delegate_of').eq('id', agent).maybeSingle();
  if (error) throw error;
  const delegateOf = (data as Row | null)?.delegate_of ?? null;
  if (!delegateOf) return null;
  return (await aiBudgetStopsOf(db, [{ id: agent, delegate_of: delegateOf }])).get(agent) ?? null;
}

/** The 402 for an agent whose AI budget is used up this month. */
export function aiBudgetUsedUp(stop: AiBudgetStop): ApiError {
  const whose = stop.scope === 'member' ? 'This agent\'s' : `${stop.subject_name}'s`;
  return new ApiError(402, 'BUDGET_EXCEEDED', `${whose} AI budget for this month is used up (${about(stop.used_usd, stop.limit_usd).toLowerCase()}). Nothing new starts until it is extended or the month ends.`, {
    reason: 'ai_budget_used_up',
    scope: stop.scope,
    subject_id: stop.subject_id,
    limit_usd: stop.limit_usd,
    used_usd: stop.used_usd,
    period_end: stop.period_end,
    told: stop.told,
    about: true,
    hint: `Skip this turn. ${stop.told ? `${stop.told.name} has been told. ` : ''}It starts again on ${nextMonthDay(new Date(stop.period_end))}, or sooner when someone who manages AI budgets extends it.`,
  });
}

/**
 * Before a turn (run start, task claim, chat claim): 402 BUDGET_EXCEEDED
 * reason ai_budget_used_up while a budget that covers the agent is used up
 * this month. Writes during a running turn are never refused here.
 */
export async function aiBudgetStop(db: SupabaseClient, agentId: string): Promise<void> {
  const stop = await aiBudgetStopOf(db, agentId);
  if (stop) throw aiBudgetUsedUp(stop);
}

/**
 * A budget reached 100%: chat waiting for these agents that none of them has
 * picked up (pending or sent to a webhook, no live claim) is held, as for a
 * paused assistant (unrouted, not handled), so nobody is told it went
 * unanswered. The reverse of deliverHeldChat. Answers how many were held.
 */
export async function holdPendingChat(db: SupabaseClient, agentIds: string[]): Promise<number> {
  if (!agentIds.length) return 0;
  const waiting = () => db.from('chat_messages').update({ status: 'unrouted' })
    .in('agent_id', [...new Set(agentIds)]).eq('direction', 'inbound').eq('is_request', true).in('status', ['pending', 'notified']).is('handled_at', null);
  // Never claimed, or its claim ran out: two statements, each a plain filter.
  let held = 0;
  for (const query of [waiting().is('claim_expires_at', null), waiting().lt('claim_expires_at', new Date().toISOString())]) {
    const { data, error } = await query.select('id');
    if (error) {
      if (missingLimitsSchema(error)) return held;
      throw error;
    }
    held += (data ?? []).length;
  }
  return held;
}

/**
 * Sends each agent what was held for it, only to an agent that works now
 * (statesOf): one its person paused, or held for another reason, keeps it
 * until it is back. deliverHeldChat also sends nothing while a budget still
 * stops it. Never throws.
 */
async function releaseHeldChat(db: SupabaseClient, agentIds: string[]): Promise<void> {
  if (!agentIds.length) return;
  try {
    const [{ deliverHeldChat }, { statesOf }] = await Promise.all([import('@/lib/chat/inbound'), import('./assistant')]);
    const { data, error } = await db.from('team_members').select('id, status, suspended_by, suspended_at, delegate_of, created_at').in('id', [...new Set(agentIds)]);
    if (error) throw error;
    const states = await statesOf(db, (data ?? []) as Row[]);
    for (const [agentId, state] of states) if (state.state === 'working') await deliverHeldChat(db, agentId);
  } catch (error) {
    console.error('[ai-budgets] could not deliver held chat', (error as { code?: string })?.code ?? error);
  }
}

/** An agent's AI budget this month as GET /api/v1/agents/me/status answers it: the one that binds (least left). Amounts are about. */
export interface AgentAiBudget {
  used_usd: number;
  limit_usd: number;
  /** Used as a share of the limit, 0.8 is 80%. */
  percent: number;
  state: AiBudgetState;
  period_end: string;
  about: true;
}

/**
 * The status's ai_budget: from this month's stored standings of the agent's
 * own budget and its person's (written at each usage report), the one with
 * the least left, used up when either is. Null with none.
 */
export async function agentAiBudget(db: SupabaseClient, agentId: string, delegateOf: string | null, now = new Date()): Promise<AgentAiBudget | null> {
  const period = aiBudgetMonth(now);
  const { data, error } = await db.from('ai_budget_periods').select('subject_id, period_end, base_usd, extended_usd, used_usd, reached_at')
    .in('subject_id', [agentId, ...(delegateOf ? [delegateOf] : [])]).gte('period_start', period.start.toISOString()).lt('period_start', period.end.toISOString());
  if (error) {
    if (missingLimitsSchema(error)) return null;
    throw error;
  }
  const rows = ((data ?? []) as Row[]).map((row) => {
    const limit = round2(num(row.base_usd) + num(row.extended_usd));
    const used = round4(num(row.used_usd));
    return { limit_usd: limit, used_usd: used, reached: !!row.reached_at, period_end: new Date(row.period_end).toISOString() };
  });
  if (!rows.length) return null;
  const stopped = rows.filter((row) => row.reached);
  const pool = stopped.length ? stopped : rows;
  const binds = pool.reduce((best, row) => (row.limit_usd - row.used_usd < best.limit_usd - best.used_usd ? row : best));
  return {
    used_usd: binds.used_usd, limit_usd: binds.limit_usd, percent: round4(aiBudgetPercent(binds.used_usd, binds.limit_usd)),
    state: binds.reached ? 'used_up' : budgetState(binds.used_usd, binds.limit_usd),
    period_end: binds.period_end, about: true,
  };
}

// ── Extending ───────────────────────────────────────────────────────────


/**
 * Adds amount_usd to a budget for this month only (a negative amount takes
 * it back, as Undo does; what was added never goes below 0: 422 below_zero).
 * The subject is an agent with its own budget, or a person (with their
 * assistants). People only (403 people_only): an agent must never raise its
 * own cap, or anyone's. Then the budget is checked again: back under 100%,
 * held chat goes to its agents and the person hears "Your AI budget was
 * extended. <Assistant> is back.". 404 for no such member; 422 no_budget
 * when no budget applies to it this month. Answers the subject's usage row
 * and what was added before.
 */
export async function extendAiBudget(db: SupabaseClient, caller: BudgetCaller, body: ExtendAiBudget): Promise<{ usage: AiBudgetUsage; before: number }> {
  // An agent must never raise its own cap, or anyone's: an extension is a person's decision.
  assertPersonCaller(caller.access);
  const [subject] = await membersWhere(db, 'id', [body.subject_id]);
  if (!subject) throw notFound('Member');
  const target = subject.role === 'agent' ? { agentIds: [subject.id] } : { personIds: [subject.id] };
  // The standing is stored first, so a budget with no usage report yet this month can be extended too.
  if (await budgetRows(db) === null) throw migrationPending();
  await evaluateAiBudgetsFor(db, target);
  const period = aiBudgetMonth();
  const start = period.start.toISOString();
  const end = period.end.toISOString();
  const read = async () => {
    const { data, error } = await db.from('ai_budget_periods').select('extended_usd, reached_at').eq('subject_id', subject.id).gte('period_start', start).lt('period_start', end).maybeSingle();
    if (error) throw error;
    return data as Row | null;
  };
  let row = await read();
  if (!row) {
    throw new ApiError(422, 'VALIDATION_ERROR', `No AI budget applies to ${subject.name} this month, so there is nothing to extend.`, { reason: 'no_budget', fields: { subject_id: 'Choose a person or agent with a budget' } });
  }
  const wasReached = !!row.reached_at;
  let before = num(row.extended_usd);
  // Compare and swap on what was added, so two extensions at once both count.
  for (let attempt = 0; ; attempt++) {
    const next = round2(before + body.amount_usd);
    if (next < 0) {
      throw new ApiError(422, 'VALIDATION_ERROR', `Only ${formatUsd(before)} was added to ${subject.name}'s budget this month, so at most that can be taken back.`, {
        reason: 'below_zero', extended_usd: round2(before), fields: { amount_usd: `At least -${round2(before)}` },
      });
    }
    const { data, error } = await db.from('ai_budget_periods').update({ extended_usd: next, updated_at: new Date().toISOString() })
      .eq('subject_id', subject.id).gte('period_start', start).lt('period_start', end).eq('extended_usd', round2(before).toFixed(2)).select('subject_id');
    if (error) throw error;
    if ((data ?? []).length) break;
    if (attempt >= 4) throw new ApiError(409, 'CONFLICT', 'This budget changed at the same moment. Try again.', { reason: 'changed' });
    row = await read();
    if (!row) throw notFound('AI budget');
    before = num(row.extended_usd);
  }
  await evaluateAiBudgetsFor(db, target);
  const usage = (await myUsageRow(db, subject)) ?? null;
  if (!usage) throw notFound('AI budget');
  if (wasReached && usage.reached_at === null && body.amount_usd > 0) await tellExtended(db, subject);
  return { usage, before: round2(before) };
}

/** One subject's usage row, computed now. */
async function myUsageRow(db: SupabaseClient, subject: MemberRow): Promise<AiBudgetUsage | null> {
  const computed = await computeSubjects(db, subject.role === 'agent' ? { agentIds: [subject.id] } : { personIds: [subject.id] });
  const found = computed.subjects.find((s) => s.member.id === subject.id);
  if (!found) return null;
  const names = await namesOf(db, [found.stored?.told_member_id]);
  return usageOf(found, computed.period, names);
}

/** Back after an extension: the person hears "Your AI budget was extended. <Assistant> is back." (a company agent's manager extended it themselves). */
async function tellExtended(db: SupabaseClient, subject: MemberRow): Promise<void> {
  let personId: string;
  let back = 'Your assistant is back.';
  if (subject.role === 'agent') {
    if (!subject.delegate_of) return;
    personId = subject.delegate_of;
    back = `${subject.name} is back.`;
  } else {
    personId = subject.id;
    const assistants = (await membersWhere(db, 'delegate_of', [subject.id])).filter((a) => a.role === 'agent' && a.status === 'active');
    if (assistants.length === 1) back = `${assistants[0].name} is back.`;
    else if (assistants.length > 1) back = 'Your assistants are back.';
  }
  const [person] = await membersWhere(db, 'id', [personId]);
  if (!person || person.status !== 'active') return;
  await notify(db, [person.id], { title: 'Your AI budget was extended', message: `Your AI budget was extended. ${back}`, link: '/ai', subjectId: subject.id, category: 'ai_budgets' });
}

/**
 * The audit row for an extension made in the app, as POST
 * /api/v1/ai-budgets/extend writes one with logAudit: who, what was added
 * before and after. Written after the response.
 */
export function auditBudgetExtend(db: SupabaseClient, change: { memberId: string; body: ExtendAiBudget; before: number; usage: AiBudgetUsage }): void {
  afterResponse('ai budget extend audit', async () => {
    const { error } = await insertAuditRows(db, {
      method: 'POST',
      endpoint: '/api/workspace/ai-budgets/extend',
      entity_type: 'ai_budget',
      entity_id: change.body.subject_id,
      team_member_id: change.memberId,
      request_body: change.body,
      before_snapshot: { extended_usd: change.before },
      after_snapshot: change.usage,
      status_code: 200,
      via: 'app',
    });
    if (error) throw error;
  });
}
