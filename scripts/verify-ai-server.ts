/**
 * AI server (20261204900000_ai_server.sql): one agent server key can serve
 * every assistant, so the server that runs the company agents runs everyone's
 * assistants too, with no re-bind when a new assistant is made.
 *
 * - The migration is schema.sql's last section, word for word, and upgrades
 *   the schema before it to the same database; keys keep serving what they
 *   served (the flag is off).
 * - Through the real v1 routes (withApi, supabase-js, a fake PostgREST over
 *   PGlite) and MCP: with the flag off an assistant's chat is not on the
 *   host feed and a lease for it is 403 agent_not_bound, as before. With it
 *   on (PUT /api/v1/api-keys/{id}/agents all_assistants), an assistant made
 *   afterwards gets its chat.message on the host feed and is claimed with
 *   agent_id; a company agent not in the list is still refused; a suspended
 *   assistant is not served; left out, all_assistants is kept; turned off,
 *   it serves the list alone again.
 *
 *   npm run -s test:ai-server
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { applyMigrationsFrom, createFullSchemaDatabase, SCHEMA_PATH } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { diffSnapshots, pmSnapshot } from './lib/pm-catalog';

const MIGRATION = '20261204900000_ai_server.sql';
const MIGRATION_SQL = readFileSync(join(__dirname, '..', 'supabase', 'migrations', MIGRATION), 'utf8').replace(/\r\n/g, '\n');
const SCHEMA_SQL = readFileSync(SCHEMA_PATH, 'utf8').replace(/\r\n/g, '\n');
const BANNER = `\n-- ============================================================\n-- AI SERVER (${MIGRATION})\n-- ============================================================\n`;

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;
type Answer = { status: number; body: Loose };

async function migrationChecks() {
  const at = SCHEMA_SQL.indexOf(BANNER);
  const next = SCHEMA_SQL.indexOf('\n-- ============================================================\n-- ', at + BANNER.length);
  check('schema.sql: its section is the migration, word for word', at > 0 && SCHEMA_SQL.slice(at + BANNER.length, next < 0 ? undefined : next).trim() === MIGRATION_SQL.trim());
  check('migration: no em or en dash', !MIGRATION_SQL.includes(String.fromCharCode(0x2013)) && !MIGRATION_SQL.includes(String.fromCharCode(0x2014)));
  const old = await createFullSchemaDatabase({ schemaSql: SCHEMA_SQL.slice(0, at) });
  await old.exec('RESET ROLE');
  const owner = (await old.query<{ id: string }>("INSERT INTO pm.team_members (name, email, role) VALUES ('Old', 'old@example.com', 'owner') RETURNING id")).rows[0].id;
  const key = (await old.query<{ id: string }>(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions, host_agent_ids)
    VALUES ('Server', 'pk_live', 'h', $1, ARRAY['agents.host'], 'scoped', ARRAY[]::uuid[]) RETURNING id`, [owner])).rows[0].id;
  await applyMigrationsFrom(old, MIGRATION);
  await applyMigrationsFrom(old, MIGRATION);
  const row = (await old.query<Loose>('SELECT host_all_assistants FROM pm.api_keys WHERE id = $1', [key])).rows[0];
  check('upgrade: a key from before serves what it served (the flag is off), and it runs twice', row.host_all_assistants === false, row);
  const fresh = await createFullSchemaDatabase();
  const diff = diffSnapshots(await pmSnapshot(fresh), await pmSnapshot(old));
  check('upgrade: the migration, run on the schema before it, matches schema.sql', diff.length === 0, diff.slice(0, 10));
  await old.close();
  await fresh.close();
}

async function main() {
  await migrationChecks();

  const db = await createFullSchemaDatabase();
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  await db.exec(`DROP FUNCTION pm.consume_api_rate_limit(uuid, integer, integer);
    CREATE FUNCTION pm.consume_api_rate_limit(p_api_key_id uuid, p_limit integer, p_window_seconds integer)
    RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('allowed', true, 'remaining', p_limit - 1,
      'reset_at', now() + make_interval(secs => p_window_seconds)) $$;`);
  const member = async (name: string, role: string) => {
    const user = randomUUID();
    await q("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, jsonb_build_object('display_name', $3::text))", [user, `${name.toLowerCase()}@example.com`, name]);
    return (await q<{ id: string }>('UPDATE pm.team_members SET role = $2 WHERE auth_user_id = $1 RETURNING id', [user, role]))[0].id;
  };
  const owner = await member('Olivia', 'owner');
  const morgan = await member('Morgan', 'member');
  const riley = await member('Riley', 'member');
  const builder = await member('Builder', 'agent');
  const scout = await member('Scout', 'agent');
  // Made as the app makes one: an agent row that works for its person from the start.
  const assistantOf = async (personId: string, name: string) =>
    (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role, delegate_of) VALUES ($1, $2, 'agent', $3) RETURNING id", [name, `${name.toLowerCase()}@example.com`, personId]))[0].id;
  const keyRows = new Map<string, string>();
  const key = async (memberId: string, scopes: string[]) => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    const id = (await q<{ id: string }>(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
      VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped') RETURNING id`, [createHash('sha256').update(secret).digest('hex'), memberId, scopes]))[0].id;
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [memberId, scopes]);
    keyRows.set(secret, id);
    return secret;
  };
  await q('UPDATE pm.business_settings SET assistants_enabled = true');
  const ownerKey = await key(owner, ['agents.manage', 'team.read', 'team.manage', 'api_keys.manage_all']);
  const host = await key(owner, ['agents.host']);
  const hostId = keyRows.get(host)!;
  const connection = (await q<{ id: string }>("INSERT INTO pm.chat_connections (provider, external_workspace_id, display_name, credentials, kind) VALUES ('slack', 'T1', 'Acme', 'pm1:x', 'personal') RETURNING id"))[0].id;
  let n = 0;
  const message = async (agent: string, from: string) => (await q<{ id: string }>(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, external_message_id, is_direct, agent_id, member_id, text, is_request)
    VALUES ($1, 'inbound', 'pending', $2, $3, true, $4, $5, 'hello', true) RETURNING id`, [connection, `D${++n}`, `m${n}`, agent, from]))[0].id;

  const server = await startFakePostgrest(db);
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key' });
  try {
    const eventsRoute = await import('../src/app/api/v1/events/route');
    const keyAgentsRoute = await import('../src/app/api/v1/api-keys/[id]/agents/route');
    const msgClaim = await import('../src/app/api/v1/chat/messages/[id]/claim/route');
    const { PM_TOOLS } = await import('../src/lib/mcp/tools');
    const { outcomeResult, routeCaller } = await import('../src/lib/mcp/server');

    const call = async (handler: (request: NextRequest, context: never) => Promise<Response>, method: string, path: string, params: Record<string, string>, apiKey: string, body?: unknown): Promise<Answer> => {
      const response = await handler(new NextRequest(`http://localhost${path}`, {
        method, headers: { 'x-api-key': apiKey, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), { params: Promise.resolve(params) } as never);
      return { status: response.status, body: await response.json() };
    };
    const reason = (answer: Answer) => answer.body?.error?.details?.reason;
    const bind = (body: unknown) => call(keyAgentsRoute.PUT, 'PUT', `/api/v1/api-keys/${hostId}/agents`, { id: hostId }, ownerKey, body);
    const claim = (id: string, agentId: string) => call(msgClaim.POST, 'POST', `/api/v1/chat/messages/${id}/claim`, { id }, host, { agent_id: agentId, instance_id: 'w1' });
    const feedIds = async (cursor: string) => {
      const page = await call(eventsRoute.GET, 'GET', `/api/v1/events?since=${encodeURIComponent(cursor)}`, {}, host);
      return { page, ids: (page.body.data ?? []).map((e: Loose) => e.subject.id) as string[] };
    };
    const cursorNow = async () => (await call(eventsRoute.GET, 'GET', '/api/v1/events', {}, host)).body.meta?.next_cursor as string;

    // Flag off: the list alone, as before.
    const early = await assistantOf(morgan, 'Ashley');
    const bound = await bind({ agent_ids: [builder] });
    check('off: binding without all_assistants serves the list alone', bound.status === 200 && bound.body.data.all_assistants === false && bound.body.data.agent_ids.join() === builder
      && bound.body.data.agents.map((a: Loose) => a.id).join() === builder, bound.body);
    let cursor = await cursorNow();
    const earlyMsg = await message(early, morgan);
    const builderMsg = await message(builder, morgan);
    const offFeed = await feedIds(cursor);
    check('off: an assistant\'s chat is not on the host feed; the bound agent\'s is', offFeed.page.status === 200 && offFeed.ids.includes(builderMsg) && !offFeed.ids.includes(earlyMsg), offFeed.page.body);
    const offClaim = await claim(earlyMsg, early);
    check('off: a lease for an assistant is 403 agent_not_bound', offClaim.status === 403 && reason(offClaim) === 'agent_not_bound', offClaim.body);

    // Flag on.
    const on = await bind({ agent_ids: [builder], all_assistants: true });
    check('on: an Owner turns on every assistant; the answer names who it serves now', on.status === 200 && on.body.data.all_assistants === true
      && on.body.data.agent_ids.join() === builder && on.body.data.agents.some((a: Loose) => a.id === early), on.body);
    const byOther = await call(keyAgentsRoute.PUT, 'PUT', `/api/v1/api-keys/${hostId}/agents`, { id: hostId }, await key(morgan, ['api_keys.manage_all']), { agent_ids: [], all_assistants: true });
    check('on: only an Owner sets it', byOther.status === 403, byOther.body);
    const later = await assistantOf(riley, 'Remy');
    cursor = await cursorNow();
    const laterMsg = await message(later, riley);
    const scoutMsg = await message(scout, riley);
    const onFeed = await feedIds(cursor);
    check('on: an assistant made after it was turned on gets its chat.message on the host feed, no re-bind', onFeed.page.status === 200 && onFeed.ids.includes(laterMsg)
      && onFeed.page.body.data.some((e: Loose) => e.subject.id === laterMsg && e.agent_id === later && e.type === 'chat.message'), onFeed.page.body);
    check('on: a company agent not in the list stays off the feed', !onFeed.ids.includes(scoutMsg), onFeed.ids);
    const laterClaim = await claim(laterMsg, later);
    check('on: the host claims the new assistant\'s message with agent_id', laterClaim.status === 200 && laterClaim.body.data.claim?.agent_id === later, laterClaim.body);
    const scoutClaim = await claim(scoutMsg, scout);
    check('on: a company agent not in the list is still refused (agent_not_bound)', scoutClaim.status === 403 && reason(scoutClaim) === 'agent_not_bound', scoutClaim.body);
    const asked = await call(eventsRoute.GET, 'GET', `/api/v1/events?agents=${later}`, {}, host);
    check('on: ?agents= may name an assistant', asked.status === 200, asked.body);
    await q("UPDATE pm.team_members SET status = 'suspended' WHERE id = $1", [early]);
    const suspendedClaim = await claim(earlyMsg, early);
    check('on: a suspended assistant is not served', suspendedClaim.status === 403 && reason(suspendedClaim) === 'agent_not_bound', suspendedClaim.body);

    const kept = await bind({ agent_ids: [builder] });
    check('on: left out, all_assistants is kept', kept.status === 200 && kept.body.data.all_assistants === true, kept.body);
    const mcp = PM_TOOLS.find((t) => t.name === 'set_host_key_agents')!;
    const mcpOff = outcomeResult(await mcp.run(mcp.input.parse({ key_id: hostId, agent_ids: [builder], all_assistants: false }) as Record<string, unknown>,
      routeCaller({ key: ownerKey, origin: 'http://localhost' }), { memberId: owner }), mcp.write).structuredContent as Loose;
    check('mcp: set_host_key_agents turns it off', mcpOff?.data?.all_assistants === false, mcpOff);
    const offAgain = await claim(laterMsg, later);
    check('off again: the assistant is refused once more', offAgain.status === 403 && reason(offAgain) === 'agent_not_bound', offAgain.body);
  } finally {
    await server.close();
    await db.close();
  }

  if (failures.length) {
    console.error(`ai-server: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  x ${failure}`);
    process.exit(1);
  }
  console.log(`ai-server: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
