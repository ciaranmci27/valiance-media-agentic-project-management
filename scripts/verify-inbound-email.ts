/**
 * Inbound email end to end, against the real migration in PGlite behind
 * fake-postgrest (with an in-memory Storage) and a fake Resend:
 * - the Resend webhook route (Svix signature, fetch, server-side file copy,
 *   idempotency on retry and duplicate delivery, verification, threading,
 *   mapping, auto-mail, failure and resume without orphans);
 * - the agent API (inbox scope, missing scopes, triage project rules,
 *   status rules, idempotency keys, attachments, summaries, signal, rows
 *   deleted mid-request);
 * - no rule 3: an email-linked task is a normal task (needs_spec and
 *   ai_ready through the task PATCH route, suggestion approval, linking and
 *   the database), and the needs_spec backfill;
 * - contact_emails syncing with contacts.email, inbox routing settings;
 * - project email addresses (routing, the 'address' source, uniqueness
 *   against inbox routing addresses, permissions, the agent API);
 * - client email addresses (reason 'sender', public webmail allowed, the
 *   merged list with contact addresses, permissions and RLS like domains);
 * - forwards and copies from the team (routing_basis: a verified teammate's
 *   forward maps by its original sender, their own copied email by the
 *   client recipients; the agent API and Inbox fields; threading);
 * - the agent's guess (project_source guessed) and the batched summary's
 *   routing fields;
 * - the schema.sql snapshot loading on its own.
 *
 * Run: npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-inbound-email.ts
 */
