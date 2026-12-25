/**
 * Settings > Email and the Inbox's empty state from where each person stands
 * (src/lib/email-home.ts), one row per state in the email spec: receiving off
 * (the Owner keeps the same buttons, each wizard starts by turning email on;
 * everyone else gets the calm line), on with nothing, your inbox only, team
 * inboxes only, both, a problem, broken, loading and a failed read. Both pages
 * read the same state, so each row is checked for both. Also: the receiving
 * setup returns only to an inbox wizard. Pure logic; nothing touches a database.
 *
 *   npm run -s test:email-home
 */
import { updateMyInboxSchema } from '@/lib/communications/schemas';
import { inboxStatus } from '@/components/settings/email/inbox-status';
import { receivingSetupRow } from '@/components/settings/email/MailSetupCard';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { ASSISTANT_SETUP_RETURN, receivingHref, receivingNext } from '@/components/settings/email/email-links';
import { aiHomeHref } from '@/lib/ai-home';
import { emailHomeState, gmailConfirmationCode, mailHostFromAddress, mailHostFromMx, mailState, type EmailHomeInput, type EmailHomeViewer, type InboxHealthFields } from '@/lib/email-home';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}

const MEMBER: EmailHomeViewer = { myInbox: true, sharedYoureIn: true, manageInboxes: false, receiving: false, mailRules: false, smtp: false };
const ADMIN: EmailHomeViewer = { ...MEMBER, manageInboxes: true };
const OWNER: EmailHomeViewer = { myInbox: true, sharedYoureIn: true, manageInboxes: true, receiving: true, mailRules: true, smtp: true };

const inbox = (id: string, fields: Partial<InboxHealthFields> = {}): InboxHealthFields => ({
  id, enabled: true, verified_at: null, last_received_at: null, last_error: null, last_error_at: null, ...fields,
});
const receiving = (id: string) => inbox(id, { last_received_at: '2026-12-01T10:00:00Z' });

function state(viewer: EmailHomeViewer, fields: Partial<EmailHomeInput> = {}) {
  return emailHomeState({
    viewer,
    relayDomain: 'relay.acme.test',
    myInboxes: [],
    memberships: [],
    teamInboxes: [],
    sending: { ready: true },
    ...fields,
  });
}

// ── Mail state of one inbox ──────────────────────────────────────────────
check('an inbox that is off reads Off', mailState(inbox('a', { enabled: false, last_received_at: '2026-12-01T10:00:00Z' })) === 'off');
check('no mail yet is waiting, not a problem', mailState(inbox('a')) === 'waiting');
const delivery = { id: 'a', enabled: true, verified_at: null, last_received_at: '2026-12-01T09:00:00Z', last_error: 'Rejected', last_error_at: '2026-12-01T10:00:00Z' };
check('a newer error overrides a receipt in settings', inboxStatus(delivery).tone === 'problem');
check('a newer receipt clears a problem in settings', inboxStatus({ ...delivery, last_received_at: '2026-12-01T11:00:00Z' }).tone === 'good');
check('an off inbox stays off despite an error', inboxStatus({ ...delivery, enabled: false }).tone === 'neutral');
check('a saved relay only confirms the domain', receivingSetupRow('mail.test.org').summary === 'Domain saved: mail.test.org');
check('a saved relay with mail arriving says so', receivingSetupRow('mail.test.org', '2026-12-01T09:00:00Z').summary === 'Receiving through mail.test.org');
{
  const relayDomain = 'mail.test.org';
  const on = (id: string, domain: string, at: string | null, extra = {}) => ({ ...inbox(id, { last_received_at: at, ...extra }), routing_address: `${id}@${domain}` });
  const seen = (fields: Partial<EmailHomeInput>) => state(OWNER, { relayDomain, ...fields }).lastMailAt;
  check('no mail yet: nothing proves delivery', seen({ myInboxes: [on('a', relayDomain, null)] }) === null);
  check('the latest mail in any inbox proves delivery', seen({ myInboxes: [on('a', relayDomain, '2026-12-01T09:00:00Z')], teamInboxes: [on('b', relayDomain, '2026-12-02T09:00:00Z')] }) === '2026-12-02T09:00:00Z');
  check('a teammate\'s own inbox proves it too', seen({ personalInboxes: [{ ...on('c', relayDomain, '2026-12-01T09:00:00Z'), routing_address: undefined, current_relay: true }] }) === '2026-12-01T09:00:00Z');
  check('mail through an old domain proves nothing about this one', seen({ myInboxes: [on('a', 'old.test.org', '2026-12-01T09:00:00Z')] }) === null);
  check('an inbox with a problem proves nothing', seen({ myInboxes: [on('a', relayDomain, '2026-12-01T08:00:00Z', { last_error: 'Bounced', last_error_at: '2026-12-01T09:00:00Z' })] }) === null);
}
check('a verified forward counts as receiving before real mail', mailState(inbox('a', { verified_at: '2026-12-01T09:00:00Z' })) === 'receiving');
check('an error with no mail since is a problem', mailState(inbox('a', { last_received_at: '2026-12-01T08:00:00Z', last_error: 'Bounced', last_error_at: '2026-12-01T09:00:00Z' })) === 'problem');
check('mail after the error clears it', mailState(inbox('a', { last_received_at: '2026-12-01T10:00:00Z', last_error: 'Bounced', last_error_at: '2026-12-01T09:00:00Z' })) === 'receiving');

