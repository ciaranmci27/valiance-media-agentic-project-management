import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { actAs, createFullSchemaDatabase } from './full-schema-db';

type Stats = {
  roster: [string, boolean, string | null][];
  chats: [string, string, number, number, number | null][];
  groups: [string, ...unknown[]][];
};

export async function verifyAssistantAnalytics(): Promise<void> {
  const db = await createFullSchemaDatabase();
  try {
    const migration = readFileSync(join(__dirname, '..', 'supabase', 'migrations', '20261221020300_assistant_analytics.sql'), 'utf8');
    const reports = readFileSync(join(__dirname, '..', 'supabase', 'migrations', '20261221051639_agent_report_read_cost.sql'), 'utf8');
    const batch = readFileSync(join(__dirname, '..', 'supabase', 'migrations', '20261221163751_analytics_session_batch.sql'), 'utf8');
    await db.transaction(async tx => {
      await tx.exec(migration);
      await tx.exec(reports);
      await tx.exec(reports);
      await tx.exec(batch);
      await tx.exec(batch);
    });

    // Fast counters must retain the previous coercion and overflow rules.
    const counters = await db.query<{ value: string }>(`SELECT pm.agent_analytics_int(v)::text AS value
      FROM unnest(ARRAY[null,'','0','002','-1','2.5','1e3','NaN','oops','999999999999999999',
        '9223372036854775807','9223372036854775808']) AS v`);
    assert.deepEqual(counters.rows.map(r => r.value),
      ['0', '0', '0', '2', '0', '3', '1000', '0', '0', '999999999999999999', '9223372036854775807', '0']);

    // The original check performs a separate session lookup for every
    // suspected poll. Fail deterministically if a bulk read uses it again.
    await db.exec(`CREATE OR REPLACE FUNCTION pm.agent_report_duplicate(p_id uuid, p_turn jsonb)
      RETURNS boolean LANGUAGE plpgsql STABLE SECURITY INVOKER AS $$
      BEGIN RAISE EXCEPTION 'per-turn report lookup'; END;
      $$;`);

    const id = async (sql: string, args: unknown[]) => (await db.query<{ id: string }>(sql + ' RETURNING id', args)).rows[0].id;
    const member = async (name: string, role: string) => {
      const user = randomUUID();
      await db.query("INSERT INTO auth.users (id,email,raw_user_meta_data) VALUES ($1,$2,jsonb_build_object('display_name',$3::text))",
        [user, name + '@example.com', name]);
      return { user, id: await id('UPDATE pm.team_members SET role=$2 WHERE auth_user_id=$1', [user, role]) };
    };
    const owner = await member('Robin', 'owner');
    const manager = await member('Alex', 'admin');
    const staff = await member('Sam', 'member');
    const guest = await member('Lane', 'guest');
    const company = (await member('Fleet', 'agent')).id;
    const assistant = (person: string) => id(`INSERT INTO pm.team_members (name,email,role,delegate_of,assistant_template)
      VALUES ('Assistant',$1,'agent',$2,'personal-assistant')`, [person + '@agents.invalid', person]);
    const own = await assistant(manager.id);
    const other = await assistant(staff.id);
    const connection = (kind: string) => id(`INSERT INTO pm.chat_connections (provider,external_workspace_id,display_name,credentials,kind)
      VALUES ('app',$1,'Test','',$1)`, [kind]);
    const fleet = await connection('company');
    const personal = await connection('personal');
    const external = await id(`INSERT INTO pm.chat_connections (provider,external_workspace_id,display_name,credentials,kind)
      VALUES ('telegram','test','Test','pm1:synthetic','personal')`, []);
    const day = '2026-11-09';
    const zone = 'America/Phoenix';
    const start = day + 'T07:00:00Z';
    const at = (seconds: number) => new Date(Date.parse(start) + seconds * 1000).toISOString();

    const request = (agent = company, person = manager.id, status = 'replied', direct: boolean | null = true, channel = agent === company ? fleet : personal) =>
      id(`INSERT INTO pm.chat_messages (connection_id,direction,status,conversation_id,member_id,agent_id,text,is_request,is_direct,created_at)
        VALUES ($1,'inbound',$2,$3,$4,$5,'private request',$6,$7,$8)`,
      [channel, status, person, person, agent, status !== 'context', direct, at(-30)]);
    const reply = (parent: string | null, end: number, ms: number | null, agent = company, person = manager.id,
      channel = agent === company ? fleet : personal, status = 'sent', direct: boolean | null = true) =>
      id(`INSERT INTO pm.chat_messages (connection_id,direction,status,conversation_id,member_id,agent_id,text,is_direct,reply_to_id,worked_ms,created_at,initiated)
        VALUES ($1,'outbound',$2,$3,$4,$5,'private reply',$6,$7,$8,$9,$10)`,
      [channel, status, person, person, agent, direct, parent, ms, at(end), parent === null]);

    // Local midnight is 07:00 UTC. The first reply ends today but started yesterday.
    await reply(await request(), 1, 3000);
    const first = await request();
    await reply(first, 12, 2000, company, manager.id, fleet, 'failed');
    await reply(first, 14, 10000);
    await reply(first, 40, 20000);
    await reply(await request(), 18, 8000);
    await reply(await request(own), 60, null, own);
    await reply(await request(own), 65, 0, own);
    await reply(await request(other, staff.id), 75, 4000, other, staff.id);
    await reply(null, 80, 1000);
    await reply(await request(), 81, 1000, company, staff.id);
    await reply(await request(), 82, 1000, own, manager.id, fleet);
    await reply(await request(), 83, 1000, company, manager.id, personal);
    await reply(await request(), 84, 1000, company, manager.id, fleet, 'failed');
    await reply(await request(company, manager.id, 'context'), 85, 1000);
    await reply(await request(company, manager.id, 'handled'), 86, 1000);
    await reply(await request(company, manager.id, 'replied', false), 87, 1000);
    await reply(await request(), 88, 1000, company, manager.id, fleet, 'sent', false);

    // Only personal external connections guarantee that missing flags indicate a DM.
    await reply(await request(company, manager.id, 'replied', null), 90, 2000);
    await reply(await request(own, staff.id), 92, 2000, own, staff.id);
    const dm = await request(other, staff.id, 'replied', null, external);
    await reply(dm, 100, 1000, other, staff.id, external, 'sent', null);

    for (const agent of [company, own, other]) {
      const run = await id(`INSERT INTO pm.agent_runs (agent_id,status,started_at,finished_at)
        VALUES ($1,'succeeded',$2,$3)`, [agent, start, at(8)]);
      await db.query(`INSERT INTO pm.questions (asked_by,asked_to,question,created_at) VALUES ($1,$2,'Private question',$3)`,
        [agent, owner.id, start]);
      const turn = (changes: Record<string, unknown>) => id(`INSERT INTO pm.agent_activities (agent_id,activity_type,title,metadata,created_at)
        VALUES ($1,'turn.completed','Scheduled',$2,$3)`, [agent, JSON.stringify({
        source_turn_id: 'cron:' + randomUUID(), origin: 'scheduled', instance_id: 'worker', outcome: 'idle',
        started_at: at(100), duration_ms: 2000, tokens_scope: 'turn', tokens: { input: 3, output: 0 }, ...changes,
      }), at(102)]);
      await turn(agent === own ? { tokens: { output: 2 } } : {});
      // Older schedulers identified the session but did not send a worker.
      const legacy = { instance_id: undefined, session_id: randomUUID(), started_at: at(120) };
      await turn(legacy);
      for (const invalid of [{ ...legacy, session_id: ' ' }, { ...legacy, tokens: { input: 0, output: 0 } },
        { ...legacy, tokens_scope: 'session_usage' }, { ...legacy, run_id: run }, { outcome: 'skipped' }, { outcome: 'waiting' }, { duration_ms: 0 }, { instance_id: undefined },
        { source_turn_id: 'legacy' }, { tokens_scope: 'session' }, { tokens: { input: 0, output: 0 } }, { run_id: run }]) {
        await turn(invalid);
      }
    }

    const stats = async (date = day, projects: string[] | null = null) =>
      (await db.query<{ result: Stats }>('SELECT pm.agent_run_stats($1,$1,$2,$3,$4) AS result', [date, zone, projects, at(200)])).rows[0].result;
    const visible = async (user: string, agents: string[]) => {
      await actAs(db, user);
      const result = await stats();
      assert.ok(Array.isArray(result.roster) && Array.isArray(result.chats), 'run stats must return roster and chat aggregates');
      assert.deepEqual(result.roster.slice().sort(), [
        [company, false, null], [own, true, 'Alex'], ...(agents.includes(other) ? [[other, true, 'Sam']] : []),
      ].sort());
      // [4,14) and [10,18) add only [8,18) beyond the stored [0,8) run.
      assert.deepEqual(result.chats.slice().sort(), [
        [company, day, 2, 2, 10000], [own, day, 2, 0, null], ...(agents.includes(other) ? [[other, day, 2, 2, 5000]] : []),
      ].sort());
      if (!agents.includes(other)) assert.ok(!JSON.stringify(result).includes(other), 'private agent id leaked outside the roster');
      const expected = agents.slice().sort();
      for (const table of ['agent_runs', 'agent_activities']) {
        const rows = await db.query<{ agent_id: string }>('SELECT DISTINCT agent_id FROM pm.' + table);
        assert.deepEqual(rows.rows.map(row => row.agent_id).sort(), expected, table);
      }
      const questions = await db.query<{ result: Pick<Stats, 'groups'> }>('SELECT pm.agent_question_stats($1,$1,$2) AS result', [day, zone]);
      assert.deepEqual(questions.rows[0].result.groups.map(row => row[0]).sort(), expected);
      const turns = await db.query<{ agent_id: string; outcome: string }>("SELECT agent_id,outcome FROM pm.agent_run_feed WHERE source='turn'");
      assert.deepEqual(turns.rows.map(row => [row.agent_id, row.outcome]).sort(), expected.flatMap(agent => [[agent, 'silent'], [agent, 'silent']]));
      assert.deepEqual(result.groups.map(row => [row[0], ...row.slice(5, 9), row[15]]).sort(), expected.map(agent => [agent, 3, 1, 0, 12000, 2]));
      assert.deepEqual((await stats('2026-11-08')).chats, [[company, '2026-11-08', 1, 1, 3000]]);
      assert.deepEqual((await stats(day, [randomUUID()])).chats, []);
    };
    await visible(owner.user, [company, own, other]);

    // The viewer is fixed for each statement. Neither permission lookup
    // belongs in the row filter of a 90-day scan. Check the real RLS plans
    // without depending on clock speed or a particular index.
    for (const table of ['agent_activities', 'agent_runs']) {
      const plan = await db.query<{ 'QUERY PLAN': string }>(`EXPLAIN SELECT id FROM pm.${table}`);
      const filter = plan.rows.map(row => row['QUERY PLAN']).filter(line => line.includes('Filter:')).join('\n');
      assert.match(filter, /agent_id/, `${table} still enforces the roster`);
      assert.doesNotMatch(filter, /(?:has_permission|current_team_member_id)\(/, `${table} repeated viewer check per row`);
    }

    await visible(manager.user, [company, own]);
    for (const viewer of [staff, guest]) {
      await actAs(db, viewer.user);
      const result = await stats();
      assert.deepEqual(result.roster, []);
      assert.deepEqual(result.chats, []);
    }

    // One old publisher matched the following session to an earlier
    // scheduler tick. Suppress only an unambiguous duplicate, even if
    // that following session falls outside the dates being displayed.
    await actAs(db, null);
    const firstDay = '2026-11-10';
    const atMidnight = (offset: number) => new Date(Date.parse('2026-11-11T07:00:00Z') + offset * 1000).toISOString();
    const legacyEvent = async (agent: string, kind: string, offset: number, fields: Record<string, unknown>,
      project: string | null = null, principal: string | null = null) =>
      id(`INSERT INTO pm.agent_activities(agent_id,activity_type,title,metadata,created_at,project_id,principal_id)
        VALUES ($1,$2,'Fixture',$3,$4,$5,$6)`, [agent, kind, JSON.stringify(fields), atMidnight(offset), project, principal]);
    const cron = () => 'cron:' + randomUUID().replaceAll('-', '');
    const turnPair = async (change: Record<string, unknown> = {}, secondAgent = company, tokenCount = 30,
      receiptPrincipal: string | null = null) => {
      const shared = {
        session_id: 'cron_' + randomUUID().replaceAll('-', '').slice(0, 12) + '_20261111_070003',
        origin: 'scheduled', job_name: 'Check', model: 'demo', outcome: 'work', tokens_scope: 'turn',
        tokens: { input: 30, output: 2 },
      };
      const first = await legacyEvent(company, 'turn.completed', -20, {
        ...shared, source_turn_id: cron(), trigger: 'schedule', tokens: { input: 5, output: 1 },
        started_at: atMidnight(-22), finished_at: atMidnight(-20), duration_ms: 2000, ...change,
      });
      const later = await legacyEvent(secondAgent, 'turn.completed', 10, {
        ...shared, source_turn_id: cron(), trigger: 'direct',
        started_at: atMidnight(1), finished_at: atMidnight(10), duration_ms: 9000,
      });
      await legacyEvent(secondAgent, 'usage.recorded', 10, {
        source_usage_id: randomUUID(), session_id: shared.session_id, recorded_at: atMidnight(9),
        input_tokens: tokenCount, output_tokens: 2,
      }, null, receiptPrincipal);
      return { first, later, session: shared.session_id };
    };
    const pair = await turnPair();
    const secondPair = await turnPair();
    // A different agent can reuse the session ID without invalidating the pair.
    await legacyEvent(own, 'turn.failed', 20, { session_id: secondPair.session, source_turn_id: cron() });
    const project = await id("INSERT INTO pm.projects (name) VALUES ('Review')", []);
    const ambiguous = async (kind: 'usage.recorded' | 'turn.completed' | 'turn.failed', projectId: string | null, principal: string | null) => {
      const candidate = await turnPair();
      await legacyEvent(company, kind, 20, {
        session_id: candidate.session, source_usage_id: randomUUID(), source_turn_id: cron(),
        started_at: atMidnight(15), finished_at: atMidnight(20), recorded_at: atMidnight(19),
      }, projectId, principal);
      return candidate;
    };
    const differentProject = await turnPair();
    await db.query('UPDATE pm.agent_activities SET project_id=$1 WHERE id=$2', [project, differentProject.later]);
    const distinct = [
      await ambiguous('usage.recorded', null, null),
      await ambiguous('turn.completed', project, null),
      await ambiguous('usage.recorded', null, staff.id),
      await ambiguous('turn.failed', null, null),
      differentProject,
      await turnPair({}, company, 30, staff.id),
      await turnPair({ instance_id: 'new-worker' }),
      await turnPair({ origin: 'directed' }),
      await turnPair({ trigger: 'direct' }),
      await turnPair({ finished_at: atMidnight(5) }),
      await turnPair({ model: 'other' }),
      await turnPair({}, other),
      await turnPair({}, company, 17),
    ];
    await actAs(db, manager.user);
    const duplicates = await db.query<{ id: string }>('SELECT pm.agent_report_duplicate_ids() AS id');
    assert.deepEqual(duplicates.rows.map(r => r.id).sort(), [pair.first, secondPair.first].sort());
    const visibleIds = (await db.query<{ id: string }>('SELECT id FROM pm.agent_run_feed')).rows.map(r => r.id);
    assert(!visibleIds.includes(pair.first) && visibleIds.includes(pair.later), 'only the proven duplicate leaves Runs');
    for (const row of distinct) assert(visibleIds.includes(row.first), 'keep ambiguous and unrelated work');
    const earlierStats = await stats(firstDay);
    assert.equal(earlierStats.groups.filter(r => r[0] === company).reduce((total, row) => total + Number(row[5]), 0), distinct.length);
    const window = await db.query<{ r: { turns: [string][] } }>('SELECT pm.agent_analytics_window_v2($1,$2,$2) r',
      [atMidnight(-60), atMidnight(60)]);
    const windowIds = window.rows[0].r.turns.map(([turnId]) => turnId);
    assert(!windowIds.includes(pair.first) && windowIds.includes(pair.later), 'time accounting agrees with Runs');
    for (const row of distinct) assert(windowIds.includes(row.first), 'preserve ambiguous work in time accounting');
    assert.equal((await db.query('SELECT id FROM pm.agent_activities WHERE id=$1', [pair.first])).rows.length, 1,
      'original event retained');

    // A non-admin with permission sees only their own personal activity.
    await actAs(db, null);
    await db.exec('RESET ROLE');
    await db.query(`INSERT INTO pm.team_member_permissions (member_id,permission_key,access_channel,effect)
      VALUES ($1,'agents.manage','app','allow')`, [staff.id]);
    await actAs(db, staff.user);
    const delegated = await stats();
    assert.deepEqual(delegated.roster.map(r => r[0]).sort(), [company, other].sort());
    assert.deepEqual(delegated.chats.map(r => r[0]).sort(), [company, other].sort());
    assert.equal(JSON.stringify(delegated).includes(own), false);
    const activity = await db.query<{ events: unknown }>(
      'SELECT pm.agent_analytics_window_v2($1,$2,$2) events', [start, at(200)]);
    assert.equal(JSON.stringify(activity.rows).includes(own), false);
    assert.equal(JSON.stringify(activity.rows).includes(other), true);

    await actAs(db, null);
    await db.exec('RESET ROLE');
    await db.query("UPDATE pm.workspace_modules SET enabled = false WHERE module_id = 'agents'");
    await actAs(db, owner.user);
    const disabled = await stats();
    assert.deepEqual((await db.query('SELECT pm.agent_report_duplicate_ids()')).rows, []);
    assert.deepEqual(disabled.roster, []);
    assert.deepEqual(disabled.groups, []);
    assert.deepEqual(disabled.chats, []);
  } finally {
    await db.close();
  }
}
