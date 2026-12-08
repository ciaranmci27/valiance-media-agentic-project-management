/**
 * GET /api/v1/inbound-emails/:id (and GET /api/v1/inbox/messages/:id, the
 * same handler) takes a conversation id as well as an email id, so a pasted
 * Inbox link's ?thread=<id> opens with a read-only key. Over the real route,
 * a fake PostgREST over PGlite with the full schema:
 *
 * - an email id reads that email, as before, even when it is not the newest;
 * - a conversation id reads its newest email, with the thread around it;
 * - an email still receiving is skipped, and a conversation with nothing
 *   but one is the same 404 as an unknown id;
 * - a conversation in an inbox the key cannot read is the same 404 as an
 *   unknown id, so ids cannot be probed;
 * - the MCP tool get_email takes a conversation id the same way.
 *
 *   npm run -s test:email-thread-route
 */
import { createHash, randomUUID } from 'node:crypto';
import type { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

const APP = 'https://pm.example.com';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;

const sha = (value: string) => createHash('sha256').update(value).digest('hex');

async function seed(db: PGlite) {
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => {
    await db.exec('RESET ROLE');
    return (await db.query<T>(sql, params)).rows;
  };
  const one = async (sql: string, params: unknown[] = []) => (await q<{ id: string }>(sql, params))[0].id;
  await q('UPDATE pm.workspace_modules SET enabled = true');

  // Maya reads the shared Hello inbox through her own read-only key, never Finance.
  const maya = await one("INSERT INTO pm.team_members (name, email, role) VALUES ('Maya', 'maya@agency.example', 'member') RETURNING id");
  for (const channel of ['app', 'api']) {
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'inbound_email.read', $2, 'allow')
      ON CONFLICT (member_id, permission_key, access_channel) DO UPDATE SET effect = EXCLUDED.effect`, [maya, channel]);
  }
  const hello = await one("INSERT INTO pm.inboxes (name, address) VALUES ('Hello', 'hello@agency.example') RETURNING id");
  const finance = await one("INSERT INTO pm.inboxes (name, address) VALUES ('Finance', 'finance@agency.example') RETURNING id");
  await q('INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [hello, maya]);

  const conversation = (inboxId: string, subject: string) =>
    one('INSERT INTO pm.conversations (inbox_id, subject_normalized, last_message_at) VALUES ($1, $2, now()) RETURNING id', [inboxId, subject]);
  const message = (inboxId: string, threadId: string, status: string, receivedAt: string, subject: string, words: string) =>
    one(`INSERT INTO pm.messages (inbox_id, thread_id, status, provider, provider_email_id, internet_message_id, subject, subject_normalized, received_at, text_body, new_text, kind)
      VALUES ($1, $2, $3, 'test', $4, $4, $5, lower($5), $6, $7, $7, 'person') RETURNING id`, [inboxId, threadId, status, randomUUID(), subject, receivedAt, words]);

  // A client conversation: the question, the follow-up, then a reply still arriving.
  const launch = await conversation(hello, 'launch date');
  const first = await message(hello, launch, 'handled', '2026-12-01T15:00:00Z', 'Launch date', 'Can we launch on the 14th?');
  const followUp = await message(hello, launch, 'new', '2026-12-02T16:30:00Z', 'Re: Launch date', 'Following up on the 14th, please confirm.');
  const arriving = await message(hello, launch, 'receiving', '2026-12-03T09:00:00Z', 'Re: Launch date', 'Half delivered');
  // A conversation whose only email is still arriving.
  const pending = await conversation(hello, 'invoice question');
  await message(hello, pending, 'receiving', '2026-12-03T10:00:00Z', 'Invoice question', 'Still arriving');
  // A conversation in an inbox Maya cannot read.
  const budget = await conversation(finance, 'q1 budget');
  const budgetMessage = await message(finance, budget, 'new', '2026-12-02T12:00:00Z', 'Q1 budget', 'Numbers attached.');

  const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
  await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, created_by, scopes, permissions)
    VALUES ('Read only', 'pk_live', $1, $2, $2, $3, 'scoped')`, [sha(secret), maya, ['inbound_email.read']]);
  return { maya, launch, first, followUp, arriving, pending, budget, budgetMessage, key: secret };
}

