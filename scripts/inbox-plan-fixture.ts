/**
 * A workspace with one inbox on plans, for the suites of the Inbox's one
 * live plan (verify-inbox-approve, verify-plan-changes, verify-inbox-habits):
 * the full schema on pglite, the real routes, invented people and clients.
 *
 * Morgan owns it. Maya and James work on Crest. Lou reads and acts on the
 * inbox, opens Crest only and manages no contacts. Sam opens Crest and holds
 * nothing on the inbox. Planner is the agent.
 */
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

export type Row = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- response bodies are read loosely in checks
export type Body = { success?: boolean; data?: any; error?: { code?: string; message?: string; details?: any } };

export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const ids = {
  morgan: id(1), planner: id(2), maya: id(3), james: id(4), lou: id(5), sam: id(6),
  crest: id(10), bloomwell: id(11), crestSection: id(12), bloomwellSection: id(13),
  inbox: id(20), otherInbox: id(21), launch: id(30),
};

export function checker(name: string) {
  let passed = 0;
  const failures: string[] = [];
  return {
    check(label: string, ok: boolean, detail?: unknown) {
      if (ok) passed += 1;
      else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 900)}`);
    },
    finish() {
      if (failures.length) {
        console.error(`${name}: ${failures.length} failed, ${passed} passed\n- ${failures.join('\n- ')}`);
        process.exit(1);
      }
      console.log(`${name}: ${passed} checks passed.`);
      process.exit(0);
    },
  };
}

export async function inboxWorld() {
  const db = await createFullSchemaDatabase();
  await db.exec('RESET ROLE');
  await db.exec(`DROP FUNCTION pm.consume_api_rate_limit(uuid, integer, integer);
    CREATE FUNCTION pm.consume_api_rate_limit(p_api_key_id uuid, p_limit integer, p_window_seconds integer)
    RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('allowed', true, 'remaining', p_limit - 1,
      'reset_at', now() + make_interval(secs => p_window_seconds)) $$;
    INSERT INTO pm.team_members (id, name, email, role) VALUES
      ('${ids.morgan}', 'Morgan Lee', 'morgan@agency.example', 'owner'), ('${ids.planner}', 'Planner P.', 'planner@agency.example', 'agent'),
      ('${ids.maya}', 'Maya Torres', 'maya@agency.example', 'member'), ('${ids.james}', 'James Park', 'james@agency.example', 'member'),
      ('${ids.lou}', 'Lou Kim', 'lou@agency.example', 'member'), ('${ids.sam}', 'Sam Rivera', 'sam@agency.example', 'member');
    INSERT INTO pm.projects (id, name, status) VALUES ('${ids.crest}', 'Crest', 'active'), ('${ids.bloomwell}', 'Bloomwell', 'active');
    INSERT INTO pm.initiatives (id, project_id, name) VALUES ('${ids.crestSection}', '${ids.crest}', 'Spring launch'), ('${ids.bloomwellSection}', '${ids.bloomwell}', 'Rebrand');
    INSERT INTO pm.project_members (project_id, member_id) SELECT '${ids.crest}', m::uuid FROM unnest(ARRAY['${ids.maya}', '${ids.james}', '${ids.lou}', '${ids.sam}']) AS m ON CONFLICT DO NOTHING;
    INSERT INTO pm.tasks (id, project_id, title, created_by, due_date) VALUES ('${ids.launch}', '${ids.crest}', 'Launch the spring collection', '${ids.morgan}', '2027-02-01');
    INSERT INTO pm.inboxes (id, name, address, handler_member_id, triage_mode) VALUES
      ('${ids.inbox}', 'Hello', 'hello@agency.example', '${ids.planner}', 'plans'), ('${ids.otherInbox}', 'Billing', 'billing@agency.example', NULL, 'plans');
    INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ('${ids.inbox}', '${ids.morgan}'), ('${ids.inbox}', '${ids.lou}'), ('${ids.otherInbox}', '${ids.morgan}') ON CONFLICT DO NOTHING;
  `);
  const grant = async (member: string, keys: string[], channel: 'app' | 'api', effect: 'allow' | 'deny' = 'allow') => {
    await db.query(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, $3, $4 FROM unnest($2::text[]) AS key ON CONFLICT (member_id, permission_key, access_channel) DO UPDATE SET effect = EXCLUDED.effect`, [member, keys, channel, effect]);
  };
  const agentKeys = ['inbound_email.read', 'inbound_email.triage', 'tasks.read', 'tasks.create', 'tasks.manage_all', 'projects.read', 'projects.read_all', 'reminders.manage_own'];
  await grant(ids.planner, agentKeys, 'api');
  const louKeys = ['inbound_email.read', 'inbound_email.triage', 'tasks.read', 'tasks.create', 'projects.read'];
  await grant(ids.lou, louKeys, 'app');
  await grant(ids.lou, louKeys, 'api');
  await grant(ids.lou, ['contacts.manage', 'project_context.manage', 'projects.read_all'], 'app', 'deny');
  await grant(ids.sam, ['inbound_email.read', 'inbound_email.triage', 'inbound_email.manage'], 'app', 'deny');
  const makeKey = async (member: string, scopes: string[]) => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await db.query(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions) VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped')`,
      [createHash('sha256').update(secret).digest('hex'), member, scopes]);
    return secret;
  };
  const keys = { planner: await makeKey(ids.planner, agentKeys), morgan: await makeKey(ids.morgan, [...agentKeys, 'contacts.manage', 'project_context.manage']), noTriage: await makeKey(ids.morgan, ['inbound_email.read', 'tasks.read']) };

  const server = await startFakePostgrest(db);
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key' });
  const q = async <T = Row>(sql: string, params: unknown[] = []) => {
    await db.exec('RESET ROLE');
    return (await db.query<T>(sql, params)).rows;
  };
  const { getServiceClient } = await import('../src/lib/api/supabase-service');
  const { resolveMemberAccess } = await import('../src/lib/api/access');
  const service = getServiceClient();
  /** The Inbox as a person has it in the app. */
  const as = async (member: string) => ({ service, access: (await resolveMemberAccess(service, member))!, memberId: member });

  let next = 100;
  /** An email from Dana at Crest; on its own conversation unless one is named. */
  const email = async (options: { on?: string; inbox?: string; status?: string; minutesAgo?: number; auth?: Row; project?: string } = {}) => {
    const conversation = options.on ?? id(next++);
    const messageId = id(next++);
    const at = new Date(Date.now() - (options.minutesAgo ?? 30) * 60_000).toISOString();
    if (!options.on) {
      await q("INSERT INTO pm.conversations (id, inbox_id, last_message_at) VALUES ($1, $2, $3)", [conversation, options.inbox ?? ids.inbox, at]);
      await q("INSERT INTO pm.conversation_projects (conversation_id, project_id, source) VALUES ($1, $2, 'mapped')", [conversation, options.project ?? ids.crest]);
    }
    await q(`INSERT INTO pm.messages (id, inbox_id, thread_id, status, provider, provider_email_id, internet_message_id, received_at, subject, kind, auth, delivery, text_body, new_text)
      VALUES ($1, $2, $3, $4, 'test', $5, $5, $6, 'Spring launch', 'person', $7, 'direct', 'Hi', 'Hi')`,
    [messageId, options.inbox ?? ids.inbox, conversation, options.status ?? 'new', `m-${messageId}`, at, JSON.stringify(options.auth ?? { trust: 'trusted' })]);
    await q("INSERT INTO pm.participants (message_id, kind, address, name) VALUES ($1, 'from', 'dana@crest.example', 'Dana'), ($1, 'to', 'hello@agency.example', '')", [messageId]);
    await q("INSERT INTO pm.message_candidates (message_id, project_id, reason) VALUES ($1, $2, 'sender')", [messageId, options.project ?? ids.crest]);
    return { conversation, message: messageId };
  };
  type Handler = (request: NextRequest, context: never) => Promise<Response>;
  const call = async (key: string, handler: unknown, method: string, path: string, params: Row, body?: unknown): Promise<{ status: number; body: Body }> => {
    const response = await (handler as Handler)(new NextRequest(`http://localhost${path}`, {
      method, headers: { 'x-api-key': key, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { params: Promise.resolve(params) } as never);
    return { status: response.status, body: await response.json() as Body };
  };
  const planRoute = await import('../src/app/api/v1/inbox/messages/[id]/plan/route');
  /** The agent's plan for an email. */
  const plan = (messageId: string, body: Row) => call(keys.planner, planRoute.POST, 'POST', `/api/v1/inbox/messages/${messageId}/plan`, { id: messageId }, { summary: 'What Dana asks.', ...body });
  const planned = async (messageId: string, body: Row): Promise<(Row & { id: string; payload: Row })[]> => {
    const answer = await plan(messageId, body);
    if (answer.status !== 201) throw new Error(`plan refused: ${JSON.stringify(answer.body)}`);
    return answer.body.data.items;
  };
  const item = async (itemId: string) => (await q<{ state: string; payload: Row; result: Row; task_id: string | null; project_id: string | null; decision: string; decision_reason: string; resolved_by: string | null }>(
    'SELECT state, payload, result, task_id, project_id, decision, decision_reason, resolved_by FROM pm.plan_items WHERE id = $1', [itemId]))[0];
  const waiting = (conversation: string) => q<{ id: string; type: string; payload: Row }>("SELECT id, type, payload FROM pm.plan_items WHERE conversation_id = $1 AND mode = 'live' AND state = 'pending' ORDER BY created_at, position", [conversation]);
  const mail = async (messageId: string) => (await q<{ status: string; reviewed_at: string | null; outcome: string | null }>(
    'SELECT m.status, m.reviewed_at, (SELECT t.outcome FROM pm.triage t WHERE t.message_id = m.id ORDER BY t.created_at DESC LIMIT 1) AS outcome FROM pm.messages m WHERE m.id = $1', [messageId]))[0];
  const refused = async (work: () => Promise<unknown>): Promise<number> => {
    try {
      await work();
      return 200;
    } catch (error) {
      return (error as { status?: number; statusCode?: number }).status ?? (error as { statusCode?: number }).statusCode ?? 500;
    }
  };
  return { db, q, service, as, grant, keys, email, call, plan, planned, item, waiting, mail, refused };
}

export const task = (title: string, extra: Row = {}): Row => ({ type: 'create_task', intent: 'new_work', project_id: ids.crest, title, ...extra });
