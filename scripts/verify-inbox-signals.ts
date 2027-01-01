/**
 * What the Inbox says about a sender and about mail an agent missed, and what
 * an agent is told:
 * - the word check finds a request for money, bank details, a login or gift
 *   cards, and never a mention of one;
 * - the impostor warning takes a sign on the sender and a risky ask together,
 *   and a person's word ends it;
 * - mail an agent should have read says so, in the agent's words;
 * - intake stores both for mail from outside, and for a teammate's forward
 *   checks whoever wrote it, leaving the teammate's own standing alone;
 * - asking for a plan or a reply wakes the agents of that inbox, and mail a
 *   person sent back skips the quiet wait;
 * - the triage context names what waits, who is on it, each project's
 *   sections and what people chose lately.
 *
 * Run: npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-inbox-signals.ts
 */
import { randomUUID } from 'node:crypto';
import { impostorOf, threadImpostor } from '../src/lib/communications/impostor';
import { riskyAsk, riskyAskOf, type RiskyAskKind } from '../src/lib/communications/risky-ask';
import { unreadNotice, type UnreadFacts } from '../src/lib/communications/unread';
import { forwardedBody } from '../src/lib/communications/email/forwarded';
import { lookalikeOf } from '../src/lib/communications/email/standing';
import { PLAN_CHAT_RULE, PLAN_RULES } from '../src/lib/communications/plan-rules';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { cpuMs } from './lib/steady';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 900)}`);
}

const ASKS: [string, RiskyAskKind][] = [
  ['Please update our bank details, all future payments should go to the new account.', 'new_bank_details'],
  ['Our bank details have changed. The new ones are attached.', 'new_bank_details'],
  ['Hi Sarah, we recently changed banks and the new instructions are attached.', 'new_bank_details'],
  ['Could you use the new account for this month\'s invoice?', 'new_bank_details'],
  ['Payments must now be made to the account below.', 'new_bank_details'],
  ['I\'d like to change my direct deposit before the next payroll.', 'new_bank_details'],
  ['Kindly send all remaining invoices to our updated bank account.', 'new_bank_details'],
  ['Please note our new bank account details for the retainer.', 'new_bank_details'],
  ['Can you pay the attached invoice today?', 'payment'],
  ['Please wire $4,800 to the vendor this afternoon.', 'payment'],
  ['I need you to process a payment before noon.', 'payment'],
  ['Hi Dana, transfer the remaining funds by Friday.', 'payment'],
  ['Are you free to handle a wire transfer for me?', 'payment'],
  ['Open the invoice and pay the balance now.', 'payment'],
  ['Please settle the outstanding balance.', 'payment'],
  ['Please send the payment for the website by Friday.', 'payment'],
  ['We need this payment made today.', 'payment'],
  ['Send me your card number so I can book the flights.', 'account_details'],
  ['Please confirm your bank account details to receive the refund.', 'account_details'],
  ['Please update your payment method to keep your plan.', 'account_details'],
  ['To release it we need your bank details.', 'account_details'],
  ['Could you send me the password for the store?', 'login'],
  ['Reply with the 6-digit code you just received.', 'login'],
  ['What is the code we texted you?', 'login'],
  ['Please share your login details with the new developer.', 'login'],
  ['Click the link below to verify your account.', 'sign_in_link'],
  ['Sign in here to keep your mailbox: https://example.test/x', 'sign_in_link'],
  ['Can you buy five gift cards and send me the codes on the back?', 'gift_cards'],
  ['I need some Apple gift cards for a client.', 'gift_cards'],
];

/** The same words, asking for nothing risky. */
const MENTIONS: string[] = [
  'Our invoice is attached.',
  'Payment received, thank you.',
  'Reset your password',
  'We\'ll pay you Friday.',
  'You asked to reset your password. If you didn\'t, ignore this email.',
  'Your payment of $240 went through.',
  'We sent the wire this morning.',
  'Can you send us the invoice?',
  'Please send the payment schedule when you can.',
  'Could you update the payment page copy?',
  'Please add the gift card banner to the homepage.',
  'Can you add gift cards to the store?',
  'We never ask you to share your password.',
  'Please don\'t send any money yet.',
  'Your verification code is 482913.',
  'Please pay attention to the spacing on mobile.',
  'Can you transfer the domain to our account?',
  'Please send the discount code for the spring sale.',
  'We\'ll review it and pay the invoice next week.',
  'I shared the password with Tom yesterday.',
  'Our account manager has changed, meet Priya.',
  'Can you add our bank details to the invoice template?',
  'Did you get the payment?',
  'Thanks for the quick payment!',
  'The checkout asks for card details twice, can you fix it?',
  'Please review the wire frames before Monday.',
  'How do I pay the invoice?',
  'Click here to see the new designs.',
  'Please confirm the meeting time.',
  'When we launch, customers can buy gift cards.',
  'Please send the code for the header so our developer can check it.',
  'Our bank is closed on Monday.',
  'Can you make the deposit button bigger?',
  'Your card ending 4242 was charged $20.',
  'Please update your calendar for the new account kickoff.',
  'The new bank landing page is ready to review.',
  'Please send over the wireframes and the payment flow.',
  'Could you send the login page design?',
  'Please use the new logo.',
  'Could you change the account page heading?',
  'We changed our bank holiday hours.',
  'Please approve the design and we will send the payment.',
  'Can you make sure the payment form works?',
  'Can you find the order on our site and send the money team a note?',
];

function words() {
  for (const [text, kind] of ASKS) check(`asks: ${text}`, riskyAsk(text)?.kind === kind, riskyAsk(text));
  for (const text of MENTIONS) check(`only mentions: ${text}`, riskyAsk(text) === null, riskyAsk(text));
  check('the riskiest of two asks is the one named', riskyAsk('Please pay the attached invoice. Our bank details have changed.')?.kind === 'new_bank_details');
  const started = cpuMs();
  riskyAsk('please send the '.repeat(20_000));
  const took = cpuMs() - started;
  check('a very long email is read quickly', took < 1000, took);
  check('the stored check reads back, and nothing else does', riskyAskOf({ risky_ask: { kind: 'login' } })?.kind === 'login'
    && riskyAskOf({ risky_ask: { kind: 'other' } }) === null && riskyAskOf(null) === null);
}

const LOOKALIKE = { code: 'lookalike_domain', text: 'crestfinancial-billing.com looks like crestfinancial.com, a domain you work with, but it is a different one.' };
const CREST = { who: 'Crest', writes_from: 'crestfinancial.com', came_from: 'crestfinancial-billing.com' };
const MONEY = { risky_ask: { kind: 'new_bank_details' } };

function impostors() {
  const sender = { name: 'Crest Billing', address: 'accounts@crestfinancial-billing.com' };
  const suspicious = (signals: { code: string; text: string }[], extra: object = {}) => ({ trust: 'trusted', standing: 'suspicious', signals, ...extra });
  const both = impostorOf({ auth: suspicious([LOOKALIKE], { impostor: CREST, ...MONEY }), sender });
  check('impostor: a lookalike asking for new bank details', both?.label === 'This may not be Crest'
    && both.reason === 'Crest writes from crestfinancial.com. This came from crestfinancial-billing.com and asks you to change where money goes.', both);
  check('impostor: a sign with nothing risky asked is no warning', impostorOf({ auth: suspicious([LOOKALIKE], { impostor: CREST }), sender }) === null);
  check('impostor: a risky ask from somebody ordinary is no warning', impostorOf({ auth: { trust: 'trusted', standing: 'verified', signals: [{ code: 'verified', text: 'x' }], ...MONEY }, sender }) === null);
  const failed = [{ code: 'dkim_failed', text: 'x' }, { code: 'dmarc_failed', text: 'x' }];
  check('impostor: a failed DKIM and DMARC check alone never warns', impostorOf({ auth: suspicious(failed, MONEY), sender }) === null);
  const planOnly = impostorOf({ auth: suspicious([LOOKALIKE], { impostor: CREST }), sender, plan_risky_ask: true });
  check('impostor: the plan saying it is risky counts too, in words that hold', planOnly?.reason === 'Crest writes from crestfinancial.com. This came from crestfinancial-billing.com and asks for money or private details.', planOnly);
  const person = { verdict: 'real', by: randomUUID(), at: '2026-12-28T10:00:00Z', previous: { standing: 'suspicious', signals: [LOOKALIKE] } };
  check('impostor: a sender a person confirmed never warns', impostorOf({ auth: suspicious([LOOKALIKE], { impostor: CREST, ...MONEY, sender_check: person }), sender, plan_risky_ask: true }) === null);
  const replies = impostorOf({ auth: suspicious([{ code: 'reply_to_elsewhere', text: 'Replies would go to mail.example, not solstice.example.' }], { risky_ask: { kind: 'gift_cards' } }), sender: { name: 'Rae Moss', address: 'rae@solstice.example' } });
  check('impostor: a sign with no second address says the sign', replies?.label === 'This may not be Rae Moss'
    && replies.reason === 'Replies would go to mail.example, not solstice.example. It asks you to buy gift cards.', replies);
  const nobody = impostorOf({ auth: suspicious([{ code: 'reply_to_elsewhere', text: 'Replies go elsewhere.' }], MONEY), sender: null });
  check('impostor: with no name at all it still reads', nobody?.label === 'This may not be who it says', nobody);
  const forward = impostorOf({ auth: { trust: 'trusted', standing: 'verified', signals: [], impostor: { ...CREST, original_signals: [LOOKALIKE] }, ...MONEY }, sender });
  check('impostor: a fake a verified teammate forwarded warns about whoever wrote it', forward?.label === 'This may not be Crest', forward);
  const thread = threadImpostor([{ auth: suspicious([LOOKALIKE], { impostor: CREST, ...MONEY }), sender }, { auth: { trust: 'trusted' }, sender }]);
  check('impostor: a conversation keeps its newest warning', thread?.label === 'This may not be Crest', thread);

  const known = ['crestfinancial.com', 'neoforge.example', 'acme.com'];
  check('lookalike: a billing word added', lookalikeOf('crestfinancial-billing.com', known) === 'crestfinancial.com' && lookalikeOf('secure-crestfinancial.com', known) === 'crestfinancial.com'
    && lookalikeOf('crestfinancialpayments.com', known) === 'crestfinancial.com');
  check('lookalike: other words, a newsletter domain and a short name are not', lookalikeOf('crestfinancial-garden.com', known) === null && lookalikeOf('mail.crestfinancial-mail.com', known) === null
    && lookalikeOf('acme-billing.com', known) === null && lookalikeOf('crestfinancial.com', known) === null);
}

function unread() {
  const now = Date.parse('2026-12-28T15:00:00Z');
  const base: UnreadFacts = { status: 'new', kind: 'person', topic: null, received_at: '2026-12-28T10:00:00Z', muted: false, sorting_state: 'configured' };
  const notice = (facts: Partial<UnreadFacts> = {}) => unreadNotice({ ...base, ...facts }, now);
  check('unread: five hours unread is said, since it came', notice()?.since === base.received_at && notice()?.reason === 'I haven\'t read this one yet.', notice());
  check('unread: not in the first half hour, nor after a week', notice({ received_at: '2026-12-28T14:31:00Z' }) === null && notice({ received_at: '2026-12-28T14:29:00Z' }) !== null
    && notice({ received_at: '2026-12-21T14:00:00Z' }) === null);
  check('unread: sent back counts from then', notice({ received_at: '2026-11-01T10:00:00Z', requeued_at: '2026-12-28T13:00:00Z' })?.since === '2026-12-28T13:00:00Z'
    && notice({ requeued_at: '2026-12-28T14:45:00Z' }) === null);
  check('unread: read, muted, a code or a newsletter is never overdue', notice({ status: 'handled' }) === null && notice({ muted: true }) === null
    && notice({ topic: 'code' }) === null && notice({ kind: 'marketing' }) === null);
  check('unread: nobody is late when sorting is off or a person reads it', (['off', 'no_handler', 'no_assistant', 'missing_handler', 'missing_access', undefined] as const).every((state) => notice({ sorting_state: state }) === null));
  const because = (agent: UnreadFacts['agent']) => notice({ agent })?.reason;
  check('unread: it came while the agent was paused', because({ state: 'paused', since: '2026-12-28T09:00:00Z' } as UnreadFacts['agent']) === 'I haven\'t read this one. It came in while I was paused.');
  check('unread: paused only since', because({ state: 'paused', since: '2026-12-28T12:00:00Z' } as UnreadFacts['agent']) === 'I haven\'t read this one. I\'m paused.');
  check('unread: out of budget, and offline', because({ state: 'on_hold', reason: 'budget_used_up' } as UnreadFacts['agent']) === 'I haven\'t read this one. My AI budget for this month is used up.'
    && because({ state: 'broken', reason: 'offline' } as UnreadFacts['agent']) === 'I haven\'t read this one. I\'m offline.');
  check('unread: assistants turned off for everyone is a choice', notice({ agent: { state: 'on_hold', reason: 'assistants_off' } as UnreadFacts['agent'] }) === null);
}

async function guidance() {
  const { PM_INBOX_GUIDE } = await import('../src/lib/mcp/guide');
  const { PM_TOOLS } = await import('../src/lib/mcp/tools');
  const { endpoints } = await import('../src/app/api/docs/docs-data');
  const tool = PM_TOOLS.find((one) => one.name === 'submit_triage_plan')!;
  const docs = endpoints.find((one) => one.method === 'POST' && one.path === '/api/v1/inbox/messages/:id/plan')!;
  const times = (text: string, part: string) => text.split(part).length - 1;
  for (const rule of PLAN_RULES) {
    check(`guidance: the guide, the tool and the docs each say it once: ${rule.slice(0, 40)}`,
      [PM_INBOX_GUIDE, tool.detail, docs.description].every((text) => times(text, rule) === 1), [PM_INBOX_GUIDE, tool.detail, docs.description].map((text) => times(text, rule)));
  }
  check('guidance: a plan is changed from the chat, never doubled', times(PM_INBOX_GUIDE, PLAN_CHAT_RULE) === 1);
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ids = {
  owner: id(1), planner: id(2), helper: id(3), assistant: id(4), idle: id(5), sam: id(6),
  crest: id(10), other: id(11), team: id(15), inbox: id(20), personal: id(21), manual: id(22),
  priya: id(40), section: id(50), doneSection: id(51),
};

const PASS = { spf: 'pass', dkim: 'pass', dmarc: 'pass' };
const FORWARDED = (from: string, body: string) => `Is this one real?\n\n---------- Forwarded message ---------\nFrom: ${from}\nDate: Mon, Dec 28, 2026 at 9:00 AM\nSubject: Remittance\nTo: Sam <sam@agency.example>\n\n${body}\n\nOn Fri, Dec 25, 2026 at 9:00 AM Sam <sam@agency.example> wrote:\n> Please send me your password.`;

async function database() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db);
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key' });
  try {
    const q = async <T = Record<string, unknown>>(text: string, params: unknown[] = []) => (await db.query<T>(text, params)).rows;
    await db.exec(`
      INSERT INTO pm.team_members (id, name, email, role) VALUES
        ('${ids.owner}', 'Morgan Lee', 'morgan@agency.example', 'owner'), ('${ids.sam}', 'Sam Rivera', 'sam@agency.example', 'member'),
        ('${ids.planner}', 'Planner', 'planner-bot@agency.example', 'agent'), ('${ids.helper}', 'Helper', 'helper-bot@agency.example', 'agent'),
        ('${ids.idle}', 'Idle', 'idle-bot@agency.example', 'agent');
      INSERT INTO pm.team_members (id, name, email, role, delegate_of) VALUES ('${ids.assistant}', 'Sage', 'sage-bot@agency.example', 'agent', '${ids.sam}');
      INSERT INTO pm.projects (id, name, status) VALUES ('${ids.crest}', 'Crest', 'active'), ('${ids.other}', 'Solstice', 'active');
      INSERT INTO pm.contacts (id, name, email, company) VALUES ('${ids.priya}', 'Priya Nair', 'priya@crestfinancial.com', 'Crest');
      INSERT INTO pm.initiatives (id, project_id, name, status) VALUES ('${ids.section}', '${ids.crest}', 'Website', 'active'), ('${ids.doneSection}', '${ids.crest}', 'Launch', 'done');
      INSERT INTO pm.groups (id, name, slug) VALUES ('${ids.team}', 'Bots', 'bots');
      INSERT INTO pm.group_members (group_id, member_id) VALUES ('${ids.team}', '${ids.helper}');
      UPDATE pm.business_settings SET inbound_email_domain = 'relay.example.test';
      INSERT INTO pm.own_domains (domain) VALUES ('agency.example') ON CONFLICT DO NOTHING;
      INSERT INTO pm.client_domains (domain, project_id) VALUES ('crestfinancial.com', '${ids.crest}');
      INSERT INTO pm.inboxes (id, name, address, triage_mode) VALUES ('${ids.inbox}', 'Hello', 'hello@agency.example', 'plans'), ('${ids.manual}', 'Jobs', 'jobs@agency.example', 'plans');
      INSERT INTO pm.inboxes (id, name, address, triage_mode, owner_member_id) VALUES ('${ids.personal}', 'Sam', 'sam.inbox@agency.example', 'plans', '${ids.sam}');
      INSERT INTO pm.inbox_handlers (inbox_id, handler_member_id) VALUES ('${ids.inbox}', '${ids.planner}');
      INSERT INTO pm.inbox_handlers (inbox_id, handler_group_id) VALUES ('${ids.inbox}', '${ids.team}');
    `);
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const { ingestInbound } = await import('../src/lib/communications/email/ingest');
    const service = getServiceClient();
    const [{ address: relay }] = await q<{ address: string }>('SELECT routing_address AS address FROM pm.inboxes WHERE id = $1', [ids.inbox]);
    const deliver = async (mail: { from: string; name: string; subject?: string; text: string }) => {
      const key = randomUUID();
      const outcome = await ingestInbound(service, {
        provider: 'resend', provider_email_id: key, received_at: new Date().toISOString(), delivered_to: [relay], message_id: `<${key}@mail.example>`,
        in_reply_to: [], references: [], subject: mail.subject ?? 'Hello', date: new Date().toISOString(),
        from: { address: mail.from, name: mail.name }, to: [{ address: 'hello@agency.example', name: '' }], cc: [], reply_to: [], headers: [],
        text: mail.text, html: null, provider_auth: PASS, raw: null, attachments: [],
      });
      const [row] = await q<{ id: string; thread_id: string; status: string; auth: Record<string, any>; routing_basis: string; original_from_address: string | null; original_from_name: string | null }>( // eslint-disable-line @typescript-eslint/no-explicit-any -- stored json, read loosely
        'SELECT id, thread_id, status, auth, routing_basis, original_from_address, original_from_name FROM pm.messages WHERE provider_email_id = $1', [key]);
      if (!row) throw new Error(`not stored: ${JSON.stringify(outcome)}`);
      return row;
    };

    // Intake.
    const fake = await deliver({ from: 'accounts@crestfinancial-billing.com', name: 'Crest Billing', text: 'Hi Sam,\n\nPlease update our bank details before Friday. All future payments should go to the new account.' });
    check('intake: the word check and who it poses as are stored with the standing', fake.auth.standing === 'suspicious' && fake.auth.risky_ask?.kind === 'new_bank_details'
      && fake.auth.impostor?.who === 'Crest' && fake.auth.impostor.writes_from === 'crestfinancial.com' && fake.auth.impostor.came_from === 'crestfinancial-billing.com', fake.auth);
    const warned = impostorOf({ auth: fake.auth, sender: { name: 'Crest Billing', address: 'accounts@crestfinancial-billing.com' } });
    check('intake: which makes the warning whole', warned?.label === 'This may not be Crest' && warned.reason.startsWith('Crest writes from crestfinancial.com.'), warned);
    const honest = await deliver({ from: 'priya@crestfinancial.com', name: 'Priya Nair', text: 'Can you pay the attached invoice today?\n\nOn Fri, Dec 25, 2026 at 9:00 AM Sam <sam@agency.example> wrote:\n> Send me your password.' });
    check('intake: the real client keeps the check, on her new words alone, and no impostor', honest.auth.risky_ask?.kind === 'payment' && !honest.auth.impostor && honest.auth.standing === 'verified', honest.auth);
    const calm = await deliver({ from: 'rae@solstice.example', name: 'Rae Moss', text: 'The payment page looks great.' });
    check('intake: nothing asked stores nothing', !('risky_ask' in calm.auth) && !('impostor' in calm.auth), calm.auth);
    const subject = await deliver({ from: 'rae@solstice.example', name: 'Rae Moss', subject: 'Please pay the attached invoice', text: 'See attached.' });
    check('intake: the subject is read too', subject.auth.risky_ask?.kind === 'payment', subject.auth);
    const borrowed = await deliver({ from: 'priya.nair.crest@gmail.com', name: 'Priya Nair', text: 'Could you buy five gift cards for the team?' });
    check('intake: a known name on a new address shows both addresses', borrowed.auth.impostor?.who === 'Priya Nair' && borrowed.auth.impostor.writes_from === 'priya@crestfinancial.com'
      && borrowed.auth.impostor.came_from === 'priya.nair.crest@gmail.com', borrowed.auth);
    const team = await deliver({ from: 'sam@agency.example', name: 'Sam Rivera', text: 'Please pay the hosting invoice today.' });
    check('intake: a teammate asking is not checked', team.auth.standing === 'verified' && !('risky_ask' in team.auth), team.auth);

    const forward = await deliver({ from: 'sam@agency.example', name: 'Sam Rivera', subject: 'Fwd: Remittance', text: FORWARDED('Priya Nair <priya@crestfinancial-billing.com>', 'Our bank details have changed. Please use the new account.') });
    const original = forward.auth.impostor?.original_signals?.map((signal: { code: string }) => signal.code).sort();
    check('intake: a teammate\'s forward checks whoever wrote it', forward.routing_basis === 'forwarded_original' && original?.join() === 'lookalike_domain,name_on_new_address' && forward.auth.risky_ask?.kind === 'new_bank_details', forward);
    check('intake: and leaves the teammate verified, with no warning of their own', forward.auth.standing === 'verified' && forward.auth.signals.every((signal: { code: string }) => signal.code === 'verified'), forward.auth);
    check('intake: the warning on the forward names the client', impostorOf({ auth: forward.auth, sender: { name: forward.original_from_name, address: forward.original_from_address } })?.label === 'This may not be Crest', forward.auth);
    const note = await deliver({ from: 'sam@agency.example', name: 'Sam Rivera', subject: 'Fwd: Remittance', text: FORWARDED('Rae Moss <rae@solstice.example>', 'The new pages are up.').replace('Is this one real?', 'Please pay this invoice today.') });
    check('intake: the teammate\'s note and older quoted mail are not the sender\'s ask', note.auth.standing === 'verified' && !('risky_ask' in note.auth) && !('impostor' in note.auth), note.auth);
    await q("UPDATE pm.messages SET auth = auth || $2::jsonb WHERE id = $1", [forward.id, JSON.stringify({ sender_check: { verdict: 'real', by: ids.owner, at: '2026-12-28T12:00:00Z', previous: { standing: 'verified', signals: [] } } })]);
    const again = await deliver({ from: 'sam@agency.example', name: 'Sam Rivera', subject: 'Fwd: Remittance', text: FORWARDED('Priya Nair <priya@crestfinancial-billing.com>', 'Our bank details have changed.') });
    check('intake: an original sender a person confirmed is not flagged on the next forward', !('impostor' in again.auth), again.auth);
    check('forward: no blank line under the header still finds the body', forwardedBody('Fwd: x', '---------- Forwarded message ---------\nFrom: Rae <rae@solstice.example>\nSubject: x\nTo: Sam <sam@agency.example>\nThe body starts here.') === 'The body starts here.'
      && forwardedBody('Hello', 'No forward here.') === null);

    // Waking the agents of an inbox.
    const { wakeInboxAgent } = await import('../src/lib/communications/inbox-wake');
    const woken = async (inbox: string, reason: 'plan' | 'reply') => {
      await q("DELETE FROM pm.event_feed WHERE event_type = 'inbox.requested'");
      await wakeInboxAgent(service, inbox, reason);
      return q<{ agent_id: string; data: { inbox?: { id?: string }; reason?: string } }>("SELECT agent_id, data FROM pm.event_feed WHERE event_type = 'inbox.requested' ORDER BY agent_id");
    };
    const shared = await woken(ids.inbox, 'plan');
    check('wake: the inbox\'s own agent and the one in its group, nobody else', shared.map((row) => row.agent_id).join() === [ids.planner, ids.helper].join() && shared.every((row) => row.data.reason === 'plan' && row.data.inbox?.id === ids.inbox), shared);
    const mine = await woken(ids.personal, 'reply');
    check('wake: a personal inbox wakes its person\'s assistant', mine.map((row) => row.agent_id).join() === ids.assistant && mine[0].data.reason === 'reply', mine);
    check('wake: an inbox no agent reads wakes nobody', (await woken(ids.manual, 'plan')).length === 0);
    await q("UPDATE pm.team_members SET status = 'suspended' WHERE id = $1", [ids.helper]);
    check('wake: a suspended agent stays asleep', (await woken(ids.inbox, 'plan')).map((row) => row.agent_id).join() === ids.planner);

    // The quiet wait.
    const { triageContext, triageQueue } = await import('../src/lib/communications/triage-context');
    const queued = async () => (await triageQueue(service, [ids.inbox], 'plans', 100)).map((row) => row.id);
    check('queue: mail that just came waits for its conversation to go quiet', !(await queued()).includes(honest.id));
    await q("UPDATE pm.messages SET status = 'handled' WHERE id = $1", [honest.id]);
    await q("UPDATE pm.messages SET status = 'new' WHERE id = $1", [honest.id]);
    check('queue: mail a person sent back is ready at once, and only that', (await queued()).join() === honest.id, await queued());

    // What the agent reads before it plans.
    const plan = async (message: { id: string; thread_id: string }, items: { type: string; state: string; payload: object; result?: object; by?: string; project?: string; at?: string }[]) => {
      const planId = randomUUID();
      await q(`INSERT INTO pm.plans (id, message_id, conversation_id, member_id, mode, status, summary) VALUES ($1, $2, $3, $4, 'live', 'applied', 'Crest wants two things.')`, [planId, message.id, message.thread_id, ids.planner]);
      const made: string[] = [];
      for (const [position, item] of items.entries()) {
        const itemId = randomUUID();
        await q(`INSERT INTO pm.plan_items (id, plan_id, position, conversation_id, mode, type, intent, project_id, payload, decision, state, result, resolved_by, resolved_at)
          VALUES ($1, $2, $3, $4, 'live', $5, 'new_work', $6, $7, 'propose', $8, $9, $10, $11)`,
        [itemId, planId, position, message.thread_id, item.type, item.project ?? ids.crest, JSON.stringify(item.payload), item.state, JSON.stringify(item.result ?? {}), item.by ?? null, item.by ? item.at ?? new Date().toISOString() : null]);
        made.push(itemId);
      }
      return made;
    };
    await q("INSERT INTO pm.conversation_projects (conversation_id, project_id, source) VALUES ($1, $2, 'person') ON CONFLICT DO NOTHING", [honest.thread_id, ids.crest]);
    const waiting = await plan(honest, [
      { type: 'create_task', state: 'pending', payload: { type: 'create_task', project_id: ids.crest, title: 'Add the size chart', description: 'x'.repeat(900), due_date: '2027-01-04', evidence: 'add a size chart', confidence: 'sure' } },
      { type: 'create_task', state: 'pending', payload: { type: 'create_task', project_id: ids.crest, title: 'Draw it', parent_item: 0 } },
      { type: 'ask', state: 'pending', payload: { type: 'ask', question: 'Which page?' } },
    ]);
    await plan(calm, [
      { type: 'create_task', state: 'accepted', by: ids.sam, at: '2026-12-27T10:00:00Z', payload: { type: 'create_task', title: 'Fix the footer', due_date: '2027-01-08' }, result: { suggested: { due_date: '2027-01-02' } } },
      { type: 'create_task', state: 'dismissed', by: ids.owner, at: '2026-12-27T11:00:00Z', payload: { type: 'create_task', title: 'Thank Rae' }, result: { left_out: true } },
      { type: 'create_task', state: 'accepted', by: ids.planner, payload: { type: 'create_task', title: 'By an agent' } },
      { type: 'create_task', state: 'accepted', by: ids.sam, project: ids.other, payload: { type: 'create_task', title: 'Elsewhere' } },
    ]);
    const [message] = await q("SELECT * FROM pm.messages WHERE id = $1", [honest.id]);
    const before = await q<{ id: string }>("INSERT INTO pm.reply_points (conversation_id, message_id, who, what, kind, state) VALUES ($1, $2, 'Priya', 'When does it go live?', 'info', 'open') RETURNING id", [honest.thread_id, honest.id]);
    await q("INSERT INTO pm.participants (message_id, kind, address, name) VALUES ($1, 'cc', 'lee@crestfinancial.com', 'Lee Park')", [honest.id]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the context is read loosely in checks
    const context = await triageContext(service, message as never, 'live') as Record<string, any>;
    const { waiting: shown, people, reply_owed: owed } = context.conversation;
    check('context: what waits, with its id and its own fields, never the question', shown.map((item: { id: string }) => item.id).join() === waiting.slice(0, 2).join()
      && shown[0].title === 'Add the size chart' && shown[0].due_date === '2027-01-04' && shown[0].message_id === honest.id && shown[0].description.length < 600 && !('evidence' in shown[0])
      && shown[1].under_item_id === waiting[0] && !('parent_item' in shown[1]), shown);
    check('context: replies owed keep their ids', owed.length === 1 && owed[0].id === before[0].id, owed);
    check('context: who is on it from outside, and who is a contact', people.length === 2 && people.find((one: { address: string }) => one.address === 'priya@crestfinancial.com')?.contact_id === ids.priya
      && people.find((one: { address: string }) => one.address === 'lee@crestfinancial.com')?.contact_id === null, people);
    const project = context.projects.find((one: { id: string }) => one.id === ids.crest);
    check('context: the project\'s open sections', JSON.stringify(project?.sections) === JSON.stringify([{ id: ids.section, name: 'Website' }]), project);
    check('context: what people chose here lately, newest first, never an agent\'s or another project\'s', JSON.stringify(context.recent_choices.choices) === JSON.stringify([
      { project_id: ids.crest, type: 'create_task', title: 'Thank Rae', choice: 'left_out' },
      { project_id: ids.crest, type: 'create_task', title: 'Fix the footer', choice: 'approved', changed: [{ field: 'due_date', suggested: '2027-01-02', chosen: '2027-01-08' }] },
    ]) && /^One-offs, not rules/.test(context.recent_choices.note), context.recent_choices);
    const added = JSON.stringify({ shown, people, sections: project?.sections, choices: context.recent_choices }).length;
    console.log(`  the context grew by ${added} characters here, of ${JSON.stringify(context).length}`);
    await db.exec(`INSERT INTO pm.plan_items (plan_id, position, conversation_id, mode, type, intent, project_id, payload, decision, state, resolved_by, resolved_at)
      SELECT p.id, 100 + g, p.conversation_id, 'live', 'create_task', 'new_work', '${ids.crest}', jsonb_build_object('title', repeat('t', 400)), 'propose', 'dismissed', '${ids.sam}', now() FROM pm.plans p, generate_series(1, 30) g WHERE p.message_id = '${calm.id}'`);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
    const busy = (await triageContext(service, message as never, 'live') as Record<string, any>).recent_choices.choices;
    check('context: at most the last 20 choices, each cut short', busy.length === 20 && JSON.stringify(busy).length < 6000, [busy.length, JSON.stringify(busy).length]);
  } finally {
    await server.close();
    await db.close();
  }
}

async function main() {
  words();
  impostors();
  unread();
  await guidance();
  await database();
  if (failures.length) {
    console.error(`inbox signals: ${failures.length} failed, ${passed} passed\n${failures.map((line) => `  - ${line}`).join('\n')}`);
    process.exit(1);
  }
  console.log(`inbox signals: ${passed} passed`);
}

main().catch((error) => { console.error(error); process.exit(1); });