async function main() {
  const db = await createFullSchemaDatabase();
  const s = await seed(db);
  const server = await startFakePostgrest(db);
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', NEXT_PUBLIC_APP_URL: APP,
  });
  try {
    const route = await import('../src/app/api/v1/inbound-emails/[id]/route');
    const channelNeutral = await import('../src/app/api/v1/inbox/messages/[id]/route');
    const { PM_TOOLS } = await import('../src/lib/mcp/tools');
    const { outcomeResult, routeCaller } = await import('../src/lib/mcp/server');

    const read = async (id: string, handler: Loose = route.GET, path = '/api/v1/inbound-emails') => {
      const response = await handler(new NextRequest(`${APP}${path}/${id}`, { headers: { 'x-api-key': s.key } }), { params: Promise.resolve({ id }) });
      return { status: response.status, body: await response.json().catch(() => null) };
    };

    // An email id reads that email, as before, even when a newer one follows it.
    const byMessage = await read(s.first);
    check('message id: 200 and that email, not the newest', byMessage.status === 200 && byMessage.body?.data?.id === s.first, byMessage);
    check('message id: the thread around it, oldest first, without the email still arriving',
      byMessage.body?.data?.thread?.id === s.launch
      && (byMessage.body?.data?.thread?.messages ?? []).map((row: Loose) => row.id).join() === [s.first, s.followUp].join(), byMessage.body?.data?.thread);
    const newest = await read(s.followUp);
    check('message id: the newest email by its own id', newest.status === 200 && newest.body?.data?.id === s.followUp, newest);

    // A conversation id reads its newest email that is not still arriving.
    const byConversation = await read(s.launch);
    check('conversation id: 200 with its newest complete email', byConversation.status === 200 && byConversation.body?.data?.id === s.followUp, byConversation);
    check('conversation id: answers what that email\'s own id answers',
      JSON.stringify(byConversation.body?.data) === JSON.stringify(newest.body?.data), { conversation: byConversation.body?.data?.id, message: newest.body?.data?.id });
    check('conversation id: names its conversation', byConversation.body?.data?.conversation_id === s.launch && byConversation.body?.data?.thread?.id === s.launch, byConversation.body?.data);
    check('conversation id: never the email still arriving', byConversation.body?.data?.id !== s.arriving
      && !(byConversation.body?.data?.thread?.messages ?? []).some((row: Loose) => row.id === s.arriving), byConversation.body?.data?.thread);
    const neutral = await read(s.launch, channelNeutral.GET, '/api/v1/inbox/messages');
    check('conversation id: the channel-neutral path answers the same', neutral.status === 200 && neutral.body?.data?.id === s.followUp, neutral);

    // Not found and no access look the same.
    const unknown = await read(randomUUID());
    check('unknown id: 404', unknown.status === 404, unknown);
    const otherInbox = await read(s.budget);
    check('conversation in an inbox the key cannot read: the same 404 as an unknown id',
      otherInbox.status === 404 && JSON.stringify(otherInbox.body) === JSON.stringify(unknown.body), { otherInbox, unknown });
    const otherInboxMessage = await read(s.budgetMessage);
    check('email in an inbox the key cannot read: the same 404 as before', otherInboxMessage.status === 404
      && JSON.stringify(otherInboxMessage.body) === JSON.stringify(unknown.body), otherInboxMessage);
    const onlyArriving = await read(s.pending);
    check('conversation with only an email still arriving: the same 404 as an unknown id',
      onlyArriving.status === 404 && JSON.stringify(onlyArriving.body) === JSON.stringify(unknown.body), onlyArriving);
    const arrivingById = await read(s.arriving);
    check('an email still arriving by its own id: the same 404 as before', arrivingById.status === 404
      && JSON.stringify(arrivingById.body) === JSON.stringify(unknown.body), arrivingById);
    const malformed = await read('not-a-uuid');
    check('a malformed id: 400 as before', malformed.status === 400, malformed);

    // The MCP tool reads through the same route.
    const tool = PM_TOOLS.find((t) => t.name === 'get_email');
    check('mcp: get_email exists', !!tool);
    if (tool) {
      const result = outcomeResult(await tool.run(tool.input.parse({ message_id: s.launch }) as Record<string, unknown>, routeCaller({ key: s.key, origin: APP }), { memberId: s.maya }), tool.write) as Loose;
      check('mcp: get_email with a conversation id reads its newest email', JSON.stringify(result).includes(s.followUp) && !JSON.stringify(result).includes(s.arriving), result);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  } finally {
    await server.close();
    await db.close();
  }

  if (failures.length) {
    console.error(`Email thread route: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`Email thread route: ${passed} checks passed.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
