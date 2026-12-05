/**
 * "Reply in Gmail / Outlook" on an Inbox email (src/lib/communications/email/reply-link.ts):
 * a Gmail or Google Workspace inbox opens that exact email by its Message-ID,
 * an Outlook or Microsoft 365 inbox opens a reply addressed to the sender on
 * the right Outlook site, and anything else (or an email that came without a
 * Message-ID) falls back to a mailto: reply that keeps the thread. Pure logic.
 *
 *   npm run -s test:reply-link
 */
import { realMessageId, replyLink, replySubject } from '@/lib/communications/email/reply-link';
import { inboxMailHost } from '@/lib/communications/email/mail-host';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}

const ID = 'CAF=x+q2_Ab@mail.gmail.com';
const base = { inboxAddress: 'hello@acme.test', internetMessageId: ID, subject: 'Invoice for March', replyTo: 'sam@client.test', ownCopy: true };

const workspace = replyLink({ ...base, mailHost: 'google-workspace' });
check('a company domain at Google opens the email in Gmail', workspace?.label === 'Reply in Gmail', workspace);
check("Gmail finds it by its Message-ID, encoded once",
  workspace?.href === 'https://mail.google.com/mail/u/0/#search/rfc822msgid%3ACAF%3Dx%2Bq2_Ab%40mail.gmail.com', workspace?.href);
check('Gmail opens in a new tab', workspace?.newTab === true);

const freeGmail = replyLink({ ...base, inboxAddress: 'sam.owner@gmail.com', mailHost: null });
check('an @gmail.com inbox is Gmail without any lookup', freeGmail?.label === 'Reply in Gmail', freeGmail);
check('the address wins over a stale host', replyLink({ ...base, inboxAddress: 'me@gmail.com', mailHost: 'microsoft' })?.label === 'Reply in Gmail');
check('angle brackets on the id are dropped',
  replyLink({ ...base, mailHost: 'gmail', internetMessageId: '<abc@x.test>' })?.href.endsWith('rfc822msgid%3Aabc%40x.test') === true);

const work = replyLink({ ...base, mailHost: 'microsoft' });
check('Microsoft 365 opens a reply in Outlook on the web', work?.label === 'Reply in Outlook' && work.newTab, work);
check('the work site, addressed to the sender, with Re: and spaces as %20',
  work?.href === 'https://outlook.office.com/mail/deeplink/compose?to=sam%40client.test&subject=Re%3A%20Invoice%20for%20March', work?.href);
const consumer = replyLink({ ...base, inboxAddress: 'me@hotmail.com', mailHost: null });
check('an Outlook.com address uses the consumer site',
  consumer?.href.startsWith('https://outlook.live.com/mail/0/deeplink/compose?to=sam%40client.test') === true, consumer?.href);

const other = replyLink({ ...base, mailHost: 'other' });
check('any other host replies through the mail app', other?.label === 'Reply in your mail' && other.newTab === false, other);
check('mailto carries To, Subject and In-Reply-To',
  other?.href === 'mailto:sam@client.test?subject=Re%3A%20Invoice%20for%20March&In-Reply-To=%3CCAF%3Dx%2Bq2_Ab%40mail.gmail.com%3E', other?.href);
check('an unknown host is the same fallback', replyLink({ ...base, mailHost: null })?.label === 'Reply in your mail');

const synthetic = replyLink({ ...base, mailHost: 'google-workspace', internetMessageId: 'missing-message-id.resend.abc123' });
check('a made-up Message-ID never goes to a Gmail search', synthetic?.href.startsWith('https://mail.google.com/mail/?view=cm') === true, synthetic);
check('and never becomes In-Reply-To', synthetic?.href.includes('In-Reply-To') === false, synthetic?.href);
check('no sender and no Gmail link: nothing to show', replyLink({ ...base, mailHost: 'microsoft', replyTo: null }) === null);
const team = replyLink({ ...base, mailHost: 'google-workspace', ownCopy: false });
check('a team inbox at Google opens a Gmail reply to the sender, not a search the reader may not match',
  team?.href === 'https://mail.google.com/mail/?view=cm&fs=1&to=sam%40client.test&su=Re%3A%20Invoice%20for%20March' && team?.label === 'Reply in Gmail', team?.href);
check('a forward on your own inbox replies to the original sender too', replyLink({ ...base, mailHost: 'gmail', ownCopy: false, replyTo: 'client@x.test' })?.href.includes('to=client%40x.test') === true);
check('a stand-in Message-ID is not given to API readers', realMessageId('missing-message-id.resend.abc') === null && realMessageId('<a@b>') === 'a@b');
check('Gmail needs no sender', replyLink({ ...base, mailHost: 'gmail', replyTo: '' })?.label === 'Reply in Gmail');

check('Re: is added once', replySubject('Hello') === 'Re: Hello' && replySubject('RE: Hello') === 'RE: Hello' && replySubject(' re:Hi ') === 're:Hi');
check('an empty subject is just Re:', replySubject('  ') === 'Re:');

// Where the inbox's mail lives: its address, else its domain's MX, looked up once and never for long.
async function hosts() {
  let lookups = 0;
  const google = async () => { lookups++; return [{ exchange: 'aspmx.l.google.com.' }]; };
  check('a free address needs no lookup', await inboxMailHost('me@outlook.com', google) === 'microsoft' && lookups === 0);
  check('a company domain is read from its MX', await inboxMailHost('hello@acme-co.com', google) === 'google-workspace' && lookups === 1);
  check('and remembered', await inboxMailHost('team@acme-co.com', google) === 'google-workspace' && lookups === 1);
  check('MX nobody knows is other', await inboxMailHost('hi@fastmail-co.com', async () => [{ exchange: 'in1-smtp.messagingengine.com' }]) === 'other');
  check('a failed lookup is not known', await inboxMailHost('hi@broken-co.com', async () => { throw Object.assign(new Error('x'), { code: 'ESERVFAIL' }); }) === null);
  const started = Date.now();
  check('a slow lookup gives up', await inboxMailHost('hi@slow-co.com', () => new Promise(() => {})) === null && Date.now() - started < 3000);
  let reserved = 0;
  check('test and demo domains are never looked up', await inboxMailHost('hello@agency.example', async () => { reserved++; return []; }) === null && reserved === 0);
}
hosts().then(() => {
  console.log(`reply link: ${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
});
