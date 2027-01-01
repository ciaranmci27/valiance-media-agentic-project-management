/**
 * Quotes, plain text and the cheap reads of in-app chat (lib/chat/plain-text.ts,
 * lib/chat/app.ts, lib/chat/messages.ts, 20261206500000_chat_quotes.sql),
 * through the real v1 routes and MCP on a fake PostgREST over PGlite:
 * - Plain text: Markdown marks and URLs go, link words stay; nested quote
 *   markers go; the match key absorbs case, spacing and Markdown.
 * - Quote validation: an excerpt is checked on the match key against its
 *   message; 422 quote_not_found otherwise.
 * - Scope: only a message of the person's own conversation with this agent
 *   (never someone else's, another agent's, a channel others read or a line
 *   the app said), and the refusal never carries the other message's words.
 * - Every agent-facing read of text composes the quotes (composeQuotedText):
 *   the message (present), the thread history, the webhook payload (ids and
 *   a count only), the unanswered notices (never the text), MCP reads and the
 *   v1 list.
 * - Search: SQL narrows, plain text confirms (a word only in a URL never
 *   matches), replies under quotes are found, total counts the confirmed.
 * - since= answers only what changed; ref_items names what the page points
 *   at; reading twice writes once.
 * - Retention blanks quotes with the text; its body differs from the previous
 *   definition only in those two lines.
 *
 *   npm run -s test:chat-quotes
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { settle } from './lib/after-work';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;
type Answer = { status: number; body: Loose };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const MIGRATION = '20261206500000_chat_quotes.sql';
const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');

/** The CREATE OR REPLACE FUNCTION pm.apply_data_retention() statement in a SQL text, or null. */
function retentionBody(sql: string): string | null {
  const start = sql.lastIndexOf('CREATE OR REPLACE FUNCTION pm.apply_data_retention()');
  if (start < 0) return null;
  const end = sql.indexOf('\n$$;', start);
  return end < 0 ? null : sql.slice(start, end + 4);
}

function pureChecks() {
  return import('../src/lib/chat/plain-text').then(async (plain) => {
    const { plainPreview } = await import('../src/lib/chat/app-chat');
    const id = '0f4c3a2b-1111-4222-8333-944455556666';
    const task = '1a2b3c4d-1111-4222-8333-944455556666';

    // ── Plain text ──────────────────────────────────────────────────────
    check('plain: link words stay, the address goes', plain.chatPlainText(`See [Website relaunch](https://pm.example.com/projects/${id}) now`) === 'See Website relaunch now');
    check('plain: bare URLs and autolinks go', plain.chatPlainText('Open https://pm.example.com/projects/x and <https://x.test/a> today') === 'Open and today', plain.chatPlainText('Open https://pm.example.com/projects/x and <https://x.test/a> today'));
    check('plain: Markdown marks go', plain.chatPlainText('You have **4 in progress** and _two_ `due`') === 'You have 4 in progress and two due');
    check('plain: quote markers at any depth go (preview too)', plain.chatPlainText('> > see these files\n> and this') === 'see these files and this'
      && plainPreview('> > see these files') === 'see these files', plainPreview('> > see these files'));

    // ── The match key ───────────────────────────────────────────────────
    const stored = 'You have **4 in progress**, 2 due this week.\n\n- [Happy Innovations](/projects/abc): on track';
    check('key: case, spacing, punctuation and Markdown are absorbed', plain.excerptInMessage('you have 4 in progress 2 due this week', stored)
      && plain.excerptInMessage('2 due this week. Happy Innovations: on', stored));
    check('key: a cut excerpt ending in ... still matches', plain.excerptInMessage('You have 4 in prog...', stored));
    check('key: words not in the message do not match', !plain.excerptInMessage('You have 5 in progress', stored) && !plain.excerptInMessage('projects abc', stored));
    check('key: an emoji-only excerpt must appear as typed', plain.excerptInMessage('👍', 'Great 👍') && !plain.excerptInMessage('🎉', 'Great 👍'));
    check('key: letters beyond ASCII count', plain.quoteMatchKey('Ça va, Zoë!') === 'çavazoë');
    check('excerpt: cut on a word at 1000 characters with ...', (() => { const out = plain.quoteExcerpt('word '.repeat(400)); return out.length <= 1000 && out.endsWith('word...'); })());

    // ── refIdsIn ────────────────────────────────────────────────────────
    const ids = plain.refIdsIn(`Look at https://pm.example.com/tasks/${task.toUpperCase()} and /projects/${id}?task=${task}, then /projects/${id}.`);
    check('refs: /tasks/<id> is recognized, any origin, ids once, in order', JSON.stringify(ids) === JSON.stringify([task, id]), ids);
    check('refs: a task under its project names the task first', plain.refIdsIn(`/projects/${id}/tasks/${task}`)[0] === task);

    // ── composeQuotedText: the format agents read ───────────────────────
    const composed = plain.composeQuotedText({
      text: 'And send me the summary tomorrow.',
      quotes: [
        { message_id: id, excerpt: 'You have 4 in progress, 2 due this week.', note: 'Move the Acme one to next week.', from: 'agent', author: 'Atlas' },
        { message_id: id, excerpt: 'Happy Innovations', note: 'Who owns this?', from: 'agent', author: 'Atlas' },
      ],
    });
    check('compose: each quote, its reply, then the general text', composed === '> Atlas wrote:\n> You have 4 in progress, 2 due this week.\nMove the Acme one to next week.\n\n> Atlas wrote:\n> Happy Innovations\nWho owns this?\n\nAnd send me the summary tomorrow.', composed);
    check('compose: words quoted in Telegram or Discord that are no message here read the same', plain.composeQuotedText({ text: 'Pay it', quotes: [{ message_id: null, excerpt: 'Due Friday', note: '', from: 'other', author: 'Ben' }] })
      === '> Ben wrote:\n> Due Friday\n\nPay it' && plain.readStoredQuotes([{ message_id: null, excerpt: 'Due Friday', from: 'other' }])[0]?.from === 'other');
    check('compose: without quotes, the text as is', plain.composeQuotedText({ text: 'Hello', quotes: null }) === 'Hello');

    // ── Retention: only the two chat lines change ───────────────────────
    const mine = readFileSync(join(MIGRATIONS, MIGRATION), 'utf8');
    const previous = readdirSync(MIGRATIONS).filter((file) => file.endsWith('.sql') && file < MIGRATION).sort()
      .map((file) => retentionBody(readFileSync(join(MIGRATIONS, file), 'utf8'))).filter((body): body is string => !!body).pop();
    const now = retentionBody(mine);
    const before = (previous ?? '').split('\n');
    const after = (now ?? '').split('\n');
    const changed = after.map((line, index) => (line === before[index] ? null : { index, before: before[index], after: line })).filter(Boolean) as { before: string; after: string }[];
    check('retention: the body is the newest previous one with only the chat step changed', !!previous && before.length === after.length && changed.length === 2
      && changed[0].after.trim() === "UPDATE pm.chat_messages SET text = '', quotes = NULL WHERE id IN ("
      && changed[1].after.trim() === "WHERE (m.text <> '' OR m.quotes IS NOT NULL) AND m.created_at < v_cutoff", changed);
    const schema = readFileSync(join(__dirname, '..', 'supabase', 'schema.sql'), 'utf8');
    // A later migration that redefines it again (20261212600000_chat_transcripts.sql) is the one schema.sql ends with.
    const newest = readdirSync(MIGRATIONS).filter((file) => file.endsWith('.sql')).sort()
      .map((file) => retentionBody(readFileSync(join(MIGRATIONS, file), 'utf8'))).filter((body): body is string => !!body).pop();
    check('retention: schema.sql ends with the newest migration\'s definition', retentionBody(schema) === newest);
  });
}

