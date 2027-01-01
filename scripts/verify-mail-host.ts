/**
 * Where an inbox's own mail lives (src/lib/communications/email/mail-host.ts):
 * its address says it, else its domain's MX records, looked up once and never
 * for long. And the Message-ID an email is known by outside the app
 * (email/message-ids.ts).
 *
 *   npm run -s test:mail-host
 */
import { inboxMailHost } from '@/lib/communications/email/mail-host';
import { realMessageId } from '@/lib/communications/email/message-ids';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}

check('a stand-in Message-ID is not given to API readers', realMessageId('missing-message-id.resend.abc') === null);
check('a real one comes without its brackets', realMessageId('<a@b>') === 'a@b' && realMessageId(' a@b ') === 'a@b');
check('none is none', realMessageId(null) === null && realMessageId('  ') === null);

async function hosts() {
  let lookups = 0;
  const google = async () => { lookups++; return [{ exchange: 'aspmx.l.google.com.' }]; };
  check('a free address needs no lookup', await inboxMailHost('me@outlook.com', google) === 'microsoft' && lookups === 0);
  check('a company domain is read from its MX', await inboxMailHost('hello@acme-co.com', google) === 'google-workspace' && lookups === 1);
  check('and remembered', await inboxMailHost('team@acme-co.com', google) === 'google-workspace' && lookups === 1);
  check('MX nobody knows is other', await inboxMailHost('hi@fastmail-co.com', async () => [{ exchange: 'in1-smtp.messagingengine.com' }]) === 'other');
  check('a failed lookup is not known', await inboxMailHost('hi@broken-co.com', async () => { throw Object.assign(new Error('x'), { code: 'ESERVFAIL' }); }) === null);
  // The time it gives a lookup is read from the timer it sets, which then ends at once.
  const timer = globalThis.setTimeout;
  const given: number[] = [];
  globalThis.setTimeout = ((end: () => void, ms: number) => { given.push(ms); return timer(end, 0); }) as typeof setTimeout;
  const slow = await inboxMailHost('hi@slow-co.com', () => new Promise(() => {}));
  globalThis.setTimeout = timer;
  check('a slow lookup gives up within 3 seconds', slow === null && given.length === 1 && given[0] < 3000, given);
  let reserved = 0;
  check('test and demo domains are never looked up', await inboxMailHost('hello@agency.example', async () => { reserved++; return []; }) === null && reserved === 0);
}
hosts().then(() => {
  console.log(`mail host: ${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
});
