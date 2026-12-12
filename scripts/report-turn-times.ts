/**
 * Read-only report: how fast one agent answers chat, for a stretch of days
 * before and after a switch (a lean tool profile, a model, a release).
 * Writes nothing: it opens a READ ONLY transaction on a connection that
 * defaults to read only.
 *
 *   REPORT_DATABASE_URL=postgres://... npx tsx --tsconfig tsconfig.mcp-test.json \
 *     scripts/report-turn-times.ts <agent_id> <switch date, 2026-12-08 or an ISO time> [days, default 14]
 *
 * Per period and by the steps the answer took (0, 1-2, 3+), from
 * pm.chat_messages (each request and its reply) and the agent's
 * usage.recorded events (session chat-<request id>):
 * - reply: end to end, the reply's created_at minus the request's;
 * - worked: the reply's worked_ms (the agent's own time on it);
 * - model: worked_ms minus the sum of steps[].ms, the time not in tools;
 * - median input tokens, rounds, tools offered and first text, where the
 *   runtime reported them (usage.recorded, 2026-12 on);
 * - failed: a reply that failed to send or is the runtime's apology, or a
 *   request marked unanswered. A request the person stopped, one still open
 *   and one handled without a reply are counted but left out of both.
 */
import { Client } from 'pg';

export type Query = <T>(sql: string, params: unknown[]) => Promise<T[]>;

/** The runtime's reply when a turn failed (runtime/agent_runtime/chat.py, FAILED_REPLY). */
export const FAILED_REPLY_PREFIX = "Sorry, I couldn't finish that just now.";
const DAY_MS = 86_400_000;
export const BUCKETS = ['0 steps', '1-2 steps', '3+ steps', 'steps not recorded', 'all'] as const;
export type Bucket = (typeof BUCKETS)[number];

interface RequestRow {
  id: string;
  asked_at: string | Date;
  request_status: string;
  stopped: boolean;
  reply_status: string | null;
  reply_text: string | null;
  replied_at: string | Date | null;
  worked_ms: number | null;
  steps: Array<{ ms?: unknown }> | null;
}

interface UsageRow {
  session_id: string;
  metadata: Record<string, unknown>;
}

// Parent and child clocks have separate origins. Process startup and agent
// setup are inside runner_ms, and first_text_ms includes agent setup.
const TIMINGS = ['queue_ms', 'claim_ms', 'prepare_ms', 'process_ready_ms', 'agent_setup_ms', 'first_text_ms', 'runner_ms', 'delivery_ms'] as const;
type Timing = typeof TIMINGS[number];
type Span = { count: number; median: number | null; p95: number | null };

export interface Summary {
  count: number;
  failed: number;
  failureRate: number | null;
  reply: { median: number | null; p90: number | null };
  worked: { median: number | null; p90: number | null };
  model: { median: number | null; p90: number | null };
  inputTokens: number | null;
  rounds: number | null;
  toolsOffered: number | null;
  firstText: number | null;
  timings: Record<Timing, Span>;
}

export interface Period {
  label: 'before' | 'after';
  from: Date;
  to: Date;
  requests: number;
  stopped: number;
  open: number;
  handledWithoutReply: number;
  buckets: Record<Bucket, Summary>;
}

/** Linear interpolation between ranks (Postgres percentile_cont). */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * p;
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return Math.round(sorted[low] + (sorted[high] - sorted[low]) * (at - low));
}

const spread = (values: number[]) => ({ median: percentile(values, 0.5), p90: percentile(values, 0.9) });
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);

function bucketOf(steps: RequestRow['steps']): Bucket {
  if (!Array.isArray(steps)) return 'steps not recorded';
  if (steps.length === 0) return '0 steps';
  return steps.length <= 2 ? '1-2 steps' : '3+ steps';
}

interface Turn {
  bucket: Bucket;
  failed: boolean;
  replyMs: number | null;
  workedMs: number | null;
  modelMs: number | null;
  lastUsage?: Record<string, unknown>;
  usage: { input: number | null; rounds: number | null; tools: number | null; firstText: number | null };
}