// ── Every state in the spec (email-simple-spec.md), for Settings > Email and the Inbox alike ──
const MANAGER_NOT_OWNER = ADMIN;
const problemInbox = (id: string) => inbox(id, { last_received_at: '2026-12-01T08:00:00Z', last_error: 'Bounced', last_error_at: '2026-12-01T09:00:00Z' });
for (const domain of ['relay.example.com', 'EXAMPLE.com.', ' mail.relay.example.net ', 'example.org']) {
  const placeholder = { ...receiving('old'), routing_address: 'me@' + domain };
  check(domain + ' needs a fix even with old mail', state(OWNER, { myInboxes: [placeholder] }).myInbox === 'problem');
  const owner = state(OWNER, { relayDomain: domain });
  check(domain + ' prompts the Owner to set up receiving first', owner.receivingSetUp === false && owner.health === 'top' && owner.problems[0]?.key === 'receiving');
  check(domain + ' blocks forwarding for a teammate', state(MEMBER, { relayDomain: domain }).actions === 'blocked');
}
check('a preview inbox can illustrate forwarding on a sample domain', state(MEMBER, {
  demo: true, myInboxes: [inbox('sample', { routing_address: 'me@relay.example.com' })],
}).myInbox === 'waiting');
check('a repair needs only the explicit instruction', updateMyInboxSchema.safeParse({ use_workspace_relay: true }).success
  && !updateMyInboxSchema.safeParse({ use_workspace_relay: false }).success
  && !updateMyInboxSchema.safeParse({ use_workspace_relay: true, enabled: false }).success);
check('similar company names still work', state(MEMBER, { relayDomain: 'mail.our-example.com' }).receivingSetUp === true);

const preview = state({ ...OWNER, receiving: false, smtp: false }, { demo: true, relayDomain: 'relay.example.com' });
check('a demo owner can try both wizards without a real relay or a self-referral',
  preview.actions === 'ready' && preview.receivingSetUp === false && preview.team === 'manage');

const OFF: Partial<EmailHomeInput> = { relayDomain: '' };
/** The Inbox page reads no sending or mail rules: the same person, without those. */
const onInboxPage = (viewer: EmailHomeViewer): EmailHomeViewer => ({ ...viewer, mailRules: false, smtp: false });