async function main() {
  await pureChecks();

  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db);
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', APP_ENCRYPTION_KEY: 'f'.repeat(64),
    NEXT_PUBLIC_APP_URL: 'https://pm.example.com',
  });
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  await db.exec(`DROP FUNCTION pm.consume_api_rate_limit(uuid, integer, integer);
    CREATE FUNCTION pm.consume_api_rate_limit(p_api_key_id uuid, p_limit integer, p_window_seconds integer)
    RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('allowed', true, 'remaining', p_limit - 1,
      'reset_at', now() + make_interval(secs => p_window_seconds)) $$;`);
  const member = async (name: string, role: string) => {
    const user = randomUUID();
    await q("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, jsonb_build_object('display_name', $3::text))", [user, `${name.toLowerCase().replace(/\s/g, '')}@example.com`, name]);
    return (await q<{ id: string }>('UPDATE pm.team_members SET role = $2 WHERE auth_user_id = $1 RETURNING id', [user, role]))[0].id;
  };
  const olivia = await member('Olivia', 'owner');
  await q("INSERT INTO pm.business_settings (business_name) SELECT 'Acme' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
  await q('UPDATE pm.business_settings SET assistants_enabled = true');
  const ana = await member('Ana', 'member');
  const ben = await member('Ben', 'member');
  const assistant = async (name: string, person: string) =>
    (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role, delegate_of, assistant_template) VALUES ($1, $2, 'agent', $3, 'personal-assistant') RETURNING id", [name, `${name.toLowerCase()}@example.com`, person]))[0].id;
  const nova = await assistant('Nova', ana);
  const bix = await assistant('Bix', ben);
  const finance = await member('Finance Bot', 'agent');
  const key = async (memberId: string, scopes: string[]) => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions) VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped')`,
      [createHash('sha256').update(secret).digest('hex'), memberId, scopes]);
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [memberId, scopes]);
    return secret;
  };
  const PERSON = ['notifications.manage_own', 'projects.read', 'tasks.read'];
  const keys = {
    ana: await key(ana, PERSON), ben: await key(ben, PERSON),
    nova: await key(nova, PERSON), bix: await key(bix, PERSON),
    finance: await key(finance, [...PERSON, 'agents.act_for']),
  };
  const project = (await q<{ id: string }>("INSERT INTO pm.projects (name, status) VALUES ('Website relaunch', 'active') RETURNING id"))[0].id;
  const hidden = (await q<{ id: string }>("INSERT INTO pm.projects (name, status) VALUES ('Board pack', 'active') RETURNING id"))[0].id;
  await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [project, ana]);
  const task = (await q<{ id: string }>("INSERT INTO pm.tasks (project_id, title, status, priority) VALUES ($1, 'Fix the redirects', 'in_progress', 'medium') RETURNING id", [project]))[0].id;
  const hiddenTask = (await q<{ id: string }>("INSERT INTO pm.tasks (project_id, title, status, priority) VALUES ($1, 'Board numbers', 'todo', 'medium') RETURNING id", [hidden]))[0].id;
  const service = createClient(server.url, 'fake-service-key', { auth: { persistSession: false }, db: { schema: 'pm' } }) as unknown as SupabaseClient;

  try {
    const sendRoute = await import('../src/app/api/v1/chat/app/messages/route');
    const threadRoute = await import('../src/app/api/v1/chat/app/conversations/[id]/route');
    const readRoute = await import('../src/app/api/v1/chat/app/conversations/[id]/read/route');
    const searchRoute = await import('../src/app/api/v1/chat/app/search/route');
    const messageRoute = await import('../src/app/api/v1/chat/messages/[id]/route');
    const listRoute = await import('../src/app/api/v1/chat/messages/route');
    const { PM_TOOLS } = await import('../src/lib/mcp/tools');
    const { outcomeResult, routeCaller } = await import('../src/lib/mcp/server');

    const call = async (handler: (request: NextRequest, context: never) => Promise<Response>, method: string, path: string, apiKey: string, options: { body?: unknown; id?: string } = {}): Promise<Answer> => {
      const response = await handler(new NextRequest(`http://localhost${path}`, {
        method, headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
        ...(method === 'GET' ? {} : { body: JSON.stringify(options.body ?? {}) }),
      }), { params: Promise.resolve({ id: options.id ?? '' }) } as never);
      await settle();
      return { status: response.status, body: await response.json() };
    };
    const send = (apiKey: string, body: unknown) => call(sendRoute.POST, 'POST', '/api/v1/chat/app/messages', apiKey, { body });
    const thread = (apiKey: string, agentId: string, query = '') => call(threadRoute.GET, 'GET', `/api/v1/chat/app/conversations/${agentId}${query}`, apiKey, { id: agentId });
    const agentRead = (apiKey: string, id: string) => call(messageRoute.GET, 'GET', `/api/v1/chat/messages/${id}`, apiKey, { id });
    const search = (term: string) => call(searchRoute.GET, 'GET', `/api/v1/chat/app/search?q=${encodeURIComponent(term)}&agent_id=${nova}`, keys.ana);
    const reason = (answer: Answer) => answer.body?.error?.details?.reason;
    const mcp = async (name: string, input: Record<string, unknown>, apiKey: string, memberId: string) => {
      const tool = PM_TOOLS.find((item) => item.name === name);
      if (!tool) return null;
      return outcomeResult(await tool.run(tool.input.parse(input) as Record<string, unknown>, routeCaller({ key: apiKey, origin: 'http://localhost' }), { memberId }), tool.write).structuredContent as Loose;
    };
    /** An answer from an agent in a person's app conversation, as the reply route records it. */
    const answerIn = async (to: string, agentId: string, replyTo: string, text: string, ago = 0) =>
      (await q<{ id: string }>(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, is_direct, reply_to_id, text, created_at)
        SELECT connection_id, 'outbound', 'sent', conversation_id, member_id, $2, true, id, $3, now() - make_interval(secs => $4) FROM pm.chat_messages WHERE id = $1 RETURNING id`, [replyTo, agentId, text, ago]))[0].id;

    // ── A conversation to quote from ────────────────────────────────────
    const first = await send(keys.ana, { agent_id: nova, text: 'What is on my plate?' });
    const firstId = first.body?.data?.message?.id;
    const novaAnswer = await answerIn(ana, nova, firstId, `You have **4 in progress**, 2 due this week.\n\n- [Happy Innovations](https://pm.example.com/projects/${project}): on track\n- Check /tasks/${task} and ${hiddenTask}`);
    const benFirst = await send(keys.ben, { agent_id: bix, text: 'The salary review numbers are secret' });
    const benAnswer = await answerIn(ben, bix, benFirst.body?.data?.message?.id, 'Ben, your salary review is on Friday');
    check('setup: a conversation to quote from', first.status === 201 && benFirst.status === 201 && !!novaAnswer && !!benAnswer, { first: first.body, ben: benFirst.body });

    // ── Quote validation on the match key ──────────────────────────────
    const quoted = await send(keys.ana, {
      agent_id: nova, text: 'And send me the summary tomorrow.', client_id: 'quote-0001',
      quotes: [
        { message_id: novaAnswer, excerpt: 'you have 4 in progress, 2 due this week', note: 'Move the Acme one to next week.' },
        { message_id: novaAnswer, excerpt: 'Happy Innovations', note: 'Who owns this?' },
        { message_id: firstId, excerpt: 'What is on my plate?', note: '' },
      ],
    });
    const quotedId = quoted.body?.data?.message?.id;
    const stored = quotedId ? (await q('SELECT text, quotes, quote_notes, app_context FROM pm.chat_messages WHERE id = $1', [quotedId]))[0] : null;
    check('quote: an excerpt that matches its message by key is stored with who wrote it', quoted.status === 201 && stored?.quotes?.length === 3
      && stored.quotes[0].from === 'agent' && stored.quotes[0].author === 'Nova' && stored.quotes[2].from === 'me' && stored.quotes[2].author === 'Ana'
      && stored.text === 'And send me the summary tomorrow.' && !stored.app_context?.quote_of, { quoted: quoted.body, stored });
    check('quote: quote_notes holds the replies, for search', stored?.quote_notes === 'Move the Acme one to next week.\nWho owns this?', stored?.quote_notes);
    check('quote: the person reads quotes on the message, text is the general message', JSON.stringify(quoted.body?.data?.message?.quotes?.map((x: Loose) => [x.from, x.author, x.note]))
      === JSON.stringify([['agent', 'Nova', 'Move the Acme one to next week.'], ['agent', 'Nova', 'Who owns this?'], ['me', 'Ana', '']])
      && quoted.body?.data?.message?.text === 'And send me the summary tomorrow.' && quoted.body?.data?.message?.quote_of === novaAnswer, quoted.body?.data?.message);
    const wrongWords = await send(keys.ana, { agent_id: nova, text: 'x', quotes: [{ message_id: novaAnswer, excerpt: 'You have 5 in progress', note: '' }] });
    check('quote: words not in the message are 422 quote_not_found', wrongWords.status === 422 && reason(wrongWords) === 'quote_not_found'
      && wrongWords.body?.error?.message === 'That quote is not in this conversation', wrongWords.body);
    const urlWords = await send(keys.ana, { agent_id: nova, text: 'x', quotes: [{ message_id: novaAnswer, excerpt: `pm.example.com/projects/${project}`, note: '' }] });
    check('quote: a link\'s address is not part of the words', urlWords.status === 422, urlWords.body);
    const six = await send(keys.ana, { agent_id: nova, text: 'x', quotes: Array.from({ length: 6 }, () => ({ message_id: novaAnswer, excerpt: 'Happy', note: '' })) });
    check('quote: at most 5 per message', six.status === 422, six.body);
    const noteOnly = await send(keys.ana, { agent_id: nova, text: '', quotes: [{ message_id: novaAnswer, excerpt: 'on track', note: 'Great' }] });
    const nothing = await send(keys.ana, { agent_id: nova, text: '', quotes: [{ message_id: novaAnswer, excerpt: 'on track', note: '' }] });
    check('quote: text may be empty when a quote has a reply, not otherwise', noteOnly.status === 201 && nothing.status === 422, { noteOnly: noteOnly.body, nothing: nothing.body });
    // A reply under a quote is the message's own words: quotable, on a quote-only message too; the quoted words are not.
    const noteOnlyId = noteOnly.body?.data?.message?.id;
    const ofReply = await send(keys.ana, { agent_id: nova, text: 'Agreed', quotes: [{ message_id: noteOnlyId, excerpt: 'great', note: '' }] });
    const ofMixed = await send(keys.ana, { agent_id: nova, text: 'Yes', quotes: [{ message_id: quotedId, excerpt: 'who owns this', note: '' }, { message_id: quotedId, excerpt: 'send me the summary', note: '' }] });
    const ofQuoted = await send(keys.ana, { agent_id: nova, text: 'No', quotes: [{ message_id: noteOnlyId, excerpt: 'on track', note: '' }] });
    const acrossReplies = await send(keys.ana, { agent_id: nova, text: 'No', quotes: [{ message_id: quotedId, excerpt: 'next week Who owns', note: '' }] });
    check('quote: a reply under a quote can be quoted, on a quote-only message and beside text', ofReply.status === 201 && ofMixed.status === 201
      && ofReply.body?.data?.message?.quotes?.[0]?.from === 'me', { ofReply: ofReply.body, ofMixed: ofMixed.body });
    check('quote: the quoted words inside a message, or words across two replies, are not its own', ofQuoted.status === 422 && reason(ofQuoted) === 'quote_not_found'
      && acrossReplies.status === 422, { ofQuoted: ofQuoted.body, acrossReplies: acrossReplies.body });
    const tooLong = await send(keys.ana, { agent_id: nova, text: 'a'.repeat(5000), quotes: [{ message_id: novaAnswer, excerpt: 'on track', note: 'b'.repeat(3100) }] });
    check('quote: text and replies together stay within 8000 characters', tooLong.status === 422, tooLong.body?.error);
    const both = await send(keys.ana, { agent_id: nova, text: 'x', quote_of: novaAnswer, quotes: [{ message_id: novaAnswer, excerpt: 'on track', note: '' }] });
    check('quote: quotes and quote_of are not sent together', both.status === 422, both.body?.error);

    // ── Size: the database check never turns an accepted message into a 500 ──
    const escaped = '"\\'.repeat(500);
    const escapedSource = await answerIn(ana, nova, firstId, escaped);
    const heavy = await send(keys.ana, {
      agent_id: nova, text: '',
      quotes: Array.from({ length: 5 }, (_, i) => ({ message_id: escapedSource, excerpt: escaped, note: (i === 0 ? 'x' : '') + '"'.repeat(1599) })),
    });
    check('size: five 1000-character quotes of quote marks and backslashes, with 8000 characters of replies, are stored', heavy.status === 201, heavy.body?.error ?? heavy.status);
    const control = await send(keys.ana, { agent_id: nova, text: '', quotes: Array.from({ length: 5 }, () => ({ message_id: novaAnswer, excerpt: 'on track', note: `x${'\u0001'.repeat(1599)}` })) });
    const controlRows = await q("SELECT count(*)::int AS n FROM pm.chat_messages WHERE quote_notes LIKE 'x' || chr(1) || '%'");
    check('size: replies that escape past what the database holds are 422 quotes_too_long, nothing stored', control.status === 422 && reason(control) === 'quotes_too_long' && controlRows[0]?.n === 0, { status: control.status, body: control.body?.error, controlRows });
    await q('ALTER TABLE pm.chat_messages DROP CONSTRAINT chat_messages_quotes_check');
    await q("ALTER TABLE pm.chat_messages ADD CONSTRAINT chat_messages_quotes_check CHECK (quotes IS NULL OR length(quotes::text) <= 500) NOT VALID");
    const tight = await send(keys.ana, { agent_id: nova, text: '', quotes: [{ message_id: novaAnswer, excerpt: 'on track', note: 'n'.repeat(600) }] });
    await q('ALTER TABLE pm.chat_messages DROP CONSTRAINT chat_messages_quotes_check');
    const checkSql = /ADD CONSTRAINT chat_messages_quotes_check (CHECK \(quotes IS NULL OR \([\s\S]*?\)\));/.exec(readFileSync(join(MIGRATIONS, MIGRATION), 'utf8'))?.[1];
    await q(`ALTER TABLE pm.chat_messages ADD CONSTRAINT chat_messages_quotes_check ${checkSql}`);
    check('size: the database\'s own check answers 422 quotes_too_long, never a 500', tight.status === 422 && reason(tight) === 'quotes_too_long', { status: tight.status, body: tight.body?.error });
    check('size: the migration and schema.sql hold quotes up to 40000 characters', !!checkSql && checkSql.includes('length(quotes::text) <= 40000')
      && readFileSync(join(MIGRATIONS, '..', 'schema.sql'), 'utf8').includes(checkSql), checkSql);

    // ── Scope: only the person's own conversation with this agent; nothing leaks ──
    const others = await send(keys.ana, { agent_id: nova, text: 'x', quotes: [{ message_id: benAnswer, excerpt: 'your salary review is on Friday', note: '' }] });
    const missing = await send(keys.ana, { agent_id: nova, text: 'x', quotes: [{ message_id: randomUUID(), excerpt: 'your salary review is on Friday', note: '' }] });
    check('scope: someone else\'s message reads exactly as one that does not exist, and never echoes its words', others.status === 422 && missing.status === 422
      && JSON.stringify(others.body.error) === JSON.stringify(missing.body.error) && !JSON.stringify(others.body).includes('salary'), { others: others.body, missing: missing.body });
    const toFinance = await send(keys.ana, { agent_id: finance, text: 'Is the invoice paid?' });
    const financeAnswer = await answerIn(ana, finance, toFinance.body?.data?.message?.id, 'The invoice is paid');
    const crossAgent = await send(keys.ana, { agent_id: nova, text: 'x', quotes: [{ message_id: financeAnswer, excerpt: 'The invoice is paid', note: '' }] });
    check('scope: a message from her conversation with another agent is refused', toFinance.status === 201 && crossAgent.status === 422 && reason(crossAgent) === 'quote_not_found', { toFinance: toFinance.body, crossAgent: crossAgent.body });
    const slack = (await q<{ id: string }>("INSERT INTO pm.chat_connections (provider, external_workspace_id, display_name, credentials, kind) VALUES ('slack', 'T1', 'Company bot', 'pm1:none', 'company') RETURNING id"))[0].id;
    const channelLine = (await q<{ id: string }>(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, is_direct, is_request, text)
      VALUES ($1, 'inbound', 'context', 'C-GENERAL', $2, $3, false, false, 'Channel talk others read') RETURNING id`, [slack, ana, finance]))[0].id;
    const fromChannel = await send(keys.ana, { agent_id: finance, text: 'x', quotes: [{ message_id: channelLine, excerpt: 'Channel talk others read', note: '' }] });
    check('scope: a channel conversation others read is not hers to quote', fromChannel.status === 422, fromChannel.body);
    const notice = (await q<{ id: string }>(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, is_direct, reply_to_id, text, dedupe_key)
      SELECT connection_id, 'outbound', 'sent', conversation_id, member_id, agent_id, true, id, 'Nova is paused right now', 'app:notice:quiet:test' FROM pm.chat_messages WHERE id = $1 RETURNING id`, [firstId]))[0].id;
    const fromNotice = await send(keys.ana, { agent_id: nova, text: 'x', quotes: [{ message_id: notice, excerpt: 'Nova is paused', note: '' }] });
    check('scope: a line the app said is not quotable', fromNotice.status === 422, fromNotice.body);

    // ── Every agent-facing read composes the quotes ─────────────────────
    const want = `> Nova wrote:\n> you have 4 in progress, 2 due this week\nMove the Acme one to next week.\n\n> Nova wrote:\n> Happy Innovations\nWho owns this?\n\n> Ana wrote:\n> What is on my plate?\n\nAnd send me the summary tomorrow.`;
    const read = quotedId ? await agentRead(keys.nova, quotedId) : null;
    check('surface present(): GET /api/v1/chat/messages/{id} reads the quoted form and structured quotes', read?.status === 200 && read.body.data.text === want
      && read.body.data.quotes?.length === 3 && read.body.data.quotes[0].from === 'agent' && read.body.data.quotes[2].from === 'person' && read.body.data.quotes[0].excerpt === 'you have 4 in progress, 2 due this week'
      && read.body.data.quote_of === novaAnswer, { text: read?.body?.data?.text, quotes: read?.body?.data?.quotes });
    const later = await send(keys.ana, { agent_id: nova, text: 'One more thing' });
    const laterRead = later.body?.data?.message?.id ? await agentRead(keys.nova, later.body.data.message.id) : null;
    const inHistory = (laterRead?.body?.data?.thread ?? []).find((item: Loose) => item.id === quotedId);
    check('surface history: the thread so far carries the quoted form', inHistory?.text === want, laterRead?.body?.data?.thread);
    const listed = await call(listRoute.GET, 'GET', '/api/v1/chat/messages?status=all&limit=100', keys.nova);
    check('surface v1 list: GET /api/v1/chat/messages reads the quoted form', ((listed.body?.data?.messages ?? []) as Loose[]).find((m) => m.id === quotedId)?.text === want, listed.body?.data);
    const viaMcp = quotedId ? await mcp('get_chat_message', { message_id: quotedId }, keys.nova, nova) : null;
    check('surface MCP: get_chat_message reads the quoted form', (viaMcp?.text ?? viaMcp?.data?.text) === want, viaMcp);
    const { chatMessagePayload } = await import('../src/lib/chat/messages');
    const payload = quotedId ? await chatMessagePayload(service, quotedId) : null;
    check('surface webhook: chat.message carries ids and the quote count, never their words', payload?.quote_count === 3
      && !JSON.stringify(payload).includes('Acme') && !JSON.stringify(payload).includes('Happy Innovations'), payload);
    // A quoted request nobody picks up: the notices say so without its words.
    await q("UPDATE pm.chat_messages SET status = 'pending', created_at = now() - interval '10 minutes', claimed_at = NULL, claim_expires_at = NULL WHERE id = $1", [quotedId]);
    await q("UPDATE pm.chat_messages SET status = 'replied' WHERE member_id = $1 AND direction = 'inbound' AND is_request IS NOT FALSE AND id <> $2", [ana, quotedId]);
    // Olivia owns Nova, so the sweep tells her (Ana, its person, is never told about her own message).
    await q('INSERT INTO pm.agent_owners (agent_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [nova, olivia]);
    const { sweepUnansweredChat } = await import('../src/lib/chat/unanswered');
    const sweep = await sweepUnansweredChat(service);
    const notices = await q<{ title: string; message: string }>("SELECT title, message FROM pm.team_member_notifications WHERE category = 'agent_offline'");
    const lines = await q<{ text: string }>("SELECT text FROM pm.chat_messages WHERE reply_to_id = $1", [quotedId]);
    check('surface unanswered: the request is marked, its owner is told, and no notice or line carries its quotes or words', sweep.marked >= 1 && notices.length >= 1
      && (await q('SELECT status FROM pm.chat_messages WHERE id = $1', [quotedId]))[0].status === 'unanswered'
      && !JSON.stringify([notices, lines]).includes('Acme') && !JSON.stringify([notices, lines]).includes('summary tomorrow'), { sweep, notices, lines });

    // ── MCP parity: a person sends quotes through their own tool ───────
    const mcpSent = await mcp('send_app_chat_message', { agent_id: nova, text: '', quotes: [{ message_id: novaAnswer, excerpt: '2 due this week', note: 'Which two?' }] }, keys.ana, ana);
    const mcpMessage = mcpSent?.message ?? mcpSent?.data?.message;
    check('mcp: send_app_chat_message takes quotes, same as the route', mcpMessage?.quotes?.[0]?.note === 'Which two?', mcpSent);

    // ── Legacy quote_of: one quote of the whole message ─────────────────
    const legacy = await send(keys.ana, { agent_id: nova, text: '> You have 4 in progress\n> 2 due\n\nThanks!', quote_of: novaAnswer });
    const legacyRead = legacy.body?.data?.message?.id ? await agentRead(keys.nova, legacy.body.data.message.id) : null;
    check('legacy: quote_of becomes one quote, the pasted lines leave the text, the agent reads them once', legacy.status === 201
      && legacy.body.data.message.text === 'Thanks!' && legacy.body.data.message.quotes?.[0]?.message_id === novaAnswer && legacy.body.data.message.quote_of === novaAnswer
      && legacyRead?.body?.data?.text?.startsWith('> Nova wrote:\n> You have 4 in progress, 2 due this week. Happy Innovations: on track')
      && legacyRead.body.data.text.endsWith('\n\nThanks!') && (legacyRead.body.data.text.match(/You have 4/g) ?? []).length === 1, { sent: legacy.body?.data?.message, read: legacyRead?.body?.data?.text });

    // ── Search: SQL narrows, plain text confirms ────────────────────────
    const linkOnly = await answerIn(ana, nova, firstId, `Here: [the plan](https://pm.example.com/projects/${project}/zebrafish)`);
    const marked = await answerIn(ana, nova, firstId, 'A **green** light for launch');
    const inUrl = await search('zebrafish');
    check('search: a word only in a link\'s address finds nothing (the SQL candidate is dropped)', inUrl.status === 200 && inUrl.body.data.total === 0
      && inUrl.body.data.hits.length === 0 && inUrl.body.data.results.length === 0 && !!linkOnly, inUrl.body);
    const green = await search('GREEN light');
    check('search: words across Markdown marks match, case insensitive', green.body?.data?.total === 1 && green.body.data.hits[0]?.id === marked && !!green.body.data.hits[0]?.at, green.body);
    const notes = await search('acme one');
    check('search: a reply under a quote is found', notes.body?.data?.hits?.some((hit: Loose) => hit.id === quotedId) && notes.body.data.results[0]?.message?.id === quotedId, notes.body);
    for (let i = 0; i < 35; i++) await answerIn(ana, nova, firstId, `Weekly report number ${i}`, 3600 + i);
    const many = await search('weekly report');
    check('search: total counts every confirmed match; results stay at 30, hits carry them all newest first', many.body?.data?.total === 35
      && many.body.data.results.length === 30 && many.body.data.hits.length === 35 && many.body.data.hits[0].at >= many.body.data.hits[34].at, { total: many.body?.data?.total, results: many.body?.data?.results?.length });
    // PostgREST answers at most 1000 rows a request (the fake plays max-rows 1000): search reads its candidates in two pages.
    await q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, is_direct, reply_to_id, text, created_at)
      SELECT connection_id, 'outbound', 'sent', conversation_id, member_id, $2, true, id, 'Pelican census ' || g, now() - make_interval(secs => 7200 + g)
      FROM pm.chat_messages, generate_series(1, 1200) AS g WHERE id = $1`, [firstId, nova]);
    const pelicans = await search('pelican census');
    check('search: more than 1000 candidates are all read (two pages of 1000)', pelicans.body?.data?.total === 1200 && pelicans.body.data.hits.length === 500, { total: pelicans.body?.data?.total, error: pelicans.body?.error });
    await q("DELETE FROM pm.chat_messages WHERE text LIKE 'Pelican census %'");
    const mcpSearch = await mcp('search_app_chat', { q: 'zebrafish', agent_id: nova }, keys.ana, ana);
    check('search: MCP answers the same', (mcpSearch?.total ?? mcpSearch?.data?.total) === 0, mcpSearch);

    // ── ref_items on the page ───────────────────────────────────────────
    const page = await thread(keys.ana, nova, '?limit=100');
    const refItems = page.body?.data?.ref_items ?? {};
    check('ref_items: what the page points at, only what she can open, with the task\'s own path', page.status === 200 && refItems[task]?.path === `/tasks/${task}`
      && refItems[task]?.status === 'in_progress' && refItems[project]?.kind === 'project' && !refItems[hiddenTask] && !JSON.stringify(page.body).includes('Board numbers'), refItems);

    // ── since: only what changed ────────────────────────────────────────
    const newest = (page.body?.data?.messages ?? []).at(-1)?.at;
    await q("INSERT INTO pm.chat_timelines (member_id, agent_id, typing_until, updated_at) VALUES ($1, $2, now() + interval '10 seconds', now()) ON CONFLICT (member_id, agent_id) DO UPDATE SET typing_until = EXCLUDED.typing_until, updated_at = now()", [ana, nova]);
    const typing = await thread(keys.ana, nova, `?since=${encodeURIComponent(newest)}`);
    const typingSize = JSON.stringify(typing.body?.data ?? {}).length;
    console.log(`chat-quotes: a typing-only since= refresh is ${typingSize} bytes (${typing.body?.data?.statuses?.length ?? 0} statuses)`);
    check('since: a typing-only change answers no new messages, small, with working_until', typing.status === 200 && typing.body.data.has_gap === false
      && typing.body.data.messages.every((m: Loose) => m.at === newest) && !!typing.body.data.working_until && typing.body.data.examples === undefined && typingSize < 4000, { size: typingSize, data: typing.body?.data });
    const fresh = await answerIn(ana, nova, firstId, `Done: /tasks/${task}`);
    const after = await thread(keys.ana, nova, `?since=${encodeURIComponent(newest)}`);
    check('since: a new answer comes back alone, with its ref_items and your messages\' statuses', after.body?.data?.messages?.some((m: Loose) => m.id === fresh)
      && after.body.data.ref_items?.[task]?.name === 'Fix the redirects' && after.body.data.statuses?.some((st: Loose) => st.id === quotedId && st.status === 'unanswered'), after.body?.data);
    const bad = await thread(keys.ana, nova, '?since=yesterday-ish');
    check('since: a time that is not one is 422', bad.status === 422, bad.body);

    // ── One read on opening: a second read writes nothing ───────────────
    const readOnce = await call(readRoute.POST, 'POST', `/api/v1/chat/app/conversations/${nova}/read`, keys.ana, { id: nova, body: {} });
    const rowAfterFirst = (await q('SELECT read_at, updated_at FROM pm.chat_timelines WHERE member_id = $1 AND agent_id = $2', [ana, nova]))[0];
    await sleep(20);
    const readTwice = await call(readRoute.POST, 'POST', `/api/v1/chat/app/conversations/${nova}/read`, keys.ana, { id: nova, body: {} });
    const rowAfterSecond = (await q('SELECT read_at, updated_at FROM pm.chat_timelines WHERE member_id = $1 AND agent_id = $2', [ana, nova]))[0];
    check('read: marking read again with nothing new writes nothing (no live sync echo), and answers the same read_at', readOnce.status === 200 && readTwice.status === 200
      && String(rowAfterFirst?.updated_at) === String(rowAfterSecond?.updated_at) && readTwice.body.data.read_at === readOnce.body.data.read_at, { readOnce: readOnce.body, readTwice: readTwice.body });
    const seenStill = await q('SELECT seen_agent_id FROM pm.app_chat_settings WHERE member_id = $1', [ana]);
    check('read: reading is seeing too', seenStill[0]?.seen_agent_id === nova, seenStill);

    // ── Retention blanks quotes with the text ───────────────────────────
    await q('UPDATE pm.business_settings SET chat_retention_days = 7');
    const oldQuoted = (await q<{ id: string }>(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, is_direct, is_request, text, quotes, created_at)
      SELECT connection_id, 'inbound', 'replied', conversation_id, member_id, agent_id, true, true, 'Old words', $2::jsonb, now() - interval '30 days' FROM pm.chat_messages WHERE id = $1 RETURNING id`,
      [firstId, JSON.stringify([{ message_id: novaAnswer, excerpt: 'Happy Innovations', note: 'Old reply', from: 'agent', author: 'Nova' }])]))[0].id;
    const quoteOnly = (await q<{ id: string }>(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, is_direct, is_request, text, quotes, created_at)
      SELECT connection_id, 'inbound', 'replied', conversation_id, member_id, agent_id, true, true, '', $2::jsonb, now() - interval '30 days' FROM pm.chat_messages WHERE id = $1 RETURNING id`,
      [firstId, JSON.stringify([{ message_id: novaAnswer, excerpt: 'on track', note: 'Only a reply', from: 'agent', author: 'Nova' }])]))[0].id;
    const { retentionPreview } = await import('../src/lib/api/data-retention');
    const preview = await retentionPreview(service, { chat_retention_days: 7 });
    const [{ n: oldWithWords }] = await q<{ n: number }>("SELECT count(*)::int AS n FROM pm.chat_messages WHERE (text <> '' OR quotes IS NOT NULL) AND created_at < now() - interval '7 days'");
    check('retention: the preview counts a message with only quotes too, as the job does', preview.chat_retention_days === oldWithWords && oldWithWords >= 2, { preview, oldWithWords });
    const retention = (await q<{ r: Loose }>('SELECT pm.apply_data_retention() AS r'))[0]?.r;
    const blanked = await q('SELECT id, text, quotes, quote_notes FROM pm.chat_messages WHERE id = ANY($1::uuid[])', [[oldQuoted, quoteOnly]]);
    check('retention: an old message loses its text and its quotes (and so its replies), even one with only quotes', retention?.chat_texts >= 2
      && blanked.length === 2 && blanked.every((row: Loose) => row.text === '' && row.quotes === null && row.quote_notes === null), { retention, blanked });
    const recent = (await q('SELECT quotes FROM pm.chat_messages WHERE id = $1', [quotedId]))[0];
    check('retention: a recent message keeps its quotes', recent?.quotes?.length === 3);
  } finally {
    await server.close();
    await db.close();
  }

  if (failures.length) {
    console.error(`chat-quotes: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`chat-quotes: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