import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { NextRequest } from 'next/server';
import type { PGlite } from '@electric-sql/pglite';
import { startFakePostgrest } from './fake-postgrest';
import { MOVE_TO_PM_MIGRATION, NEEDS_HUMAN_CLEANUP_MIGRATION, NEEDS_HUMAN_MIGRATION, PROJECT_SOURCE_PERSON_MIGRATION, SPEC_MIGRATION, asPerson, asService, createEmailDatabase, readMigration } from './inbound-email-db';
import { FakeResend, FakeStorage, readEml, resendFixture } from './inbound-email-fixtures';
import { signSvix } from '../src/lib/communications/email/svix';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 900)}`);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- payloads are checked field by field
type Payload = Record<string, any>;

const ids = {
  owner: randomUUID(), ownerAuth: randomUUID(), planner: randomUUID(), builder: randomUUID(),
  acme: randomUUID(), acme2: randomUUID(), birch: randomUUID(), other: randomUUID(),
  dana: randomUUID(), ben: randomUUID(), inboxA: randomUUID(), inboxB: randomUUID(), goal: randomUUID(),
};
const RELAY = 'relay.example.test';
const SECRET = `whsec_${Buffer.from('inbound-email-test-signing-secret!').toString('base64')}`;
const hash = (key: string) => createHash('sha256').update(key).digest('hex');
const keys = { planner: `pk_live_${randomUUID()}`, plannerNoEmail: `pk_live_${randomUUID()}`, builder: `pk_live_${randomUUID()}`, owner: `pk_live_${randomUUID()}` };

async function rows<T = Payload>(db: PGlite, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows;
}

async function seed(db: PGlite) {
  await db.query("UPDATE business_settings SET inbound_email_domain = $1", [RELAY]);
  await db.query(
    `INSERT INTO team_members(id, auth_user_id, name, role) VALUES ($1,$2,'Sam','owner'),($3,NULL,'Planner P.','agent'),($4,NULL,'Builder','agent')`,
    [ids.owner, ids.ownerAuth, ids.planner, ids.builder],
  );
  await db.query(`INSERT INTO projects(id, name) VALUES ($1,'Acme Roofing'),($2,'Acme Gutters LLC'),($3,'Birch Partners'),($4,'Other client')`,
    [ids.acme, ids.acme2, ids.birch, ids.other]);
  await db.query(`INSERT INTO project_goals(id, project_id) VALUES ($1,$2)`, [ids.goal, ids.acme]);
  // Contacts through the existing columns: the trigger creates contact_emails.
  await db.query(`INSERT INTO contacts(id, name, email) VALUES ($1,'Dana Wu','Dana@Acme-Roofing.example'),($2,'Ben Ortiz','ben@birchpartners.example')`, [ids.dana, ids.ben]);
  await db.query(`INSERT INTO project_contacts(project_id, contact_id) VALUES ($1,$3),($2,$3),($4,$5)`, [ids.acme, ids.acme2, ids.dana, ids.birch, ids.ben]);
  await db.query(`INSERT INTO pm.client_domains(domain, project_id) VALUES ('birchpartners.example',$1)`, [ids.birch]);
  // Inboxes: routing addresses come from the address and the default domain.
  await db.query(`INSERT INTO pm.inboxes(id, name, address, handler_member_id, verification_code) VALUES ($1,'Planner','planner@agency.example',$2,'VM-7K2Q')`, [ids.inboxA, ids.planner]);
  await db.query(`INSERT INTO pm.inboxes(id, name, address, handler_member_id) VALUES ($1,'Billing','billing@agency.example',$2)`, [ids.inboxB, ids.builder]);
  // A shared inbox is read by its members (20261205200000_email_groups.sql, which made every Owner one).
  await db.query('INSERT INTO pm.inbox_access(inbox_id, member_id) VALUES ($1,$3),($2,$3) ON CONFLICT DO NOTHING', [ids.inboxA, ids.inboxB, ids.owner]);
  // Agent permissions beyond the migration's email grants.
  for (const key of ['tasks.read', 'tasks.create', 'tasks.manage_assigned', 'projects.read', 'agent_activity.write'])
    await db.query("INSERT INTO role_permissions(role, permission_key, access_channel) VALUES ('agent',$1,'api') ON CONFLICT DO NOTHING", [key]);
  for (const member of [ids.planner, ids.builder])
    for (const key of ['tasks.manage_all', 'projects.read_all', 'suggestions.manage'])
      await db.query("INSERT INTO team_member_permissions(member_id, permission_key, access_channel, effect) VALUES ($1,$2,'api','allow')", [member, key]);
  const scopes = ['inbound_email.read', 'inbound_email.triage', 'inbound_email.signal', 'tasks.read', 'tasks.manage_all', 'projects.read', 'suggestions.manage'];
  await db.query('INSERT INTO api_keys(key_hash, team_member_id, scopes) VALUES ($1,$2,$3),($4,$2,$5),($6,$7,$3)', [
    hash(keys.planner), ids.planner, scopes,
    hash(keys.plannerNoEmail), scopes.filter((s) => !s.startsWith('inbound_email')),
    hash(keys.builder), ids.builder,
  ]);
  // The owner's own read-only key: inbound_email.read but not triage, listed on no inbox.
  await db.query('INSERT INTO api_keys(key_hash, team_member_id, scopes) VALUES ($1,$2,$3)', [hash(keys.owner), ids.owner, ['inbound_email.read', 'tasks.read', 'projects.read']]);
}

async function main() {
  const db = await createEmailDatabase();
  await seed(db);
  const storage = new FakeStorage();
  // Runs before a request reaches the fake database or Storage, to delete a
  // row in the middle of a route's work.
  let intercept: ((request: IncomingMessage, url: URL) => Promise<void>) | null = null;
  const server = await startFakePostgrest(db, {
    handle: async (request, response, url) => {
      if (intercept) await intercept(request, url);
      return storage.handler(request, response, url);
    },
  });
  const resend = new FakeResend();
  const uninstall = resend.install();
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url,
    SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key',
    RESEND_API_KEY: resend.apiKey,
    RESEND_INBOUND_WEBHOOK_SECRET: SECRET,
  });

  try {
    const webhook = await import('../src/app/api/inbound-email/resend/route');
    const list = await import('../src/app/api/v1/inbound-emails/route');
    const detail = await import('../src/app/api/v1/inbound-emails/[id]/route');
    const attachmentUrl = await import('../src/app/api/v1/inbound-emails/[id]/attachments/[aid]/url/route');
    const attachmentLabel = await import('../src/app/api/v1/inbound-emails/[id]/attachments/[aid]/route');
    const triage = await import('../src/app/api/v1/inbound-emails/[id]/triage/route');
    const unsummarized = await import('../src/app/api/v1/inbound-emails/triage/unsummarized/route');
    const markSummarized = await import('../src/app/api/v1/inbound-emails/triage/mark-summarized/route');
    const signal = await import('../src/app/api/v1/inbound-emails/signal/route');
    const taskRoute = await import('../src/app/api/v1/tasks/[id]/route');
    const taskEmailsRoute = await import('../src/app/api/v1/tasks/[id]/emails/route');
    const approve = await import('../src/app/api/v1/task-suggestions/[id]/approve/route');

    const deliver = async (emailId: string, options: { secret?: string; timestamp?: number; type?: string } = {}) => {
      const body = JSON.stringify({ type: options.type ?? 'email.received', created_at: '2026-10-05T18:00:00Z', data: { email_id: emailId } });
      const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
      const response = await webhook.POST(new Request('http://localhost/api/inbound-email/resend', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'svix-id': `msg_${emailId}`, 'svix-timestamp': String(timestamp), 'svix-signature': signSvix(options.secret ?? SECRET, `msg_${emailId}`, timestamp, body) },
        body,
      }));
      return { status: response.status, body: (await response.json()) as Payload };
    };
    const add = async (name: string, emailId: string, options: Partial<Parameters<typeof resendFixture>[1]> = {}, replacements: Record<string, string> = {}) => {
      resend.add(await resendFixture(await readEml(name, replacements), { emailId, deliveredTo: [`planner@${RELAY}`], ...options }));
    };
    const api = async (handler: (r: NextRequest, c: { params: Promise<never> }) => Promise<Response>, method: string, path: string, key: string, params: Record<string, string> = {}, body?: unknown) => {
      const response = await handler(new NextRequest(`http://localhost${path}`, {
        method,
        headers: { 'x-api-key': key, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }), { params: Promise.resolve(params) as Promise<never> });
      return { status: response.status, body: (await response.json()) as Payload };
    };
    const messageBy = async (internetId: string) => (await rows(db, 'SELECT * FROM pm.messages WHERE internet_message_id = $1 ORDER BY created_at', [internetId]));
    const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

    // ---- Inbox settings -------------------------------------------------
    const [inboxA] = await rows(db, 'SELECT * FROM pm.inboxes WHERE id = $1', [ids.inboxA]);
    check('inbox: routing address from the address and the default relay domain', inboxA.routing_address === `planner@${RELAY}` && inboxA.routing_domain === RELAY, inboxA);
    check('inbox: the handler can read their inbox', (await rows(db, 'SELECT 1 FROM pm.inbox_access WHERE inbox_id=$1 AND member_id=$2', [ids.inboxA, ids.planner])).length === 1);
    const [generated] = await rows(db, "INSERT INTO pm.inboxes(name, address) VALUES ('Dup','planner@elsewhere.example') RETURNING routing_local_part, verification_code");
    check('inbox: a taken local part gets a suffix; a VM-XXXX code is generated', /^planner-[0-9a-f]{4}$/.test(generated.routing_local_part) && /^VM-[A-Z0-9]{4}$/.test(generated.verification_code), generated);
    await db.query("UPDATE business_settings SET inbound_email_domain = 'mail.other.test'");
    check('inbox: changing the default domain never moves an inbox', (await rows(db, 'SELECT routing_address FROM pm.inboxes WHERE id=$1', [ids.inboxA]))[0].routing_address === `planner@${RELAY}`);
    await db.query('UPDATE business_settings SET inbound_email_domain = $1', [RELAY]);
    await db.query("DELETE FROM pm.inboxes WHERE name = 'Dup'");
    let refused = '';
    try { await db.query("INSERT INTO pm.client_domains(domain, project_id) VALUES ('gmail.com',$1)", [ids.acme]); } catch (error) { refused = (error as Error).message; }
    check('domains: a public webmail domain is refused by the database', /check constraint/.test(refused), refused);

    // ---- Webhook door ---------------------------------------------------
    await add('owner-original.eml', 're_orig');
    const badSignature = await deliver('re_orig', { secret: `whsec_${Buffer.from('wrong').toString('base64')}` });
    const stale = await deliver('re_orig', { timestamp: Math.floor(Date.now() / 1000) - 600 });
    check('webhook: a bad or stale signature is 401 and stores nothing', badSignature.status === 401 && stale.status === 401 && (await rows(db, 'SELECT 1 FROM pm.messages')).length === 0);
    const otherEvent = await deliver('re_orig', { type: 'email.delivered' });
    check('webhook: other event types are acknowledged and ignored', otherEvent.status === 200 && otherEvent.body.status === 'ignored');

    // ---- Ingestion ------------------------------------------------------
    const original = await deliver('re_orig');
    check('ingest: the owner\'s original lands as new', original.status === 200 && original.body.inboxes?.[0]?.outcome === 'completed' && original.body.inboxes[0].status === 'new', original.body);
    const [orig] = await messageBy('orig-1@agency.example');
    const rawObject = storage.objects.get(`pm-inbound-email/${orig.raw_storage_path}`);
    check('ingest: raw .eml stored at {inbox}/{email}/raw.eml with its hash and size', !!orig.raw_uploaded_at && !!rawObject
      && orig.raw_storage_path === `${ids.inboxA}/${orig.id}/raw.eml`
      && createHash('sha256').update(rawObject.bytes).digest('hex') === orig.raw_sha256 && Number(orig.raw_size_bytes) === rawObject.bytes.byteLength, orig);
    check('ingest: inbox last_received_at is set', !!(await rows(db, 'SELECT last_received_at FROM pm.inboxes WHERE id=$1', [ids.inboxA]))[0].last_received_at);

    await add('gmail-reply.eml', 're_gmail');
    const gmail = await deliver('re_gmail');
    const [reply] = await messageBy('CAF2xGmail-reply-1@mail.gmail.com');
    check('thread: a reply joins through In-Reply-To', gmail.status === 200 && reply.thread_id === orig.thread_id, gmail.body);
    const candidates = await rows(db, 'SELECT project_id, reason FROM pm.message_candidates WHERE message_id=$1 ORDER BY project_id', [reply.id]);
    check('mapping: one contact on two projects gives two candidates and no project', candidates.length === 2 && candidates.every((c) => c.reason === 'contact')
      && (await rows(db, 'SELECT project_id FROM pm.conversations WHERE id=$1', [reply.thread_id]))[0].project_id === null, candidates);
    const danaRow = (await rows(db, "SELECT contact_id FROM pm.participants WHERE message_id=$1 AND kind='from'", [reply.id]))[0];
    check('recipients: the sender row links its contact', danaRow.contact_id === ids.dana, danaRow);
    check('ingest: trust and new_text stored', reply.auth.trust === 'trusted' && reply.new_text.startsWith('Looks great!') && !reply.new_text.includes('> Hi Dana'), reply.auth);

    const uploadsBefore = storage.uploads;
    const retry = await deliver('re_gmail');
    check('idempotency: a webhook retry is already_complete with no new rows or files', retry.body.inboxes?.[0]?.outcome === 'already_complete'
      && storage.uploads === uploadsBefore && (await messageBy('CAF2xGmail-reply-1@mail.gmail.com')).length === 1, retry.body);
    await add('gmail-reply.eml', 're_gmail_dup');
    const duplicate = await deliver('re_gmail_dup');
    check('idempotency: the same Message-ID under another provider id is one row', duplicate.body.inboxes?.[0]?.outcome === 'already_complete'
      && (await messageBy('CAF2xGmail-reply-1@mail.gmail.com')).length === 1 && storage.uploads === uploadsBefore, duplicate.body);

    await add('subject-followup.eml', 're_followup');
    await deliver('re_followup');
    const [followup] = await messageBy('followup-2@acme-roofing.example');
    check('thread: same normalized subject plus a shared participant joins', followup.thread_id === orig.thread_id, followup);

    await add('outlook-reply.eml', 're_outlook', { authentication: { spf: 'pass', dkim: 'gray', dmarc: 'gray' } });
    await deliver('re_outlook');
    const [outlook] = await messageBy('BN8PR11MB1234outlook@BN8PR11MB1234.namprd11.prod.outlook.example');
    const [outlookThread] = await rows(db, 'SELECT * FROM pm.conversations WHERE id=$1', [outlook.thread_id]);
    check('mapping: one project by contact and domain maps the new thread', outlookThread.project_id === ids.birch && outlookThread.project_source === 'mapped' && outlook.thread_id !== orig.thread_id, outlookThread);
    check('ingest: Outlook quoted block stripped; gray DKIM is untrusted', !outlook.new_text.includes('Sent: Monday') && outlook.auth.trust === 'untrusted', outlook.auth);

    await add('forward-full-history.eml', 're_forward');
    await add('html-only.eml', 're_html', { authentication: null });
    await deliver('re_forward');
    await deliver('re_html');
    const [forward] = await messageBy('fwd-3@agency.example');
    const [htmlOnly] = await messageBy('html-only-4@mail.gmail.com');
    check('ingest: a forward is flagged and keeps its full text', forward.is_forward === true && forward.text_body.includes('Our website shows an error page'));
    check('ingest: HTML-only mail gets new_text from its HTML; unknown trust', htmlOnly.text_body === null && htmlOnly.new_text.includes('logo folder') && htmlOnly.auth.trust === 'unknown', htmlOnly.new_text);
    check('mapping: a public webmail sender without a contact has no candidates', (await rows(db, 'SELECT 1 FROM pm.message_candidates WHERE message_id=$1', [htmlOnly.id])).length === 0);

    for (const [name, id] of [['out-of-office.eml', 're_ooo'], ['newsletter.eml', 're_news'], ['bounce.eml', 're_bounce']]) {
      await add(name, id);
      await deliver(id);
    }
    const ignored = await rows(db, "SELECT internet_message_id, auto_mail_reason FROM pm.messages WHERE status='ignored' ORDER BY internet_message_id");
    check('auto-mail: out-of-office, newsletter and bounce are ignored with a reason', ignored.length === 3 && ignored.every((m) => !!m.auto_mail_reason), ignored);
    await db.query('UPDATE pm.inboxes SET filter_auto_mail = false WHERE id=$1', [ids.inboxA]);
    await add('newsletter.eml', 're_news_unfiltered', { messageId: '<newsletter-6b@acme-supplies.example>' });
    await deliver('re_news_unfiltered');
    const [unfiltered] = await messageBy('newsletter-6b@acme-supplies.example');
    check('auto-mail: with the filter off it stays new, reason kept', unfiltered.status === 'new' && unfiltered.auto_mail_reason === 'precedence: bulk', unfiltered);
    await db.query('UPDATE pm.inboxes SET filter_auto_mail = true WHERE id=$1', [ids.inboxA]);

    // ---- Sorting, sender rules, alert series ------------------------------
    const [newsletter] = await messageBy('newsletter-6@acme-supplies.example');
    check('sorting: a newsletter is recorded as marketing, filtered, with a reason',
      newsletter.kind === 'marketing' && newsletter.topic === 'promotion' && newsletter.sort_action === 'ignore' && newsletter.sort_reason === 'Filtered: a promotion.', newsletter);
    const [personMail] = await messageBy('BN8PR11MB1234outlook@BN8PR11MB1234.namprd11.prod.outlook.example');
    check('sorting: a client email is a person, triaged', personMail.kind === 'person' && personMail.topic === null && personMail.sort_action === 'triage', personMail);
    const alert = (pct: string) => ({ SUBJECT_PCT: pct, ID_PCT: pct, BODY_PCT: pct });
    await add('usage-alert.eml', 're_usage_50', {}, alert('50'));
    await deliver('re_usage_50');
    const [usage50] = await messageBy('usage-50@tool.example');
    check('sorting: a usage alert is filtered by default', usage50.status === 'ignored' && usage50.kind === 'notification' && usage50.topic === 'usage', usage50);
    const [rule] = await rows(db, "INSERT INTO pm.sender_rules (match_kind, match_value, topic, action, source, reason) VALUES ('domain', 'tool.example', 'usage', 'always', 'person', 'Plan limits matter here') RETURNING id");
    await add('usage-alert.eml', 're_usage_75', {}, alert('75'));
    await deliver('re_usage_75');
    const [usage75] = await messageBy('usage-75@tool.example');
    check('rules: a topic rule triages what the default filters, and records the rule',
      usage75.status === 'new' && usage75.sort_action === 'always' && usage75.sender_rule_id === rule.id, usage75);
    await add('usage-alert.eml', 're_usage_90', {}, alert('90'));
    await deliver('re_usage_90');
    const [usage90] = await messageBy('usage-90@tool.example');
    const [usage75After] = await messageBy('usage-75@tool.example');
    const [usage50After] = await messageBy('usage-50@tool.example');
    check('alerts: the newer alert closes the open one it replaces',
      usage90.status === 'new' && usage75After.status === 'handled' && usage75After.superseded_by === usage90.id, { usage75After, usage90 });
    check('alerts: a filtered alert is left as it was', usage50After.status === 'ignored' && usage50After.superseded_by === null, usage50After);
    const [ruleAfter] = await rows(db, 'SELECT hit_count, last_hit_at FROM pm.sender_rules WHERE id=$1', [rule.id]);
    check('rules: each email a rule sorts counts as a hit', ruleAfter.hit_count === 2 && !!ruleAfter.last_hit_at, ruleAfter);
    await db.query('UPDATE pm.sender_rules SET disabled_at = now() WHERE id=$1', [rule.id]);

    // A known client's mail through a tool that adds an unsubscribe footer is still their mail: direct, not bulk.
    await add('client-footer.eml', 're_client_footer');
    await deliver('re_client_footer');
    const [clientFooter] = await messageBy('client-footer-1@birchpartners.example');
    check('auto-mail: a known client\'s mail with an unsubscribe footer is a person\'s, delivered direct, with no bulk reason',
      clientFooter.kind === 'person' && clientFooter.status === 'new' && clientFooter.delivery === 'direct' && clientFooter.auto_mail_reason === null,
      { kind: clientFooter.kind, status: clientFooter.status, delivery: clientFooter.delivery, reason: clientFooter.auto_mail_reason });

    // An hourly alert: open, the next one replaces it; already triaged, the next one is filtered.
    const runAlert = (n: string, hour: string) => ({ N: n, HOUR: hour });
    await add('run-failed.eml', 're_run_1', {}, runAlert('1', '14'));
    await deliver('re_run_1');
    await add('run-failed.eml', 're_run_2', {}, runAlert('2', '15'));
    await deliver('re_run_2');
    const [run1] = await messageBy('run-failed-1@datahealth.example');
    const [run2] = await messageBy('run-failed-2@datahealth.example');
    check('alerts: the same alert again replaces the open one', run2.status === 'new' && run1.status === 'handled' && run1.superseded_by === run2.id, { run1, run2 });
    await db.query("UPDATE pm.messages SET status = 'handled' WHERE id = $1", [run2.id]);
    await add('run-failed.eml', 're_run_3', {}, runAlert('3', '16'));
    await deliver('re_run_3');
    const [run3] = await messageBy('run-failed-3@datahealth.example');
    check('alerts: the same alert after one was triaged today is filtered, with a reason',
      run3.status === 'ignored' && /already triaged in the last day/.test(run3.sort_reason ?? ''), run3);

    // A form sends every submission with the same subject: each person's message is its own, never a repeat.
    const form = (n: string, name: string, email: string, text: string) => ({ HOUR: n, ID: n, BODY_HOUR: n, NAME: name, EMAIL: email, MESSAGE: text });
    await add('form-submission.eml', 're_form_1', {}, form('1', 'Priya Shah', 'priya@shahbakery.example', 'Do you build Shopify stores for bakeries? We need online ordering by March.'));
    await deliver('re_form_1');
    await add('form-submission.eml', 're_form_2', {}, form('2', 'Tom Reed', 'tom@reedplumbing.example', 'Our site is down since this morning, can someone call me back?'));
    await deliver('re_form_2');
    const [form1] = await messageBy('form-submission-1@forms.example');
    const [form2] = await messageBy('form-submission-2@forms.example');
    check('alerts: a second form submission from someone else does not replace the first', form1.status === 'new' && form1.superseded_by === null && form2.status === 'new', { form1, form2 });
    await db.query("UPDATE pm.messages SET status = 'handled' WHERE id IN ($1, $2)", [form1.id, form2.id]);
    await add('form-submission.eml', 're_form_3', {}, form('3', 'Ana Ortiz', 'ana@ortizlaw.example', 'Please send a quote for a new law firm website.'));
    await deliver('re_form_3');
    const [form3] = await messageBy('form-submission-3@forms.example');
    check('alerts: a form submission after others were triaged today is still triaged', form3.status === 'new' && form3.sort_action !== 'ignore', form3);

    await add('many-attachments.eml', 're_many');
    await deliver('re_many');
    const [many] = await messageBy('attach-8@acme-roofing.example');
    const stored = await rows(db, 'SELECT * FROM pm.attachments WHERE message_id=$1 ORDER BY position', [many.id]);
    const allMatch = stored.every((a) => a.uploaded_at && createHash('sha256').update(storage.objects.get(`pm-inbound-email/${a.storage_path}`)!.bytes).digest('hex') === a.sha256
      && a.file_id && a.storage_path === `${ids.inboxA}/files/${a.file_id}`);
    check('attachments: five stored as the inbox copies at {inbox}/files/{file} with matching hashes', stored.length === 5 && allMatch, stored.map((a) => [a.filename, a.storage_path, a.sha256]));

    // The same five files in another email (a reply quoting them, a signature
    // logo): pointed at the copies already stored, nothing uploaded but its .eml.
    const uploadsBeforeAgain = storage.uploads;
    await add('many-attachments.eml', 're_many_again', { messageId: '<attach-8-again@acme-roofing.example>' });
    await deliver('re_many_again');
    const [manyAgain] = await messageBy('attach-8-again@acme-roofing.example');
    const againStored = await rows(db, 'SELECT * FROM pm.attachments WHERE message_id=$1 ORDER BY position', [manyAgain?.id]);
    const copies = await rows(db, 'SELECT * FROM pm.files WHERE inbox_id=$1', [ids.inboxA]);
    check('attachments: the same files in another email are stored once (the second email uploads only its .eml)',
      againStored.length === 5 && againStored.every((a, i) => a.uploaded_at && a.file_id === stored[i].file_id && a.storage_path === stored[i].storage_path)
        && copies.filter((copy) => stored.some((a) => a.file_id === copy.id)).length === 5 && storage.uploads - uploadsBeforeAgain === 1,
      { uploads: storage.uploads - uploadsBeforeAgain, againStored: againStored.map((a) => a.storage_path) });

    // Oversized: declared over the cap (skipped without downloading), and
    // undeclared (downloaded, aborted at the cap, then skipped).
    await db.query('UPDATE pm.inboxes SET max_attachment_mb = 1 WHERE id=$1', [ids.inboxA]);
    const big = Buffer.alloc(1_200_000, 7).toString('base64').replace(/.{76}/g, '$&\r\n');
    await add('oversized-attachment.eml', 're_big', {}, { BIG_BASE64: big });
    const calls = resend.calls.length;
    await deliver('re_big');
    const [bigMessage] = await messageBy('oversized-10@birchpartners.example');
    const bigAttachments = await rows(db, 'SELECT * FROM pm.attachments WHERE message_id=$1 ORDER BY position', [bigMessage.id]);
    check('attachments: over the cap is a skipped row with no file and no download', bigAttachments[0].skipped_reason === 'over_size_cap' && bigAttachments[0].storage_path === null
      && !resend.calls.slice(calls).some((path) => path.endsWith('-att-0')) && !!bigAttachments[1].uploaded_at, bigAttachments.map((a) => [a.filename, a.skipped_reason]));
    await add('oversized-attachment.eml', 're_big_nosize', { hideSizes: true, messageId: '<oversized-10b@birchpartners.example>' }, { BIG_BASE64: big });
    await deliver('re_big_nosize');
    const [bigNoSize] = await messageBy('oversized-10b@birchpartners.example');
    const noSize = await rows(db, 'SELECT * FROM pm.attachments WHERE message_id=$1 ORDER BY position', [bigNoSize.id]);
    check('attachments: an undeclared size over the cap is cut off and skipped', bigNoSize.status === 'new' && noSize[0].skipped_reason === 'over_size_cap' && !storage.objects.has(`pm-inbound-email/${ids.inboxA}/${bigNoSize.id}/${noSize[0].id}`), noSize);
    await db.query('UPDATE pm.inboxes SET max_attachment_mb = 25 WHERE id=$1', [ids.inboxA]);

    // Verification.
    await add('verification.eml', 're_verify', { deliveredTo: [`planner@${RELAY}`] });
    const objectsBefore = storage.objects.size;
    const verified = await deliver('re_verify');
    const [afterVerify] = await rows(db, 'SELECT verified_at FROM pm.inboxes WHERE id=$1', [ids.inboxA]);
    check('verification: the inbox is verified and the email is gone, files and row', verified.body.inboxes?.[0]?.outcome === 'verified' && !!afterVerify.verified_at
      && (await messageBy('verify-9@agency.example')).length === 0 && storage.objects.size === objectsBefore, verified.body);
    await db.query('UPDATE pm.inboxes SET last_received_at = NULL WHERE id=$1', [ids.inboxA]);
    await add('verification.eml', 're_verify_again', { deliveredTo: [`planner@${RELAY}`], messageId: '<verify-10@agency.example>' });
    const verifiedAgain = await deliver('re_verify_again');
    const [codeMail] = await messageBy('verify-10@agency.example');
    check('verification: once verified, an email with the code is ordinary mail (kept, filed, the inbox hears from it)',
      verifiedAgain.body.inboxes?.[0]?.outcome === 'completed' && codeMail?.status === 'new'
      && !!(await rows(db, 'SELECT last_received_at FROM pm.inboxes WHERE id=$1', [ids.inboxA]))[0].last_received_at, verifiedAgain.body);
    await db.query("UPDATE pm.inboxes SET routing_local_part = 'planner2' WHERE id=$1", [ids.inboxB]);
    await db.query("UPDATE pm.inboxes SET verified_at = now(), last_received_at = now() WHERE id=$1", [ids.inboxB]);
    await db.query("UPDATE pm.inboxes SET routing_local_part = 'billing' WHERE id=$1", [ids.inboxB]);
    const [movedInbox] = await rows(db, 'SELECT verified_at, last_received_at FROM pm.inboxes WHERE id=$1', [ids.inboxB]);
    check('inbox: changing the routing address clears verified_at and last_received_at', movedInbox.verified_at === null && movedInbox.last_received_at === null, movedInbox);

    // Recipients.
    await add('owner-original.eml', 're_nobody', { deliveredTo: [`nobody@${RELAY}`], messageId: '<nobody@agency.example>' });
    const nobody = await deliver('re_nobody');
    check('routing: an unknown recipient stores nothing and is acknowledged', nobody.status === 200 && nobody.body.reason === 'no_inbox' && (await messageBy('nobody@agency.example')).length === 0, nobody.body);
    await add('owner-original.eml', 're_two', { deliveredTo: [`planner@${RELAY}`, `billing@${RELAY}`], messageId: '<two-inboxes@agency.example>' });
    await deliver('re_two');
    const two = await messageBy('two-inboxes@agency.example');
    check('routing: one email to two inboxes is a row in each', two.length === 2 && new Set(two.map((m) => m.inbox_id)).size === 2, two.map((m) => m.inbox_id));
    await add('owner-original.eml', 're_public', { deliveredTo: ['planner@agency.example'], messageId: '<public-only@agency.example>' });
    const publicOnly = await deliver('re_public');
    check('routing: a public address alone never matches an inbox', publicOnly.body.reason === 'no_inbox' && (await messageBy('public-only@agency.example')).length === 0, publicOnly.body);
    await add('owner-original.eml', 're_forwarded', { deliveredTo: ['planner@agency.example'], receivedFor: [`planner@${RELAY}`], messageId: '<forwarded@agency.example>' });
    await deliver('re_forwarded');
    check('routing: a forwarded message matches through received_for', (await messageBy('forwarded@agency.example'))[0]?.inbox_id === ids.inboxA);
    await add('owner-original.eml', 're_upper', { deliveredTo: [`PLANNER@${RELAY.toUpperCase()}`], messageId: '<upper@agency.example>' });
    await deliver('re_upper');
    check('routing: recipient matching ignores case', (await messageBy('upper@agency.example'))[0]?.inbox_id === ids.inboxA);

    // Failure and resume: a download fails part-way; Resend retries.
    await add('many-attachments.eml', 're_flaky', { messageId: '<flaky@acme-roofing.example>' });
    resend.failDownloads.add('/re_flaky/attachments/re_flaky-att-2');
    const flaky = await deliver('re_flaky');
    const [flakyRow] = await messageBy('flaky@acme-roofing.example');
    const pending = await rows(db, 'SELECT * FROM pm.attachments WHERE message_id=$1 ORDER BY position', [flakyRow.id]);
    check('failure: a failed download answers 500 and leaves the row receiving; the other files still go in', flaky.status === 500 && flakyRow.status === 'receiving'
      && pending.filter((a) => a.uploaded_at).length === pending.length - 1 && !pending[2].uploaded_at && flakyRow.file_failures === 1, pending.map((a) => !!a.uploaded_at));
    check('failure: the inbox records the error', /download answered 503/.test((await rows(db, 'SELECT last_error FROM pm.inboxes WHERE id=$1', [ids.inboxA]))[0].last_error ?? ''));
    resend.failDownloads.clear();
    const resumed = await deliver('re_flaky');
    const [flakyDone] = await messageBy('flaky@acme-roofing.example');
    check('failure: the retry resumes and completes', resumed.status === 200 && flakyDone.status === 'new', resumed.body);

    // A file that keeps failing: the fifth failed run gives up on it and the email arrives without it.
    await db.query('UPDATE pm.inboxes SET last_error = NULL WHERE id=$1', [ids.inboxA]);
    await add('many-attachments.eml', 're_dead', { messageId: '<dead-file@acme-roofing.example>' });
    resend.failDownloads.add('/re_dead/attachments/re_dead-att-1');
    const deadStatuses: number[] = [];
    for (let run = 0; run < 4; run++) deadStatuses.push((await deliver('re_dead')).status);
    const [deadWaiting] = await messageBy('dead-file@acme-roofing.example');
    check('give up: four failed runs still answer 500 and keep the email receiving', deadStatuses.every((code) => code === 500)
      && deadWaiting.status === 'receiving' && deadWaiting.file_failures === 4, [deadStatuses, deadWaiting.file_failures]);
    const deadFifth = await deliver('re_dead');
    const [deadDone] = await messageBy('dead-file@acme-roofing.example');
    const deadFiles = await rows(db, 'SELECT * FROM pm.attachments WHERE message_id=$1 ORDER BY position', [deadDone.id]);
    check('give up: the fifth run skips the file as download_failed and the email arrives', deadFifth.status === 200 && deadDone.status === 'new'
      && deadFiles[1].skipped_reason === 'download_failed' && deadFiles[1].storage_path === null
      && deadFiles.filter((a) => a.position !== 1).every((a) => !!a.uploaded_at), [deadFifth.body, deadFiles.map((a) => [a.skipped_reason, !!a.uploaded_at])]);
    check('give up: the inbox says an email arrived without a file',
      /arrived without 1 attachment after 5 failed tries/.test((await rows(db, 'SELECT last_error FROM pm.inboxes WHERE id=$1', [ids.inboxA]))[0].last_error ?? ''));
    resend.failDownloads.clear();

    // By age: an email over six hours old gives up on the next failed run, the raw .eml included.
    await add('many-attachments.eml', 're_old', { messageId: '<old-file@acme-roofing.example>' });
    resend.failDownloads.add('/raw/re_old');
    resend.failDownloads.add('/re_old/attachments/re_old-att-0');
    const oldFirst = await deliver('re_old');
    await db.query("UPDATE pm.messages SET created_at = now() - interval '7 hours' WHERE internet_message_id = 'old-file@acme-roofing.example'");
    const oldSecond = await deliver('re_old');
    const [oldDone] = await messageBy('old-file@acme-roofing.example');
    const oldFiles = await rows(db, 'SELECT skipped_reason FROM pm.attachments WHERE message_id=$1 ORDER BY position', [oldDone.id]);
    check('give up: past six hours, the next failed run delivers it without the raw .eml and the failed attachment', oldFirst.status === 500 && oldSecond.status === 200
      && oldDone.status === 'new' && oldDone.raw_storage_path === null && oldFiles[0].skipped_reason === 'download_failed' && oldDone.file_failures === 2,
      [oldSecond.body, oldDone.raw_storage_path, oldFiles]);
    resend.failDownloads.clear();
    let filesFailedRefused = '';
    try { await asPerson(db, ids.ownerAuth, () => db.query("SELECT pm.files_failed($1, '[]'::jsonb, false, 5, 360)", [oldDone.id])); } catch (error) { filesFailedRefused = (error as Error).message; }
    check('give up: pm.files_failed needs the service role', /permission denied|Service role required/.test(filesFailedRefused), filesFailedRefused);
    let skipRefused = '';
    try { await db.query("UPDATE pm.attachments SET skipped_reason = 'lost' WHERE message_id = $1 AND position = 0", [oldDone.id]); } catch (error) { skipRefused = (error as Error).message; }
    check('give up: skipped_reason allows only the known reasons', /check constraint/.test(skipRefused), skipRefused);

    const paths = new Set([
      ...(await rows(db, 'SELECT raw_storage_path AS p FROM pm.messages WHERE raw_storage_path IS NOT NULL')).map((r) => `pm-inbound-email/${r.p}`),
      ...(await rows(db, 'SELECT storage_path AS p FROM pm.attachments WHERE storage_path IS NOT NULL')).map((r) => `pm-inbound-email/${r.p}`),
    ]);
    check('files: every stored object belongs to a row (no orphans)', [...storage.objects.keys()].every((key) => paths.has(key)), [...storage.objects.keys()].filter((key) => !paths.has(key)));

    // ---- Agent API ------------------------------------------------------
    const listed = await api(list.GET, 'GET', '/api/v1/inbound-emails?limit=100', keys.planner);
    const listedIds: string[] = listed.body.data.map((m: Payload) => m.id);
    const visibleA = (await rows(db, "SELECT id FROM pm.messages WHERE inbox_id=$1 AND status <> 'receiving'", [ids.inboxA])).map((r) => r.id);
    check('list: exactly the granted inbox, newest first, no bodies', listed.status === 200 && listedIds.length === visibleA.length && listedIds.every((id) => visibleA.includes(id))
      && !('text_body' in listed.body.data[0]) && listed.body.meta.total === visibleA.length, { status: listed.status, n: listedIds.length, expected: visibleA.length });
    const listedReply = listed.body.data.find((m: Payload) => m.id === reply.id);
    check('list: sender, trust and candidates', listedReply.from.address === 'dana@acme-roofing.example' && listedReply.trust === 'trusted' && listedReply.candidate_project_ids.length === 2, listedReply);
    const byStatus = await api(list.GET, 'GET', '/api/v1/inbound-emails?status=ignored', keys.planner);
    const ignoredInA = (await rows(db, "SELECT count(*)::int AS n FROM pm.messages WHERE status = 'ignored' AND inbox_id = $1", [ids.inboxA]))[0].n;
    check('list: status filter', byStatus.body.data.length === ignoredInA && ignoredInA >= 3 && byStatus.body.data.every((m: Payload) => m.status === 'ignored'), { listed: byStatus.body.data.length, ignoredInA });
    const byProject = await api(list.GET, 'GET', `/api/v1/inbound-emails?project_id=${ids.birch}`, keys.planner);
    check('list: project filter goes through the thread', byProject.body.data.length >= 1 && byProject.body.data.every((m: Payload) => m.project?.id === ids.birch), byProject.body.data.length);
    const otherInbox = await api(list.GET, 'GET', `/api/v1/inbound-emails?inbox_id=${ids.inboxB}`, keys.planner);
    check('scope: an explicit inbox_id not granted is 403 inbox_scope', otherInbox.status === 403 && otherInbox.body.error.details.reason === 'inbox_scope'
      && /Leave inbox_id out/.test(otherInbox.body.error.details.hint), otherInbox.body);
    const builderReads = await api(detail.GET, 'GET', `/api/v1/inbound-emails/${reply.id}`, keys.builder, { id: reply.id });
    const unknownId = randomUUID();
    const unknownRead = await api(detail.GET, 'GET', `/api/v1/inbound-emails/${unknownId}`, keys.builder, { id: unknownId });
    check('scope: an email in an ungranted inbox is 404, the same answer as an unknown id', builderReads.status === 404 && unknownRead.status === 404
      && JSON.stringify(builderReads.body) === JSON.stringify(unknownRead.body), [builderReads.body, unknownRead.body]);
    const builderList = await api(list.GET, 'GET', '/api/v1/inbound-emails', keys.builder);
    check('scope: a member lists only their own inbox', builderList.body.data.every((m: Payload) => m.inbox_id === ids.inboxB) && builderList.body.data.length === 1, builderList.body.data.length);
    const ownerKeyList = await api(list.GET, 'GET', '/api/v1/inbound-emails?limit=100', keys.owner);
    const listedInboxes = new Set(ownerKeyList.body.data?.map((m: Payload) => m.inbox_id));
    check('scope: an owner key reads the inboxes the Owner is in, as the owner does in the app',
      ownerKeyList.status === 200 && listedInboxes.has(ids.inboxA) && listedInboxes.has(ids.inboxB), ownerKeyList.body);
    check('scope: an owner key opens an email in any inbox', (await api(detail.GET, 'GET', `/api/v1/inbound-emails/${reply.id}`, keys.owner, { id: reply.id })).status === 200);
    const ownerTriage = await api(triage.POST, 'POST', `/api/v1/inbound-emails/${reply.id}/triage`, keys.owner, { id: reply.id }, { outcome: 'fyi', urgent: false, summary: 'x' });
    check('scope: reading every inbox never lets a read-only key triage', ownerTriage.status === 403, ownerTriage.body);
    const noScope = await api(list.GET, 'GET', '/api/v1/inbound-emails', keys.plannerNoEmail);
    check('scope: a key without inbound_email.read is 403 missing_key_scope', noScope.status === 403 && noScope.body.error.details.reason === 'missing_key_scope', noScope.body);
    const noSignal = await api(signal.GET, 'GET', '/api/v1/inbound-emails/signal', keys.plannerNoEmail);
    check('scope: signal needs inbound_email.signal', noSignal.status === 403);

    const shown = await api(detail.GET, 'GET', `/api/v1/inbound-emails/${reply.id}`, keys.planner, { id: reply.id });
    const d = shown.body.data;
    check('detail: the whole thread oldest first, with candidates and no project yet', shown.status === 200 && d.thread.messages.length >= 3 && d.thread.messages[0].id === orig.id
      && [reply.id, followup.id].every((id) => d.thread.messages.some((m: Payload) => m.id === id))
      && d.candidates.length === 2 && d.project === null && d.auth.trust === 'trusted' && d.from.name === 'Dana Wu', { status: shown.status, n: d?.thread?.messages?.map((m: Payload) => m.subject), c: d.candidates, p: d.project, a: d.auth, f: d.from });
    check('detail: text and new_text; HTML as text only when text has no words', d.text.includes('Looks great!') && d.new_text.startsWith('Looks great!')
      && d.html_text === null && d.html_text_omitted === true, d.html_text);
    const htmlOnlyRead = (await api(detail.GET, 'GET', `/api/v1/inbound-emails/${htmlOnly.id}`, keys.planner, { id: htmlOnly.id })).body.data;
    check('detail: HTML-only mail reads its HTML as text', htmlOnlyRead.text === null && htmlOnlyRead.html_text.includes('logo folder') && !/<(div|br|li|ol|p)\b/.test(htmlOnlyRead.html_text) && htmlOnlyRead.html_text_omitted === false, htmlOnlyRead.html_text);
    const manyDetail = (await api(detail.GET, 'GET', `/api/v1/inbound-emails/${many.id}`, keys.planner, { id: many.id })).body.data;
    const readable = Object.fromEntries(manyDetail.attachments.map((a: Payload) => [a.filename, [a.kind, a.agent_readable]]));
    check('detail: attachment kinds and readability', JSON.stringify(readable) === JSON.stringify({ 'truck.png': ['image', true], 'signed-quote.pdf': ['pdf', true], 'notes.txt': ['text', true], 'prices.csv': ['text', true], 'old-brief.docx': ['other', false] }), readable);
    await db.query('UPDATE pm.attachments SET size_bytes = NULL WHERE id=$1', [noSize[0].id]);
    const noSizeDetail = (await api(detail.GET, 'GET', `/api/v1/inbound-emails/${bigNoSize.id}`, keys.planner, { id: bigNoSize.id })).body.data;
    const noSizeLabel = await api(attachmentLabel.PATCH, 'PATCH', `/api/v1/inbound-emails/${bigNoSize.id}/attachments/${noSize[0].id}`, keys.planner, { id: bigNoSize.id, aid: noSize[0].id }, { agent_label: 'Too big to keep' });
    check('detail: an unknown attachment size is null, never 0; known sizes are numbers',
      noSizeDetail.attachments.find((a: Payload) => a.id === noSize[0].id)?.size_bytes === null && noSizeLabel.body.data?.size_bytes === null
      && manyDetail.attachments.every((a: Payload) => typeof a.size_bytes === 'number' && a.size_bytes > 0), [noSizeDetail.attachments, noSizeLabel.body]);

    const png = manyDetail.attachments.find((a: Payload) => a.filename === 'truck.png');
    const docx = manyDetail.attachments.find((a: Payload) => a.filename === 'old-brief.docx');
    const pngUrl = await api(attachmentUrl.GET, 'GET', `/api/v1/inbound-emails/${many.id}/attachments/${png.id}/url`, keys.planner, { id: many.id, aid: png.id });
    check('attachment url: a readable kind gets a five-minute signed URL', pngUrl.status === 200 && /\/storage\/v1\/object\/sign\/pm-inbound-email\//.test(pngUrl.body.data.url)
      && Math.abs(Date.parse(pngUrl.body.data.expires_at) - Date.now() - 300_000) < 5000, pngUrl.body);
    const docxUrl = await api(attachmentUrl.GET, 'GET', `/api/v1/inbound-emails/${many.id}/attachments/${docx.id}/url`, keys.planner, { id: many.id, aid: docx.id });
    check('attachment url: other kinds are 403 not_agent_readable', docxUrl.status === 403 && docxUrl.body.error.details.reason === 'not_agent_readable', docxUrl.body);
    await db.query("UPDATE pm.inboxes SET agent_readable_types = ARRAY['pdf'] WHERE id=$1", [ids.inboxA]);
    const pngNow = await api(attachmentUrl.GET, 'GET', `/api/v1/inbound-emails/${many.id}/attachments/${png.id}/url`, keys.planner, { id: many.id, aid: png.id });
    check('attachment url: the inbox setting decides the readable kinds', pngNow.status === 403);
    await db.query("UPDATE pm.inboxes SET agent_readable_types = ARRAY['image','pdf','text'] WHERE id=$1", [ids.inboxA]);
    const skippedUrl = await api(attachmentUrl.GET, 'GET', `/api/v1/inbound-emails/${bigMessage.id}/attachments/${bigAttachments[0].id}/url`, keys.planner, { id: bigMessage.id, aid: bigAttachments[0].id });
    check('attachment url: a skipped file is 409', skippedUrl.status === 409, skippedUrl.body);
    const crossUrl = await api(attachmentUrl.GET, 'GET', `/api/v1/inbound-emails/${reply.id}/attachments/${png.id}/url`, keys.planner, { id: reply.id, aid: png.id });
    check('attachment url: an attachment of another email is 404', crossUrl.status === 404);
    const labelled = await api(attachmentLabel.PATCH, 'PATCH', `/api/v1/inbound-emails/${many.id}/attachments/${png.id}`, keys.planner, { id: many.id, aid: png.id }, { agent_label: 'Red truck photo' });
    const extraField = await api(attachmentLabel.PATCH, 'PATCH', `/api/v1/inbound-emails/${many.id}/attachments/${png.id}`, keys.planner, { id: many.id, aid: png.id }, { agent_label: 'x', filename: 'evil.exe' });
    check('label: agent_label only', labelled.status === 200 && labelled.body.data.agent_label === 'Red truck photo' && extraField.status === 422, [labelled.status, extraField.status]);
    const builderUrl = await api(attachmentUrl.GET, 'GET', `/api/v1/inbound-emails/${many.id}/attachments/${png.id}/url`, keys.builder, { id: many.id, aid: png.id });
    const builderLabel = await api(attachmentLabel.PATCH, 'PATCH', `/api/v1/inbound-emails/${many.id}/attachments/${png.id}`, keys.builder, { id: many.id, aid: png.id }, { agent_label: 'x' });
    check('scope: attachments of an email in an ungranted inbox are 404', builderUrl.status === 404 && builderLabel.status === 404 && builderUrl.body.error.code === 'NOT_FOUND', [builderUrl.body, builderLabel.body]);

    // Tasks for links.
    const taskIn = async (project: string, title: string, readiness: string | null, createdBy: string) =>
      (await rows(db, 'INSERT INTO tasks(project_id, title, ai_readiness, created_by) VALUES ($1,$2,$3,$4) RETURNING id', [project, title, readiness, createdBy]))[0].id as string;
    const acmeTask = await taskIn(ids.acme, 'Bigger phone number', null, ids.planner);
    const otherTask = await taskIn(ids.other, 'Unrelated', null, ids.owner);

    const triageOf = (id: string, body: unknown, key = keys.planner) => api(triage.POST, 'POST', `/api/v1/inbound-emails/${id}/triage`, key, { id }, body);
    const notCandidate = await triageOf(reply.id, { outcome: 'task', urgent: false, summary: 'Two banner changes', project_id: ids.birch });
    check('triage: a project outside the email scope is 422 project_out_of_scope, with the scope (its two candidates)', notCandidate.status === 422
      && notCandidate.body.error.details.reason === 'project_out_of_scope' && notCandidate.body.error.details.project_scope.projects.length === 2, notCandidate.body);
    const wrongTask = await triageOf(reply.id, { outcome: 'task', urgent: false, summary: 'Two banner changes', project_id: ids.acme, links: [{ task_id: otherTask, relation: 'created' }] });
    check('triage: a link to a task on a project outside the scope is 422, and nothing is written', wrongTask.status === 422
      && wrongTask.body.error.details.reason === 'project_out_of_scope'
      && (await rows(db, 'SELECT 1 FROM pm.triage WHERE message_id=$1', [reply.id])).length === 0, wrongTask.body);
    const linkOnly = await triageOf(reply.id, { outcome: 'task', urgent: false, summary: 'x', links: [{ task_id: acmeTask, relation: 'created' }] });
    check('triage: a link alone files the project of its task (a candidate: inferred)', linkOnly.status === 201
      && linkOnly.body.data.thread.projects.some((p: Payload) => p.project_id === ids.acme && p.source === 'inferred'), linkOnly.body);
    const firstTriage = await triageOf(reply.id, { outcome: 'task', urgent: false, summary: 'Two banner changes', project_id: ids.acme, links: [{ task_id: acmeTask, relation: 'created' }] });
    const [replyThread] = await rows(db, 'SELECT * FROM pm.conversations WHERE id=$1', [reply.thread_id]);
    check('triage: a candidate project sets the thread as inferred; trusted task is handled', firstTriage.status === 201 && replyThread.project_id === ids.acme && replyThread.project_source === 'inferred'
      && (await rows(db, 'SELECT status FROM pm.messages WHERE id=$1', [reply.id]))[0].status === 'handled', firstTriage.body);
    check('triage: the link is stored with who linked it', (await rows(db, 'SELECT * FROM pm.task_links WHERE task_id=$1', [acmeTask]))[0]?.linked_by === ids.planner);
    // A linked task a person moved to Trash is named and marked, never left blank.
    await db.query('UPDATE pm.tasks SET deleted_at = now() WHERE id = $1', [acmeTask]);
    const trashedLink = (await api(detail.GET, 'GET', `/api/v1/inbound-emails/${reply.id}`, keys.planner, { id: reply.id })).body.data.linked_tasks.find((l: Payload) => l.task_id === acmeTask);
    check('detail: a linked task in Trash keeps its title and says in_trash', trashedLink?.in_trash === true && trashedLink.title === 'Bigger phone number' && trashedLink.status === null, trashedLink);
    await db.query('UPDATE pm.tasks SET deleted_at = NULL WHERE id = $1', [acmeTask]);
    const taskEmailsOf = (key: string) => api(taskEmailsRoute.GET, 'GET', `/api/v1/tasks/${acmeTask}/emails`, key, { id: acmeTask });
    const linkedEmails = await taskEmailsOf(keys.planner);
    const [linkedEmail] = linkedEmails.body.data?.emails ?? [];
    check('task emails: the task lists the email it came from, with sender and how it is linked',
      linkedEmails.status === 200 && linkedEmails.body.data.link_count === 1 && linkedEmail?.id === reply.id && linkedEmail.thread_id === reply.thread_id
      && linkedEmail.relation === 'created' && linkedEmail.linked_by === 'agent' && !!linkedEmail.from?.address, linkedEmails.body);
    const unreadableInbox = await taskEmailsOf(keys.builder);
    check('task emails: an inbox the key cannot read hides the email but still counts the link',
      unreadableInbox.status === 200 && unreadableInbox.body.data.emails.length === 0 && unreadableInbox.body.data.link_count === 1, unreadableInbox.body);
    check('task emails: a key without inbound_email.read is refused', (await taskEmailsOf(keys.plannerNoEmail)).status === 403);
    const secondProject = await triageOf(reply.id, { outcome: 'task', urgent: false, summary: 'again', project_ids: [ids.acme2] });
    const replyProjects = await rows(db, 'SELECT project_id, source FROM pm.conversation_projects WHERE conversation_id=$1 ORDER BY created_at', [reply.thread_id]);
    check('triage: the other candidate files the thread on a second project; the first stays its strongest', secondProject.status === 201
      && replyProjects.length === 2 && replyProjects.every((p) => p.source === 'inferred')
      && secondProject.body.data.thread.project_id === ids.acme && secondProject.body.data.triage.project_ids.includes(ids.acme2), [secondProject.body, replyProjects]);
    // Microsoft 365 mail signed by its own tenant (DKIM gray): no proof either way, no sign of a fake.
    const outlookAuth = (await rows(db, 'SELECT auth FROM pm.messages WHERE id=$1', [outlook.id]))[0].auth as Payload;
    check('ingest: a gray email from a mapped client is unverified beside its untrusted check, with a plain reason', outlookAuth.trust === 'untrusted'
      && outlookAuth.standing === 'unverified' && outlookAuth.signals.at(-1).code === 'no_proof', outlookAuth);
    const unverified = await triageOf(outlook.id, { outcome: 'task', urgent: false, summary: 'Send corrected invoice' });
    check('triage: an unverified sender follows the outcome', unverified.status === 201 && unverified.body.data.status === 'handled', unverified.body);
    await db.query(`UPDATE pm.messages SET auth = auth || '{"standing":"suspicious","signals":[{"code":"reply_to_elsewhere","text":"Replies would go to birch-pay.example, not birchpartners.example."}]}'::jsonb WHERE id=$1`, [outlook.id]);
    const untrusted = await triageOf(outlook.id, { outcome: 'task', urgent: false, summary: 'Send corrected invoice' });
    check('triage: a suspicious sender is needs_human whatever the outcome', untrusted.status === 201 && untrusted.body.data.status === 'needs_human', untrusted.body);
    const mappedChoice = await triageOf(outlook.id, { outcome: 'needs_reply', urgent: false, summary: 'x', project_id: ids.other });
    check('triage: a mapped thread refuses a project outside its scope', mappedChoice.status === 422 && mappedChoice.body.error.details.reason === 'project_out_of_scope', mappedChoice.body);
    const doneProject = randomUUID();
    const shelvedProject = randomUUID();
    await db.query("INSERT INTO projects(id, name, status) VALUES ($1,'Finished client','completed')", [doneProject]);
    await db.query("INSERT INTO projects(id, name, archived_at) VALUES ($1,'Shelved client',now())", [shelvedProject]);
    const htmlTriageCount = async () => (await rows(db, 'SELECT count(*)::int AS n FROM pm.triage WHERE message_id=$1', [htmlOnly.id]))[0].n;
    const triageBeforeInactive = await htmlTriageCount();
    const completedPick = await triageOf(htmlOnly.id, { outcome: 'needs_reply', urgent: false, summary: 'x', project_id: doneProject });
    const archivedPick = await triageOf(htmlOnly.id, { outcome: 'needs_reply', urgent: false, summary: 'x', project_id: shelvedProject });
    check('triage: a completed or archived project cannot be chosen (422 project_inactive), and nothing is recorded',
      [completedPick, archivedPick].every((r) => r.status === 422 && r.body.error.details.reason === 'project_inactive')
      && completedPick.body.error.details.status === 'completed' && archivedPick.body.error.details.archived === true
      && (await htmlTriageCount()) === triageBeforeInactive
      && (await rows(db, 'SELECT project_id FROM pm.conversations WHERE id=$1', [htmlOnly.thread_id]))[0].project_id === null
      && (await rows(db, 'SELECT status FROM pm.messages WHERE id=$1', [htmlOnly.id]))[0].status === 'new', [completedPick.body, archivedPick.body]);
    const unknownTrust = await triageOf(htmlOnly.id, { outcome: 'needs_reply', urgent: false, summary: 'Update header and footer', suggested_reply: 'Thanks Carla, on it.', project_id: ids.other });
    check('triage: an unmapped stranger touches no project until a person answers (422 project_out_of_scope, nothing recorded)', unknownTrust.status === 422
      && unknownTrust.body.error.details.reason === 'project_out_of_scope' && unknownTrust.body.error.details.project_scope.any_project === false
      && (await htmlTriageCount()) === triageBeforeInactive, unknownTrust.body);
    const unknownTrustNoProject = await triageOf(htmlOnly.id, { outcome: 'needs_reply', urgent: false, summary: 'Update header and footer', suggested_reply: 'Thanks Carla, on it.' });
    check('triage: unknown trust is not forced to needs_human', unknownTrustNoProject.status === 201 && unknownTrustNoProject.body.data.status === 'handled', unknownTrustNoProject.body);
    const restart = { question: 'Restart the server?', why: 'The site has been down since 9am.', options: [{ label: 'Restart it now', detail: 'About two minutes offline' }, { label: 'Wait for the host' }], recommended: 0 };
    const forwardTriageCount = async () => (await rows(db, 'SELECT count(*)::int AS n FROM pm.triage WHERE message_id=$1', [forward.id]))[0].n;
    const beforeQuestions = await forwardTriageCount();
    const pickOutOfRange = await triageOf(forward.id, { outcome: 'needs_human', urgent: true, summary: 'Site down for Acme', question_for_human: 'Restart the server?', questions: [{ ...restart, recommended: 2 }] });
    const questionsAlone = await triageOf(forward.id, { outcome: 'needs_human', urgent: true, summary: 'Site down for Acme', questions: [restart] });
    const oneChoice = await triageOf(forward.id, { outcome: 'needs_human', urgent: true, summary: 'Site down for Acme', question_for_human: 'Restart the server?', questions: [{ ...restart, options: [restart.options[0]] }] });
    check('triage: questions need a pick among their options, two or more options, and the one-line question (422, nothing recorded)',
      [pickOutOfRange, questionsAlone, oneChoice].every((r) => r.status === 422) && (await forwardTriageCount()) === beforeQuestions,
      [pickOutOfRange.body, questionsAlone.body, oneChoice.body]);
    const flagged = await triageOf(forward.id, { outcome: 'needs_human', urgent: true, summary: 'Site down for Acme', question_for_human: 'Restart the server?', questions: [restart] });
    check('triage: needs_human outcome sets needs_human', flagged.body.data?.status === 'needs_human', flagged.body);
    check('triage: its questions are stored with their choices and pick',
      isDeepStrictEqual((await rows(db, 'SELECT questions FROM pm.triage WHERE id=$1', [flagged.body.data?.triage?.id]))[0]?.questions, [restart]));

    // Outreach: a pitch goes to Filtered unless a guardrail keeps it.
    const messageStatus = async (id: string) => (await rows(db, 'SELECT status FROM pm.messages WHERE id=$1', [id]))[0].status;
    const pitchAsking = await triageOf(htmlOnly.id, { outcome: 'needs_human', urgent: false, summary: 'Agency pitch', question_for_human: 'Interested?', category: 'outreach' });
    check('outreach: a pitch never needs a person (422, nothing recorded)', pitchAsking.status === 422 && (await messageStatus(htmlOnly.id)) === 'handled', pitchAsking.body);
    const pitch = await triageOf(htmlOnly.id, { outcome: 'no_action', urgent: false, summary: 'Agency offering SEO services', category: 'outreach' });
    check('outreach: a pitch from a stranger is filtered, with its category kept', pitch.status === 201 && pitch.body.data.status === 'ignored'
      && pitch.body.data.triage.category === 'outreach' && (await messageStatus(htmlOnly.id)) === 'ignored', pitch.body);
    const clientPitch = await triageOf(reply.id, { outcome: 'no_action', urgent: false, summary: 'Client mentions a partner offer', category: 'outreach' });
    check('outreach: a client is never filtered', clientPitch.status === 201 && clientPitch.body.data.status === 'handled' && (await messageStatus(reply.id)) === 'handled', clientPitch.body);
    const filteredDirect = await asService(db, () => db.query("SELECT pm.record_triage($1, $2, $3::jsonb, '[]'::jsonb, '{}'::uuid[], 'ignored')",
      [htmlOnly.id, ids.planner, JSON.stringify({ outcome: 'no_action', summary: 'x', category: 'work' })])).then(() => 'ok', (e: Error) => e.message);
    check('outreach: the database filters only what was read as outreach', String(filteredDirect).includes('only outreach is filtered'), filteredDirect);
    // Back to how the tests below expect it.
    const restored = await triageOf(htmlOnly.id, { outcome: 'needs_reply', urgent: false, summary: 'Update header and footer', suggested_reply: 'Thanks Carla, on it.' });
    check('outreach: a later triage that is not outreach brings it back', restored.status === 201 && (await messageStatus(htmlOnly.id)) === 'handled', restored.body);

    const builderTriage = await triageOf(reply.id, { outcome: 'no_action', urgent: false, summary: 'x' }, keys.builder);
    check('scope: triage of an email in an ungranted inbox is 404 and records nothing', builderTriage.status === 404
      && (await rows(db, 'SELECT 1 FROM pm.triage WHERE member_id=$1', [ids.builder])).length === 0, builderTriage.body);
    await settle();
    const activities = await rows(db, "SELECT * FROM agent_activities WHERE activity_type='email.triaged' ORDER BY created_at");
    check('activity: email.triaged per triage, with no email content in the title', activities.length >= 4 && activities.every((a) => /^(Urgent: t|T)riaged email: /.test(a.title) && !a.title.includes('banner'))
      && activities.some((a) => a.title === 'Urgent: triaged email: flagged for review'), activities.map((a) => a.title));

    // Summaries and signal.
    const sig1 = (await api(signal.GET, 'GET', '/api/v1/inbound-emails/signal', keys.planner)).body.data;
    const newCount = (await rows(db, "SELECT count(*)::int AS n FROM pm.messages WHERE inbox_id=$1 AND status='new'", [ids.inboxA]))[0].n;
    check('signal: new and unsummarized counts, an email left alone not among them', sig1.new_count === newCount && sig1.unsummarized_count === 3 && !!sig1.newest_received_at, sig1);
    const second = await triageOf(reply.id, { outcome: 'task', urgent: false, summary: 'Two banner changes, task linked' });
    const pendingSummary = (await api(unsummarized.GET, 'GET', '/api/v1/inbound-emails/triage/unsummarized', keys.planner)).body.data as Payload[];
    const replyItem = pendingSummary.find((item) => item.message.id === reply.id);
    const replyTriageCount = (await rows(db, 'SELECT count(*)::int AS n FROM pm.triage WHERE message_id=$1', [reply.id]))[0].n;
    check('unsummarized: newest triage per email, older ones listed as superseded', pendingSummary.length === 4 && replyItem?.triage_id === second.body.data.triage.id
      && replyItem?.superseded_triage_ids.length === replyTriageCount - 1 && replyItem.links.length === 1 && replyItem.project.id === ids.acme
      && replyItem.projects.length === 2 && replyItem.links[0].project_id === ids.acme && replyItem.links[0].project_name === 'Acme Roofing', pendingSummary.map((i) => i.message.id));
    const unsummarizedRows = (await rows(db, 'SELECT count(*)::int AS n FROM pm.triage WHERE summarized_at IS NULL'))[0].n;
    const builderMark = await api(markSummarized.POST, 'POST', '/api/v1/inbound-emails/triage/mark-summarized', keys.builder, {}, { triage_ids: [replyItem!.triage_id] });
    check('mark-summarized: another inbox\'s triage marks nothing (404)', builderMark.status === 404 && (await rows(db, 'SELECT 1 FROM pm.triage WHERE summarized_at IS NOT NULL')).length === 0, builderMark.body);
    const marked = await api(markSummarized.POST, 'POST', '/api/v1/inbound-emails/triage/mark-summarized', keys.planner, {}, { triage_ids: pendingSummary.map((i) => i.triage_id) });
    check('mark-summarized: marks the listed and the superseded triage', marked.status === 200 && marked.body.data.marked === unsummarizedRows, [marked.body, unsummarizedRows]);
    await db.query(`UPDATE pm.messages SET auth = auth || '{"trust":"untrusted"}'::jsonb WHERE id=$1`, [usage90.id]);
    const quietAlert = await triageOf(usage90.id, { outcome: 'no_action', urgent: false, summary: 'Usage alert at 90%' });
    check('triage: an untrusted notification left alone settles as handled', quietAlert.status === 201 && quietAlert.body.data.status === 'handled', quietAlert.body);
    // Out of the summary counts the next checks make.
    await db.query('UPDATE pm.triage SET summarized_at = now() WHERE message_id=$1', [usage90.id]);
    const sig2 = (await api(signal.GET, 'GET', '/api/v1/inbound-emails/signal', keys.planner)).body.data;
    check('signal: nothing left to summarize', sig2.unsummarized_count === 0 && (await api(unsummarized.GET, 'GET', '/api/v1/inbound-emails/triage/unsummarized', keys.planner)).body.data.length === 0, sig2);
    const sigB = (await api(signal.GET, 'GET', `/api/v1/inbound-emails/signal?inbox_id=${ids.inboxB}`, keys.builder)).body.data;
    check('signal: per inbox', sigB.new_count === 1, sigB);

    // Idempotency keys.
    const triageCount = async (id: string) => (await rows(db, 'SELECT count(*)::int AS n FROM pm.triage WHERE message_id=$1', [id]))[0].n as number;
    const activityCount = async (id: string) => (await rows(db, "SELECT count(*)::int AS n FROM agent_activities WHERE activity_type='email.triaged' AND metadata->>'message_id' = $1", [id]))[0].n as number;
    const statusOf = async (id: string) => (await rows(db, 'SELECT status FROM pm.messages WHERE id=$1', [id]))[0].status as string;
    const idemKey = `retry-${randomUUID()}`;
    const idemBody = { outcome: 'no_action', urgent: false, summary: 'Thanks for the update', idempotency_key: idemKey };
    const firstKeyed = await triageOf(followup.id, idemBody);
    await settle();
    const keyedCount = await triageCount(followup.id);
    // A person sends it back meanwhile; the retry must not handle it again.
    await db.query("UPDATE pm.messages SET status = 'new' WHERE id=$1", [followup.id]);
    const retried = await triageOf(followup.id, { ...idemBody, summary: '  Thanks for the update ', question_for_human: null, links: [] });
    await settle();
    check('idempotency: a retry with the same key is 200 with the first triage, records nothing, emits no event, leaves the status',
      firstKeyed.status === 201 && firstKeyed.body.data.replayed === false && firstKeyed.body.data.triage.idempotency_key === idemKey
      && retried.status === 200 && retried.body.data.replayed === true && retried.body.data.triage.id === firstKeyed.body.data.triage.id
      && retried.body.data.status === 'new' && !('request_hash' in retried.body.data.triage) && !('request_hash' in firstKeyed.body.data.triage)
      && (await triageCount(followup.id)) === keyedCount && keyedCount === 1 && (await statusOf(followup.id)) === 'new' && (await activityCount(followup.id)) === 1,
      [firstKeyed.body, retried.body]);
    const conflicting = await triageOf(followup.id, { ...idemBody, outcome: 'needs_reply' });
    check('idempotency: the same key with another body is 409 idempotency_conflict and records nothing', conflicting.status === 409
      && conflicting.body.error.details.reason === 'idempotency_conflict' && (await triageCount(followup.id)) === 1 && (await statusOf(followup.id)) === 'new', conflicting.body);
    const otherEmail = await triageOf(orig.id, idemBody);
    const shortKey = await triageOf(orig.id, { ...idemBody, idempotency_key: 'short' });
    check('idempotency: a key is per email; under 8 characters is 422', otherEmail.status === 201 && otherEmail.body.data.triage.id !== firstKeyed.body.data.triage.id
      && shortKey.status === 422, [otherEmail.body, shortKey.body]);
    const raceBody = { outcome: 'no_action', urgent: false, summary: 'Race', idempotency_key: `race-${randomUUID()}` };
    const raced = await Promise.all([triageOf(followup.id, raceBody), triageOf(followup.id, raceBody)]);
    await settle();
    check('idempotency: two concurrent sends of one key record one triage and one event', JSON.stringify(raced.map((r) => r.status).sort()) === '[200,201]'
      && raced[0].body.data.triage.id === raced[1].body.data.triage.id && (await triageCount(followup.id)) === 2 && (await activityCount(followup.id)) === 2,
      raced.map((r) => r.body));

    // ---- Rule 3 is gone (20261006113522_spec_is_for_agents.sql) ---------
    // A task linked to an email is a normal task: anyone who may edit it may
    // make it ai_ready. The PM agent's email jobs never change readiness; that
    // rule lives in the agent, not here.
    const patchTask = (taskId: string, key: string, body: unknown) => api(taskRoute.PATCH, 'PATCH', `/api/v1/tasks/${taskId}`, key, { id: taskId }, body);
    check('spec: the rule 3 guards are dropped', (await rows(db,
      "SELECT 1 FROM pg_proc WHERE proname IN ('email_task_ai_ready_guard', 'email_task_link_guard', 'is_human_session')")).length === 0
      && (await rows(db, "SELECT 1 FROM pg_trigger WHERE tgname IN ('email_task_ai_ready_guard', 'email_task_link_guard')")).length === 0);
    const needsSpec = await patchTask(acmeTask, keys.planner, { title: 'Bigger phone number in the banner', ai_readiness: 'needs_spec' });
    check('spec: an email-linked task can be marked needs_spec', needsSpec.status === 200 && needsSpec.body.data.ai_readiness === 'needs_spec', needsSpec.body);
    const hybrid = await patchTask(acmeTask, keys.planner, { ai_readiness: 'hybrid' });
    check('spec: hybrid is not a task state (422)', hybrid.status === 422, hybrid.body);
    const plannerReady = await patchTask(acmeTask, keys.planner, { ai_readiness: 'ai_ready' });
    check('spec: an agent can make an email-linked task ai_ready', plannerReady.status === 200 && plannerReady.body.data.ai_readiness === 'ai_ready', plannerReady.body);
    const cleared = await patchTask(acmeTask, keys.builder, { ai_readiness: null });
    check('spec: readiness clears back to a normal task', cleared.status === 200 && cleared.body.data.ai_readiness === null, cleared.body);
    await asService(db, () => db.query("UPDATE tasks SET ai_readiness = 'ai_ready' WHERE id = $1", [acmeTask]));
    check('spec: the database lets the service role mark it ai_ready',
      (await rows(db, 'SELECT ai_readiness FROM tasks WHERE id=$1', [acmeTask]))[0].ai_readiness === 'ai_ready');

    // An agent's own ai_ready task links to an email like any other.
    const [suggestion] = await rows(db, "INSERT INTO task_suggestions(project_id, goal_id, proposed_by, title) VALUES ($1,$2,$3,'Swap banner photo') RETURNING id", [ids.acme, ids.goal, ids.planner]);
    const approved = await api(approve.POST, 'POST', `/api/v1/task-suggestions/${suggestion.id}/approve`, keys.planner, { id: suggestion.id }, { ai_readiness: 'ai_ready' });
    const approvedTask = approved.body.data?.task?.id as string;
    check('approve: an agent approval creates an ai_ready task', approved.status === 200 && approved.body.data.task.ai_readiness === 'ai_ready', approved.body);
    const linkCreated = await triageOf(reply.id, { outcome: 'task', urgent: false, summary: 'x', links: [{ task_id: approvedTask, relation: 'created' }] });
    check('spec: an agent may link its own ai_ready task to an email', linkCreated.status === 201, linkCreated.body);

    // Approval: needs_spec is an explicit choice and the value says it all (no
    // marker text); an explicit null or an unclassified recommendation is a
    // person's task.
    const MARKER = '[Needs spec interview before development]';
    const suggest = async (title: string, metadata: Payload = {}) => (await rows(db,
      'INSERT INTO task_suggestions(project_id, goal_id, proposed_by, title, metadata) VALUES ($1,$2,$3,$4,$5::jsonb) RETURNING id',
      [ids.acme, ids.goal, ids.planner, title, JSON.stringify(metadata)]))[0].id as string;
    const approveAs = (id: string, body: Payload) => api(approve.POST, 'POST', `/api/v1/task-suggestions/${id}/approve`, keys.planner, { id }, body);
    const specLater = await approveAs(await suggest('Rework the quote form'), { ai_readiness: 'needs_spec' });
    check('approve: needs_spec lands as needs_spec, with no marker text', specLater.status === 200 && specLater.body.data.task.ai_readiness === 'needs_spec'
      && !specLater.body.data.task.description.includes(MARKER), specLater.body);
    const personal = await approveAs(await suggest('Call the printer'), { ai_readiness: null });
    const hybridRecommended = await approveAs(await suggest('Split the launch work', { ai_readiness_recommendation: 'hybrid', tier: 'feature' }), {});
    check('approve: an explicit null or an unclassified recommendation is a person\'s task, no marker',
      [personal, hybridRecommended].every((r) => r.status === 200 && r.body.data.task.ai_readiness === null && !r.body.data.task.description.includes(MARKER)),
      [personal.body, hybridRecommended.body]);

    // The marker is retired: the migration strips it (and the blank lines it
    // leaves) from every task and changes no readiness. The file re-runs. It
    // is a 1.x migration, so it runs on a 1.x install (public), before 2.0.
    const oneX = await createEmailDatabase('migration', { before20: true });
    await oneX.query("INSERT INTO public.team_members(id, name, email, role) VALUES ($1, 'Sam', 'sam@agency.example', 'owner')", [ids.owner]);
    await oneX.query("INSERT INTO public.projects(id, name) VALUES ($1, 'Acme')", [ids.acme]);
    const withDescription = async (title: string, readiness: string | null, description: string) => {
      const taskId = (await rows(oneX, 'INSERT INTO public.tasks(project_id, title, ai_readiness, created_by) VALUES ($1,$2,$3,$4) RETURNING id',
        [ids.acme, title, readiness, ids.owner]))[0].id as string;
      await oneX.query('UPDATE public.tasks SET description = $2 WHERE id = $1', [taskId, description]);
      return taskId;
    };
    const stripCases: [string | null, string, string][] = [
      [null, `Fix it\n\n${MARKER}`, 'Fix it'],
      ['human_only', MARKER, ''],
      [null, `Intro\n\n${MARKER}\n\nLater note`, 'Intro\n\nLater note'],
      [null, `${MARKER}\n\nBody`, 'Body'],
      ['ai_ready', `Specced since\r\n\r\n${MARKER}`, 'Specced since'],
      [null, 'Plain human task\n\n', 'Plain human task\n\n'],
    ];
    const stripIds: string[] = [];
    for (const [readiness, before] of stripCases) stripIds.push(await withDescription('Marker case', readiness, before));
    await oneX.exec(await readMigration(SPEC_MIGRATION));
    const after = await Promise.all(stripIds.map(async (taskId) => (await rows(oneX, 'SELECT ai_readiness, description FROM public.tasks WHERE id=$1', [taskId]))[0]));
    await oneX.close();
    check('spec migration: the marker is stripped, readiness and other text are untouched',
      after.every((row, i) => row.description === stripCases[i][2] && row.ai_readiness === stripCases[i][0]), after);

    // ---- Deleted mid-request ---------------------------------------------
    // Each case deletes the row just before the route's last request reaches
    // the database or Storage: the answer is 404, as if it never existed.
    const disposable = async (n: number) => {
      await add('owner-original.eml', `re_gone_${n}`, { messageId: `<gone-${n}@agency.example>` });
      await deliver(`re_gone_${n}`);
      return (await messageBy(`gone-${n}@agency.example`))[0];
    };
    const deleteOn = (match: (request: IncomingMessage, url: URL) => boolean, work: () => Promise<unknown>) => {
      intercept = async (request, url) => {
        if (!match(request, url)) return;
        intercept = null;
        await work();
      };
    };
    try {
      const goneTriage = await disposable(1);
      deleteOn((_r, url) => url.pathname.endsWith('/rpc/record_triage'), () => db.query('DELETE FROM pm.messages WHERE id=$1', [goneTriage.id]));
      const vanishedTriage = await triageOf(goneTriage.id, { outcome: 'no_action', urgent: false, summary: 'Gone' });
      check('gone: an email deleted before its triage is recorded is 404, not 500', vanishedTriage.status === 404 && vanishedTriage.body.error.code === 'NOT_FOUND', vanishedTriage.body);

      const goneDetail = await disposable(2);
      deleteOn((_r, url) => url.pathname.endsWith('/inbox_access'), () => db.query('DELETE FROM pm.messages WHERE id=$1', [goneDetail.id]));
      const vanishedDetail = await api(detail.GET, 'GET', `/api/v1/inbound-emails/${goneDetail.id}`, keys.planner, { id: goneDetail.id });
      check('gone: an email deleted while its detail loads is 404', vanishedDetail.status === 404 && vanishedDetail.body.error.code === 'NOT_FOUND', vanishedDetail.body);

      const flakyFiles = await rows(db, 'SELECT id, filename, storage_path FROM pm.attachments WHERE message_id=$1', [flakyDone.id]);
      const dropFile = async (file: Payload) => {
        await db.query('DELETE FROM pm.attachments WHERE id=$1', [file.id]);
        storage.objects.delete(`pm-inbound-email/${file.storage_path}`);
      };
      const notes = flakyFiles.find((f) => f.filename === 'notes.txt')!;
      deleteOn((request, url) => request.method === 'PATCH' && url.pathname.endsWith('/attachments'), () => dropFile(notes));
      const vanishedLabel = await api(attachmentLabel.PATCH, 'PATCH', `/api/v1/inbound-emails/${flakyDone.id}/attachments/${notes.id}`, keys.planner, { id: flakyDone.id, aid: notes.id }, { agent_label: 'Notes' });
      check('gone: an attachment deleted before its label is written is 404', vanishedLabel.status === 404 && vanishedLabel.body.error.code === 'NOT_FOUND', vanishedLabel.body);

      const quote = flakyFiles.find((f) => f.filename === 'signed-quote.pdf')!;
      deleteOn((_r, url) => url.pathname.includes('/storage/v1/object/sign/'), () => dropFile(quote));
      const vanishedUrl = await api(attachmentUrl.GET, 'GET', `/api/v1/inbound-emails/${flakyDone.id}/attachments/${quote.id}/url`, keys.planner, { id: flakyDone.id, aid: quote.id });
      check('gone: an attachment deleted before its URL is signed is 404', vanishedUrl.status === 404 && vanishedUrl.body.error.code === 'NOT_FOUND', vanishedUrl.body);
    } finally {
      intercept = null;
    }

    // ---- contact_emails -------------------------------------------------
    const mia = randomUUID();
    await db.query("INSERT INTO contacts(id, name, email) VALUES ($1,'Mia','Mia@Kite.example')", [mia]);
    const emailsOf = async (id: string) => rows(db, 'SELECT email, is_primary FROM contact_emails WHERE contact_id=$1 ORDER BY email', [id]);
    const contactEmail = async (id: string) => (await rows(db, 'SELECT email FROM contacts WHERE id=$1', [id]))[0].email;
    check('contact_emails: a new contact\'s address becomes its primary, lowercased; the form keeps its spelling',
      JSON.stringify(await emailsOf(mia)) === JSON.stringify([{ email: 'mia@kite.example', is_primary: true }]) && (await contactEmail(mia)) === 'Mia@Kite.example');
    await db.query("INSERT INTO contact_emails(contact_id, email) VALUES ($1,'mia.personal@kite.example')", [mia]);
    check('contact_emails: an extra address is not primary', (await emailsOf(mia)).filter((e) => e.is_primary).length === 1 && (await contactEmail(mia)) === 'Mia@Kite.example');
    await db.query("UPDATE contact_emails SET is_primary = true WHERE contact_id=$1 AND email='mia.personal@kite.example'", [mia]);
    check('contact_emails: promoting an address mirrors it to contacts.email', (await contactEmail(mia)) === 'mia.personal@kite.example' && (await emailsOf(mia)).filter((e) => e.is_primary).length === 1);
    await db.query("UPDATE contacts SET email='mia.new@kite.example' WHERE id=$1", [mia]);
    check('contact_emails: editing contacts.email edits the primary address', JSON.stringify(await emailsOf(mia)) === JSON.stringify([{ email: 'mia.new@kite.example', is_primary: true }, { email: 'mia@kite.example', is_primary: false }]), await emailsOf(mia));
    await db.query("UPDATE contacts SET email='mia@kite.example' WHERE id=$1", [mia]);
    check('contact_emails: setting an existing address promotes it', (await emailsOf(mia)).find((e) => e.email === 'mia@kite.example')?.is_primary === true);
    await db.query("DELETE FROM contact_emails WHERE contact_id=$1 AND is_primary", [mia]);
    check('contact_emails: removing the primary clears contacts.email', (await contactEmail(mia)) === '');
    await db.query("INSERT INTO contacts(name, email) VALUES ('Shared inbox','dana@acme-roofing.example')");
    check('contact_emails: one address may belong to several contacts', (await rows(db, "SELECT 1 FROM contact_emails WHERE email='dana@acme-roofing.example'")).length === 2);
    const [legacy] = await rows(db, "INSERT INTO contacts(name, email) VALUES ('Legacy','n/a') RETURNING id, email");
    check('contact_emails: legacy text that is not an address is left alone', legacy.email === 'n/a' && (await emailsOf(legacy.id)).length === 0);

    // ---- Inbox UI (session routes' services, people only) ---------------
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const inbox = await import('../src/lib/communications/inbox-service');
    const inboxSettings = await import('../src/lib/communications/inbox-settings-service');
    const service = getServiceClient();
    type Access = import('../src/lib/access-control').AccessContext;
    const person = (memberId: string, role: Access['role'], app: Access['app_permissions'], projectIds: string[] = []) =>
      ({ service, memberId, access: { member_id: memberId, role, status: 'active' as const, app_permissions: app, api_permissions: [], project_ids: projectIds } });
    const failsWith = async (work: () => Promise<unknown>) => {
      try { await work(); return 0; } catch (error) { return error instanceof inbox.InboxError ? error.status : -1; }
    };
    const readerId = randomUUID();
    const outsiderId = randomUUID();
    await db.query("INSERT INTO team_members(id, name, role) VALUES ($1,'Rae','member'),($2,'Otto','member')", [readerId, outsiderId]);
    await db.query("UPDATE team_members SET email = 'owner@agency.example' WHERE id = $1", [ids.owner]);
    const owner = person(ids.owner, 'owner', ['*']);
    const reader = person(readerId, 'member', ['inbound_email.read', 'projects.read'], [ids.acme]);
    const outsider = person(outsiderId, 'member', ['projects.read_all']);
    const allThreads = { inboxId: null, projectId: null, tab: 'all' as const, search: '', limit: 200, offset: 0 };
    const deadThread = await inbox.threadDetail(owner, deadDone.thread_id);
    const deadShown = deadThread.messages.find((m) => m.id === deadDone.id)?.attachments.find((a) => a.id === deadFiles[1].id);
    check('give up: the thread shows the file as not stored, with its reason', deadShown?.available === false && deadShown.skipped_reason === 'download_failed', deadShown);

    const ownerList = await inbox.listThreads(owner, allThreads);
    const threadCount = (await rows(db, "SELECT count(DISTINCT thread_id)::int AS n FROM pm.messages WHERE status <> 'receiving'"))[0].n;
    // What waits on you first, then everything else; each part newest first.
    const sortedDesc = ownerList.threads.every((t, i, list) => i === 0 || (list[i - 1].waits_on_you && !t.waits_on_you)
      || (list[i - 1].waits_on_you === t.waits_on_you && list[i - 1].last_message_at >= t.last_message_at));
    // The Inbox leaves Updates and Filtered threads out; the three together are every thread.
    check('inbox ui: manage sees every thread in every inbox, what waits on you first, then newest activity first, Updates and Filtered apart',
      ownerList.total + ownerList.counts.updates + ownerList.counts.ignored === threadCount && ownerList.counts.all === ownerList.total
      && ownerList.counts.ignored > 0 && ownerList.counts.everything === threadCount && ownerList.threads.every((t) => t.state !== 'ignored') && sortedDesc && ownerList.inboxes.length === 2,
      { total: ownerList.total, updates: ownerList.counts.updates, ignored: ownerList.counts.ignored, threadCount, sortedDesc });
    const byId = (list: typeof ownerList, threadId: string) => list.threads.find((t) => t.id === threadId);
    check('inbox ui: needs you (suspicious, needs_human) and needs reply read from messages and triage',
      byId(ownerList, forward.thread_id)?.needs_you === true && byId(ownerList, forward.thread_id)?.urgent === true
      && byId(ownerList, outlook.thread_id)?.untrusted === true && byId(ownerList, outlook.thread_id)?.state === 'needs_you'
      && byId(ownerList, outlook.thread_id)?.standing === 'suspicious' && /^May not be from /.test(byId(ownerList, outlook.thread_id)?.sender_warning?.label ?? '')
      && byId(ownerList, outlook.thread_id)?.sender_warning?.reason === 'Replies would go to birch-pay.example, not birchpartners.example.'
      && byId(ownerList, forward.thread_id)?.sender_warning === null
      && byId(ownerList, htmlOnly.thread_id)?.needs_reply === true, ownerList.threads.map((t) => [t.subject, t.state]));
    const needsReplyTab = await inbox.listThreads(owner, { ...allThreads, tab: 'needs_reply' });
    check('inbox ui: a status tab filters and the counts agree', needsReplyTab.threads.every((t) => t.needs_reply) && needsReplyTab.total === ownerList.counts.needs_reply && needsReplyTab.total >= 1);
    const ignoredTab = await inbox.listThreads(owner, { ...allThreads, tab: 'ignored' });
    const allIgnored = (await rows(db, "SELECT count(*)::int AS n FROM (SELECT thread_id FROM pm.messages WHERE status <> 'receiving' GROUP BY thread_id HAVING bool_and(status = 'ignored')) t"))[0].n;
    check('inbox ui: auto-mail threads sit under Ignored, never Unassigned', allIgnored >= 1 && ignoredTab.total === allIgnored && ignoredTab.threads.every((t) => t.state === 'ignored')
      && (await inbox.listThreads(owner, { ...allThreads, tab: 'unassigned' })).threads.every((t) => t.state !== 'ignored' && !t.project), { allIgnored, ignored: ignoredTab.total });
    const searched = await inbox.listThreads(owner, { ...allThreads, search: 'birch' });
    check('inbox ui: search matches the project name and sender', searched.threads.some((t) => t.id === outlook.thread_id) && searched.total < ownerList.total, searched.threads.map((t) => t.subject));
    const birchOnly = await inbox.listThreads(owner, { ...allThreads, projectId: ids.birch });
    check('inbox ui: project filter', birchOnly.total >= 1 && birchOnly.threads.every((t) => t.project?.id === ids.birch));
    const waitingRows = ownerList.threads.filter((t) => t.waits_on_you);
    const badge = await inbox.attentionCount(owner);
    check('inbox ui: the sidebar count, the Needs you group and bold rows are one number, waiting rows first',
      badge.total === ownerList.waiting && ownerList.waiting === waitingRows.length && waitingRows.length >= 2
      && ownerList.threads.slice(0, waitingRows.length).every((t) => t.waits_on_you), { badge, waiting: ownerList.waiting, rows: waitingRows.length });
    const needsReplyState = await inbox.listThreads(owner, { ...allThreads, state: 'needs_reply' });
    check('inbox ui: a state narrows the Inbox view, with its count', needsReplyState.total === ownerList.counts.needs_reply
      && needsReplyState.threads.every((t) => t.needs_reply) && needsReplyState.total < ownerList.total, needsReplyState.total);
    // Search reads the agent's summary and the emails' text too, in every view.
    const [bodyRow] = await rows<{ id: string; thread_id: string; new_text: string | null }>(db, 'SELECT id, thread_id, new_text FROM pm.messages WHERE id=$1', [orig.id]);
    await db.query("UPDATE pm.messages SET new_text = coalesce(new_text, '') || ' The quartzite samples ship Tuesday. Invoice INV-2041 for 3.5k is on stonevault.io, ask lena@stonevault.io.' WHERE id=$1", [orig.id]);
    await db.query("UPDATE pm.conversations SET summary = 'Dana wants the marigold banner proofs' WHERE id=$1", [outlook.thread_id]);
    const byBody = await inbox.listThreads(owner, { ...allThreads, search: 'quartz' });
    const bySummary = await inbox.listThreads(owner, { ...allThreads, search: 'marigold' });
    const byBodyAndSender = await inbox.listThreads(owner, { ...allThreads, search: 'quartz dana' });
    const shortWord = await inbox.listThreads(owner, { ...allThreads, search: 'qu' });
    // Words with dots, @, dashes or decimals stay whole, as Postgres stored them.
    const wholeWords: Record<string, string[]> = {};
    for (const word of ['stonevault.io', 'stonevault.i', 'lena@stonevault.io', 'INV-2041', '3.5k']) {
      wholeWords[word] = (await inbox.listThreads(owner, { ...allThreads, search: word })).threads.map((t) => t.id);
    }
    const filteredWord = ignoredTab.threads[0]?.subject.split(/\s+/).find((word) => word.length >= 4) ?? '';
    const filteredByBody = await inbox.listThreads(owner, { ...allThreads, tab: 'everything', search: filteredWord });
    await db.query('UPDATE pm.messages SET new_text=$2 WHERE id=$1', [orig.id, bodyRow.new_text]);
    await db.query('UPDATE pm.conversations SET summary = NULL WHERE id=$1', [outlook.thread_id]);
    check('inbox ui: search finds a domain, an address, an invoice number and an amount in an email\'s text, kept whole as Postgres stores them',
      Object.values(wholeWords).every((found) => found.join() === orig.thread_id), wholeWords);
    check('inbox ui: search finds a word (as a prefix) in an email\'s text and in the agent\'s summary; every word must match somewhere',
      byBody.threads.map((t) => t.id).join() === orig.thread_id && bySummary.threads.some((t) => t.id === outlook.thread_id) && bySummary.total === 1
      && byBodyAndSender.threads.some((t) => t.id === orig.thread_id) && !shortWord.threads.some((t) => t.id === orig.thread_id && !/qu/i.test(`${t.subject} ${t.sender?.name} ${t.sender?.address} ${t.summary}`))
      && filteredByBody.threads.some((t) => t.place === 'ignored'),
      { byBody: byBody.threads.map((t) => t.subject), bySummary: bySummary.threads.map((t) => t.subject), both: byBodyAndSender.total, filtered: filteredByBody.threads.map((t) => [t.subject, t.place]) });

    check('inbox ui: a reader with no inbox grant sees nothing and cannot open a thread',
      (await inbox.listThreads(reader, allThreads)).total === 0 && (await failsWith(() => inbox.threadDetail(reader, orig.thread_id))) === 404);
    check('inbox ui: no inbox permission is 403', (await failsWith(() => inbox.listThreads(outsider, allThreads))) === 403);
    await db.query('INSERT INTO pm.inbox_access(inbox_id, member_id) VALUES ($1,$2)', [ids.inboxA, readerId]);
    const readerList = await inbox.listThreads(reader, allThreads);
    check('inbox ui: a granted reader sees only that inbox; another inbox is 403', readerList.total > 0 && readerList.threads.every((t) => t.inbox_id === ids.inboxA)
      && readerList.inboxes.length === 1 && (await failsWith(() => inbox.listThreads(reader, { ...allThreads, inboxId: ids.inboxB }))) === 403);

    const thread = await inbox.threadDetail(owner, orig.thread_id);
    const replyMessage = thread.messages.find((m) => m.id === reply.id);
    check('inbox ui: thread detail oldest first, with triage, linked tasks and the inferred project', thread.messages[0].id === orig.id
      && replyMessage?.triage?.outcome === 'task' && replyMessage.linked_tasks.some((l) => l.task_id === acmeTask)
      && thread.project?.id === ids.acme && thread.project.source === 'inferred' && thread.candidates.length === 2, { p: thread.project, c: thread.candidates });
    check('inbox ui: teammates and inboxes are never offered as senders to remember',
      !thread.senders.some((s) => s.address === 'owner@agency.example') && thread.senders.some((s) => s.address === 'dana@acme-roofing.example' && s.contact_ids.includes(ids.dana)),
      thread.senders);
    check('inbox ui: a thread sent only by a teammate has no sender to remember', (await inbox.threadDetail(owner, forward.thread_id)).senders.length === 0);

    const pngId = (await rows(db, "SELECT id FROM pm.attachments WHERE message_id=$1 AND filename='truck.png'", [many.id]))[0].id;
    const link = await inbox.attachmentDownloadUrl(owner, pngId);
    check('inbox ui: an attachment downloads through a one-minute signed URL', /\/storage\/v1\/object\/sign\/pm-inbound-email\//.test(link.url) && link.expires_in === 60, link);
    check('inbox ui: a skipped attachment is 409; another member without the inbox gets 404',
      (await failsWith(() => inbox.attachmentDownloadUrl(owner, bigAttachments[0].id))) === 409
      && (await failsWith(() => inbox.attachmentDownloadUrl(person(outsiderId, 'member', ['inbound_email.read']), pngId))) === 404);

    // Mark handled answers a receipt; Undo puts back exactly what it changed, only in that conversation.
    const handledOnce = await inbox.markThreadHandled(owner, htmlOnly.thread_id);
    check('undo handled: the receipt names the email and how it was', handledOnce.undo.messages.some((m) => m.id === htmlOnly.id && m.unreviewed), handledOnce.undo);
    check('undo handled: an email from another conversation is 422',
      (await failsWith(() => inbox.undoThreadHandled(owner, htmlOnly.thread_id, { messages: [{ id: forward.id, status: 'needs_human', unreviewed: true }], reminders: [] }))) === 422);
    const undone = await inbox.undoThreadHandled(owner, htmlOnly.thread_id, handledOnce.undo);
    const [undoneRow] = await rows(db, 'SELECT status, reviewed_at, reviewed_by FROM pm.messages WHERE id=$1', [htmlOnly.id]);
    check('undo handled: the email is unreviewed again and the thread waits for a reply again',
      undone.reopened >= 1 && undoneRow.reviewed_at === null && undoneRow.reviewed_by === null
      && byId(await inbox.listThreads(owner, allThreads), htmlOnly.thread_id)?.needs_reply === true, { undone, undoneRow });
    check('undo handled: a reader who cannot triage the inbox cannot undo it',
      [403, 404].includes(await failsWith(() => inbox.undoThreadHandled(reader, htmlOnly.thread_id, handledOnce.undo)) as number));
    await inbox.markThreadHandled(owner, htmlOnly.thread_id);
    const [handledRow] = await rows(db, 'SELECT status, reviewed_at, reviewed_by FROM pm.messages WHERE id=$1', [htmlOnly.id]);
    const afterHandled = await inbox.listThreads(owner, allThreads);
    check('inbox ui: mark handled reviews the message, which clears Needs reply', handledRow.status === 'handled' && !!handledRow.reviewed_at && handledRow.reviewed_by === ids.owner
      && byId(afterHandled, htmlOnly.thread_id)?.needs_reply === false && byId(afterHandled, htmlOnly.thread_id)?.state === 'handled', handledRow);
    await inbox.markThreadHandled(owner, forward.thread_id);
    check('inbox ui: mark handled moves needs_human to handled', (await rows(db, 'SELECT status FROM pm.messages WHERE id=$1', [forward.id]))[0].status === 'handled');
    const sentBack = await inbox.sendBackToAgent(owner, htmlOnly.thread_id, null);
    const [backRow] = await rows(db, 'SELECT status, reviewed_at FROM pm.messages WHERE id=$1', [htmlOnly.id]);
    check('inbox ui: send back makes the newest message New for the agent, unreviewed; twice is 409', sentBack.message_id === htmlOnly.id && backRow.status === 'new' && backRow.reviewed_at === null
      && (await failsWith(() => inbox.sendBackToAgent(owner, htmlOnly.thread_id, null))) === 409, backRow);
    const [ignoredId] = (await messageBy('newsletter-6@acme-supplies.example')).filter((m) => m.status === 'ignored');
    await inbox.sendBackToAgent(owner, ignoredId.thread_id, ignoredId.id);
    check('inbox ui: an ignored message can be sent to the agent', (await rows(db, 'SELECT status FROM pm.messages WHERE id=$1', [ignoredId.id]))[0].status === 'new');

    // Move to Inbox: a filtered pitch goes back to the agent, its sender read in full from now on.
    const inboxRules = await import('../src/lib/communications/inbox-rules');
    const [sortedAs] = await rows(db, 'SELECT sort_action, sort_reason, sender_rule_id FROM pm.messages WHERE id=$1', [htmlOnly.id]);
    const filteredPitch = await triageOf(htmlOnly.id, { outcome: 'no_action', urgent: false, summary: 'Agency pitch', category: 'outreach' });
    check('move to inbox: the pitch starts filtered', filteredPitch.body.data?.status === 'ignored', filteredPitch.body);
    check('move to inbox: a read-only member cannot move it', (await failsWith(() => inboxRules.moveToInbox(person(ids.owner, 'member', ['inbound_email.read']), htmlOnly.thread_id, htmlOnly.id))) === 403);
    const movedPitch = await inboxRules.moveToInbox(owner, htmlOnly.thread_id, htmlOnly.id);
    const [movedRow] = await rows(db, 'SELECT status, sort_action, sender_rule_id FROM pm.messages WHERE id=$1', [htmlOnly.id]);
    check('move to inbox: New for the agent, read in full, with an always rule for that exact address', movedRow.status === 'new' && movedRow.sort_action === 'always'
      && movedPitch.rule?.match_kind === 'address' && movedPitch.rule.match_value === 'carla.mendes@gmail.com' && movedPitch.rule.action === 'always' && movedRow.sender_rule_id === movedPitch.rule.id, [movedPitch, movedRow]);
    check('move to inbox: twice is 409', (await failsWith(() => inboxRules.moveToInbox(owner, htmlOnly.thread_id, htmlOnly.id))) === 409);
    const pitchAgain = await triageOf(htmlOnly.id, { outcome: 'no_action', urgent: false, summary: 'Agency pitch', category: 'outreach' });
    check('move to inbox: read as outreach again, it stays in the Inbox', pitchAgain.body.data?.status === 'handled', pitchAgain.body);
    // Back to how the tests below expect it.
    await inboxRules.updateSenderRule(owner, movedPitch.rule!.id, { enabled: false });
    await db.query('UPDATE pm.messages SET sort_action=$2, sort_reason=$3, sender_rule_id=$4 WHERE id=$1', [htmlOnly.id, sortedAs.sort_action, sortedAs.sort_reason, sortedAs.sender_rule_id]);
    await triageOf(htmlOnly.id, { outcome: 'needs_reply', urgent: false, summary: 'Update header and footer', suggested_reply: 'Thanks Carla, on it.' });
    await inbox.sendBackToAgent(owner, htmlOnly.thread_id, null);

    // The newest code is pinned while it is fresh, and only then.
    const [single] = await rows(db, `SELECT m.id, m.thread_id, m.subject, m.status, m.kind, m.topic, m.received_at FROM pm.messages m
      WHERE m.status = 'ignored' AND (SELECT count(*) FROM pm.messages o WHERE o.thread_id = m.thread_id) = 1 LIMIT 1`);
    const asCode = (receivedAt: string) => db.query("UPDATE pm.messages SET topic='code', kind='notification', subject='807155 is your verification code', received_at=$2 WHERE id=$1",
      [single.id, receivedAt]);
    await asCode(new Date().toISOString());
    const pinned = await inbox.listThreads(owner, allThreads);
    await asCode(new Date(Date.now() - 11 * 60_000).toISOString());
    const staleCode = await inbox.listThreads(owner, allThreads);
    const codesTab = await inbox.listThreads(owner, { ...allThreads, tab: 'codes' });
    check('codes: a fresh code is pinned with its code; a staleCode one is not; it lives in Codes, not Filtered',
      pinned.latest_code?.thread_id === single.thread_id && pinned.latest_code?.code === '807155' && staleCode.latest_code === null
      && codesTab.threads.some((t) => t.id === single.thread_id) && byId(pinned, single.thread_id) === undefined, [pinned.latest_code, staleCode.latest_code]);
    await db.query('UPDATE pm.messages SET topic=$2, kind=$3, subject=$4, received_at=$5 WHERE id=$1', [single.id, single.topic, single.kind, single.subject, single.received_at]);

    // A sender who pitched twice is offered a filter rule, until one exists.
    const pair = await rows(db, `SELECT p.address, array_agg(p.message_id ORDER BY m.received_at) AS ids FROM pm.participants p
      JOIN pm.messages m ON m.id = p.message_id WHERE p.kind = 'from' AND m.routing_basis = 'sender'
      GROUP BY p.address HAVING count(DISTINCT m.thread_id) >= 2 LIMIT 1`);
    const [firstId, secondId] = pair[0].ids as string[];
    const before = await rows(db, 'SELECT id, status FROM pm.messages WHERE id = ANY($1)', [[firstId, secondId]]);
    const pitchTriage = (id: string) => asService(db, () => db.query(
      "INSERT INTO pm.triage (message_id, outcome, urgent, summary, category) VALUES ($1, 'no_action', false, 'A pitch', 'outreach')", [id]));
    await pitchTriage(firstId);
    await pitchTriage(secondId);
    await db.query("UPDATE pm.messages SET status='ignored' WHERE id = ANY($1)", [[firstId, secondId]]);
    const [secondThread] = await rows(db, 'SELECT thread_id FROM pm.messages WHERE id=$1', [secondId]);
    const offered = (await inbox.threadDetail(owner, secondThread.thread_id)).messages.find((m) => m.id === secondId)?.repeat_pitch;
    const ruleFor = await inboxRules.createSenderRule(owner, { match_kind: 'address', match_value: pair[0].address, topic: null, action: 'ignore', reason: 'Pitched more than once.', thread_id: null });
    const offeredAfter = (await inbox.threadDetail(owner, secondThread.thread_id)).messages.find((m) => m.id === secondId)?.repeat_pitch;
    check('repeat pitch: a second pitch from one sender offers a filter rule; once it exists, no offer', offered === true && offeredAfter === false, [offered, offeredAfter]);
    // Back to how the tests below expect it.
    await inboxRules.updateSenderRule(owner, ruleFor.rule.id, { enabled: false });
    await asService(db, () => db.query("DELETE FROM pm.triage WHERE message_id = ANY($1) AND summary = 'A pitch'", [[firstId, secondId]]));
    for (const row of before) await db.query('UPDATE pm.messages SET status=$2 WHERE id=$1', [row.id, row.status]);

    const carla = 'carla.mendes@gmail.com';
    check('inbox ui: an agent never creates a mapping (rule 7)', (await failsWith(() => inbox.setThreadProject(person(ids.planner, 'agent', ['*']), htmlOnly.thread_id,
      { project_id: ids.acme, remember_sender: { address: carla, project_ids: [ids.acme] } }))) === 403);
    check('inbox ui: a public webmail domain cannot be remembered', (await failsWith(() => inbox.setThreadProject(owner, htmlOnly.thread_id,
      { project_id: ids.acme, remember_domain: { domain: 'gmail.com', project_ids: [ids.acme] } }))) === 422);
    check('inbox ui: only a sender of this thread can be remembered', (await failsWith(() => inbox.setThreadProject(owner, htmlOnly.thread_id,
      { project_id: ids.acme, remember_sender: { address: 'stranger@example.com', project_ids: [ids.acme] } }))) === 422);
    check('inbox ui: a project outside the member\'s reach is 403', (await failsWith(() => inbox.setThreadProject(person(readerId, 'member', ['inbound_email.read', 'projects.read', 'contacts.manage'], [ids.acme]), orig.thread_id,
      { project_id: ids.birch }))) === 403);
    const remembered = await inbox.setThreadProject(owner, htmlOnly.thread_id, { project_id: ids.acme, remember_sender: { address: carla, project_ids: [ids.acme, ids.acme2] } });
    const [htmlThread] = await rows(db, 'SELECT project_id, project_source FROM pm.conversations WHERE id=$1', [htmlOnly.thread_id]);
    const carlaLinks = await rows(db, 'SELECT pc.project_id FROM project_contacts pc JOIN contact_emails ce ON ce.contact_id = pc.contact_id WHERE ce.email=$1 ORDER BY pc.project_id', [carla]);
    check('inbox ui: set project (set by a person) and remember the sender as a contact on each project', htmlThread.project_id === ids.acme && htmlThread.project_source === 'person'
      && remembered.remembered_sender?.created_contact === true && carlaLinks.length === 2, { htmlThread, remembered, carlaLinks });
    const again = await inbox.setThreadProject(owner, htmlOnly.thread_id, { project_id: ids.acme, remember_sender: { address: carla, project_ids: [ids.acme] } });
    check('inbox ui: remembering again reuses the contact and adds nothing', again.remembered_sender?.created_contact === false && again.remembered_sender.linked_project_ids.length === 0);
    // Put the thread back where the deleted-project check below expects it.
    await db.query("UPDATE pm.conversations SET project_id = $1, project_source = 'inferred' WHERE id = $2", [ids.other, htmlOnly.thread_id]);
    const domain = await inbox.setThreadProject(owner, outlook.thread_id, { project_id: ids.birch, remember_domain: { domain: 'birchpartners.example', project_ids: [ids.birch, ids.acme2] } });
    check('inbox ui: remember the domain adds only the missing project', JSON.stringify(domain.remembered_domain?.added_project_ids) === JSON.stringify([ids.acme2])
      && (await rows(db, "SELECT 1 FROM pm.client_domains WHERE domain='birchpartners.example'")).length === 2, domain);

    const sources = await inbox.taskSourceEmails(owner, acmeTask);
    check('inbox ui: a task lists its source emails', sources.link_count >= 1 && sources.emails.some((e) => e.message_id === reply.id && e.thread_id === orig.thread_id), sources);
    const hiddenSources = await inbox.taskSourceEmails(person(outsiderId, 'member', ['projects.read_all']), acmeTask);
    check('inbox ui: without the inbox a task still counts its links (rule 3) but shows none', hiddenSources.link_count === sources.link_count && hiddenSources.emails.length === 0);

    // Settings.
    const manage = person(ids.owner, 'owner', ['*']);
    check('settings: listing inboxes needs inbound_email.manage', (await failsWith(() => inboxSettings.listInboxSettings(reader))) === 403);
    const baseInput = {
      name: 'Support', address: 'Support@Agency.example', routing_local_part: '', routing_domain: '', handler_member_id: ids.builder, enabled: true,
      retention_days: 30, max_attachment_mb: 10, agent_readable_types: ['pdf' as const], summary_interval_minutes: 15, filter_auto_mail: true, access_member_ids: [readerId],
    };
    await db.query("UPDATE pm.business_settings SET inbound_email_domain = 'relay.example.com'");
    check('settings: a fresh install needs a relay first', (await inboxSettings.getRelayDomain(manage)).relay_domain === ''
      && (await inboxSettings.listInboxSettings(manage)).relay_domain === '');
    check('settings: cannot save an example relay', (await failsWith(() => inboxSettings.setRelayDomain(manage, 'Mail.EXAMPLE.com.'))) === 422);
    check('settings: cannot create an inbox on the placeholder', (await failsWith(() => inboxSettings.createInbox(manage, baseInput))) === 422);
    await inboxSettings.setRelayDomain(manage, RELAY);
    check('settings: cannot explicitly select a placeholder', (await failsWith(() => inboxSettings.createInbox(manage, { ...baseInput, routing_domain: 'relay.example.com' }))) === 422);
    const created = await inboxSettings.createInbox(manage, baseInput);
    check('settings: a new inbox takes its routing address from the address and the relay domain; the handler can read it', created.routing_address === `support@${RELAY}`
      && created.address === 'support@agency.example' && created.access_member_ids.includes(ids.builder) && created.access_member_ids.includes(readerId) && !created.verified_at, created);
    await db.query('UPDATE pm.inboxes SET verified_at = now() WHERE id=$1', [created.id]);
    const moved = await inboxSettings.updateInbox(manage, created.id, { ...baseInput, routing_local_part: 'help', access_member_ids: [] });
    check('settings: a new routing address clears verification; access can be narrowed (the handler stays)', moved.routing_address === `help@${RELAY}` && moved.verified_at === null
      && JSON.stringify(moved.access_member_ids) === JSON.stringify([ids.builder]), moved);
    check('settings: a taken routing address is 409', (await failsWith(() => inboxSettings.createInbox(manage, { ...baseInput, address: 'other@agency.example', routing_local_part: 'help' }))) === 409);
    const listedSettings = await inboxSettings.listInboxSettings(manage);
    check('settings: list shows message counts and the relay domain', listedSettings.relay_domain === RELAY && (listedSettings.inboxes.find((i) => i.id === ids.inboxA)?.message_count ?? 0) > 0);
    await inboxSettings.setRelayDomain(manage, 'Mail.Next.test');
    check('settings: the relay domain changes the default only', (await rows(db, 'SELECT inbound_email_domain FROM business_settings'))[0].inbound_email_domain === 'mail.next.test'
      && (await rows(db, 'SELECT routing_domain FROM pm.inboxes WHERE id=$1', [created.id]))[0].routing_domain === RELAY);
    await inboxSettings.setRelayDomain(manage, RELAY);
    const found = await inboxSettings.lookupMx(manage, RELAY, async () => [{ exchange: 'b.mx.test', priority: 20 }, { exchange: 'a.mx.test', priority: 10 }]);
    const missing = await inboxSettings.lookupMx(manage, RELAY, async () => { throw Object.assign(new Error('no'), { code: 'ENOTFOUND' }); });
    check('settings: MX lookup found (by priority) and missing', found.found && found.records[0].exchange === 'a.mx.test' && !missing.found && missing.error === null, [found, missing]);

    // Client email domains.
    check('domains: a public webmail domain is refused before the database', (await failsWith(() => inboxSettings.addClientDomain(manage, ids.acme, 'gmail.com'))) === 422);
    const added = await inboxSettings.addClientDomain(manage, ids.acme, '@Acme-Roofing.example');
    check('domains: added lowercased, a duplicate is 409', added.domain === 'acme-roofing.example' && (await failsWith(() => inboxSettings.addClientDomain(manage, ids.acme, 'acme-roofing.example'))) === 409);
    check('domains: reading needs contacts or inbox access; writing needs manage', (await failsWith(() => inboxSettings.addClientDomain(reader, ids.acme, 'x-corp.example'))) === 403
      && (await inboxSettings.listClientDomains(reader, ids.acme)).some((d) => d.id === added.id));
    await inboxSettings.removeClientDomain(manage, ids.acme, added.id);
    check('domains: removed, and removing again is 404', (await inboxSettings.listClientDomains(manage, ids.acme)).every((d) => d.id !== added.id)
      && (await failsWith(() => inboxSettings.removeClientDomain(manage, ids.acme, added.id))) === 404);

    // ---- Project email addresses ------------------------------------------
    const globex = randomUUID();
    const shelved = randomUUID();
    await db.query("INSERT INTO projects(id, name) VALUES ($1,'GLOBEX Rebrand')", [globex]);
    await db.query("INSERT INTO projects(id, name, status, archived_at) VALUES ($1,'Old client','completed',now())", [shelved]);
    const statusOfFailure = async (work: () => Promise<unknown>) => {
      try { await work(); return { status: 0, message: '' }; } catch (error) {
        return error instanceof inbox.InboxError ? { status: error.status, message: error.message } : { status: -1, message: (error as Error).message };
      }
    };
    const refusedBy = async (sql: string, params: unknown[] = []) => {
      try { await db.query(sql, params); return ''; } catch (error) { return (error as Error).message; }
    };
    const rawMail = (mail: { from: string; to: string; cc?: string; subject: string; id: string; inReplyTo?: string }) => Buffer.from([
      `From: ${mail.from}`, `To: ${mail.to}`, ...(mail.cc ? [`Cc: ${mail.cc}`] : []), `Subject: ${mail.subject}`, 'Date: Mon, 05 Oct 2026 12:00:00 -0400', `Message-ID: <${mail.id}>`,
      ...(mail.inReplyTo ? [`In-Reply-To: <${mail.inReplyTo}>`, `References: <${mail.inReplyTo}>`] : []),
      'MIME-Version: 1.0', 'Content-Type: text/plain; charset="UTF-8"', '', 'Hello, a quick note about the project.', '',
    ].join('\r\n'));
    const sendRaw = async (emailId: string, mail: Parameters<typeof rawMail>[0], deliveredTo: string[], receivedFor: string[] = []) => {
      resend.add(await resendFixture(rawMail(mail), { emailId, deliveredTo, receivedFor }));
      return deliver(emailId);
    };
    const threadOf = async (internetId: string) => {
      const [message] = await messageBy(internetId);
      if (!message) throw new Error(`no message ${internetId}`);
      const [row] = await rows(db, 'SELECT * FROM pm.conversations WHERE id=$1', [message.thread_id]);
      return { message, thread: row };
    };

    // Settings: create, normalize, uniqueness both ways, case-insensitively.
    await db.query("UPDATE pm.business_settings SET inbound_email_domain = 'relay.example.com'");
    check('project address: no new placeholder routes', await failsWith(() => inboxSettings.addProjectAddress(manage, globex, {
      inbox_id: ids.inboxA, routing_local_part: 'sample', public_address: null, enabled: true,
    })) === 422);
    await inboxSettings.setRelayDomain(manage, RELAY);
    const address = await inboxSettings.addProjectAddress(manage, globex, { inbox_id: ids.inboxA, routing_local_part: 'GLOBEX', public_address: 'GLOBEX@Agency.example', enabled: true });
    await db.query("UPDATE pm.endpoints SET routing_domain = 'relay.example.com' WHERE id = $1", [address.id]);
    const fixed = await inboxSettings.updateProjectAddress(manage, globex, address.id, { routing_local_part: 'globex' });
    check('project address: saving routing details repairs a placeholder', fixed.routing_address === address.routing_address);
    check('project address: created on the relay domain, lowercased, with its public address', address.routing_address === `globex@${RELAY}`
      && address.public_address === 'globex@agency.example' && address.enabled && address.inbox_id === ids.inboxA, address);
    const fromPublic = await inboxSettings.addProjectAddress(manage, globex, { inbox_id: ids.inboxA, routing_local_part: '', public_address: 'globex.team@agency.example', enabled: false });
    check('project address: an empty routing local part takes the public address\'s', fromPublic.routing_address === `globex.team@${RELAY}` && !fromPublic.enabled, fromPublic);
    check('project address: neither a routing nor a public address is 422',
      (await failsWith(() => inboxSettings.addProjectAddress(manage, globex, { inbox_id: ids.inboxA, routing_local_part: '', public_address: null, enabled: true }))) === 422);
    const takenByInbox = await statusOfFailure(() => inboxSettings.addProjectAddress(manage, globex, { inbox_id: ids.inboxA, routing_local_part: 'Planner', public_address: null, enabled: true }));
    check('uniqueness: an inbox\'s routing address cannot become a project address (409)', takenByInbox.status === 409 && /inbox already uses/.test(takenByInbox.message), takenByInbox);
    const takenByAddress = await statusOfFailure(() => inboxSettings.createInbox(manage, { ...baseInput, address: 'rebrand@agency.example', routing_local_part: 'GLOBEX' }));
    check('uniqueness: a project address cannot become an inbox\'s routing address (409)', takenByAddress.status === 409 && /project email address already uses/.test(takenByAddress.message), takenByAddress);
    const twice = await statusOfFailure(() => inboxSettings.addProjectAddress(manage, ids.birch, { inbox_id: ids.inboxB, routing_local_part: 'globex', public_address: null, enabled: true }));
    check('uniqueness: two project addresses cannot share a routing address (409)', twice.status === 409, twice);
    const upperInsert = await refusedBy("INSERT INTO pm.endpoints(project_id, inbox_id, routing_local_part, routing_domain) VALUES ($1,$2,'GLOBEX','')", [ids.birch, ids.inboxB]);
    const inboxMove = await refusedBy("UPDATE pm.inboxes SET routing_local_part = 'GLOBEX' WHERE id = $1", [ids.inboxB]);
    const addressMove = await refusedBy("UPDATE pm.endpoints SET routing_local_part = 'billing' WHERE id = $1", [address.id]);
    check('uniqueness: the database refuses either direction, whatever the case', /duplicate key/.test(upperInsert)
      && /EMAIL_ROUTING_ADDRESS_TAKEN/.test(inboxMove) && /EMAIL_ROUTING_ADDRESS_TAKEN/.test(addressMove), [upperInsert, inboxMove, addressMove]);
    const [stepped] = await rows(db, "INSERT INTO pm.inboxes(name, address) VALUES ('Rebrand','globex@elsewhere.example') RETURNING id, routing_local_part");
    check('uniqueness: an inbox\'s generated local part steps around project addresses', /^globex-[0-9a-f]{4}$/.test(stepped.routing_local_part), stepped);
    await db.query('DELETE FROM pm.inboxes WHERE id=$1', [stepped.id]);
    check('project address: editing in place to an inbox\'s address is 409',
      (await failsWith(() => inboxSettings.updateProjectAddress(manage, globex, address.id, { routing_local_part: 'billing' }))) === 409);
    check('project address: a bad local part is 422 at the route', (await failsWith(async () => {
      const { readBody } = await import('../src/lib/communications/inbox-route');
      const { projectAddressSchema } = await import('../src/lib/communications/schemas');
      await readBody(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ inbox_id: ids.inboxA, routing_local_part: 'globex!', public_address: null, enabled: true }) }), projectAddressSchema);
    })) === 422);

    // Permissions: the same people as client email domains.
    const projectReader = person(readerId, 'member', ['inbound_email.read', 'projects.read'], [ids.acme, globex]);
    const contactsManager = person(readerId, 'member', ['contacts.manage', 'projects.read'], [globex]);
    check('permissions: a reader lists but cannot add, edit or delete',
      (await inboxSettings.listProjectAddresses(projectReader, globex)).addresses.length === 2
      && (await failsWith(() => inboxSettings.addProjectAddress(projectReader, globex, { inbox_id: ids.inboxA, routing_local_part: 'x-reader', public_address: null, enabled: true }))) === 403
      && (await failsWith(() => inboxSettings.updateProjectAddress(projectReader, globex, address.id, { enabled: false }))) === 403
      && (await failsWith(() => inboxSettings.removeProjectAddress(projectReader, globex, address.id))) === 403);
    check('permissions: no contacts or inbox permission is 403; a project outside reach is 403',
      (await failsWith(() => inboxSettings.listProjectAddresses(outsider, globex))) === 403
      && (await failsWith(() => inboxSettings.listProjectAddresses(reader, globex))) === 403
      && (await failsWith(() => inboxSettings.addProjectAddress(contactsManager, ids.birch, { inbox_id: ids.inboxA, routing_local_part: 'x-birch', public_address: null, enabled: true }))) === 403);
    check('permissions: an agent never manages them', (await failsWith(() => inboxSettings.addProjectAddress(person(ids.planner, 'agent', ['*']), globex,
      { inbox_id: ids.inboxA, routing_local_part: 'x-agent', public_address: null, enabled: true }))) === 403);
    const byContacts = await inboxSettings.addProjectAddress(contactsManager, globex, { inbox_id: ids.inboxB, routing_local_part: 'globex-billing', public_address: null, enabled: true });
    check('permissions: contacts.manage on the project manages them; an address on another project is 404',
      byContacts.inbox_id === ids.inboxB && (await failsWith(() => inboxSettings.updateProjectAddress(manage, ids.birch, address.id, { enabled: false }))) === 404, byContacts);
    const listedAddresses = await inboxSettings.listProjectAddresses(manage, globex);
    check('project address: the list carries the relay domain and the inboxes to choose from', listedAddresses.relay_domain === RELAY
      && listedAddresses.addresses.length === 3 && listedAddresses.inboxes.some((i) => i.id === ids.inboxB), listedAddresses);
    const countedSettings = await inboxSettings.listInboxSettings(manage);
    check('settings: each inbox counts the project addresses that route to it', countedSettings.inboxes.find((i) => i.id === ids.inboxA)?.project_address_count === 2
      && countedSettings.inboxes.find((i) => i.id === ids.inboxB)?.project_address_count === 1);

    // Your addresses: one list, with or without a project, and whose it is.
    const companyAddress = await inboxSettings.addYourAddress(manage, { address: 'Hello@Agency.example', project_id: null, owner_member_id: null });
    check('your addresses: one with no project keeps no relay address and belongs to the company',
      companyAddress.address === 'hello@agency.example' && companyAddress.project_id === null && companyAddress.routing_address === null
      && companyAddress.owner_member_id === null, companyAddress);
    const ownerAddress = await inboxSettings.addYourAddress(manage, { address: 'morgan@agency.example', project_id: null, owner_member_id: ids.owner });
    check('your addresses: an address can be a person\'s', ownerAddress.owner_member_id === ids.owner, ownerAddress);
    check('your addresses: the same address twice, or the inbox\'s own, is 409',
      (await failsWith(() => inboxSettings.addYourAddress(manage, { address: 'hello@agency.example', project_id: null, owner_member_id: null }))) === 409
      && (await failsWith(() => inboxSettings.addYourAddress(manage, { address: 'planner@agency.example', project_id: null, owner_member_id: null }))) === 409);
    check('your addresses: only inbox managers see or change the list',
      (await failsWith(() => inboxSettings.listYourAddresses(projectReader))) === 403
      && (await failsWith(() => inboxSettings.addYourAddress(projectReader, { address: 'x@agency.example', project_id: null, owner_member_id: null }))) === 403);
    const yourList = await inboxSettings.listYourAddresses(manage);
    check('your addresses: the list holds project addresses and the rest, and says where the rest forward',
      yourList.addresses.some((a) => a.id === address.id && a.project_id === globex) && yourList.addresses.some((a) => a.id === companyAddress.id)
      && yourList.inboxes.some((i) => i.id === ids.inboxA && i.routing_address === `planner@${RELAY}`) && yourList.unlisted.length === 0, yourList);
    const givenProject = await inboxSettings.updateYourAddress(manage, companyAddress.id, { project_id: ids.birch });
    check('your addresses: giving one a project gives it a relay address of its own', givenProject.routing_address === `hello@${RELAY}` && givenProject.project_id === ids.birch, givenProject);
    await inboxSettings.removeYourAddress(manage, companyAddress.id);
    check('your addresses: removed', !(await inboxSettings.listYourAddresses(manage)).addresses.some((a) => a.id === companyAddress.id));
    // Mail written to one of your addresses, arriving through the inbox, reads as written to you.
    await sendRaw('re_your_address', { from: 'Dana Wu <dana@acme-roofing.example>', to: 'morgan@agency.example', subject: 'Seminar banner', id: 'your-address@acme-roofing.example' },
      ['morgan@agency.example'], [`planner@${RELAY}`]);
    const [toYou] = await messageBy('your-address@acme-roofing.example');
    check('your addresses: mail to one of them is direct, not blind-copied', toYou?.delivery === 'direct', toYou?.delivery);
    // A plus tag is the same address: To or Cc morgan+demo@ is mail written to morgan@.
    await sendRaw('re_your_address_tag', { from: 'Dana Wu <dana@acme-roofing.example>', to: 'Morgan <Morgan+Demo@agency.example>', subject: 'Signature request', id: 'your-address-tag@acme-roofing.example' },
      ['morgan+demo@agency.example'], [`planner@${RELAY}`]);
    await sendRaw('re_your_address_tag_cc', { from: 'Dana Wu <dana@acme-roofing.example>', to: 'Lee <lee@acme-roofing.example>', cc: 'morgan+demo@agency.example', subject: 'Signature request copy', id: 'your-address-tag-cc@acme-roofing.example' },
      ['morgan+demo@agency.example'], [`planner@${RELAY}`]);
    await sendRaw('re_your_address_tag_bcc', { from: 'Dana Wu <dana@acme-roofing.example>', to: 'Lee <lee@acme-roofing.example>', subject: 'Signature request blind', id: 'your-address-tag-bcc@acme-roofing.example' },
      ['morgan+demo@agency.example'], [`planner@${RELAY}`]);
    const tagDelivery = await Promise.all(['your-address-tag', 'your-address-tag-cc', 'your-address-tag-bcc']
      .map(async (key) => (await messageBy(`${key}@acme-roofing.example`))[0]?.delivery));
    check('your addresses: a plus tag in To is direct, in Cc is cc, in neither is bcc', JSON.stringify(tagDelivery) === '["direct","cc","bcc"]', tagDelivery);
    // Gone again, so the rest of the run (and the API snapshot) never sees them.
    const tagThreads = (await rows(db, "SELECT thread_id FROM pm.messages WHERE internet_message_id LIKE 'your-address-tag%'")).map((row) => row.thread_id);
    await db.query("DELETE FROM pm.messages WHERE internet_message_id LIKE 'your-address-tag%'");
    await db.query('DELETE FROM pm.conversations WHERE id = ANY($1)', [tagThreads]);
    const [stamped] = await rows(db, 'SELECT last_received_at FROM pm.endpoints WHERE id = $1', [ownerAddress.id]);
    check('your addresses: one with no relay of its own knows its last email', !!stamped?.last_received_at, stamped);
    // Unlisted: an address on your own domain is suggested; a client's staff never are, even
    // when one of your project addresses sits on the client's domain.
    const clientMailbox = await inboxSettings.addYourAddress(manage, { address: 'morgan@acme-roofing.example', project_id: ids.birch, owner_member_id: ids.owner });
    await sendRaw('re_unlisted', { from: 'Dana Wu <dana@acme-roofing.example>', to: 'accounts@agency.example, ops@acme-roofing.example', subject: 'Invoice question', id: 'unlisted@acme-roofing.example' },
      ['accounts@agency.example'], [`planner@${RELAY}`]);
    const reviewed = async () => (await inboxSettings.listYourAddresses(manage, { review: true })).unlisted.flatMap((row) => row.addresses.map((a) => a.address));
    const onGmail = await inboxSettings.addYourAddress(manage, { address: 'morgan.personal@gmail.com', project_id: null, owner_member_id: ids.owner });
    await sendRaw('re_public_domain', { from: 'Dana Wu <dana@acme-roofing.example>', to: 'morgan.personal@gmail.com, someone.else@gmail.com', subject: 'Personal', id: 'public-domain@acme-roofing.example' },
      ['morgan.personal@gmail.com'], [`planner@${RELAY}`]);
    const suggested = await reviewed();
    const reviewRows = (await inboxSettings.listYourAddresses(manage, { review: true })).unlisted.flatMap((row) => row.addresses);
    check('your addresses: a public mail domain is never scanned, and a suggestion names the inbox its mail arrived at',
      !suggested.includes('someone.else@gmail.com') && reviewRows.find((a) => a.address === 'accounts@agency.example')?.inbox_id === ids.inboxA, reviewRows);
    await inboxSettings.removeYourAddress(manage, onGmail.id);
    check('your addresses: unlisted ones on your own domain are suggested, a client\'s staff are not',
      suggested.includes('accounts@agency.example') && !suggested.includes('ops@acme-roofing.example'),
      suggested);
    await inboxSettings.removeYourAddress(manage, clientMailbox.id);
    // Not yours: dismissed, never suggested again; a removed address is not suggested again either.
    await inboxSettings.ignoreAddress(manage, 'accounts@agency.example');
    check('your addresses: a dismissed address is not suggested again', !(await reviewed()).includes('accounts@agency.example'));
    // A domain of yours: every address on it is yours, listed or not.
    const ownDomain = await inboxSettings.addOwnDomain(manage, '@Agency.example');
    await sendRaw('re_own_domain', { from: 'Dana Wu <dana@acme-roofing.example>', to: 'anything@agency.example', subject: 'Domain catch-all', id: 'own-domain@acme-roofing.example' },
      ['anything@agency.example'], [`planner@${RELAY}`]);
    const [toDomain] = await messageBy('own-domain@acme-roofing.example');
    check('your domains: mail to any address on one is direct', ownDomain.domain === 'agency.example' && toDomain?.delivery === 'direct', [ownDomain, toDomain?.delivery]);
    check('your domains: twice is 409, a public mail domain or a client\'s domain is refused',
      (await failsWith(() => inboxSettings.addOwnDomain(manage, 'agency.example'))) === 409
      && (await failsWith(() => inboxSettings.addOwnDomain(manage, 'gmail.com'))) === 422
      && (await failsWith(() => inboxSettings.addOwnDomain(manage, 'birchpartners.example'))) === 409);
    await inboxSettings.removeOwnDomain(manage, ownDomain.id);
    // Two addresses with the same local part can both have a project: the second relay steps aside.
    const helloOne = await inboxSettings.addYourAddress(manage, { address: 'hello@agency.example', project_id: ids.birch, owner_member_id: null });
    const helloTwo = await inboxSettings.addYourAddress(manage, { address: 'hello@birchpartners.example', project_id: ids.birch, owner_member_id: null, inbox_id: ids.inboxB });
    check('your addresses: a taken relay name gets a short suffix; an address can deliver to another inbox',
      helloOne.routing_address === `hello@${RELAY}` && /^hello-[0-9a-f]{4}@/.test(helloTwo.routing_address ?? '') && helloTwo.inbox_id === ids.inboxB, [helloOne, helloTwo]);
    const unfiled = await inboxSettings.updateYourAddress(manage, helloOne.id, { project_id: null });
    check('your addresses: taking the project away keeps its relay address, so mail still arrives', unfiled.routing_address === `hello@${RELAY}` && unfiled.project_id === null, unfiled);
    await inboxSettings.removeYourAddress(manage, helloOne.id);
    await inboxSettings.removeYourAddress(manage, helloTwo.id);

    // Ingestion: a new thread is filed on the project, ahead of the mapping.
    const viaForwarder = await sendRaw('re_pa_new', { from: 'Dana Wu <dana@acme-roofing.example>', to: 'globex@agency.example', subject: 'Rebrand kickoff notes', id: 'pa-new@acme-roofing.example' },
      ['globex@agency.example'], [`GLOBEX@${RELAY.toUpperCase()}`]);
    const filed = await threadOf('pa-new@acme-roofing.example');
    const filedCandidates = await rows(db, 'SELECT project_id FROM pm.message_candidates WHERE message_id=$1', [filed.message.id]);
    check('ingest: a forwarded email to a project address lands in its inbox, the new thread filed as address',
      viaForwarder.status === 200 && filed.message.inbox_id === ids.inboxA && filed.thread.project_id === globex
      && filed.thread.project_source === 'address' && filed.thread.project_address_id === address.id && filed.message.status === 'new', [viaForwarder.body, filed.thread]);
    check('ingest: the contact mapping still records its candidates but does not override the address', filedCandidates.length === 2, filedCandidates);
    const filedRecipients = await rows(db, "SELECT address FROM pm.participants WHERE message_id=$1 AND kind='to'", [filed.message.id]);
    check('ingest: the project\'s public address is ours, never offered as a sender to remember',
      filedRecipients.some((r) => r.address === 'globex@agency.example') && !(await inbox.threadDetail(owner, filed.thread.id)).senders.some((x) => x.address === 'globex@agency.example'));
    const filedDetail = await inbox.threadDetail(owner, filed.thread.id);
    check('inbox ui: the thread shows the address source and the address it came through',
      filedDetail.project?.source === 'address' && filedDetail.project.address === 'globex@agency.example' && filedDetail.project.id === globex, filedDetail.project);
    const [heard] = await rows(db, 'SELECT last_received_at, updated_at FROM pm.endpoints WHERE id=$1', [address.id]);
    const listedHeard = (await inboxSettings.listProjectAddresses(manage, globex)).addresses.find((row) => row.id === address.id);
    check('project address: mail through it stamps last_received_at (not updated_at); the list returns it',
      !!heard.last_received_at && heard.updated_at < heard.last_received_at && !!listedHeard?.last_received_at, [heard, listedHeard]);
    check('project address: an address nothing came through has none', (await inboxSettings.listProjectAddresses(manage, globex)).addresses.find((row) => row.id === fromPublic.id)?.last_received_at === null);

    // A reply on a thread with a project keeps it.
    await db.query('UPDATE pm.endpoints SET last_received_at = NULL WHERE id=$1', [address.id]);
    await sendRaw('re_pa_reply', { from: 'Dana Wu <dana@acme-roofing.example>', to: 'globex@agency.example', subject: 'Re: Homepage banner', id: 'pa-reply@acme-roofing.example', inReplyTo: 'orig-1@agency.example' },
      [`globex@${RELAY}`]);
    const replied = await threadOf('pa-reply@acme-roofing.example');
    check('ingest: a reply through a project address keeps the thread\'s project', replied.thread.id === orig.thread_id
      && replied.thread.project_id === ids.acme && replied.thread.project_source === 'inferred' && replied.thread.project_address_id === null, replied.thread);
    check('project address: a reply that came through it stamps it too, though it set no project',
      !!(await rows(db, 'SELECT last_received_at FROM pm.endpoints WHERE id=$1', [address.id]))[0].last_received_at);

    // Archived or completed projects still take their address's mail.
    const oldAddress = await inboxSettings.addProjectAddress(manage, shelved, { inbox_id: ids.inboxA, routing_local_part: 'oldco', public_address: null, enabled: true });
    await sendRaw('re_pa_shelved', { from: 'Kim <kim@oldco.example>', to: `oldco@${RELAY}`, subject: 'Are you still there?', id: 'pa-shelved@oldco.example' }, [`oldco@${RELAY}`]);
    const shelvedThread = await threadOf('pa-shelved@oldco.example');
    check('ingest: a completed, archived project is still filed through its address', shelvedThread.thread.project_id === shelved && shelvedThread.thread.project_source === 'address', shelvedThread.thread);

    // Off, or its inbox off: unknown, nothing stored.
    await inboxSettings.updateProjectAddress(manage, globex, address.id, { enabled: false });
    const offMail = await sendRaw('re_pa_off', { from: 'Kim <kim@oldco.example>', to: 'globex@agency.example', subject: 'Off address', id: 'pa-off@oldco.example' }, ['globex@agency.example'], [`globex@${RELAY}`]);
    check('ingest: a disabled project address is unknown: dropped, nothing stored', offMail.body.reason === 'no_inbox' && (await messageBy('pa-off@oldco.example')).length === 0, offMail.body);
    await inboxSettings.updateProjectAddress(manage, globex, address.id, { enabled: true });
    await db.query('UPDATE pm.inboxes SET enabled = false WHERE id=$1', [ids.inboxB]);
    const inboxOff = await sendRaw('re_pa_inbox_off', { from: 'Kim <kim@oldco.example>', to: `globex-billing@${RELAY}`, subject: 'Inbox off', id: 'pa-inbox-off@oldco.example' }, [`globex-billing@${RELAY}`]);
    check('ingest: an address whose inbox is disabled is unknown too', inboxOff.body.reason === 'no_inbox' && (await messageBy('pa-inbox-off@oldco.example')).length === 0, inboxOff.body);
    await db.query('UPDATE pm.inboxes SET enabled = true WHERE id=$1', [ids.inboxB]);

    // Several addresses: the first in recipient order decides each inbox's project.
    const birchWeb = await inboxSettings.addProjectAddress(manage, ids.birch, { inbox_id: ids.inboxA, routing_local_part: 'birch-web', public_address: null, enabled: true });
    await sendRaw('re_pa_two_a', { from: 'Kim <kim@oldco.example>', to: 'x@agency.example', subject: 'Two addresses A', id: 'pa-two-a@oldco.example' },
      [`planner@${RELAY}`, `birch-web@${RELAY}`, `globex@${RELAY}`]);
    await sendRaw('re_pa_two_b', { from: 'Kim <kim@oldco.example>', to: 'x@agency.example', subject: 'Two addresses B', id: 'pa-two-b@oldco.example' },
      [`globex@${RELAY}`, `birch-web@${RELAY}`]);
    const twoA = await messageBy('pa-two-a@oldco.example');
    const twoB = await messageBy('pa-two-b@oldco.example');
    const projectOfThread = async (threadId: string) => (await rows(db, 'SELECT project_id, project_address_id FROM pm.conversations WHERE id=$1', [threadId]))[0];
    const twoAThread = twoA[0] ? await projectOfThread(twoA[0].thread_id) : null;
    const twoBThread = twoB[0] ? await projectOfThread(twoB[0].thread_id) : null;
    check('routing: two project addresses on one inbox: one copy, the first in recipient order sets the project; the inbox address never outranks one',
      twoA.length === 1 && twoAThread?.project_id === ids.birch && twoAThread.project_address_id === birchWeb.id
      && twoB.length === 1 && twoBThread?.project_id === globex && twoBThread.project_address_id === address.id, [twoAThread, twoBThread]);
    await sendRaw('re_pa_cross', { from: 'Kim <kim@oldco.example>', to: 'x@agency.example', subject: 'Across inboxes', id: 'pa-cross@oldco.example' },
      [`birch-web@${RELAY}`, `globex-billing@${RELAY}`]);
    const cross = await messageBy('pa-cross@oldco.example');
    const crossProjects = await Promise.all(cross.map(async (m) => [m.inbox_id, (await projectOfThread(m.thread_id)).project_id]));
    check('routing: project addresses on two inboxes deliver a copy to each, each with its own project', cross.length === 2
      && crossProjects.some(([inboxId, projectId]) => inboxId === ids.inboxA && projectId === ids.birch)
      && crossProjects.some(([inboxId, projectId]) => inboxId === ids.inboxB && projectId === globex), crossProjects);

    // Every inbox rule still applies: the verification code, auto-mail.
    await db.query('UPDATE pm.inboxes SET verified_at = NULL WHERE id=$1', [ids.inboxA]);
    const verifiedVia = await sendRaw('re_pa_verify', { from: 'Sam Owner <owner@agency.example>', to: 'globex@agency.example', subject: 'Check VM-7K2Q', id: 'pa-verify@agency.example' }, [`globex@${RELAY}`]);
    await db.query('UPDATE pm.endpoints SET public_address = $2 WHERE id=$1', [birchWeb.id, 'birch@agency.example']);
    check('project address: a new public or routing address waits for its first email again',
      (await rows(db, 'SELECT last_received_at FROM pm.endpoints WHERE id=$1', [birchWeb.id]))[0].last_received_at === null);
    check('rules: the inbox verification code through a project address verifies and stores nothing', verifiedVia.body.inboxes?.[0]?.outcome === 'verified'
      && !!(await rows(db, 'SELECT verified_at FROM pm.inboxes WHERE id=$1', [ids.inboxA]))[0].verified_at && (await messageBy('pa-verify@agency.example')).length === 0, verifiedVia.body);
    await add('newsletter.eml', 're_pa_news', { deliveredTo: [`globex@${RELAY}`], messageId: '<pa-news@acme-supplies.example>' });
    await deliver('re_pa_news');
    const [paNews] = await messageBy('pa-news@acme-supplies.example');
    check('rules: auto-mail through a project address is still ignored', paNews?.status === 'ignored', paNews);

    // The agent sees the source and the address; inference cannot override it.
    const paDetail = await api(detail.GET, 'GET', `/api/v1/inbound-emails/${filed.message.id}`, keys.planner, { id: filed.message.id });
    check('agent api: detail shows source address and the address it came through', paDetail.status === 200 && paDetail.body.data.project?.id === globex
      && paDetail.body.data.project.source === 'address' && paDetail.body.data.project.address?.routing_address === `globex@${RELAY}`
      && paDetail.body.data.project.address.public_address === 'globex@agency.example', paDetail.body.data?.project);
    const paList = await api(list.GET, 'GET', `/api/v1/inbound-emails?project_id=${globex}`, keys.planner);
    const paRow = paList.body.data.find((m: Payload) => m.id === filed.message.id);
    check('agent api: the list shows the same project, source and address', paRow?.project?.source === 'address' && paRow.project.address?.id === address.id
      && paList.body.data.every((m: Payload) => m.project?.id === globex), paRow);
    const orderList = await api(list.GET, 'GET', `/api/v1/inbound-emails?project_id=${ids.acme}`, keys.planner);
    check('agent api: other sources carry address null', orderList.body.data.length > 0 && orderList.body.data.every((m: Payload) => m.project.address === null), orderList.body.data.map((m: Payload) => m.project));
    const inferOver = await triageOf(filed.message.id, { outcome: 'task', urgent: false, summary: 'Kickoff notes', project_id: ids.acme });
    check('triage: a candidate project joins an address thread, and the address project stays its strongest', inferOver.status === 201
      && inferOver.body.data.thread.project_id === globex && inferOver.body.data.thread.project_source === 'address'
      && inferOver.body.data.thread.projects.length === 2, inferOver.body);
    const sameProject = await triageOf(filed.message.id, { outcome: 'no_action', urgent: false, summary: 'Kickoff notes', project_id: globex });
    const [afterTriage] = await rows(db, 'SELECT project_id, project_source, project_address_id FROM pm.conversations WHERE id=$1', [filed.thread.id]);
    check('triage: naming the address project is accepted and leaves the source as address', sameProject.status === 201
      && sameProject.body.data.thread.project_source === 'address' && afterTriage.project_source === 'address' && afterTriage.project_address_id === address.id, [sameProject.body, afterTriage]);

    // Deleting an address keeps what it filed; a person can still move a thread.
    await inboxSettings.removeProjectAddress(manage, globex, fromPublic.id);
    check('project address: deleted, and deleting again is 404', (await failsWith(() => inboxSettings.removeProjectAddress(manage, globex, fromPublic.id))) === 404);
    await inboxSettings.removeProjectAddress(manage, shelved, oldAddress.id);
    const [keptShelved] = await rows(db, 'SELECT project_id, project_source, project_address_id FROM pm.conversations WHERE id=$1', [shelvedThread.thread.id]);
    check('project address: a deleted address leaves its threads on the project, without the address', keptShelved.project_id === shelved
      && keptShelved.project_source === 'address' && keptShelved.project_address_id === null, keptShelved);
    await inbox.setThreadProject(owner, filed.thread.id, { project_id: ids.birch });
    const [movedByPerson] = await rows(db, 'SELECT project_id, project_source, project_address_id FROM pm.conversations WHERE id=$1', [filed.thread.id]);
    check('inbox ui: a person moving the thread sets person and drops the address', movedByPerson.project_id === ids.birch && movedByPerson.project_source === 'person' && movedByPerson.project_address_id === null, movedByPerson);
    let pairRefused = '';
    try { await db.query("UPDATE pm.conversations SET project_address_id = $1, project_source = 'mapped' WHERE id = $2", [address.id, filed.thread.id]); } catch (error) { pairRefused = (error as Error).message; }
    const [stillClear] = await rows(db, 'SELECT project_address_id FROM pm.conversations WHERE id=$1', [filed.thread.id]);
    check('threads: only an address source carries an address', pairRefused === '' && stillClear.project_address_id === null, [pairRefused, stillClear]);

    // A deleted project leaves the thread unassigned, cleanly.
    await db.query('DELETE FROM projects WHERE id=$1', [ids.other]);
    const [orphaned] = await rows(db, 'SELECT project_id, project_source FROM pm.conversations WHERE id=$1', [htmlOnly.thread_id]);
    check('threads: a deleted project clears project and source', orphaned.project_id === null && orphaned.project_source === null, orphaned);

    // ---- Inbox UI review fixes: read only without triage, no names from unreachable projects ----
    // (Appended block; keep it self-contained.)
    {
      const viewOnly = person(readerId, 'member', ['inbound_email.read', 'projects.read'], [ids.acme]);
      const triager = person(readerId, 'member', ['inbound_email.read', 'inbound_email.triage', 'projects.read'], [ids.acme]);
      const inboxManager = person(readerId, 'member', ['inbound_email.manage', 'projects.read'], [ids.acme]);
      const stateOf = async () => JSON.stringify([
        await rows(db, 'SELECT id, status, reviewed_at FROM pm.messages WHERE thread_id=$1 ORDER BY id', [orig.thread_id]),
        await rows(db, 'SELECT project_id, project_source FROM pm.conversations WHERE id=$1', [orig.thread_id]),
      ]);
      const untouched = await stateOf();
      const refused = [
        await failsWith(() => inbox.setThreadProject(viewOnly, orig.thread_id, { project_id: ids.acme })),
        await failsWith(() => inbox.markThreadHandled(viewOnly, orig.thread_id)),
        await failsWith(() => inbox.sendBackToAgent(viewOnly, orig.thread_id, null)),
      ];
      check('read only: viewing the inbox cannot set a project, mark handled or send back (403), and changes nothing',
        refused.every((status) => status === 403) && (await stateOf()) === untouched, refused);
      check('read only: viewing still reads the list and the thread', (await inbox.listThreads(viewOnly, allThreads)).total > 0
        && (await inbox.threadDetail(viewOnly, orig.thread_id)).id === orig.thread_id);

      const handledByTriager = await inbox.markThreadHandled(triager, orig.thread_id);
      const sentBackByTriager = await inbox.sendBackToAgent(triager, orig.thread_id, null);
      check('triage: inbound_email.triage marks handled and sends back', typeof handledByTriager.handled === 'number'
        && typeof sentBackByTriager.message_id === 'string', [handledByTriager, sentBackByTriager]);
      check('triage: inbound_email.manage acts too', typeof (await inbox.markThreadHandled(inboxManager, orig.thread_id)).handled === 'number');
      check('triage: a project outside reach is still 403; one in reach is set by a person',
        (await failsWith(() => inbox.setThreadProject(triager, orig.thread_id, { project_id: ids.birch }))) === 403
        && (await inbox.setThreadProject(triager, orig.thread_id, { project_id: ids.acme })).project.source === 'person');

      // Names: a task in a project the member cannot open, linked to a readable thread.
      const birchTask = await taskIn(ids.birch, 'Birch-only task title', null, ids.owner);
      await asService(db, () => db.query("INSERT INTO pm.task_links(message_id, task_id, relation, linked_by) VALUES ($1,$2,'updated',$3)", [reply.id, birchTask, ids.owner]));
      const linksOf = (d: Awaited<ReturnType<typeof inbox.threadDetail>>) => d.messages.flatMap((m) => m.linked_tasks);
      const hiddenDetail = await inbox.threadDetail(viewOnly, orig.thread_id);
      const ownerDetail = await inbox.threadDetail(owner, orig.thread_id);
      const hiddenLink = linksOf(hiddenDetail).find((l) => l.task_id === birchTask);
      const ownerLink = linksOf(ownerDetail).find((l) => l.task_id === birchTask);
      check('names: a linked task in an unreachable project keeps its ids but not its title or status; the owner sees both',
        hiddenLink?.title === null && hiddenLink.status === null && hiddenLink.project_id === ids.birch
        && ownerLink?.title === 'Birch-only task title' && !!ownerLink.status, [hiddenLink, ownerLink]);
      check('names: a linked task in reach keeps its title', !!linksOf(hiddenDetail).find((l) => l.task_id === acmeTask)?.title, linksOf(hiddenDetail));
      const hiddenCandidates = Object.fromEntries(hiddenDetail.candidates.map((c) => [c.project_id, c.name]));
      check('names: a candidate project out of reach has no name; one in reach does',
        hiddenCandidates[ids.acme2] === null && hiddenCandidates[ids.acme] === 'Acme Roofing', hiddenDetail.candidates);
      check('names: the json carries no unreachable name', !JSON.stringify(hiddenDetail).includes('Birch-only task title')
        && !JSON.stringify(hiddenDetail).includes('Acme Gutters LLC'));

      const elsewhere = await inbox.threadDetail(viewOnly, filed.thread.id);
      check('names: a thread on an unreachable project shows a neutral label, not the name', elsewhere.project?.id === ids.birch
        && elsewhere.project.name === inbox.OTHER_PROJECT_LABEL && (await inbox.threadDetail(owner, filed.thread.id)).project?.name === 'Birch Partners', elsewhere.project);
      const viewOnlyList = await inbox.listThreads(viewOnly, allThreads);
      check('names: the list labels it the same way', viewOnlyList.threads.find((t) => t.id === filed.thread.id)?.project?.name === inbox.OTHER_PROJECT_LABEL,
        viewOnlyList.threads.find((t) => t.id === filed.thread.id));
      const byName = { ...allThreads, search: 'birch partners' };
      check('names: search never matches an unreachable project name', (await inbox.listThreads(owner, byName)).threads.some((t) => t.id === filed.thread.id)
        && !(await inbox.listThreads(viewOnly, byName)).threads.some((t) => t.id === filed.thread.id));
    }

    // ---- Client email addresses (pm.client_addresses, reason 'sender') ----
    // (Appended block; keep it self-contained.)
    {
      const bobA = randomUUID();
      const bobB = randomUUID();
      const bobC = randomUUID();
      const carol = randomUUID();
      const cora = randomUUID();
      await db.query("INSERT INTO projects(id, name) VALUES ($1,'Bob Plumbing'),($2,'Bob Side Gig'),($3,'Bob Desk')", [bobA, bobB, bobC]);

      // Settings: a public webmail address is accepted, lowercased; duplicates and bad input refused.
      const bob = await inboxSettings.addClientSender(manage, bobA, ' Bob.Smith@GMAIL.com ');
      check('senders: a gmail address is accepted, lowercased, as a removable manual row', bob.address === 'bob.smith@gmail.com'
        && bob.source === 'manual' && !!bob.id && bob.contact_name === null, bob);
      const dupe = await statusOfFailure(() => inboxSettings.addClientSender(manage, bobA, 'BOB.SMITH@gmail.com'));
      check('senders: a duplicate on the project is 409, case-insensitively', dupe.status === 409 && /already on this project/.test(dupe.message), dupe);
      check('senders: a non-address is 422; one of our own addresses (inbox, teammate) is 422',
        (await failsWith(() => inboxSettings.addClientSender(manage, bobA, 'bob at gmail'))) === 422
        && (await failsWith(() => inboxSettings.addClientSender(manage, bobA, 'Planner@Agency.example'))) === 422
        && (await failsWith(() => inboxSettings.addClientSender(manage, bobA, 'owner@agency.example'))) === 422);
      check('senders: an empty body is 422 at the route', (await failsWith(async () => {
        const { readBody } = await import('../src/lib/communications/inbox-route');
        const { clientSenderSchema } = await import('../src/lib/communications/schemas');
        await readBody(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ address: '' }) }), clientSenderSchema);
      })) === 422);
      check('senders: the database refuses a mixed-case or invalid address and a duplicate',
        /check/i.test(await refusedBy("INSERT INTO pm.client_addresses(project_id, address) VALUES ($1,'Bob@x.example')", [bobA]))
        && /check/i.test(await refusedBy("INSERT INTO pm.client_addresses(project_id, address) VALUES ($1,'nope')", [bobA]))
        && /email_client_addresses_project_address_key/.test(await refusedBy("INSERT INTO pm.client_addresses(project_id, address) VALUES ($1,'bob.smith@gmail.com')", [bobA])));

      // Permissions: the same people as client email domains.
      const senderReader = person(readerId, 'member', ['inbound_email.read', 'projects.read'], [bobA]);
      const senderManager = person(readerId, 'member', ['contacts.manage', 'projects.read'], [bobA]);
      check('senders permissions: a reader lists but cannot add or remove',
        (await inboxSettings.listClientSenders(senderReader, bobA)).addresses.some((r) => r.id === bob.id)
        && (await failsWith(() => inboxSettings.addClientSender(senderReader, bobA, 'x@gmail.com'))) === 403
        && (await failsWith(() => inboxSettings.removeClientSender(senderReader, bobA, bob.id as string))) === 403);
      check('senders permissions: no contacts or inbox permission is 403; a project outside reach is 403; an agent never manages',
        (await failsWith(() => inboxSettings.listClientSenders(outsider, bobA))) === 403
        && (await failsWith(() => inboxSettings.listClientSenders(senderReader, bobB))) === 403
        && (await failsWith(() => inboxSettings.addClientSender(senderManager, bobB, 'x@gmail.com'))) === 403
        && (await failsWith(() => inboxSettings.addClientSender(person(ids.planner, 'agent', ['*']), bobA, 'x@gmail.com'))) === 403);
      const byManager = await inboxSettings.addClientSender(senderManager, bobA, 'temp@gmail.com');
      await inboxSettings.removeClientSender(senderManager, bobA, byManager.id as string);
      check('senders permissions: contacts.manage on the project adds and removes; removing again is 404; another project\'s row is 404',
        (await failsWith(() => inboxSettings.removeClientSender(manage, bobA, byManager.id as string))) === 404
        && (await failsWith(() => inboxSettings.removeClientSender(manage, bobB, bob.id as string))) === 404);

      // RLS mirrors pm.client_domains.
      const rlsMember = randomUUID();
      const rlsAuth = randomUUID();
      await db.query("INSERT INTO team_members(id, auth_user_id, name, role) VALUES ($1,$2,'Rita','rls_test')", [rlsMember, rlsAuth]);
      await db.query('INSERT INTO project_members(project_id, member_id) VALUES ($1,$2)', [bobA, rlsMember]);
      for (const key of ['projects.read', 'inbound_email.read'])
        await db.query("INSERT INTO team_member_permissions(member_id, permission_key, access_channel, effect) VALUES ($1,$2,'app','allow')", [rlsMember, key]);
      await db.query('INSERT INTO pm.client_addresses(project_id, address) VALUES ($1,$2)', [bobB, 'bob.smith@gmail.com']);
      const rlsSeen = await asPerson(db, rlsAuth, () => rows(db, 'SELECT project_id FROM pm.client_addresses'));
      const rlsInsert = async (projectId: string) => {
        try { await asPerson(db, rlsAuth, () => db.query("INSERT INTO pm.client_addresses(project_id, address) VALUES ($1,'rls@gmail.com')", [projectId])); return ''; }
        catch (error) { return (error as Error).message; }
      };
      const readOnlyInsert = await rlsInsert(bobA);
      await db.query("INSERT INTO team_member_permissions(member_id, permission_key, access_channel, effect) VALUES ($1,'contacts.manage','app','allow')", [rlsMember]);
      const managedInsert = await rlsInsert(bobA);
      const otherProjectInsert = await rlsInsert(bobB);
      check('senders rls: a reader sees only reachable projects\' rows and cannot write; a manager writes only where the project is reachable',
        rlsSeen.length === 1 && rlsSeen[0].project_id === bobA && /row-level security/.test(readOnlyInsert)
        && managedInsert === '' && /row-level security/.test(otherProjectInsert), { rlsSeen, readOnlyInsert, managedInsert, otherProjectInsert });
      await db.query("DELETE FROM pm.client_addresses WHERE address = 'rls@gmail.com'");

      // Ingestion: one project maps (reason sender), case-insensitively.
      await db.query('DELETE FROM pm.client_addresses WHERE project_id = $1', [bobB]);
      await sendRaw('re_cs_one', { from: 'Bob Smith <BOB.SMITH@GMAIL.COM>', to: 'planner@agency.example', subject: 'Leaky tap quote', id: 'cs-one@gmail.example' }, [`planner@${RELAY}`]);
      const one = await threadOf('cs-one@gmail.example');
      const oneCandidates = await rows(db, 'SELECT project_id, reason FROM pm.message_candidates WHERE message_id=$1', [one.message.id]);
      check('senders ingest: mail from a client email address maps the thread (mapped, reason sender)', one.thread.project_id === bobA
        && one.thread.project_source === 'mapped' && oneCandidates.length === 1 && oneCandidates[0].reason === 'sender' && oneCandidates[0].project_id === bobA,
        [one.thread, oneCandidates]);
      const oneDetail = await inbox.threadDetail(owner, one.thread.id);
      check('senders ingest: the thread lists the candidate with reason sender', oneDetail.candidates.some((c) => c.project_id === bobA && c.reasons.includes('sender')), oneDetail.candidates);

      // One sender on two projects: two candidates, no auto-map.
      await inboxSettings.addClientSender(manage, bobB, 'bob.smith@gmail.com');
      await sendRaw('re_cs_two', { from: 'bob.smith@gmail.com', to: 'planner@agency.example', subject: 'Side gig invoice', id: 'cs-two@gmail.example' }, [`planner@${RELAY}`]);
      const two = await threadOf('cs-two@gmail.example');
      const twoCandidates = await rows(db, 'SELECT project_id, reason FROM pm.message_candidates WHERE message_id=$1 ORDER BY project_id', [two.message.id]);
      check('senders ingest: one sender on two projects yields two candidates and leaves the project open', two.thread.project_id === null
        && twoCandidates.length === 2 && twoCandidates.every((c) => c.reason === 'sender') && new Set(twoCandidates.map((c) => c.project_id)).size === 2,
        [two.thread, twoCandidates]);

      // A project address still outranks the sender match.
      const desk = await inboxSettings.addProjectAddress(manage, bobC, { inbox_id: ids.inboxA, routing_local_part: 'bob-desk', public_address: null, enabled: true });
      await sendRaw('re_cs_desk', { from: 'bob.smith@gmail.com', to: `bob-desk@${RELAY}`, subject: 'Through the desk', id: 'cs-desk@gmail.example' }, [`bob-desk@${RELAY}`]);
      const viaDesk = await threadOf('cs-desk@gmail.example');
      check('senders ingest: a project address outranks a sender match', viaDesk.thread.project_id === bobC && viaDesk.thread.project_source === 'address'
        && viaDesk.thread.project_address_id === desk.id, viaDesk.thread);

      // The list: contact addresses (named, tagged, not removable) and manual rows, merged.
      await db.query("INSERT INTO contacts(id, name, email) VALUES ($1,'Carol Ng','carol@carol.example'),($2,'Ann Lee','ann@lee.example')", [carol, cora]);
      await db.query("INSERT INTO contact_emails(contact_id, email) VALUES ($1,'carol.alt@gmail.com')", [carol]);
      await db.query("INSERT INTO pm.client_addresses(project_id, address) VALUES ($1,'carol.alt@gmail.com')", [bobA]);
      await db.query('INSERT INTO project_contacts(project_id, contact_id) VALUES ($1,$2),($1,$3)', [bobA, carol, cora]);
      const listed = await inboxSettings.listClientSenders(manage, bobA);
      check('senders list: contacts first by name (each address once), a manual row on a contact address stays removable, then manual by address',
        JSON.stringify(listed.addresses.map((r) => [r.address, r.source, r.contact_name, !!r.id])) === JSON.stringify([
          ['ann@lee.example', 'contact', 'Ann Lee', false],
          ['carol.alt@gmail.com', 'contact', 'Carol Ng', true],
          ['carol@carol.example', 'contact', 'Carol Ng', false],
          ['bob.smith@gmail.com', 'manual', null, true],
        ]), listed.addresses);
      const namesHidden = await inboxSettings.listClientSenders(senderReader, bobA);
      check('senders list: without contact access the contact addresses show without names or ids',
        namesHidden.addresses.filter((r) => r.source === 'contact').length === 3
        && namesHidden.addresses.every((r) => r.contact_name === null && r.contact_id === null), namesHidden.addresses);
      const onContact = await statusOfFailure(() => inboxSettings.addClientSender(manage, bobA, 'Ann@Lee.example'));
      check('senders: an address of a contact on the project is 409 (it already routes here), not a duplicate row',
        onContact.status === 409 && /already routes here/.test(onContact.message)
        && (await rows(db, "SELECT 1 FROM pm.client_addresses WHERE address = 'ann@lee.example'")).length === 0, onContact);
      const carolRow = listed.addresses.find((r) => r.address === 'carol.alt@gmail.com');
      await inboxSettings.removeClientSender(manage, bobA, carolRow?.id as string);
      const afterRemove = (await inboxSettings.listClientSenders(manage, bobA)).addresses.find((r) => r.address === 'carol.alt@gmail.com');
      check('senders list: removing the manual row of a contact address keeps the contact row', afterRemove?.source === 'contact' && afterRemove.id === null, afterRemove);

      // Remember sender: a project that already has the address counts as remembered; no contact is made for it.
      const bobSender = (await inbox.threadDetail(owner, two.thread.id)).senders.find((s) => s.address === 'bob.smith@gmail.com');
      check('remember: a client email address counts as already mapped', !!bobSender && bobSender.mapped_project_ids.includes(bobA)
        && bobSender.mapped_project_ids.includes(bobB) && bobSender.contact_ids.length === 0, bobSender);
      const remembered = await inbox.setThreadProject(owner, two.thread.id, { project_id: bobA, remember_sender: { address: 'bob.smith@gmail.com', project_ids: [bobA, bobB] } });
      check('remember: every chosen project already had the address, so no contact is created or linked',
        remembered.remembered_sender?.contact_id === null && remembered.remembered_sender.created_contact === false
        && remembered.remembered_sender.linked_project_ids.length === 0
        && (await rows(db, "SELECT 1 FROM contact_emails WHERE email = 'bob.smith@gmail.com'")).length === 0, remembered);
      const rememberedNew = await inbox.setThreadProject(owner, two.thread.id, { project_id: bobA, remember_sender: { address: 'bob.smith@gmail.com', project_ids: [bobA, bobC] } });
      check('remember: a project without it still makes the person a contact there, unchanged', rememberedNew.remembered_sender?.created_contact === true
        && JSON.stringify(rememberedNew.remembered_sender.linked_project_ids) === JSON.stringify([bobC]), rememberedNew);
    }

    // ---- Forwards and copies from the team (routing_basis) -------------------
    // (Appended block; keep it self-contained.) The owner (owner@agency.example,
    // an active person on the team since the Inbox UI block) is the teammate.
    {
      const fwdA = randomUUID();
      const fwdB = randomUUID();
      const fwdDesk = randomUUID();
      const vera = randomUUID();
      const cliff = randomUUID();
      const paul = randomUUID();
      await db.query("INSERT INTO projects(id, name) VALUES ($1,'Vera Studio'),($2,'Cliff Builders'),($3,'Forward Desk')", [fwdA, fwdB, fwdDesk]);
      await db.query("INSERT INTO contacts(id, name, email) VALUES ($1,'Vera Lane','vera@verastudio.example'),($2,'Cliff Hart','cliff@cliffbuilders.example')", [vera, cliff]);
      await db.query('INSERT INTO project_contacts(project_id, contact_id) VALUES ($1,$2),($3,$4)', [fwdA, vera, fwdB, cliff]);
      // A suspended teammate and an agent with a team address are never verified teammates.
      await db.query("INSERT INTO team_members(id, name, email, role, status) VALUES ($1,'Paul','paul@agency.example','member','suspended')", [paul]);
      await db.query("UPDATE team_members SET email = 'planner.agent@agency.example' WHERE id = $1", [ids.planner]);

      type Mail = { from: string; to: string; cc?: string; subject: string; id: string; inReplyTo?: string; body?: string; html?: string; attached?: string };
      const mime = (mail: Mail) => {
        const head = [`From: ${mail.from}`, `To: ${mail.to}`, ...(mail.cc ? [`Cc: ${mail.cc}`] : []), `Subject: ${mail.subject}`,
          'Date: Tue, 06 Oct 2026 09:00:00 -0400', `Message-ID: <${mail.id}>`, ...(mail.inReplyTo ? [`In-Reply-To: <${mail.inReplyTo}>`, `References: <${mail.inReplyTo}>`] : []), 'MIME-Version: 1.0'];
        if (mail.attached) {
          return Buffer.from([...head, 'Content-Type: multipart/mixed; boundary="fwd-b"', '', '--fwd-b', 'Content-Type: text/plain; charset="UTF-8"', '',
            mail.body ?? 'See attached.', '', '--fwd-b', 'Content-Type: message/rfc822', 'Content-Disposition: attachment; filename="original.eml"', '',
            mail.attached, '', '--fwd-b--', ''].join('\r\n'));
        }
        if (mail.html) return Buffer.from([...head, 'Content-Type: text/html; charset="UTF-8"', '', mail.html, ''].join('\r\n'));
        return Buffer.from([...head, 'Content-Type: text/plain; charset="UTF-8"', '', mail.body ?? 'Hello.', ''].join('\r\n'));
      };
      const sendMail = async (emailId: string, mail: Mail, options: { auth?: { spf: string; dkim: string; dmarc: string }; deliveredTo?: string[] } = {}) => {
        resend.add(await resendFixture(mime(mail), { emailId, deliveredTo: options.deliveredTo ?? [`planner@${RELAY}`], authentication: options.auth }));
        return deliver(emailId);
      };
      const routed = async (internetId: string) => {
        const { message, thread } = await threadOf(internetId);
        const candidates = await rows(db, 'SELECT project_id, reason FROM pm.message_candidates WHERE message_id=$1 ORDER BY project_id, reason', [message.id]);
        return { message, thread, candidates };
      };
      const FAILED_DKIM = { spf: 'pass', dkim: 'fail', dmarc: 'fail' };
      const gmailBody = (from: string) => ['Can you add this to the board?', '', '---------- Forwarded message ---------', `From: ${from}`,
        'Date: Mon, Oct 5, 2026 at 4:40 PM', 'Subject: New homepage copy', 'To: Sam Owner <owner@agency.example>', '', 'Here is the new homepage copy.'].join('\r\n');
      const isForwardedByOwner = (r: Awaited<ReturnType<typeof routed>>, projectId: string | null, reason: string | null) =>
        r.message.routing_basis === 'forwarded_original' && r.message.forwarded_by_member_id === ids.owner
        && r.message.original_from_address === 'vera@verastudio.example' && r.message.original_from_name === 'Vera Lane'
        && r.thread.project_id === projectId && (reason === null ? r.candidates.length === 0 : r.candidates.length === 1 && r.candidates[0].project_id === projectId && r.candidates[0].reason === reason);

      // Gmail, Outlook and Apple inline forwards and a forward as attachment, from a verified teammate.
      await sendMail('re_fw_gmail', { from: 'Sam Owner <owner@agency.example>', to: 'planner@agency.example', subject: 'Fwd: New homepage copy', id: 'fw-gmail@agency.example',
        body: gmailBody('Vera Lane <Vera@VeraStudio.example>') });
      const gm = await routed('fw-gmail@agency.example');
      check('team forward: a Gmail forward from a verified teammate maps by the original sender (contact), forwarded_by set', isForwardedByOwner(gm, fwdA, 'contact')
        && gm.thread.project_source === 'mapped' && gm.message.auth.trust === 'trusted', [gm.message.routing_basis, gm.message.original_from_address, gm.thread, gm.candidates]);
      await sendMail('re_fw_outlook', { from: 'owner@agency.example', to: 'planner@agency.example', subject: 'FW: Kickoff notes', id: 'fw-outlook@agency.example',
        body: ['Notes from Vera below.', '', '-----Original Message-----', 'From: Vera Lane [mailto:vera@verastudio.example]', 'Sent: Monday, October 5, 2026 4:40 PM',
          'To: Sam Owner', 'Subject: Kickoff notes', '', 'Agenda attached.'].join('\r\n') });
      check('team forward: an Outlook forward maps by the original sender', isForwardedByOwner(await routed('fw-outlook@agency.example'), fwdA, 'contact'));
      await sendMail('re_fw_apple', { from: 'owner@agency.example', to: 'planner@agency.example', subject: 'Fwd: Logo feedback', id: 'fw-apple@agency.example',
        body: ['Begin forwarded message:', '', 'From: Vera Lane <vera@verastudio.example>', 'Subject: Logo feedback', 'Date: October 5, 2026 at 4:40:00 PM EDT',
          'To: Sam Owner <owner@agency.example>', '', 'Love the second logo.'].join('\r\n') });
      check('team forward: an Apple Mail forward maps by the original sender', isForwardedByOwner(await routed('fw-apple@agency.example'), fwdA, 'contact'));
      await sendMail('re_fw_html', { from: 'owner@agency.example', to: 'planner@agency.example', subject: 'Fwd: Photos', id: 'fw-html@agency.example',
        html: '<div>See below<br><br>---------- Forwarded message ---------<br>From: <strong>Vera Lane</strong> <span>&lt;<a href="mailto:vera@verastudio.example">vera@verastudio.example</a>&gt;</span><br>Date: Mon, Oct 5, 2026<br>Subject: Photos<br><br>Three photos.</div>' });
      check('team forward: an HTML-only forward uses its HTML text', isForwardedByOwner(await routed('fw-html@agency.example'), fwdA, 'contact'));
      const attachedOriginal = ['From: Vera Lane <vera@verastudio.example>', 'To: owner@agency.example', 'Subject: Invoice question', 'Message-ID: <orig-in-eml@verastudio.example>',
        'Content-Type: text/plain; charset="UTF-8"', '', 'Is the invoice due on the 15th?'].join('\r\n');
      await sendMail('re_fw_eml', { from: 'owner@agency.example', to: 'planner@agency.example', subject: 'Fwd: Invoice question', id: 'fw-eml@agency.example',
        body: 'Forwarding as attachment.', attached: attachedOriginal });
      const eml = await routed('fw-eml@agency.example');
      const emlAttachment = (await rows(db, 'SELECT content_type, filename, uploaded_at FROM pm.attachments WHERE message_id=$1', [eml.message.id]))[0];
      check('team forward: a forward as attachment (message/rfc822) maps by the attached message\'s From', isForwardedByOwner(eml, fwdA, 'contact')
        && /rfc822/.test(emlAttachment?.content_type ?? '') && !!emlAttachment.uploaded_at, [eml.message.routing_basis, eml.message.original_from_address, emlAttachment]);

      // The same forward from an unverified teammate address, a suspended teammate or an agent maps by the outer sender.
      await sendMail('re_fw_unverified', { from: 'owner@agency.example', to: 'planner@agency.example', subject: 'Fwd: New homepage copy', id: 'fw-unverified@agency.example',
        body: gmailBody('Vera Lane <vera@verastudio.example>') }, { auth: FAILED_DKIM });
      const unverified = await routed('fw-unverified@agency.example');
      check('team forward: from a teammate address with failed DKIM it routes by the outer sender, no forwarder',
        unverified.message.routing_basis === 'sender' && unverified.message.forwarded_by_member_id === null && unverified.message.original_from_address === null
        && unverified.message.auth.trust === 'untrusted' && unverified.candidates.length === 0 && unverified.thread.project_id === null, [unverified.message.routing_basis, unverified.candidates]);
      await sendMail('re_fw_suspended', { from: 'paul@agency.example', to: 'planner@agency.example', subject: 'Fwd: New homepage copy', id: 'fw-suspended@agency.example',
        body: gmailBody('Vera Lane <vera@verastudio.example>') });
      await sendMail('re_fw_agent', { from: 'planner.agent@agency.example', to: 'planner@agency.example', subject: 'Fwd: New homepage copy', id: 'fw-agent@agency.example',
        body: gmailBody('Vera Lane <vera@verastudio.example>') });
      const suspendedFwd = await routed('fw-suspended@agency.example');
      const agentFwd = await routed('fw-agent@agency.example');
      check('team forward: a suspended teammate or an agent is not a verified teammate (routes by sender)',
        [suspendedFwd, agentFwd].every((r) => r.message.routing_basis === 'sender' && r.message.forwarded_by_member_id === null && r.candidates.length === 0),
        [suspendedFwd.message.routing_basis, agentFwd.message.routing_basis]);

      // A client forwarding a vendor's email maps by the client.
      await sendMail('re_fw_client', { from: 'Cliff Hart <cliff@cliffbuilders.example>', to: 'planner@agency.example', subject: 'Fwd: Hosting renewal', id: 'fw-client@cliffbuilders.example',
        body: ['Is this ours to pay?', '', '---------- Forwarded message ---------', 'From: Billing <billing@hostco.example>', 'Subject: Hosting renewal', 'Date: Mon, Oct 5, 2026', '', 'Renew now.'].join('\r\n') });
      const clientFwd = await routed('fw-client@cliffbuilders.example');
      check('client forward: a client forwarding a vendor email maps by the client (sender basis)', clientFwd.message.routing_basis === 'sender'
        && clientFwd.message.original_from_address === null && clientFwd.thread.project_id === fwdB && clientFwd.candidates.length === 1 && clientFwd.candidates[0].reason === 'contact',
        [clientFwd.message.routing_basis, clientFwd.candidates]);

      // A teammate's own email copied to the inbox maps by the client in To and Cc.
      await sendMail('re_team_cc', { from: 'Sam Owner <owner@agency.example>', to: 'Vera Lane <vera@verastudio.example>, Paul <paul@agency.example>', cc: 'Planner <planner@agency.example>',
        subject: 'Next steps on the site', id: 'team-cc@agency.example', body: 'Hi Vera, here are the next steps.' });
      const teamCc = await routed('team-cc@agency.example');
      check('team cc: a teammate writing to a client and copying the inbox maps by the client in To/Cc (team_recipients)',
        teamCc.message.routing_basis === 'team_recipients' && teamCc.message.forwarded_by_member_id === ids.owner && teamCc.message.original_from_address === null
        && teamCc.thread.project_id === fwdA && teamCc.candidates.length === 1 && teamCc.candidates[0].reason === 'contact', [teamCc.message.routing_basis, teamCc.candidates]);
      await sendMail('re_team_cc_two', { from: 'owner@agency.example', to: 'vera@verastudio.example', cc: 'cliff@cliffbuilders.example, planner@agency.example',
        subject: 'Joint call', id: 'team-cc-two@agency.example', body: 'Both of you on one call.' });
      const teamTwo = await routed('team-cc-two@agency.example');
      check('team cc: two clients on two projects yield two candidates and no project', teamTwo.message.routing_basis === 'team_recipients'
        && teamTwo.thread.project_id === null && new Set(teamTwo.candidates.map((c) => c.project_id)).size === 2, teamTwo.candidates);

      // A forward whose original sender is unknown: no candidates, the forwarder still recorded.
      await sendMail('re_fw_unknown', { from: 'owner@agency.example', to: 'planner@agency.example', subject: 'Fwd: Cold pitch', id: 'fw-unknown@agency.example',
        body: gmailBody('Stranger <stranger@nowhere.example>') });
      const unknownFwd = await routed('fw-unknown@agency.example');
      check('team forward: an unknown original sender yields no candidates, forwarded_by set', unknownFwd.message.routing_basis === 'forwarded_original'
        && unknownFwd.message.original_from_address === 'stranger@nowhere.example' && unknownFwd.message.forwarded_by_member_id === ids.owner
        && unknownFwd.candidates.length === 0 && unknownFwd.thread.project_id === null, [unknownFwd.message, unknownFwd.candidates]);

      // "From:" far down the body is not a forward: the teammate's own email, routed by its client recipient.
      const farDown = [...Array.from({ length: 15 }, (_, i) => `Point ${i + 1}: notes on the launch plan for this week.`), '',
        '---------- Forwarded message ---------', 'From: Stranger <stranger@nowhere.example>', 'Subject: Old thing', 'Date: Mon, Oct 5, 2026', '', 'Old.'].join('\r\n');
      await sendMail('re_fw_far', { from: 'owner@agency.example', to: 'vera@verastudio.example', cc: 'planner@agency.example', subject: 'Fwd: Launch plan', id: 'fw-far@agency.example', body: farDown });
      const far = await routed('fw-far@agency.example');
      check('team forward: a forward marker far down the body does not make it a forward', far.message.routing_basis === 'team_recipients'
        && far.message.original_from_address === null && far.thread.project_id === fwdA, [far.message.routing_basis, far.message.original_from_address]);

      // A project address still outranks a team forward's mapping.
      await inboxSettings.addProjectAddress(manage, fwdDesk, { inbox_id: ids.inboxA, routing_local_part: 'fwd-desk', public_address: null, enabled: true });
      await sendMail('re_fw_desk', { from: 'owner@agency.example', to: `fwd-desk@${RELAY}`, subject: 'Fwd: Desk copy', id: 'fw-desk@agency.example',
        body: gmailBody('Vera Lane <vera@verastudio.example>') }, { deliveredTo: [`fwd-desk@${RELAY}`] });
      const desk = await routed('fw-desk@agency.example');
      check('team forward: a project address still outranks the original sender\'s mapping', desk.thread.project_id === fwdDesk && desk.thread.project_source === 'address'
        && desk.message.routing_basis === 'forwarded_original' && desk.candidates.some((c) => c.project_id === fwdA), [desk.thread, desk.candidates]);

      // Threading: team and inbox addresses are never shared participants.
      await sendMail('re_team_thread_1', { from: 'owner@agency.example', to: 'vera@verastudio.example', cc: 'planner@agency.example', subject: 'Weekly update', id: 'tt-1@agency.example', body: 'Update for Vera.' });
      await sendMail('re_team_thread_2', { from: 'owner@agency.example', to: 'cliff@cliffbuilders.example', cc: 'planner@agency.example', subject: 'Weekly update', id: 'tt-2@agency.example', body: 'Update for Cliff.' });
      await sendMail('re_team_thread_3', { from: 'vera@verastudio.example', to: 'owner@agency.example', cc: 'planner@agency.example', subject: 'Re: Weekly update', id: 'tt-3@verastudio.example', body: 'Thanks!' });
      const [t1, t2, t3] = [await routed('tt-1@agency.example'), await routed('tt-2@agency.example'), await routed('tt-3@verastudio.example')];
      check('threading: the same subject to two clients from one teammate stays two threads; the client\'s answer joins its own',
        t1.thread.id !== t2.thread.id && t3.thread.id === t1.thread.id && t2.thread.project_id === fwdB, [t1.thread.id, t2.thread.id, t3.thread.id]);
      // A teammate forwards a prospect's email, then she replies directly. Her reply names her original
      // (never received here), and the forward has her only as its original sender: still one conversation.
      await sendMail('re_fw_prospect', { from: 'owner@agency.example', to: 'planner@agency.example', subject: 'Fwd: Marketing and DTC help', id: 'fw-prospect@agency.example',
        body: ['New lead.', '', '---------- Forwarded message ---------', 'From: Alycia Shore <alycia@prospect.example>', 'Date: Mon, Oct 5, 2026',
          'Subject: Marketing and DTC help', 'To: Sam Owner <owner@agency.example>', '', 'Can you help us grow direct sales?'].join('\r\n') });
      await sendMail('re_prospect_reply', { from: 'Alycia Shore <alycia@prospect.example>', to: 'planner@agency.example', subject: 'Re: Marketing and DTC help',
        id: 'prospect-reply@prospect.example', inReplyTo: 'prospect-original@prospect.example', body: 'Following up on my note.' });
      await sendMail('re_prospect_colleague', { from: 'Ben Shore <ben@prospect.example>', to: 'planner@agency.example', subject: 'Re: Marketing and DTC help',
        id: 'prospect-colleague@prospect.example', body: 'Adding myself.' });
      const [prospectFwd, prospectReply, colleague] = [await routed('fw-prospect@agency.example'), await routed('prospect-reply@prospect.example'), await routed('prospect-colleague@prospect.example')];
      check('threading: a prospect\'s direct reply joins the forward of her email; a colleague on her domain does not',
        prospectFwd.message.routing_basis === 'forwarded_original' && prospectFwd.message.original_from_address === 'alycia@prospect.example'
        && prospectReply.thread.id === prospectFwd.thread.id && colleague.thread.id !== prospectFwd.thread.id,
        [prospectFwd.thread.id, prospectReply.thread.id, colleague.thread.id, prospectFwd.message.original_from_address]);
      // Read as work once, then re-read as settled (fyi): the conversation stays in the Inbox, as handled.
      // The colleague's thread, only ever fyi, goes to FYI.
      const triageAs = (messageId: string, category: string, outcome: string, ago: string) => db.query(
        `INSERT INTO pm.triage (message_id, outcome, urgent, summary, category, created_at) VALUES ($1, $2, false, 'Read', $3, now() - $4::interval)`, [messageId, outcome, category, ago]);
      await triageAs(prospectFwd.message.id, 'fyi', 'no_action', '3 hours');
      await triageAs(prospectReply.message.id, 'work', 'task', '2 hours');
      await triageAs(prospectReply.message.id, 'fyi', 'no_action', '1 hour');
      await triageAs(colleague.message.id, 'fyi', 'no_action', '1 hour');
      await db.query("UPDATE pm.messages SET status = 'handled' WHERE id = ANY($1::uuid[])", [[prospectFwd.message.id, prospectReply.message.id, colleague.message.id]]);
      const tabOf = async (tab: 'all' | 'fyi' | 'handled') => new Set((await inbox.listThreads(owner, { ...allThreads, tab })).threads.map((thread) => thread.id));
      const [allTab, fyiTab, handledTab] = [await tabOf('all'), await tabOf('fyi'), await tabOf('handled')];
      check('fyi: a conversation any triage read as work stays in the Inbox as handled; one only ever fyi moves to FYI',
        allTab.has(prospectFwd.thread.id) && handledTab.has(prospectFwd.thread.id) && !fyiTab.has(prospectFwd.thread.id)
        && fyiTab.has(colleague.thread.id) && !allTab.has(colleague.thread.id),
        { prospect: [allTab.has(prospectFwd.thread.id), handledTab.has(prospectFwd.thread.id), fyiTab.has(prospectFwd.thread.id)], colleague: [fyiTab.has(colleague.thread.id), allTab.has(colleague.thread.id)] });

      // The agent API.
      const apiList = await api(list.GET, 'GET', '/api/v1/inbound-emails?limit=100', keys.planner);
      const listedFwd = apiList.body.data.find((m: Payload) => m.id === gm.message.id);
      const listedCc = apiList.body.data.find((m: Payload) => m.id === teamCc.message.id);
      const listedPlain = apiList.body.data.find((m: Payload) => m.id === clientFwd.message.id);
      check('agent api list: routing_basis, forwarded_by and original_sender', listedFwd?.routing_basis === 'forwarded_original'
        && JSON.stringify(listedFwd.forwarded_by) === JSON.stringify({ member_id: ids.owner, name: 'Sam' })
        && JSON.stringify(listedFwd.original_sender) === JSON.stringify({ address: 'vera@verastudio.example', name: 'Vera Lane' })
        && listedFwd.from.address === 'owner@agency.example' && listedFwd.trust === 'trusted'
        && listedCc?.routing_basis === 'team_recipients' && listedCc.forwarded_by?.member_id === ids.owner && listedCc.original_sender === null
        && listedPlain?.routing_basis === 'sender' && listedPlain.forwarded_by === null && listedPlain.original_sender === null, [listedFwd, listedCc, listedPlain]);
      const apiDetail = await api(detail.GET, 'GET', `/api/v1/inbound-emails/${gm.message.id}`, keys.planner, { id: gm.message.id });
      const detailed = apiDetail.body.data;
      check('agent api detail: the routing fields, auth.trust stays the outer verdict, candidates by the original sender', apiDetail.status === 200
        && detailed.routing_basis === 'forwarded_original' && detailed.forwarded_by?.name === 'Sam' && detailed.original_sender?.address === 'vera@verastudio.example'
        && detailed.auth.trust === 'trusted' && detailed.from.address === 'owner@agency.example'
        && detailed.candidates.some((c: Payload) => c.project_id === fwdA && c.reasons.includes('contact'))
        && detailed.thread.messages.every((m: Payload) => 'routing_basis' in m && 'forwarded_by' in m && 'original_sender' in m), detailed);
      const unverifiedDetail = (await api(detail.GET, 'GET', `/api/v1/inbound-emails/${unverified.message.id}`, keys.planner, { id: unverified.message.id })).body.data;
      check('agent api detail: an unverified teammate forward reads as sender basis, auth untrusted', unverifiedDetail.routing_basis === 'sender'
        && unverifiedDetail.forwarded_by === null && unverifiedDetail.original_sender === null && unverifiedDetail.auth.trust === 'untrusted', unverifiedDetail);

      // The Inbox UI: the original sender shows as the sender, the teammate on their own line, and is the one to remember.
      const fwdDetail = await inbox.threadDetail(owner, gm.thread.id);
      const fwdMessage = fwdDetail.messages.find((m) => m.id === gm.message.id);
      check('inbox ui: a team forward carries the original sender and the forwarder; From stays the outer sender',
        fwdMessage?.routing_basis === 'forwarded_original' && fwdMessage.original_sender?.address === 'vera@verastudio.example'
        && fwdMessage.forwarded_by?.name === 'Sam' && fwdMessage.from?.address === 'owner@agency.example', fwdMessage);
      check('inbox ui: remember sender offers the original sender, never the forwarding teammate',
        fwdDetail.senders.some((s) => s.address === 'vera@verastudio.example' && s.mapped_project_ids.includes(fwdA))
        && !fwdDetail.senders.some((s) => s.address === 'owner@agency.example'), fwdDetail.senders);
      const ccDetail = await inbox.threadDetail(owner, teamCc.thread.id);
      check('inbox ui: a team copy reads as sent by the teammate', ccDetail.messages[0].routing_basis === 'team_recipients'
        && ccDetail.messages[0].forwarded_by?.name === 'Sam' && ccDetail.messages[0].original_sender === null, ccDetail.messages[0]);
      const uiList = await inbox.listThreads(owner, { ...allThreads, search: 'vera lane' });
      check('inbox ui: the thread list shows the original sender for a forward and search finds it by name',
        uiList.threads.find((t) => t.id === gm.thread.id)?.sender?.address === 'vera@verastudio.example', uiList.threads.map((t) => [t.subject, t.sender]));
      const unknownDetail = await inbox.threadDetail(owner, unknownFwd.thread.id);
      const rememberedOriginal = await inbox.setThreadProject(owner, unknownFwd.thread.id, { project_id: fwdB, remember_sender: { address: 'stranger@nowhere.example', project_ids: [fwdB] } });
      check('inbox ui: remember sender on a forward makes the original sender a contact', unknownDetail.senders.length === 1 && unknownDetail.senders[0].address === 'stranger@nowhere.example'
        && rememberedOriginal.remembered_sender?.created_contact === true && JSON.stringify(rememberedOriginal.remembered_sender.linked_project_ids) === JSON.stringify([fwdB]), rememberedOriginal);
      check('inbox ui: the forwarding teammate cannot be remembered from a forward', (await failsWith(() => inbox.setThreadProject(owner, unknownFwd.thread.id,
        { project_id: fwdB, remember_sender: { address: 'owner@agency.example', project_ids: [fwdB] } }))) === 422);

      // The agent's guess: a stranger's email with no candidates touches no project; a
      // verified teammate's may touch any, guessed; with candidates it stays inferred.
      await sendMail('re_stranger', { from: 'Quinn <quinn@unknown-co.example>', to: 'planner@agency.example', subject: 'Question about our site', id: 'stranger@unknown-co.example', body: 'Who handles our site?' });
      const stranger = await routed('stranger@unknown-co.example');
      const strangerTriage = await triageOf(stranger.message.id, { outcome: 'no_action', urgent: false, summary: 'Probably Vera Studio', project_id: fwdA });
      check('scope: a stranger with no candidates may not be filed on a project (422 project_out_of_scope)', strangerTriage.status === 422
        && strangerTriage.body.error.details.reason === 'project_out_of_scope', strangerTriage.body);
      await sendMail('re_guess', { from: 'Sam Owner <owner@agency.example>', to: 'planner@agency.example', subject: 'Question about the site', id: 'guess@agency.example', body: 'Who handles the Vera site again?' });
      const guess = await routed('guess@agency.example');
      const guessTriage = await triageOf(guess.message.id, { outcome: 'no_action', urgent: false, summary: 'Probably Vera Studio', project_id: fwdA });
      const inferredTriage = await triageOf(teamTwo.message.id, { outcome: 'no_action', urgent: false, summary: 'The joint call is Cliff\'s project', project_id: fwdB });
      check('guessed: a teammate\'s email with no candidates is filed as guessed; picked among candidates it stays inferred', guessTriage.status === 201
        && guess.message.sender_member_id === ids.owner && guessTriage.body.data.thread.project_source === 'guessed' && guessTriage.body.data.thread.project_id === fwdA
        && inferredTriage.body.data.thread.project_source === 'inferred', [guessTriage.body, inferredTriage.body]);
      const guessDetail = (await api(detail.GET, 'GET', `/api/v1/inbound-emails/${guess.message.id}`, keys.planner, { id: guess.message.id })).body.data;
      const guessListed = (await api(list.GET, 'GET', '/api/v1/inbound-emails?limit=100', keys.planner)).body.data.find((m: Payload) => m.id === guess.message.id);
      check('guessed: the agent API shows the source on detail and list', guessDetail.project?.source === 'guessed' && guessListed?.project?.source === 'guessed', [guessDetail.project, guessListed?.project]);
      const guessUi = await inbox.threadDetail(owner, guess.thread.id);
      const unassigned = await inbox.listThreads(owner, { ...allThreads, tab: 'unassigned' });
      check('guessed: the Inbox shows it as guessed, and a guessed thread is not Unassigned', guessUi.project?.source === 'guessed'
        && !unassigned.threads.some((t) => t.id === guess.thread.id), guessUi.project);

      // The batched summary: the triage's own project_id, routing and the project's source.
      await triageOf(guess.message.id, { outcome: 'task', urgent: false, summary: 'Probably Vera Studio', project_id: fwdA });
      await triageOf(teamTwo.message.id, { outcome: 'task', urgent: false, summary: 'The joint call is Cliff\'s project', project_id: fwdB });
      const fwdTriage = await triageOf(gm.message.id, { outcome: 'task', urgent: false, summary: 'Homepage copy from Vera' });
      const summaryItems = (await api(unsummarized.GET, 'GET', '/api/v1/inbound-emails/triage/unsummarized', keys.planner)).body.data as Payload[];
      const guessItem = summaryItems.find((i) => i.message.id === guess.message.id);
      const fwdItem = summaryItems.find((i) => i.message.id === gm.message.id);
      const plainItem = summaryItems.find((i) => i.message.id === teamTwo.message.id);
      check('summary: an item carries the triage\'s project_id and the thread project\'s source (guessed), and who it came from', guessItem?.project_id === fwdA
        && guessItem.project?.source === 'guessed' && guessItem.projects?.[0]?.source === 'guessed' && guessItem.message.routing_basis === 'team_recipients'
        && guessItem.message.forwarded_by?.member_id === ids.owner && guessItem.message.original_sender === null, guessItem);
      check('summary: a team forward carries routing_basis, forwarded_by and original_sender; a triage without a project has project_id null',
        fwdTriage.status === 201 && fwdItem?.project_id === null && fwdItem.message.routing_basis === 'forwarded_original'
        && fwdItem.message.forwarded_by?.member_id === ids.owner && fwdItem.message.forwarded_by.name === 'Sam'
        && fwdItem.message.original_sender?.address === 'vera@verastudio.example' && fwdItem.message.original_sender.name === 'Vera Lane'
        && plainItem?.message.routing_basis === 'team_recipients' && plainItem.message.forwarded_by?.member_id === ids.owner && plainItem.project?.source === 'inferred',
        [fwdItem, plainItem]);

      // The summary tells outcomes only: an email left alone stays in the Inbox.
      const feed = async () => (await api(unsummarized.GET, 'GET', '/api/v1/inbound-emails/triage/unsummarized', keys.planner)).body.data as Payload[];
      const signalNow = async () => (await api(signal.GET, 'GET', '/api/v1/inbound-emails/signal', keys.planner)).body.data;
      const inFeed = async (id: string) => (await feed()).some((item) => item.message.id === id);
      await sendMail('re_quiet', { from: 'Sam Owner <owner@agency.example>', to: 'planner@agency.example', subject: 'Pitch decks for this week', id: 'quiet@agency.example', body: 'Sharing the decks, nothing needed.' });
      const quiet = await routed('quiet@agency.example');
      const beforeQuiet = (await signalNow()).unsummarized_count;
      await triageOf(quiet.message.id, { outcome: 'no_action', urgent: false, summary: 'Decks shared, nothing needed' });
      check('summary: an email read and left alone wakes nothing and is not listed', !(await inFeed(quiet.message.id)) && (await signalNow()).unsummarized_count === beforeQuiet);
      await sendMail('re_related', { from: 'Sam Owner <owner@agency.example>', to: 'planner@agency.example', subject: 'Thanks for the copy', id: 'related@agency.example', body: 'Looks fine, thanks.' });
      const related = await routed('related@agency.example');
      const relatedTask = await rows<{ id: string }>(db, 'INSERT INTO tasks (title, project_id) VALUES ($1, $2) RETURNING id', ['Homepage copy', fwdA]);
      const relatedTriage = await triageOf(related.message.id, { outcome: 'no_action', urgent: false, summary: 'Thanks, nothing new', project_id: fwdA, links: [{ task_id: relatedTask[0].id, relation: 'related' }] });
      check('summary: a task it is only about is not news', relatedTriage.status === 201 && !(await inFeed(related.message.id)), relatedTriage.body);
      await db.query("INSERT INTO pm.reminders (title, source_message_id, owner_id, created_by) VALUES ('A note of mine', $1, $2, $2)", [quiet.message.id, ids.owner]);
      check('summary: a person\'s own reminder on it does not make it news', !(await inFeed(quiet.message.id)));
      await db.query("INSERT INTO pm.reminders (title, source_message_id, owner_id, created_by) VALUES ('Chase the decks', $1, $2, $3)", [quiet.message.id, ids.owner, ids.planner]);
      check('summary: a reminder the agent set makes it news', (await inFeed(quiet.message.id)) && (await signalNow()).unsummarized_count === beforeQuiet + 1);
      await db.query("UPDATE pm.triage SET created_at = now() - interval '15 days' WHERE message_id=$1", [quiet.message.id]);
      check('summary: triage older than the look-back is left behind', !(await inFeed(quiet.message.id)) && (await signalNow()).unsummarized_count === beforeQuiet);
      await db.query("UPDATE pm.triage SET created_at = now() WHERE message_id=$1", [quiet.message.id]);

      // A later email settles what the conversation's earlier emails waited on.
      await sendMail('re_settle_1', { from: 'Sam Owner <owner@agency.example>', to: 'planner@agency.example', subject: 'Which plan?', id: 'settle-1@agency.example', body: 'Your view on the plan?' });
      const askedMail = await routed('settle-1@agency.example');
      await sendMail('re_settle_2', { from: 'Sam Owner <owner@agency.example>', to: 'planner@agency.example', subject: 'Re: Which plan?', id: 'settle-2@agency.example', inReplyTo: 'settle-1@agency.example', body: 'Agreed with what you said.' });
      const laterMail = await routed('settle-2@agency.example');
      check('settle: the reply joined the conversation', laterMail.thread.id === askedMail.thread.id);
      const baseWaiting = (await signalNow()).waiting_count;
      await triageOf(askedMail.message.id, { outcome: 'needs_human', urgent: false, summary: 'Asks for a view on the plan', question_for_human: 'Which plan?' });
      check('signal: a question waiting counts', (await signalNow()).waiting_count === baseWaiting + 1);
      const statusNow = async (id: string) => (await rows(db, 'SELECT status, reviewed_at FROM pm.messages WHERE id=$1', [id]))[0];
      const plain = await triageOf(laterMail.message.id, { outcome: 'no_action', urgent: false, summary: 'Agreed' });
      check('settle: without it, a later email leaves the question open', plain.body.data.settled_earlier === undefined && (await statusNow(askedMail.message.id)).status === 'needs_human', plain.body);
      await db.query(`UPDATE pm.messages SET auth = auth || '{"trust":"unknown"}'::jsonb WHERE id=$1`, [laterMail.message.id]);
      const notVerified = await triageOf(laterMail.message.id, { outcome: 'no_action', urgent: false, summary: 'Agreed', settles_earlier: true });
      check('settle: a sender we cannot verify closes nothing', notVerified.status === 201 && notVerified.body.data.settled_earlier === 0 && (await statusNow(askedMail.message.id)).status === 'needs_human', notVerified.body);
      await db.query(`UPDATE pm.messages SET auth = auth || '{"trust":"trusted"}'::jsonb WHERE id=$1`, [laterMail.message.id]);
      await db.query(`UPDATE pm.messages SET auth = auth || '{"trust":"untrusted"}'::jsonb WHERE id=$1`, [askedMail.message.id]);
      const shielded = await triageOf(laterMail.message.id, { outcome: 'no_action', urgent: false, summary: 'Agreed', settles_earlier: true });
      check('settle: an untrusted earlier email stays for a person', shielded.body.data.settled_earlier === 0 && (await statusNow(askedMail.message.id)).status === 'needs_human', shielded.body);
      await db.query(`UPDATE pm.messages SET auth = auth || '{"trust":"trusted"}'::jsonb WHERE id=$1`, [askedMail.message.id]);
      const earlierFirst = await triageOf(askedMail.message.id, { outcome: 'no_action', urgent: false, summary: 'x', settles_earlier: true });
      check('settle: it reaches back only, never forward', earlierFirst.body.data.settled_earlier === 0, earlierFirst.body);
      await triageOf(askedMail.message.id, { outcome: 'needs_human', urgent: false, summary: 'Asks for a view on the plan', question_for_human: 'Which plan?' });
      const settleBody = { outcome: 'no_action', urgent: false, summary: 'He replied himself; settled', settles_earlier: true, idempotency_key: 'settle-key-1' };
      const settled = await triageOf(laterMail.message.id, settleBody);
      const closed = await statusNow(askedMail.message.id);
      check('settle: the question closes as handled and reviewed', settled.status === 201 && settled.body.data.settled_earlier === 1 && closed.status === 'handled' && !!closed.reviewed_at, [settled.body, closed]);
      const settledThread = await inbox.threadDetail(owner, askedMail.thread.id);
      check('settle: the conversation stops needing a person, and leaves the summary and waiting count', settledThread.state === 'handled' && !(await inFeed(askedMail.message.id)) && (await signalNow()).waiting_count === baseWaiting, settledThread.state);
      const settledRetry = await triageOf(laterMail.message.id, settleBody);
      check('settle: a retry replays with nothing left to close', settledRetry.status === 200 && settledRetry.body.data.settled_earlier === 0, settledRetry.body);
      await db.query('UPDATE pm.messages SET reviewed_at = NULL, reviewed_by = NULL WHERE id=$1', [askedMail.message.id]);
      await triageOf(askedMail.message.id, { outcome: 'needs_reply', urgent: false, summary: 'A reply is owed', suggested_reply: 'Thanks.' });
      check('settle: an owed reply reads as owed first', (await inbox.threadDetail(owner, askedMail.thread.id)).state === 'needs_reply');
      const owed = await triageOf(laterMail.message.id, { outcome: 'no_action', urgent: false, summary: 'He replied himself', settles_earlier: true });
      check('settle: an owed reply closes too', owed.body.data.settled_earlier === 1 && (await inbox.threadDetail(owner, askedMail.thread.id)).state === 'handled', owed.body);

      // Confirming a guess is a person setting it.
      const confirmed = await inbox.setThreadProject(owner, guess.thread.id, { project_id: fwdA });
      check('guessed: confirming it marks it as set by a person', confirmed.project.source === 'person'
        && (await rows(db, 'SELECT project_source FROM pm.conversations WHERE id=$1', [guess.thread.id]))[0].project_source === 'person', confirmed.project);
      check('guessed: the database accepts guessed and nothing unknown', /project_source_check/.test(await refusedBy("UPDATE pm.conversations SET project_source = 'hunch' WHERE id = $1", [guess.thread.id])));

      // The database keeps the routing columns consistent.
      check('routing columns: the database refuses an original sender on a sender-basis row and a forwarder on a sender-basis row',
        /email_messages_routing_check/.test(await refusedBy("UPDATE pm.messages SET original_from_address = 'x@y.example' WHERE id = $1", [clientFwd.message.id]))
        && /email_messages_routing_check/.test(await refusedBy('UPDATE pm.messages SET forwarded_by_member_id = $2 WHERE id = $1', [clientFwd.message.id, ids.owner]))
        && /routing_basis_check/.test(await refusedBy("UPDATE pm.messages SET routing_basis = 'other' WHERE id = $1", [clientFwd.message.id])));
      await db.query('DELETE FROM team_members WHERE id = $1', [paul]);
      await db.query('UPDATE team_members SET email = $2 WHERE id = $1', [ids.planner, '']);
    }

    // Deletes: no agent route deletes anything.
    // After the rename's step 2 the old names are refused everywhere.
    const oldOutcome = await triageOf(forward.id, { outcome: 'needs_ciaran', urgent: false, summary: 'Old plugin', question_for_human: 'x' });
    const oldQuestion = await triageOf(forward.id, { outcome: 'needs_human', urgent: false, summary: 'Old key', question_for_ciaran: 'x' });
    const oldFilter = await api(list.GET, 'GET', '/api/v1/inbound-emails?status=needs_ciaran', keys.planner);
    let oldFunction = false;
    try {
      await asService(db, () => rows(db, `SELECT pm.record_triage($1, $2, $3::jsonb, '[]'::jsonb, NULL, 'needs_ciaran')`, [
        forward.id, ids.planner, JSON.stringify({ outcome: 'needs_human', urgent: false, summary: 'Old status' }),
      ]));
    } catch {
      oldFunction = true;
    }
    check('rename: needs_ciaran and question_for_ciaran are refused by the API, the list filter and the database function',
      [400, 422].includes(oldOutcome.status) && [400, 422].includes(oldQuestion.status) && oldFilter.status === 400 && oldFunction,
      [oldOutcome.status, oldQuestion.status, oldFilter.status, oldFunction]);

    // ---- Sender rules from the Inbox and from the agent -------------------
    {
      const rules = await import('../src/lib/communications/inbox-rules');
      const agentRules = await import('../src/app/api/v1/inbound-emails/sender-rules/route');
      const sendersRoute = await import('../src/app/api/v1/inbound-emails/senders/route');
      await db.query("UPDATE pm.messages SET status = 'new' WHERE id = $1", [usage90.id]);
      const made = await rules.createSenderRule(owner, {
        match_kind: 'address', match_value: ' No-Reply@Tool.example ', topic: null, action: 'ignore', reason: '', thread_id: usage90.thread_id,
      });
      const [filteredNow] = await messageBy('usage-90@tool.example');
      check('rules: a person filters a sender from a thread, and its open mail there is filtered now',
        made.rule.match_value === 'no-reply@tool.example' && made.rule.source === 'person' && made.filtered === 1
        && filteredNow.status === 'ignored' && filteredNow.sender_rule_id === made.rule.id && made.rule.label === 'Mail from no-reply@tool.example', [made, filteredNow.status]);
      check('rules: a whole public email domain is refused (422)',
        (await failsWith(() => rules.createSenderRule(owner, { match_kind: 'domain', match_value: 'gmail.com', topic: null, action: 'ignore', reason: '', thread_id: null }))) === 422);
      check('rules: a reader cannot make rules (403)',
        (await failsWith(() => rules.createSenderRule(reader, { match_kind: 'domain', match_value: 'tool.example', topic: null, action: 'ignore', reason: '', thread_id: null }))) === 403);
      const again = await rules.createSenderRule(owner, { match_kind: 'address', match_value: 'no-reply@tool.example', topic: null, action: 'fyi', reason: '', thread_id: null });
      const listed = await rules.listSenderRules(owner);
      const previous = listed.rules.find((rule) => rule.id === made.rule.id);
      check('rules: a new rule for the same sender switches the old one off; live rules list first',
        !!previous?.disabled_at && listed.rules[0].id === again.rule.id && again.rule.created_by_name !== null, listed.rules.map((rule) => [rule.label, rule.action, !!rule.disabled_at]));
      check('rules: switching back on a rule that has a live replacement is refused (409)',
        (await failsWith(() => rules.updateSenderRule(owner, made.rule.id, { enabled: true }))) === 409);
      const off = await rules.updateSenderRule(owner, again.rule.id, { enabled: false });
      check('rules: a rule is switched off, never deleted', !!off.rule.disabled_at && (await rows(db, 'SELECT 1 FROM pm.sender_rules WHERE id=$1', [again.rule.id])).length === 1);

      const overSwitchedOff = await api(agentRules.POST, 'POST', '/api/v1/inbound-emails/sender-rules', keys.planner, {}, {
        match_kind: 'domain', match_value: 'tool.example', topic: 'usage', action: 'ignore', reason: 'Four usage alerts this month, none acted on.',
      });
      check("rules api: a rule a person switched off for that sender blocks the agent's (409 person_rule)",
        overSwitchedOff.status === 409 && overSwitchedOff.body.error?.details?.reason === 'person_rule', overSwitchedOff.body);
      for (const [label, topic] of [['no topic', null], ['a protected topic', 'money']] as const) {
        const refused = await api(agentRules.POST, 'POST', '/api/v1/inbound-emails/sender-rules', keys.planner, {}, {
          match_kind: 'domain', match_value: 'alerts.example', topic, action: 'fyi', reason: 'Plenty of these, none acted on.',
        });
        check(`rules api: an agent rule with ${label} is refused (422)`, refused.status === 422, refused.body);
      }
      const agentMade = await api(agentRules.POST, 'POST', '/api/v1/inbound-emails/sender-rules', keys.planner, {}, {
        match_kind: 'domain', match_value: 'alerts.example', topic: 'usage', action: 'ignore', reason: 'Four usage alerts this month, none acted on.',
      });
      check('rules api: the agent makes a rule from a pattern, with its reason', agentMade.status === 201 && agentMade.body.data.rule.source === 'agent'
        && agentMade.body.data.rule.label === 'Usage alerts from alerts.example', agentMade.body);
      const noReason = await api(agentRules.POST, 'POST', '/api/v1/inbound-emails/sender-rules', keys.planner, {}, {
        match_kind: 'domain', match_value: 'tool.example', topic: 'usage', action: 'ignore', reason: 'eh',
      });
      check('rules api: a rule without a real reason is refused (422)', noReason.status === 422, noReason.body);
      await rules.createSenderRule(owner, { match_kind: 'domain', match_value: 'okendo.example', topic: null, action: 'always', reason: '', thread_id: null });
      const overPerson = await api(agentRules.POST, 'POST', '/api/v1/inbound-emails/sender-rules', keys.planner, {}, {
        match_kind: 'domain', match_value: 'okendo.example', topic: 'usage', action: 'ignore', reason: 'Usage alerts are never acted on.',
      });
      check("rules api: the agent never replaces a person's rule (409 person_rule)", overPerson.status === 409 && overPerson.body.error?.details?.reason === 'person_rule', overPerson.body);
      const listedApi = await api(agentRules.GET, 'GET', '/api/v1/inbound-emails/sender-rules', keys.planner);
      check('rules api: the agent lists live rules only', listedApi.status === 200 && listedApi.body.data.every((rule: Payload) => !rule.disabled_at)
        && listedApi.body.data.some((rule: Payload) => rule.label === 'Usage alerts from alerts.example'), listedApi.body);
      const patterns = await api(sendersRoute.GET, 'GET', '/api/v1/inbound-emails/senders?days=90', keys.planner);
      const tool = (patterns.body.data?.senders ?? []).find((sender: Payload) => sender.address === 'no-reply@tool.example');
      check('senders api: per-sender counts, topics, actions and outcomes',
        patterns.status === 200 && tool?.count === 3 && tool.topics.usage === 3 && tool.domain === 'tool.example'
        && tool.sort_actions.ignore === 2 && Array.isArray(tool.rules), tool ?? patterns.body);
    }

    // ---- Relations: related links, thread summary, people's links, reminders
    {
      const links = await import('../src/lib/communications/inbox-links');
      const [acmeTask] = await rows(db, "INSERT INTO tasks (title, project_id, status) VALUES ('Footer copy', $1, 'done') RETURNING id", [ids.acme]);
      const related = await triageOf(reply.id, {
        outcome: 'no_action', urgent: false, summary: 'Dana thanked us for the finished footer.',
        links: [{ task_id: acmeTask.id, relation: 'related' }], thread_summary: 'Footer done; Dana is happy with it.',
      });
      const relatedDetail = await inbox.threadDetail(owner, reply.thread_id);
      const relatedLink = relatedDetail.messages.find((m) => m.id === reply.id)?.linked_tasks.find((l) => l.task_id === acmeTask.id);
      check('triage: a related link to a done task, and the thread summary line', related.status === 201 && relatedLink?.relation === 'related'
        && relatedLink.by === 'agent' && relatedDetail.summary === 'Footer done; Dana is happy with it.', [related.body, relatedLink, relatedDetail.summary]);
      const listedSummary = (await inbox.listThreads(owner, allThreads)).threads.find((t) => t.id === reply.thread_id)?.summary;
      check('inbox ui: the list row carries the thread summary', listedSummary === 'Footer done; Dana is happy with it.', listedSummary);

      const [otherTask] = await rows(db, "INSERT INTO tasks (title, project_id, status) VALUES ('Brand book', $1, 'todo') RETURNING id", [ids.acme]);
      const personLink = await links.linkThreadTask(owner, reply.thread_id, { task_id: otherTask.id, relation: 'related', message_id: null });
      const afterLink = await inbox.threadDetail(owner, reply.thread_id);
      const newest = afterLink.messages[afterLink.messages.length - 1];
      check("links: a person's link goes on the newest email and reads as theirs", personLink.message_id === newest.id
        && newest.linked_tasks.some((l) => l.task_id === otherTask.id && l.by === 'person' && l.relation === 'related'), newest.linked_tasks);
      const cedar = randomUUID();
      await db.query("INSERT INTO projects(id, name) VALUES ($1, 'Cedar Dental')", [cedar]);
      const [birchTask] = await rows(db, "INSERT INTO tasks (title, project_id, status) VALUES ('Cedar site', $1, 'todo') RETURNING id", [cedar]);
      const crossLink = await links.linkThreadTask(owner, reply.thread_id, { task_id: birchTask.id, relation: 'related', message_id: null });
      const crossProjects = (await inbox.threadDetail(owner, reply.thread_id)).projects;
      check('links: a person links a task on another project, which files the thread there too, as theirs',
        crossLink.project_set === true && crossProjects.some((p) => p.id === cedar && p.source === 'person'), crossProjects);
      check('projects: removing a project with a linked task on it is refused (409)',
        (await failsWith(() => inbox.removeThreadProject(owner, reply.thread_id, cedar))) === 409);
      await links.unlinkThreadTask(owner, reply.thread_id, birchTask.id);
      const removedProject = await inbox.removeThreadProject(owner, reply.thread_id, cedar);
      check('projects: once unlinked, a person takes the project off the thread',
        removedProject.removed === true && !(await inbox.threadDetail(owner, reply.thread_id)).projects.some((p) => p.id === cedar));
      const addedProject = await inbox.setThreadProject(owner, reply.thread_id, { project_id: cedar });
      const afterAdd = (await inbox.threadDetail(owner, reply.thread_id)).projects;
      check('projects: a person adds a project beside the others; the strongest is still first',
        addedProject.project.id === cedar && afterAdd.length >= 2 && afterAdd[0].source === 'person' && afterAdd.some((p) => p.id === cedar && p.source === 'person'), afterAdd);
      await inbox.removeThreadProject(owner, reply.thread_id, cedar);
      check('links: a reader cannot link (403)',
        (await failsWith(() => links.linkThreadTask(reader, reply.thread_id, { task_id: otherTask.id, relation: 'related', message_id: null }))) === 403);
      const byTask = await inbox.listThreads(owner, { ...allThreads, taskId: otherTask.id });
      check('inbox ui: the inbox for one task lists only its threads', byTask.total === 1 && byTask.threads[0].id === reply.thread_id, byTask.threads.map((t) => t.subject));
      const sources = await inbox.taskSourceEmails(owner, otherTask.id);
      check("tasks: a task's communication lists the email, its relation and who linked it",
        sources.emails.length === 1 && sources.emails[0].relation === 'related' && sources.emails[0].by === 'person', sources);

      // An agent that creates a task through the API with the email as its
      // source, then links it, made the link: no triage, but linked_by is the agent.
      const [apiTask] = await rows(db, "INSERT INTO tasks (title, project_id, status, created_by) VALUES ('Send the signed quote back', $1, 'todo', $2) RETURNING id", [ids.acme, ids.planner]);
      await asService(db, () => db.query("INSERT INTO pm.task_links(message_id, task_id, relation, linked_by) VALUES ($1,$2,'created',$3)", [reply.id, apiTask.id, ids.planner]));
      // An older link with no one recorded, to a task the agent created.
      const [olderTask] = await rows(db, "INSERT INTO tasks (title, project_id, status, created_by) VALUES ('Book the photo shoot', $1, 'todo', $2) RETURNING id", [ids.acme, ids.planner]);
      await asService(db, () => db.query("INSERT INTO pm.task_links(message_id, task_id, relation) VALUES ($1,$2,'created')", [reply.id, olderTask.id]));
      // A person linking the agent's task: still the person's link.
      await asService(db, () => db.query("INSERT INTO pm.task_links(message_id, task_id, relation, linked_by) VALUES ($1,$2,'related',$3)", [reply.id, apiTask.id, ids.owner]));
      const madeBy = (await inbox.threadDetail(owner, reply.thread_id)).messages.find((m) => m.id === reply.id)?.linked_tasks
        .filter((l) => l.task_id === apiTask.id || l.task_id === olderTask.id).map((l) => `${l.task_id === apiTask.id ? 'api' : 'older'}:${l.relation}:${l.by}`).sort();
      check("links: an agent's API link and an older link to an agent's task read as the agent's; a person's link to it stays theirs",
        JSON.stringify(madeBy) === JSON.stringify(['api:created:agent', 'api:related:person', 'older:created:agent']), madeBy);
      const apiSources = await inbox.taskSourceEmails(owner, apiTask.id);
      check("tasks: the task's communication says the agent linked it, and the person their own link",
        JSON.stringify(apiSources.emails.map((e) => `${e.relation}:${e.by}`).sort()) === JSON.stringify(['created:agent', 'related:person']), apiSources.emails);
      await asService(db, () => db.query('DELETE FROM pm.task_links WHERE task_id = ANY($1)', [[apiTask.id, olderTask.id]]));
      const removed = await links.unlinkThreadTask(owner, reply.thread_id, otherTask.id);
      check('links: unlinking removes the link and leaves the task', removed.removed === 1
        && (await inbox.listThreads(owner, { ...allThreads, taskId: otherTask.id })).total === 0
        && (await rows(db, 'SELECT 1 FROM tasks WHERE id=$1', [otherTask.id])).length === 1, removed);

      await db.query("INSERT INTO reminders (title, remind_on, task_id, project_id, source_message_id) VALUES ('Chase the final banner copy', '2026-11-11', $1, $2, $3)", [acmeTask.id, ids.acme, reply.id]);
      const withReminder = await inbox.threadDetail(owner, reply.thread_id);
      const reminders = withReminder.messages.find((m) => m.id === reply.id)?.reminders ?? [];
      check('inbox ui: a reminder that came from an email shows on that email', reminders.length === 1 && reminders[0].title === 'Chase the final banner copy'
        && reminders[0].remind_on === '2026-11-11', reminders);
      await db.query("INSERT INTO reminders (title, remind_on, source_message_id, owner_id, created_by) VALUES ('Private note', '2026-11-12', $1, $2, $2), ('My own note', '2026-11-13', $1, $3, $3)", [reply.id, readerId, ids.owner]);
      const standalone = (await inbox.threadDetail(owner, reply.thread_id)).messages.find((m) => m.id === reply.id)?.reminders ?? [];
      check("inbox ui: another member's standalone reminder stays theirs; your own shows", standalone.length === 2
        && standalone.some((r) => r.title === 'My own note') && !standalone.some((r) => r.title === 'Private note'), standalone.map((r) => r.title));
      // Out of the summary counts any later check makes.
      await db.query('UPDATE pm.triage SET summarized_at = now() WHERE message_id=$1', [reply.id]);
    }

    // ---- Reply drafts on request -------------------------------------------
    {
      const drafts = await import('../src/lib/communications/inbox-drafts');
      const draftList = await import('../src/app/api/v1/inbound-emails/reply-drafts/route');
      const draftAnswer = await import('../src/app/api/v1/inbound-emails/reply-drafts/[id]/route');
      const asked = await drafts.requestReplyDraft(owner, reply.thread_id, { instructions: 'Thank her and confirm Friday.' });
      const askedAgain = await drafts.requestReplyDraft(owner, reply.thread_id, { instructions: '' });
      check('drafts: a person asks for a reply draft; asking again while it waits returns the same one',
        asked.status === 'requested' && askedAgain.id === asked.id && asked.requested_by?.id === ids.owner, [asked, askedAgain.id]);
      check('drafts: a reader cannot ask (403)', (await failsWith(() => drafts.requestReplyDraft(reader, reply.thread_id, { instructions: '' }))) === 403);
      const draftSignal = (await api(signal.GET, 'GET', '/api/v1/inbound-emails/signal', keys.planner)).body.data;
      check('drafts: the signal tells the dispatcher a draft is waiting', draftSignal.drafts_requested === 1, draftSignal);
      const waiting = await api(draftList.GET, 'GET', '/api/v1/inbound-emails/reply-drafts', keys.planner);
      const item = (waiting.body.data ?? []).find((row: Payload) => row.id === asked.id);
      check('drafts api: the agent lists waiting requests with the email to answer and the ask',
        waiting.status === 200 && item?.instructions === 'Thank her and confirm Friday.' && item.message_id && item.requested_by, item ?? waiting.body);
      const builderList = await api(draftList.GET, 'GET', '/api/v1/inbound-emails/reply-drafts', keys.builder);
      check("drafts api: another inbox's key does not see the request", (builderList.body.data ?? []).every((row: Payload) => row.id !== asked.id), builderList.body);
      const answered = await api(draftAnswer.PUT, 'PUT', `/api/v1/inbound-emails/reply-drafts/${asked.id}`, keys.planner, { id: asked.id }, { body: 'Hi Dana,\n\nThank you. Friday works.\n\nMorgan' });
      const twice = await api(draftAnswer.PUT, 'PUT', `/api/v1/inbound-emails/reply-drafts/${asked.id}`, keys.planner, { id: asked.id }, { body: 'Again' });
      const both = await api(draftAnswer.PUT, 'PUT', `/api/v1/inbound-emails/reply-drafts/${asked.id}`, keys.planner, { id: asked.id }, { body: 'x', failure: 'y' });
      check('drafts api: the agent answers once (409 after), with a body or a failure, never both',
        answered.status === 200 && answered.body.data.status === 'ready' && twice.status === 409 && [400, 422].includes(both.status), [answered.body, twice.status, both.status]);
      const shown = await drafts.latestDraft(owner, reply.thread_id);
      check('drafts: the thread shows the ready draft and who wrote it', shown?.status === 'ready' && !!shown.body?.includes('Friday works') && shown.drafted_by?.id === ids.planner, shown);

      // A written draft nobody copied keeps the thread in the Inbox, marked on its row, until it is copied.
      const draftRow = async () => (await inbox.listThreads(owner, { ...allThreads, tab: 'everything' })).threads.find((thread) => thread.id === reply.thread_id);
      const readyRow = await draftRow();
      // A newer email than the draft overtakes it. A person marking the thread handled after it was written
      // clears it (they may have replied themselves); an agent settling earlier mail does not.
      const writtenAt = (await rows<{ completed_at: string }>(db, 'SELECT completed_at FROM pm.reply_drafts WHERE id=$1', [asked.id]))[0].completed_at;
      const reviewSaved = await rows<{ id: string; reviewed_at: string | null; reviewed_by: string | null }>(db, 'SELECT id, reviewed_at, reviewed_by FROM pm.messages WHERE thread_id=$1', [reply.thread_id]);
      await db.query("UPDATE pm.reply_drafts SET completed_at = (SELECT max(received_at) FROM pm.messages WHERE thread_id=$2) - interval '1 minute' WHERE id=$1", [asked.id, reply.thread_id]);
      const overtakenRow = await draftRow();
      await db.query('UPDATE pm.reply_drafts SET completed_at=$2 WHERE id=$1', [asked.id, writtenAt]);
      await db.query("UPDATE pm.messages SET reviewed_at = now() + interval '1 minute', reviewed_by = $2 WHERE id=$1", [reply.id, ids.planner]);
      const agentSettledRow = await draftRow();
      await db.query('UPDATE pm.messages SET reviewed_by = $2 WHERE id=$1', [reply.id, ids.owner]);
      const personHandledRow = await draftRow();
      for (const row of reviewSaved) await db.query('UPDATE pm.messages SET reviewed_at=$2, reviewed_by=$3 WHERE id=$1', [row.id, row.reviewed_at, row.reviewed_by]);
      check('drafts: the row stops saying a draft is ready once a newer email overtakes it or a person marks the thread handled after it; an agent settling mail does not clear it',
        overtakenRow?.draft_ready === false && agentSettledRow?.draft_ready === true && personHandledRow?.draft_ready === false && (await draftRow())?.draft_ready === true,
        [overtakenRow?.draft_ready, agentSettledRow?.draft_ready, personHandledRow?.draft_ready]);

      // Copying it is recorded once; with the thread handled after, the agent reads it as the reply that went out.
      check('drafts: a reader cannot record a copy (403)', (await failsWith(() => drafts.markDraftCopied(reader, reply.thread_id, asked.id))) === 403);
      const copiedOnce = await drafts.markDraftCopied(owner, reply.thread_id, asked.id);
      const copiedRow = await draftRow();
      check('drafts: the Inbox row says a draft is ready until someone copies it', readyRow?.draft_ready === true && copiedRow?.draft_ready === false,
        [readyRow?.draft_ready, copiedRow?.draft_ready]);
      await db.query("UPDATE pm.reply_drafts SET copied_at = copied_at - interval '1 hour' WHERE id=$1", [asked.id]);
      const copiedTwice = await drafts.markDraftCopied(owner, reply.thread_id, asked.id);
      check('drafts: the first copy is the one kept', !!copiedOnce.copied_at && !!copiedTwice.copied_at && Date.parse(copiedTwice.copied_at) < Date.parse(copiedOnce.copied_at), [copiedOnce.copied_at, copiedTwice.copied_at]);
      const draftOf = async () => ((await api(detail.GET, 'GET', `/api/v1/inbound-emails/${reply.id}`, keys.planner, { id: reply.id })).body.data.thread.reply_drafts as Payload[]).find((row) => row.id === asked.id);
      const reviewedBefore = await rows<{ id: string; reviewed_at: string | null }>(db, 'SELECT id, reviewed_at FROM pm.messages WHERE thread_id=$1', [reply.thread_id]);
      const copiedBefore = (await rows<{ copied_at: string }>(db, 'SELECT copied_at FROM pm.reply_drafts WHERE id=$1', [asked.id]))[0].copied_at;
      // Handled before the copy: not used.
      await db.query("UPDATE pm.messages SET reviewed_at = now() - interval '2 hours' WHERE thread_id=$1", [reply.thread_id]);
      await db.query("UPDATE pm.reply_drafts SET copied_at = now() - interval '1 hour' WHERE id=$1", [asked.id]);
      const notYet = await draftOf();
      // Handled after it: used.
      await db.query('UPDATE pm.messages SET reviewed_at = now() WHERE id=$1', [reply.id]);
      const used = await draftOf();
      for (const row of reviewedBefore) await db.query('UPDATE pm.messages SET reviewed_at=$2 WHERE id=$1', [row.id, row.reviewed_at]);
      await db.query('UPDATE pm.reply_drafts SET copied_at=$2 WHERE id=$1', [asked.id, copiedBefore]);
      check('drafts: the agent reads a copied draft as used only once the thread was handled after the copy',
        notYet?.used === false && !!notYet.copied_at && used?.used === true && used.body.includes('Friday works') && used.asked === 'Thank her and confirm Friday.', [notYet, used]);
      const stale = await drafts.requestReplyDraft(owner, reply.thread_id, { instructions: 'Shorter please.' });
      await db.query("UPDATE pm.reply_drafts SET created_at = now() - interval '31 minutes' WHERE id=$1", [stale.id]);
      const fresh = await drafts.requestReplyDraft(owner, reply.thread_id, { instructions: 'Shorter please.' });
      const closed = (await rows<{ status: string; failure: string }>(db, 'SELECT status, failure FROM pm.reply_drafts WHERE id=$1', [stale.id]))[0];
      check('drafts: a request unanswered for 30 minutes closes as failed and a new ask starts fresh',
        fresh.id !== stale.id && fresh.status === 'requested' && closed.status === 'failed' && closed.failure.includes('30 minutes'), [closed, fresh.id]);
      check('drafts: only a written draft can be copied (409)', (await failsWith(() => drafts.markDraftCopied(owner, reply.thread_id, fresh.id))) === 409);
      await db.query("UPDATE pm.reply_drafts SET status='failed', failure='test', completed_at=now() WHERE id=$1", [fresh.id]);
    }

    // ---- Marking a thread handled closes the replies it owed -----------------
    {
      const [mine, theirs, other, elsewhere] = await rows<{ id: string }>(db, `INSERT INTO pm.reminders (title, source_message_id, owner_id, status) VALUES
        ('Reply to Carla: header copy', $1, $2, 'open'),
        ('Reply to Carla: footer', $1, $3, 'open'),
        ('Send Carla the invoice', $1, $2, 'open'),
        ('Reply to Dana: Friday', $4, $2, 'open') RETURNING id`, [htmlOnly.id, ids.owner, ids.planner, reply.id]);
      const htmlBefore = await rows<{ id: string; status: string; reviewed_at: string | null; reviewed_by: string | null }>(db,
        'SELECT id, status, reviewed_at, reviewed_by FROM pm.messages WHERE thread_id=$1', [htmlOnly.thread_id]);
      await db.query("UPDATE pm.messages SET status = 'needs_human', reviewed_at = NULL WHERE id = $1", [htmlOnly.id]);
      const result = await inbox.markThreadHandled(owner, htmlOnly.thread_id);
      for (const row of htmlBefore) {
        await db.query('UPDATE pm.messages SET status=$2, reviewed_at=$3, reviewed_by=$4 WHERE id=$1', [row.id, row.status, row.reviewed_at, row.reviewed_by]);
      }
      const after = await rows<{ id: string; status: string; completed_by: string | null }>(db, 'SELECT id, status, completed_by FROM pm.reminders WHERE id = ANY($1)', [[mine.id, theirs.id, other.id, elsewhere.id]]);
      const statusOf = (id: string) => after.find((row) => row.id === id)?.status;
      check('handled: your own "Reply to" reminders on the thread close, and only those',
        JSON.stringify(result.closed_reminders) === JSON.stringify(['Reply to Carla: header copy'])
        && statusOf(mine.id) === 'done' && after.find((row) => row.id === mine.id)?.completed_by === ids.owner
        && statusOf(theirs.id) === 'open' && statusOf(other.id) === 'open' && statusOf(elsewhere.id) === 'open', [result, after]);
      await db.query('DELETE FROM pm.reminders WHERE id = ANY($1)', [[mine.id, theirs.id, other.id, elsewhere.id]]);
    }

    // ---- Answers to the agent's questions -----------------------------------
    {
      const questions = await import('../src/app/api/v1/inbound-emails/questions/route');
      // One email in the agent's inbox whose newest triage asks a person something.
      const [pick] = await rows<{ id: string }>(db, `SELECT m.id FROM pm.messages m WHERE m.inbox_id = $1 AND m.status <> 'receiving'
        AND EXISTS (SELECT 1 FROM pm.triage t WHERE t.message_id = m.id) ORDER BY m.received_at DESC LIMIT 1`, [ids.inboxA]);
      await db.query(`UPDATE pm.triage SET outcome = 'needs_human', question_for_human = 'Which project is this for? Default: Acme Roofing.'
        WHERE id = (SELECT id FROM pm.triage WHERE message_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1)`, [pick.id]);
      await db.query("UPDATE pm.messages SET status = 'needs_human', reviewed_at = NULL WHERE id = $1", [pick.id]);
      const waitingBefore = await api(questions.GET, 'GET', '/api/v1/inbound-emails/questions', keys.planner);
      const asked = (waitingBefore.body.data ?? [])[0] as Payload | undefined;
      check('questions api: the agent lists questions still waiting on a person, with the question',
        waitingBefore.status === 200 && !!asked?.question && !!asked.message_id && !!asked.thread_id, waitingBefore.body);
      if (asked) {
        check('answers: a reader cannot answer (403)',
          (await failsWith(() => inbox.answerAgentQuestion(reader, asked.thread_id, asked.message_id, 'Go ahead.'))) === 403);
        const answered = await inbox.answerAgentQuestion(owner, asked.thread_id, asked.message_id, 'Yes, file it on Acme Roofing.');
        const state = (await rows<{ status: string }>(db, 'SELECT status FROM pm.messages WHERE id=$1', [asked.message_id]))[0];
        check('answers: an answer is kept and the email goes back to the agent', answered.message_id === asked.message_id && state.status === 'new', state);
        const waitingAfter = await api(questions.GET, 'GET', '/api/v1/inbound-emails/questions', keys.planner);
        check('questions api: an answered question leaves the list', (waitingAfter.body.data ?? []).every((row: Payload) => row.message_id !== asked.message_id), waitingAfter.body);
        const agentView = await api(detail.GET, 'GET', `/api/v1/inbound-emails/${asked.message_id}`, keys.planner, { id: asked.message_id });
        const theirAnswers = (agentView.body.data?.answers ?? []) as Payload[];
        check('answers: the agent reads the answer with its question and who gave it',
          theirAnswers.length === 1 && theirAnswers[0].answer === 'Yes, file it on Acme Roofing.' && theirAnswers[0].question === asked.question && !!theirAnswers[0].answered_by, theirAnswers);
        const shownAnswer = (await inbox.threadDetail(owner, asked.thread_id)).messages.find((m) => m.id === asked.message_id)?.answer;
        check('answers: the thread shows the answer under the question', shownAnswer?.text === 'Yes, file it on Acme Roofing.' && !!shownAnswer.by, shownAnswer);
        check('answers: answering again while the agent has it is 409',
          (await failsWith(() => inbox.answerAgentQuestion(owner, asked.thread_id, asked.message_id, 'Again'))) === 409);
      }
    }

    // ---- A task from an email ----------------------------------------------
    {
      const createTask = await import('../src/app/api/v1/inbound-emails/[id]/tasks/route');
      const inboxAlias = await import('../src/app/api/v1/inbox/messages/[id]/tasks/route');
      const taskKey = `pk_live_${randomUUID()}`;
      await db.query('INSERT INTO api_keys(key_hash, team_member_id, scopes) VALUES ($1,$2,$3)', [hash(taskKey), ids.planner,
        ['inbound_email.read', 'inbound_email.triage', 'tasks.create', 'tasks.manage_all', 'projects.read']]);
      const taskBody = (projectId: string, title: string) => ({ project_id: projectId, title, description: 'From the email', assignee_ids: [ids.owner] });
      const tasksBefore = (await rows(db, 'SELECT count(*)::int AS n FROM tasks'))[0].n;
      const outOfScope = await api(createTask.POST, 'POST', `/api/v1/inbound-emails/${reply.id}/tasks`, taskKey, { id: reply.id }, taskBody(ids.other, 'Not theirs'));
      check('task from email: a project outside the scope is 422 and no task is created', outOfScope.status === 422
        && outOfScope.body.error.details.reason === 'project_out_of_scope' && (await rows(db, 'SELECT count(*)::int AS n FROM tasks'))[0].n === tasksBefore, outOfScope.body);
      const madeTask = await api(inboxAlias.POST, 'POST', `/api/v1/inbox/messages/${reply.id}/tasks`, taskKey, { id: reply.id }, taskBody(ids.acme2, 'Gutter quote'));
      const madeLinks = await rows(db, "SELECT relation, triage_id FROM pm.task_links WHERE task_id = $1", [madeTask.body.data?.id]);
      check('task from email: in scope it creates the task, links it as created before any triage, and files its project', madeTask.status === 201
        && madeTask.body.data.project_id === ids.acme2 && madeTask.body.data.email_link.source === 'inferred'
        && madeLinks.length === 1 && madeLinks[0].relation === 'created' && madeLinks[0].triage_id === null, [madeTask.body, madeLinks]);
      const noTriageScope = await api(createTask.POST, 'POST', `/api/v1/inbound-emails/${reply.id}/tasks`, keys.planner, { id: reply.id }, taskBody(ids.acme, 'x'));
      check('task from email: a key without tasks.create is refused', noTriageScope.status === 403, noTriageScope.body);
    }

    // ---- Response snapshot ---------------------------------------------
    // What the agent API and the Inbox return at the end of this run, with
    // ids and times normalized. Storage moves under it must not change a byte;
    // INBOX_SNAPSHOT=update rewrites it after an intended change.
    {
      await settle();
      const questions = await import('../src/app/api/v1/inbound-emails/questions/route');
      const listed = await api(list.GET, 'GET', '/api/v1/inbound-emails?limit=100', keys.planner);
      const messageIds = ((listed.body.data ?? []) as Payload[]).map((row) => String(row.id));
      const details = [];
      for (const id of messageIds) details.push((await api(detail.GET, 'GET', `/api/v1/inbound-emails/${id}`, keys.planner, { id })).body);
      const ownerThreads = await inbox.listThreads(owner, allThreads);
      const threadDetails = [];
      for (const thread of ownerThreads.threads) threadDetails.push(await inbox.threadDetail(owner, thread.id));
      const taskIds = (await rows<{ task_id: string }>(db, 'SELECT DISTINCT task_id FROM pm.task_links ORDER BY task_id')).map((row) => row.task_id);
      const taskEmails = [];
      for (const id of taskIds) taskEmails.push((await api(taskEmailsRoute.GET, 'GET', `/api/v1/tasks/${id}/emails`, keys.planner, { id })).body);
      const captured = {
        list: listed.body,
        details,
        unsummarized: (await api(unsummarized.GET, 'GET', '/api/v1/inbound-emails/triage/unsummarized', keys.planner)).body,
        questions: (await api(questions.GET, 'GET', '/api/v1/inbound-emails/questions', keys.planner)).body,
        signal: (await api(signal.GET, 'GET', '/api/v1/inbound-emails/signal', keys.planner)).body,
        inbox: ownerThreads,
        threads: threadDetails,
        taskEmails,
      };
      // Every id is named by what it is, from data that does not change run to
      // run (random ids and arrival order do); then arrays are sorted, so the
      // comparison is about content, not order (the checks above own order).
      const labels = new Map<string, string>();
      const name = (id: unknown, label: string) => {
        if (typeof id === 'string' && !labels.has(id)) labels.set(id, label);
      };
      const label = async (sql: string, prefix: string) => {
        const seen = new Map<string, number>();
        for (const row of await rows<{ id: string; k: string | null }>(db, sql)) {
          const key = `${prefix}:${row.k ?? '?'}`;
          const n = (seen.get(key) ?? 0) + 1;
          seen.set(key, n);
          name(row.id, n === 1 ? key : `${key}#${n}`);
        }
      };
      for (const [key, value] of Object.entries(ids)) name(value, `ids.${key}`);
      await label('SELECT id, name AS k FROM team_members ORDER BY name, id', 'member');
      await label('SELECT id, name AS k FROM projects ORDER BY name, id', 'project');
      await label('SELECT id, name AS k FROM contacts ORDER BY name, id', 'contact');
      await label('SELECT id, name AS k FROM pm.inboxes ORDER BY name, id', 'inbox');
      await label('SELECT id, title AS k FROM tasks ORDER BY title, created_at, id', 'task');
      await label("SELECT m.id, i.name || '/' || coalesce(m.internet_message_id, m.provider_email_id) AS k FROM pm.messages m JOIN pm.inboxes i ON i.id = m.inbox_id ORDER BY 2, m.created_at", 'message');
      await label(`SELECT t.id, i.name || '/' || (SELECT min(coalesce(m.internet_message_id, m.provider_email_id)) FROM pm.messages m WHERE m.thread_id = t.id) AS k
        FROM pm.conversations t JOIN pm.inboxes i ON i.id = t.inbox_id ORDER BY 2, t.created_at`, 'thread');
      await label("SELECT a.id, coalesce(m.internet_message_id, m.provider_email_id) || '#' || a.position AS k FROM pm.attachments a JOIN pm.messages m ON m.id = a.message_id ORDER BY 2", 'attachment');
      await label('SELECT id, sha256 AS k FROM pm.files ORDER BY sha256, created_at', 'file');
      await label("SELECT t.id, coalesce(m.internet_message_id, m.provider_email_id) || '/' || t.summary AS k FROM pm.triage t JOIN pm.messages m ON m.id = t.message_id ORDER BY 2, t.created_at", 'triage');
      await label("SELECT a.id, coalesce(m.internet_message_id, m.provider_email_id) || '/' || a.answer AS k FROM pm.answers a JOIN pm.messages m ON m.id = a.message_id ORDER BY 2, a.created_at", 'answer');
      await label("SELECT d.id, coalesce(m.internet_message_id, m.provider_email_id) || '/' || coalesce(d.instructions, '') AS k FROM pm.reply_drafts d JOIN pm.messages m ON m.id = d.message_id ORDER BY 2, d.created_at", 'draft');
      await label("SELECT id, match_kind || ':' || match_value || ':' || coalesce(topic, '') AS k FROM pm.sender_rules ORDER BY 2, created_at", 'rule');
      await label('SELECT id, routing_address AS k FROM pm.endpoints ORDER BY routing_address', 'endpoint');
      await label('SELECT id, title AS k FROM reminders ORDER BY title, created_at', 'reminder');
      const canonical = (value: unknown): unknown => {
        if (Array.isArray(value)) return value.map(canonical).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
        if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, canonical(inner)]));
        return value;
      };
      const named = JSON.stringify(captured)
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (id) => `<${labels.get(id.toLowerCase()) ?? 'unknown id'}>`)
        .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}(:?\d{2})?)?/g, '<time>')
        .replace(/"request_id":"[^"]*"/g, '"request_id":"<request>"');
      const normalized = JSON.stringify(canonical(JSON.parse(named)), null, 1);
      const { readFile, writeFile } = await import('node:fs/promises');
      const snapshotPath = new URL('./fixtures/inbox-api-snapshot.json', import.meta.url);
      const stored = await readFile(snapshotPath, 'utf8').catch(() => null);
      const storedLines = stored?.replace(/\r/g, '').split('\n') ?? null;
      const lines = `${normalized}\n`.split('\n');
      if (storedLines === null || process.env.INBOX_SNAPSHOT === 'update') await writeFile(snapshotPath, `${normalized}\n`);
      else check('snapshot: agent API and Inbox responses match the stored snapshot', storedLines.join('\n') === lines.join('\n'),
        lines.map((line, i) => [i + 1, line, storedLines[i]]).find(([, line, was]) => line !== was));
    }

    // ---- A read stays under its budget, with addressing facts -------------
    {
      // Sam's personal inbox, with an alias that forwards to it.
      const personal = randomUUID();
      await db.query(`INSERT INTO pm.inboxes(id, name, address, owner_member_id, aliases) VALUES ($1,'Sam personal','sam.inbox@agency.example',$2,ARRAY['sam.alias@agency.example'])`, [personal, ids.owner]);
      const conversationIn = async (inbox: string, subject: string) =>
        (await rows(db, `INSERT INTO pm.conversations (inbox_id, subject_normalized, channel, last_message_at) VALUES ($1,$2,'email',now()) RETURNING id`, [inbox, subject.toLowerCase()]))[0].id as string;
      const mail = async (inbox: string, conversation: string, n: number, own: string, history: string, recipients: [string, string, string][]) => {
        const text = history ? `${own}\n\nOn an earlier day, someone wrote:\n${history.split('\n').map((line) => `> ${line}`).join('\n')}` : own;
        const [row] = await rows(db, `INSERT INTO pm.messages (inbox_id, thread_id, channel, status, provider, provider_email_id, internet_message_id, received_at, subject, kind, auth, text_body, html_body, new_text)
          VALUES ($1,$2,'email','new','test',$3,$3,$4,'Re: Spring launch','person','{"trust":"trusted"}',$5,$6,$7) RETURNING id`,
        [inbox, conversation, `budget-${conversation}-${n}@acme-roofing.example`, new Date(Date.UTC(2026, 10, 1, 9, n)).toISOString(), text, `<div>${text.replace(/\n/g, '<br>')}</div>`, own]);
        for (const [position, [kind, address, name]] of recipients.entries())
          await db.query('INSERT INTO pm.participants (message_id, kind, address, name, position) VALUES ($1,$2,$3,$4,$5)', [row.id, kind, address, name, position]);
        return row.id as string;
      };
      const read = (id: string, query = '') => api(detail.GET, 'GET', `/api/v1/inbox/messages/${id}${query}`, keys.owner, { id });

      // A 30-message thread, each quoting all before it; the newest is a 154-character reply.
      const longThread = await conversationIn(personal, 'Spring launch');
      const paragraph = (n: number) => `Update ${n}: ${'the banner copy, the red truck photo and the phone number all need another pass before launch. '.repeat(25)}`;
      let history = '';
      const threadIds: string[] = [];
      for (let n = 1; n <= 29; n += 1) {
        threadIds.push(await mail(personal, longThread, n, paragraph(n), history, [['from', 'dana@acme-roofing.example', 'Dana Wu'], ['to', 'sam.inbox@agency.example', 'Sam']]));
        history = `${paragraph(n)}\n${history}`;
      }
      const lastReply = 'Thanks Sam. One last thing before Friday: can the phone number in the header be bold and a little larger? Everything else looks ready to go live now. Dana';
      check('budget: the realistic reply is 154 characters', lastReply.length === 154, lastReply.length);
      const newest = await mail(personal, longThread, 30, lastReply, history, [['from', 'dana@acme-roofing.example', 'Dana Wu'], ['to', 'sam.inbox@agency.example', 'Sam']]);
      threadIds.push(newest);
      const fullSize = (await rows(db, 'SELECT sum(length(text_body) + length(html_body))::int AS n FROM pm.messages WHERE thread_id=$1', [longThread]))[0].n as number;
      const long = await read(newest);
      const ld = long.body.data;
      const size = JSON.stringify(long.body.data).length;
      const others = (ld?.thread?.messages ?? []).filter((m: Payload) => !m.is_current);
      const shownIds = others.map((m: Payload) => m.id);
      check('budget: a 30-message thread with quoted history fits the default 60000 characters', long.status === 200 && fullSize > 300_000 && size <= 60_000, { status: long.status, fullSize, size });
      check('budget: the newest email\'s new_text is intact and comes before the thread and the whole text', ld.new_text === lastReply && ld.new_text_truncated === false
        && Object.keys(ld).indexOf('new_text') < Object.keys(ld).indexOf('thread') && Object.keys(ld).indexOf('thread') < Object.keys(ld).indexOf('text'), Object.keys(ld));
      check('budget: payload_truncated, with the oldest messages left out first and counted', ld.payload_truncated === true && typeof ld.truncation_note === 'string'
        && ld.thread.message_count === 30 && ld.thread.trimmed_messages > 0 && ld.thread.trimmed_messages + others.length === 29
        && isDeepStrictEqual(shownIds, threadIds.slice(29 - others.length, 29))
        && isDeepStrictEqual(ld.thread.trimmed_message_ids, threadIds.slice(0, ld.thread.trimmed_messages)), { trimmed: ld.thread.trimmed_messages, shown: others.length });
      check('budget: earlier messages carry their own words only, never text or HTML', others.length > 0
        && others.every((m: Payload) => m.text === null && m.html_text === null && m.text_omitted === true && typeof m.new_text === 'string' && m.new_text.startsWith('Update ') && Array.isArray(m.to) && 'sent_at' in m), others[0]);
      check('budget: html_text is left out when text has the words', ld.html_text === null && ld.html_text_omitted === true && typeof ld.text === 'string' && ld.text.startsWith(lastReply), ld.html_text_omitted);
      const oldest = await read(ld.thread.trimmed_message_ids[0]);
      check('budget: a trimmed message reads in full by its own id', oldest.status === 200 && oldest.body.data.new_text === paragraph(1) && oldest.body.data.text === paragraph(1), oldest.body.data?.new_text?.length);
      const wider = await read(newest, '?max_chars=200000');
      check('budget: a larger max_chars shows more of the thread', wider.status === 200 && wider.body.data.thread.trimmed_messages < ld.thread.trimmed_messages && JSON.stringify(wider.body.data).length <= 200_000, wider.body.data?.thread?.trimmed_messages);
      const readOn = await read(newest, `?text_offset=${ld.next_text_offset}`);
      check('budget: the note says how to read on, and the next part starts where this one stopped', ld.truncation_note.includes(`text_offset=${ld.next_text_offset}`)
        && ld.next_text_offset === ld.text.length && readOn.status === 200 && wider.body.data.text.startsWith(ld.text + readOn.body.data.text.slice(0, 500)), ld.truncation_note);
      check('budget: max_chars must be a whole number', (await read(newest, '?max_chars=lots')).status === 400);
      // A reminder from a message the bounded read trimmed still reaches the triage context.
      const contextRoute = await import('../src/app/api/v1/inbox/messages/[id]/context/route');
      const oldestId = ld.thread.trimmed_message_ids[0];
      const [oldReminder] = await rows(db, `INSERT INTO pm.reminders (title, source_message_id, owner_id, created_by, status) VALUES ('Send Dana the launch checklist', $1, $2, $2, 'open') RETURNING id`, [oldestId, ids.owner]);
      const context = await api(contextRoute.GET, 'GET', `/api/v1/inbox/messages/${newest}/context`, keys.owner, { id: newest });
      const contextTrimmed = context.body.data?.message?.thread?.trimmed_message_ids ?? [];
      check('budget: the triage context keeps an open reminder from a trimmed old message', context.status === 200 && contextTrimmed.includes(oldestId)
        && (context.body.data.conversation.reminders as Payload[]).some((r) => r.id === oldReminder.id), context.body.data?.conversation?.reminders ?? context.body);

      // Addressing: Sam in To by a plus-tag, then only in Cc by the inbox's alias.
      const shortThread = await conversationIn(personal, 'Invoice');
      const first = await mail(personal, shortThread, 1, 'Can you send the invoice?', '', [['from', 'dana@acme-roofing.example', 'Dana Wu'], ['to', 'sam.inbox+clients@agency.example', 'Sam']]);
      const second = await mail(personal, shortThread, 2, 'Ben, can you pay the invoice Sam sent?', '', [['from', 'dana@acme-roofing.example', 'Dana Wu'], ['to', 'ben@birchpartners.example', 'Ben Ortiz'], ['to', 'accounts@birchpartners.example', ''], ['cc', 'sam.alias@agency.example', 'Sam']]);
      const firstRead = (await read(first)).body.data;
      check('addressing: a plus-tag variant of the inbox address is the owner in To', isDeepStrictEqual(firstRead.addressing, { owner_position: 'to', was_in_to_earlier: false, to_names: ['Sam'] }), firstRead.addressing);
      const secondRead = (await read(second)).body.data;
      check('addressing: an alias in Cc after being in To reads cc, was_in_to_earlier', isDeepStrictEqual(secondRead.addressing, { owner_position: 'cc', was_in_to_earlier: true, to_names: ['Ben Ortiz', 'accounts@birchpartners.example'] }), secondRead.addressing);
      const shared = (await api(detail.GET, 'GET', `/api/v1/inbound-emails/${orig.id}`, keys.planner, { id: orig.id })).body.data;
      check('addressing: a shared inbox with no decision recipient has no person (null)', shared.addressing === null, shared.addressing);
    }

    check('no deletes: no inbound email route exports DELETE', [list, detail, attachmentUrl, attachmentLabel, triage, unsummarized, markSummarized, signal, webhook].every((m) => !('DELETE' in m)));
    await settle();
  } finally {
    uninstall();
    await server.close();
    await db.close();
  }

  // The needs_human rename on a database that already has needs_ciaran rows.
  const before = await createEmailDatabase('migration', { stopBeforeNeedsHuman: true });
  try {
    await before.exec(`
      INSERT INTO public.email_inboxes (id, name, address, routing_domain, routing_local_part)
        VALUES ('00000000-0000-4000-8000-0000000000e1', 'Ops', 'ops@example.com', 'relay.example.com', 'ops');
      INSERT INTO public.email_threads (id, inbox_id) VALUES ('00000000-0000-4000-8000-0000000000e2', '00000000-0000-4000-8000-0000000000e1');
      INSERT INTO public.email_messages (id, inbox_id, thread_id, status, provider, provider_email_id, internet_message_id)
        VALUES ('00000000-0000-4000-8000-0000000000e3', '00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000e2',
                'needs_ciaran', 'resend', 'old-1', 'old-1@example.com');
      INSERT INTO public.email_triage (message_id, outcome, urgent, summary, question_for_ciaran)
        VALUES ('00000000-0000-4000-8000-0000000000e3', 'needs_ciaran', true, 'Old triage', 'Decide this?');
    `);
    const needsHuman = await readMigration(NEEDS_HUMAN_MIGRATION);
    await before.exec(needsHuman);
    await before.exec(needsHuman); // safe to re-run on converted data
    const [msg] = await rows(before, "SELECT status FROM email_messages WHERE id='00000000-0000-4000-8000-0000000000e3'");
    const [tri] = await rows(before, "SELECT outcome, question_for_human, question_for_ciaran FROM email_triage WHERE message_id='00000000-0000-4000-8000-0000000000e3'");
    check('rename: existing needs_ciaran email and triage become needs_human, the question copied to question_for_human',
      msg.status === 'needs_human' && tri.outcome === 'needs_human' && tri.question_for_human === 'Decide this?' && tri.question_for_ciaran === 'Decide this?', [msg, tri]);
    const cleanup = await readMigration(NEEDS_HUMAN_CLEANUP_MIGRATION);
    await before.exec(cleanup);
    await before.exec(cleanup); // safe to re-run
    const [after] = await rows(before, "SELECT * FROM email_triage WHERE message_id='00000000-0000-4000-8000-0000000000e3'");
    check('rename step 2: question_for_ciaran is dropped and the question survives in question_for_human',
      !('question_for_ciaran' in after) && after.question_for_human === 'Decide this?', after);
    // A thread a person filed before the project_source rename.
    await before.exec(`
      INSERT INTO public.projects (id, name) VALUES ('00000000-0000-4000-8000-0000000000e4', 'Old client');
      UPDATE public.email_threads SET project_id = '00000000-0000-4000-8000-0000000000e4', project_source = 'ciaran'
        WHERE id = '00000000-0000-4000-8000-0000000000e2';
    `);
    const [beforeRename] = await rows(before, "SELECT updated_at FROM email_threads WHERE id='00000000-0000-4000-8000-0000000000e2'");
    const personRename = await readMigration(PROJECT_SOURCE_PERSON_MIGRATION);
    await before.exec(personRename);
    await before.exec(personRename); // safe to re-run
    const [renamed] = await rows(before, "SELECT project_source, updated_at FROM email_threads WHERE id='00000000-0000-4000-8000-0000000000e2'");
    let ciaranRefused = false;
    try {
      await before.exec("UPDATE public.email_threads SET project_source = 'ciaran' WHERE id = '00000000-0000-4000-8000-0000000000e2'");
    } catch {
      ciaranRefused = true;
    }
    check('rename: a thread set by a person moves from ciaran to person, untouched otherwise (updated_at kept), and ciaran is refused',
      renamed.project_source === 'person' && String(renamed.updated_at) === String(beforeRename.updated_at) && ciaranRefused,
      [renamed, beforeRename, ciaranRefused]);
    let refused = false;
    try {
      await before.exec("UPDATE public.email_messages SET status = 'needs_ciaran' WHERE id = '00000000-0000-4000-8000-0000000000e3'");
    } catch {
      refused = true;
    }
    check('rename: needs_ciaran can no longer be stored', refused);
  } finally {
    await before.close();
  }

  // The schema.sql snapshot stands on its own.
  // Live sync: every table the Inbox's reads list sends Realtime changes, reply drafts included, on a fresh
  // install (schema.sql) and through the migration on an existing one.
  {
    const { INBOX_TABLES } = await import('../src/lib/communications/inbox-types');
    const { createFullSchemaDatabase } = await import('./full-schema-db');
    const fresh = await createFullSchemaDatabase();
    const published = new Set((await rows<{ tablename: string }>(fresh,
      "SELECT tablename FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'pm'")).map((row) => row.tablename));
    await fresh.close();
    const missing = INBOX_TABLES.map((table) => table.replace(/^communications\./, '')).filter((table) => !published.has(table));
    const { PGlite: Pg } = await import('@electric-sql/pglite');
    const existing = new Pg();
    await existing.exec('CREATE SCHEMA pm; CREATE TABLE pm.reply_drafts (id int PRIMARY KEY); CREATE PUBLICATION supabase_realtime;');
    const threadsMigration = await readMigration('../supabase/migrations/20261125000500_inbox_threads.sql').catch(() => '');
    await existing.exec(threadsMigration);
    await existing.exec(threadsMigration); // safe to run twice
    const migrated = (await rows(existing, "SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'pm' AND tablename = 'reply_drafts'")).length;
    await existing.close();
    check('live sync: every Inbox read table, reply drafts included, is in the Realtime publication (schema.sql and the migration)',
      (INBOX_TABLES as readonly string[]).includes('communications.reply_drafts') && missing.length === 0 && migrated === 1, { missing, migrated });
  }

  const snapshot = await createEmailDatabase('schema');
  // 2.0 keeps the Inbox tables in pm: the 25 tables of the communications
  // schema, as the 2.0 move lists them (with its one view).
  const moveSql = await readMigration(MOVE_TO_PM_MIGRATION);
  const inboxTables = [...(moveSql.match(/app_relations text\[\] := ARRAY\[([\s\S]*?)\];/)?.[1] ?? '').matchAll(/'communications\.(\w+)'/g)]
    .map((m) => m[1]).filter((name) => name !== 'conversation_participants');
  check('schema.sql: the inbound email section loads',
    inboxTables.length === 25
    && (await rows(snapshot, "SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'pm' AND tablename = ANY($1)", [inboxTables]))[0].n === 25
    && (await rows(snapshot, "SELECT 1 FROM pg_tables WHERE schemaname = 'pm' AND tablename = 'contact_emails'")).length === 1, inboxTables);
  check('schema.sql: client sender addresses and the sender reason are in the snapshot',
    (await rows(snapshot, "SELECT 1 FROM pg_policies WHERE schemaname = 'pm' AND tablename = 'client_addresses'")).length === 2
    && (await rows(snapshot, "SELECT 1 FROM pg_constraint WHERE conname = 'message_candidates_reason_check' AND pg_get_constraintdef(oid) LIKE '%sender%'")).length === 1);
  await snapshot.close();

  if (failures.length) {
    console.error(`inbound email: ${passed} checks passed, ${failures.length} failed:\n - ${failures.join('\n - ')}`);
    process.exitCode = 1;
  } else {
    console.log(`inbound email: ${passed} checks passed.`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
