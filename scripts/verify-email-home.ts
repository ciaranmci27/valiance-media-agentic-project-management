/**
 * Settings > Email from where each person stands (src/lib/email-home.ts):
 * a member with nothing yet is welcomed into the inbox wizard, a member on a
 * workspace without receiving is told who sets it up, an Admin manages team
 * inboxes without mail setup, an Owner on a fresh install gets the 3 step
 * checklist that ticks itself off and folds into one health line, and a
 * broken part (receiving, sending, an inbox) is named so the health line
 * opens on it. Pure logic; nothing touches a database.
 *
 *   npm run -s test:email-home
 */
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
check('a verified forward counts as receiving before real mail', mailState(inbox('a', { verified_at: '2026-12-01T09:00:00Z' })) === 'receiving');
check('an error with no mail since is a problem', mailState(inbox('a', { last_received_at: '2026-12-01T08:00:00Z', last_error: 'Bounced', last_error_at: '2026-12-01T09:00:00Z' })) === 'problem');
check('mail after the error clears it', mailState(inbox('a', { last_received_at: '2026-12-01T10:00:00Z', last_error: 'Bounced', last_error_at: '2026-12-01T09:00:00Z' })) === 'receiving');

// ── A member ─────────────────────────────────────────────────────────────
{
  const s = state(MEMBER);
  check('a member with nothing yet gets the welcome that starts the wizard', s.yourEmail === 'hero', s.yourEmail);
  check('a member never sees team inboxes or mail setup', !s.teamInboxes && s.setup === 'hidden' && s.steps.length === 0);
}
{
  const s = state(MEMBER, { memberships: [receiving('support')] });
  check('a member who reads a team inbox sees their list, not the welcome', s.yourEmail === 'list' && s.sharedRead === 1, s);
  check('their own inbox is still unconnected', s.myInbox === 'none');
}
{
  const s = state(MEMBER, { relayDomain: '' });
  check('without receiving, a member who cannot set it up is told it is not set up yet', s.yourEmail === 'blocked', s.yourEmail);
}
{
  const s = state(MEMBER, { myInboxes: [inbox('mine')] });
  check('a forward with no mail yet reads waiting', s.myInbox === 'waiting' && s.yourEmail === 'list');
}
{
  const s = state(MEMBER, { myInboxes: [receiving('a'), inbox('b', { last_error: 'Bounced', last_error_at: '2026-12-01T09:00:00Z' })] });
  check('with two addresses the worst one counts', s.myInbox === 'problem', s.myInbox);
}
{
  const s = state(MEMBER, { myInboxes: undefined });
  check('still loading: no welcome flashes', s.loading && s.yourEmail === 'list');
}
{
  const s = state({ ...MEMBER, myInbox: false, sharedYoureIn: false });
  check('someone who reads no mail here sees no Your email', s.yourEmail === 'hidden');
}

// ── An Admin ─────────────────────────────────────────────────────────────
{
  const s = state(ADMIN, { teamInboxes: [receiving('support')] });
  check('an Admin manages team inboxes', s.teamInboxes && s.canManageInboxes);
  check('an Admin gets no mail setup and no checklist', s.setup === 'hidden' && s.steps.length === 0);
}
{
  const s = state(ADMIN, { teamInboxes: [inbox('support', { last_error: 'Bounced', last_error_at: '2026-12-01T09:00:00Z' })] });
  check('a team inbox in trouble is named as a problem', s.problems.some((p) => p.key === 'team_inbox' && p.inboxId === 'support'), s.problems);
}