function summarize(turns: Turn[]): Summary {
  const answered = turns.filter((t) => !t.failed);
  const values = (pick: (t: Turn) => number | null, from: Turn[] = answered) => from.map(pick).filter((v): v is number => v !== null);
  const median = (pick: (t: Turn) => number | null) => percentile(values(pick, turns), 0.5);
  return {
    count: turns.length,
    failed: turns.length - answered.length,
    failureRate: turns.length ? (turns.length - answered.length) / turns.length : null,
    reply: spread(values((t) => t.replyMs)),
    worked: spread(values((t) => t.workedMs)),
    model: spread(values((t) => t.modelMs)),
    inputTokens: median((t) => t.usage.input),
    rounds: median((t) => t.usage.rounds),
    toolsOffered: median((t) => t.usage.tools),
    firstText: median((t) => t.usage.firstText),
    timings: Object.fromEntries(TIMINGS.map((name) => {
      const ms = values((turn) => count(turn.lastUsage?.[name]));
      return [name, { count: ms.length, median: percentile(ms, 0.5), p95: percentile(ms, 0.95) }];
    })) as Record<Timing, Span>,
  };
}

/** The agent's requests in [from, to), each with its first reply. */
async function requestsIn(query: Query, agentId: string, from: Date, to: Date): Promise<RequestRow[]> {
  return query<RequestRow>(
    `SELECT r.id, r.created_at AS asked_at, r.status AS request_status, (r.stop_requested_at IS NOT NULL) AS stopped,
            a.status AS reply_status, a.text AS reply_text, a.created_at AS replied_at, a.worked_ms, a.steps
       FROM pm.chat_messages r
       LEFT JOIN LATERAL (
         SELECT status, text, created_at, worked_ms, steps
           FROM pm.chat_messages
          WHERE reply_to_id = r.id AND direction = 'outbound'
          ORDER BY created_at
          LIMIT 1
       ) a ON true
      WHERE r.agent_id = $1 AND r.direction = 'inbound'
        AND r.status NOT IN ('context', 'unrouted')
        AND r.created_at >= $2 AND r.created_at < $3
      ORDER BY r.created_at`,
    [agentId, from.toISOString(), to.toISOString()],
  );
}

/** The agent's chat usage events from `from` to a day past `to` (a turn's usage lands after its reply). */
async function usageIn(query: Query, agentId: string, from: Date, to: Date): Promise<Map<string, Record<string, unknown>[]>> {
  const rows = await query<UsageRow>(
    `SELECT metadata->>'session_id' AS session_id, metadata
       FROM pm.agent_activities
      WHERE agent_id = $1 AND activity_type = 'usage.recorded'
        AND metadata->>'session_id' LIKE 'chat-%'
        AND created_at >= $2 AND created_at < $3
      ORDER BY created_at`,
    [agentId, from.toISOString(), new Date(to.getTime() + DAY_MS).toISOString()],
  );
  const bySession = new Map<string, Record<string, unknown>[]>();
  for (const row of rows) bySession.set(row.session_id, [...(bySession.get(row.session_id) ?? []), row.metadata]);
  return bySession;
}

async function period(query: Query, agentId: string, label: Period['label'], from: Date, to: Date): Promise<Period> {
  const [requests, usage] = await Promise.all([requestsIn(query, agentId, from, to), usageIn(query, agentId, from, to)]);
  const turns: Turn[] = [];
  let stopped = 0;
  let open = 0;
  let handledWithoutReply = 0;
  for (const row of requests) {
    if (row.stopped) { stopped++; continue; }
    const hasReply = row.reply_status !== null;
    if (!hasReply && ['pending', 'notified'].includes(row.request_status)) { open++; continue; }
    if (!hasReply && row.request_status !== 'unanswered') { handledWithoutReply++; continue; }
    const failed = !hasReply || row.reply_status === 'failed' || (row.reply_text ?? '').startsWith(FAILED_REPLY_PREFIX);
    const steps = Array.isArray(row.steps) ? row.steps : null;
    const stepMs = (steps ?? []).reduce((total, step) => total + (count(step?.ms) ?? 0), 0);
    const worked = count(row.worked_ms);
    // A retried turn reports once per attempt: tokens add up, the measures are the last attempt's.
    const spent = usage.get(`chat-${row.id}`) ?? [];
    const last = spent[spent.length - 1];
    turns.push({
      bucket: bucketOf(steps),
      failed,
      replyMs: hasReply && row.replied_at ? new Date(row.replied_at).getTime() - new Date(row.asked_at).getTime() : null,
      workedMs: worked,
      modelMs: worked !== null && steps ? Math.max(0, worked - stepMs) : null,
      lastUsage: last,
      usage: {
        input: spent.length ? spent.reduce((total, m) => total + (count(m.input_tokens) ?? 0), 0) : null,
        rounds: count(last?.rounds),
        tools: count(last?.tools_offered),
        firstText: count(last?.first_text_ms),
      },
    });
  }
  const buckets = Object.fromEntries(BUCKETS.map((bucket) => [bucket, summarize(bucket === 'all' ? turns : turns.filter((t) => t.bucket === bucket))])) as Record<Bucket, Summary>;
  return { label, from, to, requests: requests.length, stopped, open, handledWithoutReply, buckets };
}

