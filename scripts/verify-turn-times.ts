/**
 * scripts/report-turn-times.ts on the real schema (PGlite): seeded requests,
 * replies and usage events for one agent, 14 days either side of a switch,
 * read inside a READ ONLY transaction, so a write would fail the run.
 *
 * Run: npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-turn-times.ts
 */
import { randomUUID } from 'node:crypto';
import { createFullSchemaDatabase } from './full-schema-db';
import { formatReport, parseSwitch, percentile, turnTimeReport, type Query } from './report-turn-times';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 900)}`);
}

async function main() {
  check('percentile: median and p90 interpolate between ranks', percentile([4000, 10000, 20000], 0.5) === 10000 && percentile([4000, 10000, 20000], 0.9) === 18000
    && percentile([1, 2, 3, 4], 0.5) === 3 && percentile([], 0.5) === null);
  check('switch: a bare date is midnight UTC; nonsense is refused', parseSwitch('2026-12-08')?.toISOString() === '2026-12-08T00:00:00.000Z' && parseSwitch('soon') === null);

  const db = await createFullSchemaDatabase();
  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  try {
    const member = async (name: string, role: string) => {
      const user = randomUUID();
      await q("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, jsonb_build_object('display_name', $3::text))", [user, `${name.toLowerCase()}@example.com`, name]);
      return (await q<{ id: string }>('UPDATE pm.team_members SET role = $2 WHERE auth_user_id = $1 RETURNING id', [user, role]))[0].id;
    };
    const person = await member('Olivia', 'owner');
    const agent = await member('Ava', 'agent');
    const other = await member('Otto', 'agent');
    const connection = (await q<{ id: string }>("INSERT INTO pm.chat_connections (provider, external_workspace_id, display_name, credentials, kind) VALUES ('telegram', '777', 'Bot', 'pm1:pending', 'company') RETURNING id"))[0].id;
    let external = 0;
    const at = (iso: string, plusMs = 0) => new Date(new Date(iso).getTime() + plusMs).toISOString();
    /** One request at `asked`, and its reply `afterMs` later when given. */
    const turn = async (asked: string, opts: { status?: string; stopped?: boolean; reply?: { afterMs: number; worked?: number; steps?: number[] | null; text?: string; status?: string }; agentId?: string; usage?: Array<Record<string, unknown>> } = {}) => {
      const who = opts.agentId ?? agent;
      const id = (await q<{ id: string }>(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, external_message_id, is_direct, member_id, agent_id, text, is_request, created_at, stop_requested_at)
        VALUES ($1, 'inbound', $2, 'c1', $3, true, $4, $5, 'What is open?', true, $6, $7) RETURNING id`,
      [connection, opts.status ?? (opts.reply ? 'replied' : 'pending'), String(++external), person, who, asked, opts.stopped ? at(asked, 1000) : null]))[0].id;
      if (opts.reply) {
        const steps = opts.reply.steps === undefined ? [] : opts.reply.steps;
        await q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, is_direct, agent_id, reply_to_id, text, steps, worked_ms, created_at)
          VALUES ($1, 'outbound', $2, 'c1', true, $3, $4, $5, $6, $7, $8)`,
        [connection, opts.reply.status ?? 'sent', who, id, opts.reply.text ?? 'Three tasks are open.',
          steps === null ? null : JSON.stringify(steps.map((ms, i) => ({ id: `s${i}`, tool: 'search_tasks', label: 'Searching tasks', status: 'done', started_at: asked, ms }))),
          opts.reply.worked ?? null, at(asked, opts.reply.afterMs)]);
      }
      for (const [i, usage] of (opts.usage ?? []).entries()) {
        await q(`INSERT INTO pm.agent_activities (agent_id, activity_type, title, metadata, created_at) VALUES ($1, 'usage.recorded', 'Recorded tokens', $2, $3)`,
          [who, JSON.stringify({ source_usage_id: `u-${id}-${i}`, model: 'm', output_tokens: 10, cost_usd: 0, session_id: `chat-${id}`, ...usage }), at(asked, (opts.reply?.afterMs ?? 0) + 500 + i)]);
      }
      return id;
    };

    // Before the switch (2026-11-24 to 2026-12-08).
    await turn('2026-11-20T10:00:00Z', { reply: { afterMs: 99_000, worked: 99_000 } }); // before the window
    await turn('2026-11-25T10:00:00Z', { reply: { afterMs: 4000, worked: 3500 }, usage: [{ input_tokens: 50_000, rounds: 1, tools_offered: 147 }] });
    await turn('2026-11-26T10:00:00Z', { reply: { afterMs: 10_000, worked: 9000, steps: [1000, 500] },
      usage: [{ input_tokens: 40_000, rounds: 2, tools_offered: 147 }, { input_tokens: 45_000, rounds: 3, tools_offered: 147 }] });
    await turn('2026-11-27T10:00:00Z', { reply: { afterMs: 30_000, worked: 29_000, steps: [500], text: "I couldn't finish that request. If you asked me to take an action, please check what changed before trying again." } });
    await turn('2026-11-28T10:00:00Z', { stopped: true, status: 'handled', reply: { afterMs: 2000, worked: 1000 } });
    await turn('2026-11-29T10:00:00Z', { status: 'unanswered' });
    await turn('2026-11-30T10:00:00Z', { reply: { afterMs: 20_000, worked: 18_000, steps: [2000, 2000, 2000, 2000] } });
    await turn('2026-12-01T10:00:00Z', { agentId: other, reply: { afterMs: 1, worked: 1 } }); // another agent's
    // After (2026-12-08 to 2026-12-22).
    await turn('2026-12-09T10:00:00Z', { reply: { afterMs: 2000, worked: 1500 }, usage: [{ input_tokens: 10_000, rounds: 1, tools_offered: 26, first_text_ms: 900, process_ready_ms: 45, agent_setup_ms: 110, queue_ms: 0, claim_ms: 100 }] });
    await turn('2026-12-10T10:00:00Z', { reply: { afterMs: 3000, worked: 2500 }, usage: [{ input_tokens: 12_000, rounds: 1, tools_offered: 26, queue_ms: 100, claim_ms: 300 }] });
    await turn('2026-12-11T10:00:00Z', { reply: { afterMs: 5000, worked: 4000, steps: [1000] } });
    await turn('2026-12-12T10:00:00Z', { status: 'pending' });
    await turn('2026-12-13T10:00:00Z', { status: 'handled' });
    await turn('2026-12-14T10:00:00Z', { reply: { afterMs: 7000, worked: 6000, steps: null } });
    await turn('2026-12-23T10:00:00Z', { reply: { afterMs: 1, worked: 1 } }); // after the window

    const query: Query = async <T>(sql: string, params: unknown[]) => (await db.query<T>(sql, params)).rows;
    const rowsNow = async () => (await q<{ n: number }>('SELECT (SELECT count(*) FROM pm.chat_messages) + (SELECT count(*) FROM pm.agent_activities) AS n'))[0].n;
    const rowsBefore = await rowsNow();
    await db.exec('BEGIN READ ONLY');
    let periods;
    try {
      periods = await turnTimeReport(query, agent, parseSwitch('2026-12-08')!, 14);
    } finally {
      await db.exec('ROLLBACK');
    }
    const [before, after] = periods;
    check('periods: 14 days either side of the switch', before.from.toISOString() === '2026-11-24T00:00:00.000Z' && before.to.toISOString() === '2026-12-08T00:00:00.000Z'
      && after.to.toISOString() === '2026-12-22T00:00:00.000Z');
    check('before: only this agent\'s requests in the window; a stopped one is left out', before.requests === 6 && before.stopped === 1 && before.open === 0 && before.handledWithoutReply === 0, before);
    const b = before.buckets;
    check('before: the apology and the unanswered request are the failures', b.all.count === 5 && b.all.failed === 2 && b.all.failureRate === 0.4, b.all);
    check('before: reply time is the reply\'s created_at minus the request\'s, answered turns only', b.all.reply.median === 10_000 && b.all.reply.p90 === 18_000, b.all.reply);
    check('before: 0 steps', b['0 steps'].count === 1 && b['0 steps'].reply.median === 4000 && b['0 steps'].worked.median === 3500 && b['0 steps'].model.median === 3500, b['0 steps']);
    check('before: 1-2 steps, model time is worked minus the steps', b['1-2 steps'].count === 2 && b['1-2 steps'].failed === 1 && b['1-2 steps'].model.median === 7500 && b['1-2 steps'].reply.median === 10_000, b['1-2 steps']);
    check('before: a retried turn adds its tokens and keeps its last measures', b['1-2 steps'].inputTokens === 85_000 && b['1-2 steps'].rounds === 3 && b['1-2 steps'].toolsOffered === 147, b['1-2 steps']);
    check('before: 3+ steps', b['3+ steps'].count === 1 && b['3+ steps'].model.median === 10_000 && b['3+ steps'].worked.median === 18_000, b['3+ steps']);
    check('before: a request with no reply has no steps recorded', b['steps not recorded'].count === 1 && b['steps not recorded'].failed === 1 && b['steps not recorded'].reply.median === null, b['steps not recorded']);
    const a = after.buckets;
    check('after: an open request and one handled without a reply are counted, not timed', after.requests === 6 && after.open === 1 && after.handledWithoutReply === 1 && a.all.count === 4 && a.all.failed === 0, after);
    check('after: 0 steps with the runtime\'s measures', a['0 steps'].count === 2 && a['0 steps'].reply.median === 2500 && a['0 steps'].toolsOffered === 26
      && a['0 steps'].firstText === 900 && a['0 steps'].inputTokens === 11_000, a['0 steps']);
    check('after: steps not recorded still has its reply time, but no model time', a['steps not recorded'].count === 1 && a['steps not recorded'].reply.median === 7000 && a['steps not recorded'].model.median === null, a['steps not recorded']);
    check('timing: measure count, median and p95 include zero, leave out unknowns and never add overlapping spans',
      a.all.timings?.queue_ms?.count === 2 && a.all.timings.queue_ms.median === 50 && a.all.timings.queue_ms.p95 === 95
        && a.all.timings.process_ready_ms.count === 1 && a.all.timings.agent_setup_ms.median === 110
        && a.all.timings.delivery_ms.count === 0 && a.all.timings.delivery_ms.p95 === null, a.all);
    const text = formatReport(agent, parseSwitch('2026-12-08')!, periods);
    check('format: both periods, every bucket, and the small-sample warning', /BEFORE: 2026-11-24 to 2026-12-08 \(6 requests; 1 stopped/.test(text) && /AFTER:/.test(text)
      && /1-2 steps\s+2\s+50%\s+10\.0s \/ 10\.0s/.test(text) && /Fewer than 30 answered turns/.test(text), text);
    check('read only: it ran inside a READ ONLY transaction and wrote nothing', (await rowsNow()) === rowsBefore);
  } finally {
    await db.close();
  }

  console.log(`turn times report: ${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