type Row = { name: string; viewer: EmailHomeViewer; input: Partial<EmailHomeInput>; want: Partial<Record<'loading' | 'failed' | 'actions' | 'yourInbox' | 'myInbox' | 'team' | 'teamCount' | 'health', unknown>> };
const ROWS: Row[] = [
  // Receiving off: the Owner gets the same buttons (each wizard starts by turning email on); everyone else the calm line.
  { name: 'off, Owner, nothing yet', viewer: OWNER, input: OFF, want: { failed: false, actions: 'ready', yourInbox: 'connect', team: 'manage', teamCount: 0, health: 'top' } },
  { name: 'off, Admin, nothing yet', viewer: ADMIN, input: OFF, want: { failed: false, actions: 'blocked', yourInbox: 'connect', team: 'manage', teamCount: 0, health: 'hidden' } },
  { name: 'off, Member, nothing yet', viewer: MEMBER, input: OFF, want: { failed: false, actions: 'blocked', yourInbox: 'connect', team: 'read', teamCount: 0, health: 'hidden' } },
  // On, nothing yet.
  { name: 'on, Owner, nothing yet', viewer: OWNER, input: {}, want: { actions: 'ready', yourInbox: 'connect', team: 'manage', teamCount: 0, health: 'bottom' } },
  { name: 'on, Admin, nothing yet', viewer: ADMIN, input: {}, want: { actions: 'ready', yourInbox: 'connect', team: 'manage', teamCount: 0, health: 'hidden' } },
  { name: 'on, Member, nothing yet', viewer: MEMBER, input: {}, want: { actions: 'ready', yourInbox: 'connect', team: 'read', teamCount: 0 } },
  // On, your inbox connected, no team inbox.
  { name: 'on, Member, own inbox waiting', viewer: MEMBER, input: { myInboxes: [inbox('mine')] }, want: { yourInbox: 'list', myInbox: 'waiting', team: 'read', teamCount: 0 } },
  { name: 'on, Member, own inbox receiving', viewer: MEMBER, input: { myInboxes: [receiving('mine')] }, want: { yourInbox: 'list', myInbox: 'receiving', teamCount: 0 } },
  // On, no own inbox, some team inboxes.
  { name: 'on, Member, in a team inbox only', viewer: MEMBER, input: { memberships: [receiving('support')] }, want: { yourInbox: 'connect', team: 'read', teamCount: 1 } },
  { name: 'on, Admin, team inboxes only', viewer: MANAGER_NOT_OWNER, input: { teamInboxes: [receiving('support'), receiving('billing')] }, want: { yourInbox: 'connect', team: 'manage', teamCount: 2 } },
  // On, both.
  { name: 'on, Member, both', viewer: MEMBER, input: { myInboxes: [receiving('mine')], memberships: [receiving('support')] }, want: { yourInbox: 'list', team: 'read', teamCount: 1 } },
  { name: 'on, Owner, both', viewer: OWNER, input: { myInboxes: [receiving('mine')], teamInboxes: [receiving('support')] }, want: { yourInbox: 'list', team: 'manage', teamCount: 1, health: 'bottom' } },
  // On, a problem.
  { name: 'on, Member, own inbox has a problem', viewer: MEMBER, input: { myInboxes: [problemInbox('mine')] }, want: { yourInbox: 'list', myInbox: 'problem' } },
  // Broken: the Owner's receiving read failed (a red Check at the top); nobody else reads it.
  { name: 'broken, Owner', viewer: OWNER, input: { relayDomain: null }, want: { failed: false, health: 'top', actions: 'ready' } },
  // Loading: nothing decided yet, so no empty state flashes.
  { name: 'loading, Member', viewer: MEMBER, input: { myInboxes: undefined }, want: { loading: true, failed: false, yourInbox: 'list' } },
  { name: 'loading, Owner', viewer: OWNER, input: { relayDomain: undefined }, want: { loading: true, failed: false, health: 'bottom' } },
  // Read failed: "Couldn't load your email setup" with Retry.
  { name: 'read failed, Member (own inbox)', viewer: MEMBER, input: { myInboxes: null }, want: { failed: true } },
  { name: 'read failed, Member (team inboxes)', viewer: MEMBER, input: { memberships: null }, want: { failed: true } },
  { name: 'read failed, Admin', viewer: ADMIN, input: { teamInboxes: null }, want: { failed: true } },
  // Who: a guest (no email permission) gets nothing.
  { name: 'Guest', viewer: { myInbox: false, sharedYoureIn: false, manageInboxes: false, receiving: false, mailRules: false, smtp: false }, input: {}, want: { yourInbox: 'hidden', team: 'hidden', health: 'hidden' } },
];
for (const row of ROWS) {
  for (const [page, viewer] of [['Settings', row.viewer], ['Inbox', onInboxPage(row.viewer)]] as const) {
    const s = state(viewer, row.input) as unknown as Record<string, unknown>;
    const got = Object.fromEntries(Object.keys(row.want).filter((key) => page === 'Settings' || key !== 'health').map((key) => [key, s[key]]));
    const want = Object.fromEntries(Object.entries(row.want).filter(([key]) => page === 'Settings' || key !== 'health'));
    check(`${page}: ${row.name}`, JSON.stringify(got) === JSON.stringify(want), { got, want });
  }
}
{
  const s = state(MEMBER, { myInboxes: [problemInbox('mine')] });
  check('a problem with your own inbox is named, so its row leads with Fix', s.problems.some((p) => p.key === 'my_inbox'), s.problems);
}
{
  const s = state(ADMIN, { teamInboxes: [receiving('ok'), problemInbox('support')] });
  check('a team inbox in trouble is named as a problem', s.problems.some((p) => p.key === 'team_inbox' && p.inboxId === 'support'), s.problems);
}
{
  const s = state(OWNER, { relayDomain: null, sending: null });
  check('a failed read is a problem to check, never a green Working', s.problems.map((p) => `${p.key}:${p.kind}`).join(',') === 'receiving:unknown,sending:unknown', s.problems);
}
{
  const s = state(OWNER, { myInboxes: [receiving('mine')], teamInboxes: [receiving('support')], sending: { ready: false } });
  check('sending not set up is a problem on the health line, which stays at the bottom', s.health === 'bottom' && s.problems.some((p) => p.key === 'sending' && p.kind === 'not_set_up'), s);
}
{
  const s = state({ ...OWNER, receiving: false, mailRules: false });
  check('someone who only manages sending still gets the health line', s.health === 'bottom', s.health);
}
{
  const s = state(MEMBER, { relayDomain: null, myInboxes: null });
  check('a member never sees a receiving problem, only the read that failed', s.failed && s.health === 'hidden' && s.problems.length === 0, s);
}