// ── An Owner ─────────────────────────────────────────────────────────────
{
  const s = state(OWNER, { relayDomain: '', sending: { ready: false } });
  check('a fresh install shows the Owner the checklist', s.setup === 'checklist', s.setup);
  check('the checklist is receiving, your inbox, your first team inbox, in that order',
    s.steps.map((step) => step.key).join(',') === 'receiving,my_inbox,team_inbox', s.steps);
  check('receiving is the step to do first', s.next === 'receiving', s.next);
  check('the Owner does not also get the welcome: the checklist says it', s.yourEmail === 'list', s.yourEmail);
  check('receiving not set up is the first problem', s.problems[0]?.key === 'receiving' && s.problems[0]?.kind === 'not_set_up', s.problems);
}
{
  const s = state(OWNER, { myInboxes: [receiving('mine')] });
  check('receiving and your inbox done: the first team inbox is next', s.setup === 'checklist' && s.next === 'team_inbox', s);
  check('done steps tick themselves off', s.steps.filter((step) => step.done).length === 2, s.steps);
}
{
  const s = state(OWNER, { myInboxes: [receiving('mine')], teamInboxes: [receiving('support')] });
  check('all three done folds into the health line', s.setup === 'health' && s.next === null, s);
  check('nothing broken means no problems', s.problems.length === 0, s.problems);
}
{
  const s = state(OWNER, { teamInboxes: [receiving('support')], skipped: ['my_inbox'] });
  check('an Owner who skips their own inbox still gets the health line', s.setup === 'health', s);
  check('a skipped step is not done', s.steps.find((step) => step.key === 'my_inbox')?.done === false);
}
{
  const s = state(OWNER, { myInboxes: [receiving('mine')], teamInboxes: [receiving('support')], sending: { ready: false } });
  check('sending not set up is a problem on the health line', s.setup === 'health' && s.problems.some((p) => p.key === 'sending' && p.kind === 'not_set_up'), s.problems);
}
{
  const s = state(OWNER, { myInboxes: [receiving('mine')], teamInboxes: [receiving('support')], sending: null, relayDomain: null });
  check('a failed read is a problem to check, never a green Working', s.problems.map((p) => `${p.key}:${p.kind}`).join(',') === 'receiving:unknown,sending:unknown', s.problems);
}
{
  const s = state(OWNER, { relayDomain: null });
  check("a failed receiving read says Couldn't check receiving, never an unticked checklist",
    s.setup === 'error' && s.setupError === 'receiving' && s.hero === 'setup_error' && s.next === null, s);
}
{
  const s = state(OWNER, { myInboxes: null });
  check('a failed read the checklist ticks from is an error too, not a step left to do',
    s.setup === 'error' && s.setupError === 'setup' && s.hero === 'setup_error', s);
}
{
  const s = state(MEMBER, { relayDomain: null });
  check('a member without mail setup gets no setup error', s.setup === 'hidden' && s.setupError === null && s.hero !== 'setup_error', s);
}
{
  const s = state(OWNER, { teamInboxes: undefined });
  check('still loading: the Owner sees the checklist frame, not a health line that might be wrong', s.loading && s.setup === 'checklist');
}
{
  const s = state({ ...OWNER, receiving: false, mailRules: false });
  check('someone who only manages sending gets the health line, no checklist', s.setup === 'health' && s.steps.length === 0, s);
}