/** The switch as an instant: a bare date is midnight UTC. Null when it is not a date. */
export function parseSwitch(value: string): Date | null {
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Both periods: `days` before the switch and `days` from it. */
export async function turnTimeReport(query: Query, agentId: string, switchAt: Date, days = 14): Promise<Period[]> {
  const before = new Date(switchAt.getTime() - days * DAY_MS);
  const after = new Date(switchAt.getTime() + days * DAY_MS);
  return [await period(query, agentId, 'before', before, switchAt), await period(query, agentId, 'after', switchAt, after)];
}

const seconds = (ms: number | null) => (ms === null ? '-' : `${(ms / 1000).toFixed(1)}s`);
const plain = (value: number | null) => (value === null ? '-' : String(Math.round(value)));

/** The report as plain text, one table per period. */
export function formatReport(agentId: string, switchAt: Date, periods: Period[]): string {
  const out = [`Turn times for agent ${agentId}, switch at ${switchAt.toISOString()}`];
  for (const p of periods) {
    out.push('', `${p.label.toUpperCase()}: ${p.from.toISOString().slice(0, 10)} to ${p.to.toISOString().slice(0, 10)} (${p.requests} requests; `
      + `${p.stopped} stopped, ${p.open} still open, ${p.handledWithoutReply} handled without a reply, left out)`);
    out.push(`  ${'steps'.padEnd(19)}${'turns'.padStart(6)}${'failed'.padStart(8)}  ${'reply med/p90'.padEnd(16)}${'worked med/p90'.padEnd(16)}${'model med/p90'.padEnd(16)}`
      + `${'input tok'.padStart(10)}${'rounds'.padStart(8)}${'tools'.padStart(7)}${'1st text'.padStart(10)}`);
    for (const bucket of BUCKETS) {
      const s = p.buckets[bucket];
      if (s.count === 0 && bucket === 'steps not recorded') continue;
      const rate = s.failureRate === null ? '-' : `${(s.failureRate * 100).toFixed(0)}%`;
      out.push(`  ${bucket.padEnd(19)}${String(s.count).padStart(6)}${rate.padStart(8)}  `
        + `${`${seconds(s.reply.median)} / ${seconds(s.reply.p90)}`.padEnd(16)}${`${seconds(s.worked.median)} / ${seconds(s.worked.p90)}`.padEnd(16)}`
        + `${`${seconds(s.model.median)} / ${seconds(s.model.p90)}`.padEnd(16)}${plain(s.inputTokens).padStart(10)}${plain(s.rounds).padStart(8)}`
        + `${plain(s.toolsOffered).padStart(7)}${seconds(s.firstText).padStart(10)}`);
    }
    for (const bucket of BUCKETS) {
      const spans = p.buckets[bucket].timings;
      const measured = TIMINGS.filter((name) => spans[name].count);
      if (!measured.length) continue;
      out.push(`  ${bucket} (median/p95 ms, n): ` + measured.map((name) => {
        const s = spans[name];
        return `${name} ${s.median}/${s.p95} (${s.count})`;
      }).join(', '));
    }
    if (p.buckets.all.count - p.buckets.all.failed < 30) out.push(`  Fewer than 30 answered turns: read these figures as a hint, not a result.`);
  }
  return out.join('\n');
}

async function main() {
  const [agentId, switchArg, daysArg] = process.argv.slice(2);
  const url = process.env.REPORT_DATABASE_URL;
  const switchAt = switchArg ? parseSwitch(switchArg) : null;
  const days = daysArg ? Number(daysArg) : 14;
  if (!url || !agentId || !/^[0-9a-f-]{36}$/i.test(agentId) || !switchAt || !Number.isInteger(days) || days < 1) {
    console.error('Usage: REPORT_DATABASE_URL=postgres://... npx tsx --tsconfig tsconfig.mcp-test.json scripts/report-turn-times.ts <agent_id> <switch date> [days]');
    process.exit(2);
  }
  // Read only twice over: the session default and the transaction.
  const client = new Client({ connectionString: url, options: '-c default_transaction_read_only=on', application_name: 'report-turn-times' });
  await client.connect();
  try {
    await client.query('BEGIN READ ONLY');
    const query: Query = async <T>(sql: string, params: unknown[]) => (await client.query(sql, params)).rows as T[];
    console.log(formatReport(agentId, switchAt, await turnTimeReport(query, agentId, switchAt, days)));
    await client.query('ROLLBACK');
  } finally {
    await client.end();
  }
}

if (process.argv[1] && /report-turn-times\.ts$/.test(process.argv[1])) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