// ── The receiving setup returns to the wizard that sent you, and nowhere else ──
check('receiving returns to your inbox wizard', receivingNext(EMAIL_PAGES.mine) === EMAIL_PAGES.mine);
check('receiving returns to the new team inbox wizard', receivingNext(EMAIL_PAGES.newShared) === EMAIL_PAGES.newShared);
check('receiving returns to the assistant setup wizard (AI Agents > Your AI)', ASSISTANT_SETUP_RETURN === aiHomeHref('assistant') && receivingNext(aiHomeHref('assistant')) === aiHomeHref('assistant'));
for (const bad of ['/ai', '/ai?tab=assistant&x=1', '/ai?tab=company', null, '', 'https://evil.test/settings/email/inbox', '//evil.test', '/settings/email/inbox?x=1', '/settings/email/inbox/../../x', '/dashboard', EMAIL_PAGES.receiving, 'javascript:alert(1)']) {
  check(`receiving never returns to ${JSON.stringify(bad)}`, receivingNext(bad) === null, receivingNext(bad));
}
check('a wizard links to receiving with itself as next', receivingHref(EMAIL_PAGES.mine) === `${EMAIL_PAGES.receiving}?next=${encodeURIComponent(EMAIL_PAGES.mine)}`, receivingHref(EMAIL_PAGES.mine));

// ── Where mail lives ─────────────────────────────────────────────────────
check('free mail addresses name their host', mailHostFromAddress('Sam@Gmail.com') === 'gmail' && mailHostFromAddress('a@hotmail.com') === 'microsoft'
  && mailHostFromAddress('a@live.com') === 'microsoft' && mailHostFromAddress('a@me.com') === 'icloud');
check('a company domain needs its MX records', mailHostFromAddress('sam@acme.com') === null);
check('MX records at Google mean Google Workspace', mailHostFromMx([{ exchange: 'aspmx.l.google.com.' }]) === 'google-workspace');
check('MX records at Microsoft mean Microsoft 365', mailHostFromMx([{ exchange: 'acme-com.mail.protection.outlook.com' }]) === 'microsoft');
check('MX records nobody knows leave it to the person', mailHostFromMx([{ exchange: 'mx1.fastmail.com' }]) === null && mailHostFromMx([]) === null);
check('a lookalike domain is not Google', mailHostFromMx([{ exchange: 'mx.notgoogle.com' }]) === null);
check("Gmail's confirmation code is read from its subject",
  gmailConfirmationCode('(#601234567) Gmail Forwarding Confirmation - Receive Mail from sam@gmail.com') === '601234567', gmailConfirmationCode('(#601234567) Gmail Forwarding Confirmation - Receive Mail from sam@gmail.com'));
check('any other subject has no code', gmailConfirmationCode('Invoice #123456789') === null);

// A private HTTP preview has getRandomValues but no randomUUID.
async function checkDemoSetup() {
  const { inboxSettingsClient } = await import('../src/lib/communications/inbox-client');
  const loaded = await inboxSettingsClient(true).relayDomain();
  check('Receiving starts without a domain in the preview', loaded.relay_domain === '');
  const row = receivingSetupRow('relay.example.com');
  check('the setup card offers setup instead of a sample relay', row.broken && row.fix === 'Set up relay domain'
    && row.href === EMAIL_PAGES.receiving && !row.summary && !String(row.meta).includes('relay.example.com'));
  const { demoInboxSettings } = await import('../src/lib/communications/inbox-demo');
  const original = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
  Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true });
  try {
    const inbox = await demoInboxSettings.createMine({
      address: 'sample@example.com', handler_member_id: null, access_member_ids: [], enabled: true,
    });
    check('the preview can reach forwarding without randomUUID',
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(inbox.id)
      && !!inbox.routing_address?.startsWith('sample@'));
  } finally {
    if (original) Object.defineProperty(crypto, 'randomUUID', original);
    else Reflect.deleteProperty(crypto, 'randomUUID');
  }
}

checkDemoSetup().then(() => {
  console.log(`email home: ${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
}).catch(error => { console.error(error); process.exitCode = 1; });