// ── Role x state matrix: what leads the page for each person ──────────────
// Guests hold no inbound_email permission (role_permissions), so nothing shows and the
// Email group is hidden from their Settings menu like any other group they cannot use.
const GUEST: EmailHomeViewer = { myInbox: false, sharedYoureIn: false, manageInboxes: false, receiving: false, mailRules: false, smtp: false };
const problemInbox = (id: string) => inbox(id, { last_received_at: '2026-12-01T08:00:00Z', last_error: 'Bounced', last_error_at: '2026-12-01T09:00:00Z' });
type Cell = { role: string; viewer: EmailHomeViewer; state: string; input: Partial<EmailHomeInput>; hero: string | null; yourEmail: string; team: boolean; setup: string };
const NOT_SET_UP: Partial<EmailHomeInput> = { relayDomain: '' };
const MATRIX: Cell[] = [
  // Guest: no email settings at all.
  { role: 'Guest', viewer: GUEST, state: 'any', input: {}, hero: null, yourEmail: 'hidden', team: false, setup: 'hidden' },
  // Member.
  { role: 'Member', viewer: MEMBER, state: 'company not set up', input: NOT_SET_UP, hero: 'blocked', yourEmail: 'blocked', team: false, setup: 'hidden' },
  { role: 'Member', viewer: MEMBER, state: 'set up, no inbox', input: {}, hero: 'connect_inbox', yourEmail: 'hero', team: false, setup: 'hidden' },
  { role: 'Member', viewer: MEMBER, state: 'inbox waiting for first email', input: { myInboxes: [inbox('mine')] }, hero: null, yourEmail: 'list', team: false, setup: 'hidden' },
  { role: 'Member', viewer: MEMBER, state: 'inbox receiving', input: { myInboxes: [receiving('mine')] }, hero: null, yourEmail: 'list', team: false, setup: 'hidden' },
  { role: 'Member', viewer: MEMBER, state: 'inbox has a problem', input: { myInboxes: [problemInbox('mine')] }, hero: 'fix_my_inbox', yourEmail: 'list', team: false, setup: 'hidden' },
  { role: 'Member', viewer: MEMBER, state: 'reads a team inbox, no own inbox', input: { memberships: [receiving('support')] }, hero: null, yourEmail: 'list', team: false, setup: 'hidden' },
  // Admin.
  { role: 'Admin', viewer: ADMIN, state: 'company not set up', input: NOT_SET_UP, hero: 'blocked', yourEmail: 'blocked', team: true, setup: 'hidden' },
  { role: 'Admin', viewer: ADMIN, state: 'set up, no team inboxes', input: {}, hero: 'first_team_inbox', yourEmail: 'list', team: true, setup: 'hidden' },
  { role: 'Admin', viewer: ADMIN, state: 'some team inboxes, no own inbox', input: { teamInboxes: [receiving('support')] }, hero: 'connect_inbox', yourEmail: 'hero', team: true, setup: 'hidden' },
  { role: 'Admin', viewer: ADMIN, state: 'a team inbox has a problem', input: { teamInboxes: [problemInbox('support')], myInboxes: [receiving('mine')] }, hero: 'fix_team_inbox', yourEmail: 'list', team: true, setup: 'hidden' },
  { role: 'Admin', viewer: ADMIN, state: 'everything working', input: { teamInboxes: [receiving('support')], myInboxes: [receiving('mine')] }, hero: null, yourEmail: 'list', team: true, setup: 'hidden' },
  // Owner.
  { role: 'Owner', viewer: OWNER, state: 'fresh install', input: { ...NOT_SET_UP, sending: { ready: false } }, hero: 'checklist', yourEmail: 'list', team: true, setup: 'checklist' },
  { role: 'Owner', viewer: OWNER, state: 'receiving set up, nothing else', input: {}, hero: 'checklist', yourEmail: 'list', team: true, setup: 'checklist' },
  { role: 'Owner', viewer: OWNER, state: 'everything done', input: { teamInboxes: [receiving('support')], myInboxes: [receiving('mine')] }, hero: null, yourEmail: 'list', team: true, setup: 'health' },
  { role: 'Owner', viewer: OWNER, state: 'done, sending not set up', input: { teamInboxes: [receiving('support')], myInboxes: [receiving('mine')], sending: { ready: false } }, hero: 'fix_setup', yourEmail: 'list', team: true, setup: 'health' },
  { role: 'Owner', viewer: OWNER, state: 'done, own inbox has a problem', input: { teamInboxes: [receiving('support')], myInboxes: [problemInbox('mine')] }, hero: 'fix_my_inbox', yourEmail: 'list', team: true, setup: 'health' },
  { role: 'Owner', viewer: OWNER, state: 'done, a team inbox has a problem', input: { teamInboxes: [problemInbox('support')], myInboxes: [receiving('mine')] }, hero: 'fix_team_inbox', yourEmail: 'list', team: true, setup: 'health' },
];
for (const cell of MATRIX) {
  const s = state(cell.viewer, cell.input);
  const got = { hero: s.hero, yourEmail: s.yourEmail, team: s.teamInboxes, setup: s.setup };
  const want = { hero: cell.hero, yourEmail: cell.yourEmail, team: cell.team, setup: cell.setup };
  check(`${cell.role}, ${cell.state}`, JSON.stringify(got) === JSON.stringify(want), { got, want });
}
check('only one big welcome on any page: the inbox welcome shows only as the next step',
  MATRIX.every((cell) => { const s = state(cell.viewer, cell.input); return s.yourEmail !== 'hero' || s.hero === 'connect_inbox'; }));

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

console.log(`email home: ${passed} passed, ${failures.length} failed`);
if (failures.length) {
  for (const failure of failures) console.error(`  FAIL ${failure}`);
  process.exit(1);
}
