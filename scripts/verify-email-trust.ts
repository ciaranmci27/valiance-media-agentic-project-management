/**
 * Email trust (owner decision 2026-12-04): who sent an email is two answers,
 * the check (trust, unchanged) and the standing (verified, known, unverified,
 * suspicious) with plain-word signals. Only suspicious is red; it needs a
 * positive sign of a fake, never the absence of proof.
 *
 * 1. Each standing from realistic Authentication-Results / ARC headers and
 *    provider verdicts: Microsoft 365 onmicrosoft signing, CRM-sent, SPF
 *    only, forwarded through a Google Group, DKIM fail, DMARC fail on a
 *    p=reject domain, our own domain spoofed, a known name on a new address,
 *    Reply-To elsewhere, a look-alike domain.
 * 2. Known needs history: a mapped address alone, or a name alone, is not.
 * 3. Older email reads its standing from its check (lazy, standingOf).
 * 4. Triage: verified and known follow the rules, unverified waits only on
 *    money and account, suspicious waits on everything; deleting or reaching
 *    outside from inbound mail always waits; every item type says its reach.
 * 5. On a real database: the history reads (team wrote to it, answers ours,
 *    three verified before, a person's word) and "This is really them" /
 *    "Report as fake" with Undo.
 *
 *   npm run -s test:email-trust
 */
import { randomUUID } from 'node:crypto';
import { prepareEmail } from '../src/lib/communications/email/prepare';
import type { InboundEmail } from '../src/lib/communications/email/normalized';
import type { HeaderLine } from '../src/lib/communications/email/headers';
import type { ProviderAuth } from '../src/lib/communications/email/auth-results';
import { evaluateStanding, lookalikeOf, parseDmarcRecord, stampedDmarcPolicy, stampedSpfMailFrom, type StandingFacts } from '../src/lib/communications/email/standing';
import { standingOf, senderWarning, type SenderStanding } from '../src/lib/communications/sender-standing';
import { decideItem, ITEM_REACH, PLAN_ITEM_TYPES, type PolicyItem, type PolicyMessage } from '../src/lib/communications/triage-policy';
import { senderShield } from '../src/components/inbox/thread-parts';
import type { InboxMessage } from '../src/lib/communications/inbox-types';
import { createPmClient } from '../src/lib/supabase/pm-client';
import { startFakePostgrest } from './fake-postgrest';
import { createEmailDatabase } from './inbound-email-db';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 900)}`);
}

const OWN = ['valiancemedia.com'];
const CLIENT_DOMAINS = ['acme.com', 'birchpartners.com'];

function email(input: { from: string; name?: string; headers?: HeaderLine[]; auth?: ProviderAuth | null; replyTo?: string[] }): InboundEmail {
  return {
    provider: 'resend', provider_email_id: randomUUID(), received_at: '2026-12-04T10:00:00Z', delivered_to: ['inbox@relay.example'],
    message_id: `<${randomUUID()}@mail.example>`, in_reply_to: [], references: [], subject: 'Next week', date: '2026-12-04T10:00:00Z',
    from: { address: input.from, name: input.name ?? '' }, to: [{ address: 'inbox@relay.example', name: '' }], cc: [],
    reply_to: (input.replyTo ?? []).map((address) => ({ address, name: '' })),
    headers: input.headers ?? [], text: 'Can we move the call to Thursday?', html: null, provider_auth: input.auth ?? null, raw: null, attachments: [],
  };
}

const NO_HISTORY = { repliedBefore: false, answersOurs: false, verifiedBefore: 0 };

function standingFor(input: Parameters<typeof email>[0], facts: Partial<StandingFacts> = {}) {
  const prepared = prepareEmail(email(input), { trustedAuthservIds: [], ownDomains: OWN });
  return evaluateStanding({
    verdict: prepared.message.auth,
    headers: input.headers ?? [],
    fromAddress: prepared.fromAddress,
    fromName: input.name ?? '',
    replyTo: prepared.recipients.filter((r) => r.kind === 'reply_to').map((r) => r.address),
    verifiedTeammate: false,
    ownDomains: OWN,
    dmarcPolicy: stampedDmarcPolicy(input.headers ?? [], ['amazonses.com']),
    spfMailFrom: stampedSpfMailFrom(input.headers ?? [], ['amazonses.com']),
    knownDomains: CLIENT_DOMAINS,
    sameName: [],
    mapped: false,
    history: NO_HISTORY,
    confirmed: false,
    machine: false,
    ...facts,
  });
}
const codes = (answer: { signals: { code: string }[] }) => answer.signals.map((s) => s.code);
const ses = (value: string): HeaderLine => ({ name: 'authentication-results', value: `amazonses.com; ${value}` });

// ---- 1. Each standing from real-shaped verdicts ---------------------------
{
  // Microsoft 365 with no custom DKIM key: signed by the tenant's onmicrosoft.com, no DMARC record.
  const m365 = standingFor({
    from: 'dana@acme.com', name: 'Dana Lee',
    auth: { spf: 'pass', dkim: 'gray', dmarc: 'none' },
    headers: [ses('spf=pass smtp.mailfrom=acme.com; dkim=pass header.i=@acmecorp.onmicrosoft.com; dmarc=none header.from=acme.com')],
  });
  check('Microsoft 365 onmicrosoft signing is unverified, never red', m365.standing === 'unverified', m365);
  check('it says nothing proved it, in plain words', /could not check/.test(m365.signals.at(-1)?.text ?? ''), m365.signals);

  // A CRM (HubSpot) sending as the client: its own signature, DMARC fails on a p=none domain.
  const crm = standingFor({
    from: 'dana@acme.com', name: 'Dana Lee',
    auth: { spf: 'pass', dkim: 'gray', dmarc: 'fail' },
    headers: [ses('spf=pass smtp.mailfrom=bounce.hubspotemail.net; dkim=pass header.i=@hubspotemail.net; dmarc=fail (p=NONE sp=NONE) header.from=acme.com')],
  });
  check('CRM-sent mail failing DMARC on a p=none domain is unverified', crm.standing === 'unverified', crm);

  const spfOnly = standingFor({ from: 'ops@birchpartners.com', auth: { spf: 'pass', dkim: 'gray', dmarc: null } });
  check('SPF-aligned pass with no DMARC record is unverified', spfOnly.standing === 'unverified', spfOnly);

  // Forwarded through a Google Group that is not ours: the footer it adds breaks the signature.
  const groupHeaders: HeaderLine[] = [
    ses('spf=pass smtp.mailfrom=team@groups.partner.example; dkim=fail header.i=@acme.com; dkim=pass header.i=@partner.example'),
    { name: 'arc-seal', value: 'i=1; a=rsa-sha256; t=1733300000; cv=none; d=google.com; s=arc-20240605; b=abc' },
    { name: 'arc-authentication-results', value: 'i=1; mx.google.com; dkim=pass header.i=@acme.com; spf=pass smtp.mailfrom=acme.com; dmarc=pass header.from=acme.com' },
    { name: 'list-id', value: '<team.partner.example>' },
  ];
  const group = standingFor({ from: 'dana@acme.com', auth: { spf: 'pass', dkim: 'fail', dmarc: 'fail' }, headers: groupHeaders });
  check('forwarded through a Google Group that is not ours: unverified, the broken signature explained', group.standing === 'unverified' && codes(group).includes('forwarded_signature_broke'), group);

  const dkimFail = standingFor({ from: 'dana@acme.com', name: 'Dana Lee', auth: { spf: 'fail', dkim: 'fail', dmarc: 'fail' } });
  check('a failed signature with no forwarding hop is suspicious', dkimFail.standing === 'suspicious' && codes(dkimFail)[0] === 'dkim_failed', dkimFail);

  const reject = standingFor({
    from: 'billing@birchpartners.com', name: 'Birch Billing',
    auth: { spf: 'softfail', dkim: 'gray', dmarc: 'fail' },
    headers: [ses('spf=softfail smtp.mailfrom=mailer.example; dkim=none; dmarc=fail (p=REJECT sp=REJECT pct=100) header.from=birchpartners.com')],
  });
  check('DMARC fail on a domain publishing p=reject is suspicious', reject.standing === 'suspicious' && codes(reject).includes('dmarc_failed'), reject);
  check('stamped Microsoft action=oreject reads as reject', stampedDmarcPolicy([ses('dmarc=fail action=oreject header.from=x.com')], ['amazonses.com']) === 'reject');
  check('a planted stamp from another receiver is ignored', stampedDmarcPolicy([{ name: 'authentication-results', value: 'evil.example; dmarc=fail (p=REJECT)' }], ['amazonses.com']) === null);
  check('DMARC record: p=quarantine', parseDmarcRecord('v=DMARC1; p=quarantine; rua=mailto:x@y') === 'quarantine');
  check('DMARC record: a subdomain reads sp=', parseDmarcRecord('v=DMARC1; p=reject; sp=none', true) === 'none');
  check('not a DMARC record', parseDmarcRecord('v=spf1 include:_spf.google.com ~all') === null);

  const ownSpoof = standingFor({ from: 'ciaran@valiancemedia.com', name: 'Ciaran Mcintyre', auth: { spf: 'fail', dkim: 'gray', dmarc: 'fail' } });
  check('our own domain without passing is suspicious', ownSpoof.standing === 'suspicious' && codes(ownSpoof).includes('own_domain_unproven'), ownSpoof);

  const nameMatch = standingFor(
    { from: 'dana.lee.acme@gmail.com', name: 'Dana Lee', auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } },
    { sameName: [{ name: 'Dana Lee', addresses: ['dana@acme.com'] }] },
  );
  check('a known name on a new address is suspicious, even when the new address passes', nameMatch.standing === 'suspicious', nameMatch);
  check('it says so in plain words', nameMatch.signals[0]?.text === 'The name matches Dana Lee but the address is new.', nameMatch.signals);
  const sameAddress = standingFor({ from: 'dana@acme.com', name: 'dana  LEE', auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } }, { sameName: [{ name: 'Dana Lee', addresses: ['dana@acme.com'] }] });
  check('the same name on their own address is verified', sameAddress.standing === 'verified', sameAddress);
  const oneWord = standingFor({ from: 'x@other.example', name: 'Support', auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } }, { sameName: [{ name: 'Support', addresses: ['support@acme.com'] }] });
  check('a one-word name matches no one', oneWord.standing === 'verified', oneWord);

  const replyTo = standingFor({ from: 'dana@acme.com', auth: { spf: 'pass', dkim: 'gray', dmarc: null }, replyTo: ['dana@acme-payments.net'] });
  check('Reply-To on another domain is suspicious', replyTo.standing === 'suspicious' && replyTo.signals[0]?.text === 'Replies would go to acme-payments.net, not acme.com.', replyTo);
  const invoiceTool = standingFor({ from: 'quickbooks@notification.intuit.com', auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' }, replyTo: ['billing@acme.com'] });
  check('an invoicing tool replying to a known client is not', invoiceTool.standing === 'verified', invoiceTool);
  const helpdesk = standingFor({ from: 'dana@acme.com', auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' }, replyTo: ['support@acme.zendesk.com'] });
  check('Reply-To a known helpdesk service is not', helpdesk.standing === 'verified', helpdesk);
  const bulk = standingFor({ from: 'news@shop.example', auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' }, replyTo: ['reply@elsewhere.example'] }, { machine: true });
  check('automated mail with Reply-To elsewhere is not', bulk.standing === 'verified', bulk);

  const lookalike = standingFor({ from: 'dana@acrne.com', name: 'Dana Lee', auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } });
  check('a look-alike of a client domain is suspicious, even signed by itself', lookalike.standing === 'suspicious' && codes(lookalike).includes('lookalike_domain'), lookalike);
  check('one letter off', lookalikeOf('birchpartner.com', CLIENT_DOMAINS) === 'birchpartners.com');
  check('Cyrillic letters (punycode)', lookalikeOf(new URL('http://аcme.com').hostname, CLIENT_DOMAINS) === 'acme.com', new URL('http://аcme.com').hostname);
  check('a zero for an o', lookalikeOf('birchpartners.c0m'.replace('c0m', 'com').replace('o', '0'), CLIENT_DOMAINS) !== null);
  check('the client domain itself is no look-alike', lookalikeOf('mail.acme.com', CLIENT_DOMAINS) === null);
  check('a public mail service is no look-alike', lookalikeOf('gmail.com', ['gmai.com']) === null);
  check('an unrelated short domain is no look-alike', lookalikeOf('abc.io', CLIENT_DOMAINS) === null);

  const verified = standingFor({ from: 'dana@acme.com', auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } });
  check('aligned DKIM pass is verified', verified.standing === 'verified', verified);
  const teammate = standingFor({ from: 'sam@valiancemedia.com', auth: { spf: 'fail', dkim: 'gray', dmarc: 'fail' } }, { verifiedTeammate: true });
  check('a verified teammate is verified (not our own domain unproven)', teammate.standing === 'verified', teammate);
}

// ---- 2. Known needs history --------------------------------------------
{
  // A benign gray email: unsigned, but SPF passed for the client's own domain.
  const gray = {
    from: 'dana@acme.com', name: 'Dana Lee', auth: { spf: 'pass', dkim: 'gray', dmarc: 'none' } as ProviderAuth,
    headers: [ses('spf=pass (amazonses.com: domain of bounce@acme.com designates 1.2.3.4) smtp.mailfrom=bounce@acme.com; dkim=none; dmarc=none header.from=acme.com')],
  };
  // The sender picks the envelope: SPF passing for its own domain says nothing about From.
  const lent = { ...gray, headers: [ses('spf=pass smtp.mailfrom=bounces.mailer-attacker.example; dkim=none; dmarc=none header.from=acme.com')] };
  const lentHistory = { mapped: true, history: { ...NO_HISTORY, repliedBefore: true, verifiedBefore: 5 } };
  check('SPF pass for another domain (smtp.mailfrom elsewhere) never inherits a mapped client\'s history', standingFor(lent, lentHistory).standing === 'unverified', standingFor(lent, lentHistory));
  check('SPF pass for the client\'s own domain does', standingFor(gray, lentHistory).standing === 'known', standingFor(gray, lentHistory));
  check('SPF pass with no readable envelope sender does not', standingFor({ ...gray, headers: [] }, lentHistory).standing === 'unverified');
  // Amazon SES (our receiver through Resend) writes the envelope as envelope-from=, inside spf= or as its own part.
  // The first is the shape of a stamp stored from a real SES delivery (verify-inbound-email-lib.ts).
  const sesInside = (domain: string) => [ses(`spf=pass (spfCheck: ok) envelope-from=bounce+x7@${domain}; dkim=none; dmarc=none header.from=acme.com;`)];
  const sesApart = (domain: string) => [ses(`spf=pass (spfCheck: ok); envelope-from=bounce@${domain}; dkim=none; dmarc=none header.from=acme.com`)];
  for (const [form, headers] of [['inside spf=', sesInside], ['as its own part', sesApart]] as const) {
    check(`SES envelope-from ${form} on the client's domain grants known`, standingFor({ ...gray, headers: headers('mail.acme.com') }, lentHistory).standing === 'known', stampedSpfMailFrom(headers('mail.acme.com'), ['amazonses.com']));
    check(`SES envelope-from ${form} on another domain stays unverified`, standingFor({ ...gray, headers: headers('bounces.mailer-attacker.example') }, lentHistory).standing === 'unverified');
  }
  check('envelope-from in a planted stamp is ignored', stampedSpfMailFrom([{ name: 'authentication-results', value: 'evil.example; spf=pass envelope-from=x@acme.com' }], ['amazonses.com']) === null);
  check('the envelope sender is read from the receiver\'s stamp only', stampedSpfMailFrom([{ name: 'authentication-results', value: 'evil.example; spf=pass smtp.mailfrom=acme.com' }], ['amazonses.com']) === null);
  check('a mapped address with no history is unverified', standingFor(gray, { mapped: true }).standing === 'unverified');
  check('history without a mapping is unverified', standingFor(gray, { history: { repliedBefore: true, answersOurs: true, verifiedBefore: 9 } }).standing === 'unverified');
  check('mapped, and we wrote to them: known', standingFor(gray, { mapped: true, history: { ...NO_HISTORY, repliedBefore: true } }).standing === 'known');
  check('mapped, and it answers ours: known', standingFor(gray, { mapped: true, history: { ...NO_HISTORY, answersOurs: true } }).standing === 'known');
  check('mapped, 2 verified before: unverified', standingFor(gray, { mapped: true, history: { ...NO_HISTORY, verifiedBefore: 2 } }).standing === 'unverified');
  check('mapped, 3 verified before: known', standingFor(gray, { mapped: true, history: { ...NO_HISTORY, verifiedBefore: 3 } }).standing === 'known');
  check('a name alone never makes anyone known', standingFor(gray, { sameName: [{ name: 'Dana Lee', addresses: ['dana@acme.com'] }] }).standing === 'unverified');
  check('a confirmed address is known', standingFor(gray, { confirmed: true }).standing === 'known');
  const confirmedNewName = standingFor({ ...gray, from: 'dana.lee@gmail.com' }, { confirmed: true, sameName: [{ name: 'Dana Lee', addresses: ['dana@acme.com'] }] });
  check('a confirmed address quiets the name signal', confirmedNewName.standing === 'known', confirmedNewName);
  // History rests on the claimed From: an unsigned spoof of a mapped client's exact address must not inherit it.
  for (const dmarc of ['fail', 'none'] as const) {
    const spoof = { from: 'dana@acme.com', name: 'Dana Lee', auth: { spf: 'fail', dkim: 'gray', dmarc } as ProviderAuth };
    const lots = { repliedBefore: true, answersOurs: false, verifiedBefore: 12 };
    const spoofed = standingFor(spoof, { mapped: true, history: lots });
    check(`spoof shape (unsigned, SPF fail, DMARC ${dmarc}) from a mapped client with history stays unverified`, spoofed.standing === 'unverified' && codes(spoofed).includes('no_proof'), spoofed);
    check(`spoof shape (DMARC ${dmarc}): answering our own email still makes it known`, standingFor(spoof, { mapped: true, history: { ...lots, answersOurs: true } }).standing === 'known');
    check(`spoof shape (DMARC ${dmarc}): a person's confirmation still makes it known`, standingFor(spoof, { confirmed: true }).standing === 'known');
  }
  const dmarcNoneFail = standingFor({ from: 'dana@acme.com', auth: { spf: 'pass', dkim: 'gray', dmarc: 'fail' } }, { mapped: true, history: { ...NO_HISTORY, repliedBefore: true } });
  check('a DMARC fail (p=none) never inherits history', dmarcNoneFail.standing === 'unverified', dmarcNoneFail);
  // A person's word outranks the check's failure for that address (owner decision 2026-12-07); the failure stays for Details.
  const confirmedFail = standingFor({ ...gray, auth: { spf: 'fail', dkim: 'fail', dmarc: 'fail' } }, { confirmed: true });
  check('a confirmed address outranks a failed signature: known, the failure kept among its signals',
    confirmedFail.standing === 'known' && codes(confirmedFail)[0] === 'confirmed_by_person' && codes(confirmedFail).includes('dkim_failed'), confirmedFail);
  const confirmedReject = standingFor({
    from: 'billing@birchpartners.com', auth: { spf: 'softfail', dkim: 'gray', dmarc: 'fail' },
    headers: [ses('spf=softfail smtp.mailfrom=mailer.example; dkim=none; dmarc=fail (p=REJECT sp=REJECT pct=100) header.from=birchpartners.com')],
  }, { confirmed: true });
  check('a confirmed address outranks a failed DMARC check on a p=reject domain', confirmedReject.standing === 'known' && codes(confirmedReject).includes('dmarc_failed'), confirmedReject);
  const confirmedRedirect = standingFor({
    from: 'billing@birchpartners.com', replyTo: ['billing@birch-payments.net'], auth: { spf: 'softfail', dkim: 'gray', dmarc: 'fail' },
    headers: [ses('spf=softfail smtp.mailfrom=mailer.example; dkim=none; dmarc=fail (p=REJECT sp=REJECT pct=100) header.from=birchpartners.com')],
  }, { confirmed: true });
  check('a confirmed address that fails its check and sends replies elsewhere stays suspicious',
    confirmedRedirect.standing === 'suspicious' && codes(confirmedRedirect).includes('reply_to_elsewhere'), confirmedRedirect);
  const confirmedOwn = standingFor({ from: 'sam@valiancemedia.com', auth: { spf: 'fail', dkim: 'fail', dmarc: 'fail' } }, { confirmed: true });
  check('a confirmation never makes our own domain without proof known', confirmedOwn.standing === 'suspicious' && codes(confirmedOwn).includes('own_domain_unproven'), confirmedOwn);
}

// ---- 3. Older email, read lazily ------------------------------------------
{
  check('older trusted email reads as verified', standingOf({ trust: 'trusted' }).standing === 'verified');
  check('older untrusted gray email reads as unverified, not red', standingOf({ trust: 'untrusted', dkim: 'gray' }).standing === 'unverified');
  check('older failed signature reads as suspicious', standingOf({ trust: 'untrusted', dkim: 'fail', from_domain: 'acme.com' }).standing === 'suspicious');
  check('a meeting package (trusted) reads as verified', standingOf({ trust: 'trusted', delivered_as: 'meeting_email' }).standing === 'verified');
  check('a stored standing wins', standingOf({ trust: 'untrusted', standing: 'known', signals: [{ code: 'known_history', text: 'x' }] }).standing === 'known');
  const warning = senderWarning([
    { sender: { name: 'Dana Lee', address: 'dana@acme.com' }, standing: 'verified', signals: [] },
    { sender: { name: 'Dana Lee', address: 'dana.lee@gmail.com' }, standing: 'suspicious', signals: [{ code: 'name_on_new_address', text: 'The name matches Dana Lee but the address is new.' }] },
  ]);
  check('the pill names the sender and the reason', warning?.label === 'May not be from Dana Lee' && /address is new/.test(warning.reason), warning);
  check('no warning without a suspicious message', senderWarning([{ sender: null, standing: 'unverified', signals: [] }]) === null);
}

// ---- 4. Triage per standing ------------------------------------------------
{
  const base: PolicyMessage = { speaker: 'client', trust: 'trusted', delivery: 'direct', addressedToAgent: true, suspicious: false, autoApply: true };
  const task: PolicyItem = { type: 'create_task', intent: 'new_work', addressee: 'company', confidence: 'sure', hasProject: true, projectSource: 'mapped', projectStatus: 'active' };
  const money: PolicyItem = { ...task, type: 'add_reminder', intent: 'money' };
  const at = (standing: SenderStanding, item: PolicyItem, extra: Partial<PolicyMessage> = {}) => decideItem({ ...base, trust: standing === 'verified' ? 'trusted' : 'untrusted', standing, ...extra }, item).decision;
  check('verified: a task applies with Apply automatically', at('verified', task) === 'apply');
  check('known: a task applies with Apply automatically', at('known', task) === 'apply');
  check('unverified: a task applies with Apply automatically (only money and account wait)', at('unverified', task) === 'apply');
  check('unverified: money waits', at('unverified', money) === 'propose');
  check('unverified: account matters wait', at('unverified', { ...task, intent: 'account_risk' }) === 'propose');
  check('suspicious: a task waits', at('suspicious', task) === 'propose');
  check('suspicious: a comment waits', at('suspicious', { ...task, type: 'comment' }) === 'propose');
  check('suspicious: the reason says why', /may not be from who it says/.test(decideItem({ ...base, standing: 'suspicious' }, task).reason));
  check('verified: money still waits', at('verified', money) === 'propose');
  // Deleting or reaching outside is about outside content: a verified Owner or teammate instructing the agent follows the rules.
  check('a verified Owner telling the agent to undo work applies, as before',
    at('verified', { ...task, type: 'revert_item', intent: 'owner_instruction', hasProject: false }, { speaker: 'owner' }) === 'apply');
  check('a verified teammate undoing the agent\'s untouched item applies, as before',
    at('verified', { ...task, type: 'revert_item', intent: 'change', targetUntouched: true }, { speaker: 'teammate' }) === 'apply');
  check('an Owner known only by a person\'s confirmation is the Owner too', at('known', { ...task, intent: 'owner_instruction' }, { speaker: 'owner' }) === 'apply');
  // Unverified (the spoof shape included) applies only internal, undoable work with no client-facing effect.
  for (const type of ['create_task', 'add_reminder', 'file_project', 'comment'] as const) {
    check(`unverified: ${type} applies with Apply automatically`, at('unverified', { ...task, type }) === 'apply');
  }
  // Guests may be the client's people: on a project with one, what they would see waits too.
  check('unverified, project with a guest: a task waits', at('unverified', { ...task, projectHasGuests: true }) === 'propose');
  check('unverified, project with a guest: a comment waits', at('unverified', { ...task, type: 'comment', projectHasGuests: true }) === 'propose');
  check('unverified, project with a guest: a reminder still applies', at('unverified', { ...task, type: 'add_reminder', projectHasGuests: true }) === 'apply');
  check('verified, project with a guest: a task applies', at('verified', { ...task, projectHasGuests: true }) === 'apply');
  check('unverified: attaching a file waits', at('unverified', { ...task, type: 'attach_file' }) === 'propose');
  check('unverified: changing a task waits', at('unverified', { ...task, type: 'update_task', changes: ['title'] }) === 'propose');
  check('unverified: linking a task waits', at('unverified', { ...task, type: 'link_task' }) === 'propose');
  check('unverified: completing a reminder waits', at('unverified', { ...task, type: 'complete_reminder' }) === 'propose');
  check('an Owner whose mail did not verify is not the Owner speaking', at('unverified', { ...task, intent: 'owner_instruction' }, { speaker: 'owner' }) === 'propose');
  check('every item type says what it can reach', PLAN_ITEM_TYPES.every((type) => ['internal', 'outward', 'destructive'].includes(ITEM_REACH[type])));
  const outward = PLAN_ITEM_TYPES.filter((type) => ITEM_REACH[type] !== 'internal');
  check('outward or destructive items from outside content never apply, whatever its standing',
    outward.length > 0 && outward.every((type) => (['client', 'client_colleague', 'machine'] as const).every((speaker) => (['verified', 'known'] as const)
      .every((standing) => at(standing, { ...task, type, hasProject: false, targetUntouched: true }, { speaker }) !== 'apply'))), outward);
}

// ---- 4b. What the email's card shows: one small shield, only when it matters ----
{
  const fakeSignal = [{ code: 'lookalike_domain' as const, text: 'crestfinancial-billing.com looks like crestfinancial.com, but it is a different one.' }];
  const card = (over: Partial<InboxMessage> = {}, trust: Partial<InboxMessage['trust']> = {}): InboxMessage => ({
    id: 'm1', channel: 'email', meeting_package: null, status: 'needs_human', subject: 'Updated bank details', received_at: '2026-12-04T10:00:00Z', sent_at: null,
    from: { name: 'Crest Accounts', address: 'accounts@crestfinancial-billing.com', contact_id: null }, to: [], cc: [],
    is_forward: false, routing_basis: 'sender', forwarded_by: null, original_sender: null,
    trust: { level: 'untrusted', reason: null, spf: null, dkim: 'fail', dmarc: null, standing: 'suspicious', signals: fakeSignal, ...trust },
    auto_mail_reason: null, sorting: null, repeat_pitch: false, new_text: 'Pay the new account.', text_body: null, html_body: null, attachments: [],
    triage: null, linked_tasks: [], reminders: [], reviewed_at: null, reviewed_by: null, ...over,
  });
  const waiting = senderShield(card());
  check('card: suspicious mail that waits on someone shows the red shield, with the reason', waiting?.tone === 'problem' && waiting.about === 'sender'
    && waiting.headline === 'May not be from Crest Accounts' && /looks like crestfinancial\.com/.test(waiting.reason), waiting);
  const promo = senderShield(card({ status: 'ignored', auto_mail_reason: 'List-Unsubscribe header (newsletter)' }));
  check('card: a suspicious promo that was filtered shows a grey shield, not red', promo?.tone === 'muted', promo);
  const notice = senderShield(card({ status: 'handled', triage: { id: 't', outcome: 'no_action', urgent: false, summary: 'A shipping notice.', question_for_human: null, questions: null, suggested_reply: null, category: 'fyi', member: null, created_at: '2026-12-04T10:01:00Z' } }));
  check('card: a suspicious notification nobody acts on is grey', notice?.tone === 'muted', notice);
  const worked = senderShield(card({ status: 'handled', linked_tasks: [{ task_id: 't1', relation: 'created', by: 'agent', title: 'Pay invoice', status: 'todo', project_id: 'p', project_name: 'P' }] }));
  check('card: a suspicious email the agent made a task from stays red', worked?.tone === 'problem', worked);
  check('card: verified mail shows no shield', senderShield(card({}, { level: 'trusted', standing: 'verified', signals: [] })) === null);
  check('card: known mail shows no shield', senderShield(card({}, { standing: 'known', signals: [] })) === null);
  check('card: plain unverified mail shows no shield', senderShield(card({}, { level: 'unknown', standing: 'unverified', signals: [{ code: 'no_proof', text: 'Nothing proved it.' }] })) === null);
  const confirmed = senderShield(card({}, { standing: 'known', signals: [], check: { verdict: 'real', by: 'Sam Rivera', at: '2026-12-04T11:00:00Z' } }));
  check('card: a sender a person confirmed keeps a quiet shield, so Undo stays in reach', confirmed?.tone === 'confirmed' && /Sam Rivera/.test(confirmed.reason), confirmed);
  // A teammate's forward: the check was on the teammate's own mail, not the person who wrote the original.
  const forward = senderShield(card({
    routing_basis: 'forwarded_original', is_forward: true,
    from: { name: 'Sarah Chen', address: 'sarah@example.com', contact_id: null },
    forwarded_by: { member_id: 'm-sarah', name: 'Sarah Chen' },
    original_sender: { name: 'Jordan Blake', address: 'jordan@crestfinancial.com' },
  }, { signals: [{ code: 'dkim_failed', text: 'The signature from example.com did not check out.' }] }));
  check('card: a forward\'s warning names the forwarder, not the original sender', forward?.about === 'forwarder'
    && forward.headline === 'About the forwarder, Sarah Chen' && forward.notAbout === 'Jordan Blake' && !/Jordan/.test(forward.headline), forward);
  // The list row's pill says it the thread's way, so the two agree: the forwarder is named, never the original sender.
  const listForward = senderWarning([{
    sender: { name: 'Sarah Chen', address: 'sarah@example.com' }, original: { name: 'Jordan Blake', address: 'jordan@crestfinancial.com' },
    standing: 'suspicious', signals: [{ code: 'dkim_failed', text: 'The signature from example.com did not check out.' }],
  }]);
  check('list row: a forward\'s pill names the forwarder in the thread\'s words', listForward?.label === forward?.headline && !/Jordan/.test(listForward?.label ?? ''), listForward);
  const listDirect = senderWarning([{ sender: { name: 'Crest Accounts', address: 'accounts@crestfinancial-billing.com' }, original: null, standing: 'suspicious', signals: fakeSignal }]);
  check('list row: mail sent straight in keeps "May not be from" its sender, as the thread says it', listDirect?.label === waiting?.headline, listDirect);
}

// ---- 5. On a real database ---------------------------------------------------
async function databaseChecks() {
  const db = await createEmailDatabase('schema');
  const ids = { owner: randomUUID(), viewer: randomUUID(), project: randomUUID(), inbox: randomUUID(), dana: randomUUID() };
  await db.query(`INSERT INTO pm.team_members(id, name, role, email) VALUES ($1,'Sam Rivera','owner','sam@valiancemedia.com'),($2,'Vic Viewer','member','vic@valiancemedia.com')`, [ids.owner, ids.viewer]);
  await db.query(`INSERT INTO pm.projects(id, name) VALUES ($1,'Acme')`, [ids.project]);
  await db.query(`INSERT INTO pm.contacts(id, name, email) VALUES ($1,'Dana Lee','dana@acme.com')`, [ids.dana]);
  await db.query(`INSERT INTO pm.client_addresses(project_id, address) VALUES ($1,'dana@acme.com')`, [ids.project]);
  await db.query(`INSERT INTO pm.inboxes(id, name, address) VALUES ($1,'Planner','planner@agency.example')`, [ids.inbox]);
  // A shared inbox is read by its members; 20261205200000_email_groups.sql made every Owner one.
  await db.query(`INSERT INTO pm.inbox_access(inbox_id, member_id) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [ids.inbox, ids.owner]);
  const thread = (await db.query<{ id: string }>(`INSERT INTO pm.conversations(inbox_id, subject_normalized, last_message_at) VALUES ($1,'next week',now()) RETURNING id`, [ids.inbox])).rows[0].id;
  let n = 0;
  const insert = async (from: string, opts: { auth?: object; to?: string[]; teammate?: string; at?: string; mid?: string } = {}) => {
    n += 1;
    const id = (await db.query<{ id: string }>(
      `INSERT INTO pm.messages(inbox_id, thread_id, provider, provider_email_id, internet_message_id, subject, status, received_at, auth, sender_member_id)
       VALUES ($1,$2,'resend',$3,$4,'Next week','handled',$5,$6,$7) RETURNING id`,
      [ids.inbox, thread, `p-${n}`, opts.mid ?? `m-${n}@mail.example`, opts.at ?? `2026-12-0${Math.min(n, 3)}T09:00:00Z`, JSON.stringify(opts.auth ?? { trust: 'untrusted', dkim: 'gray' }), opts.teammate ?? null],
    )).rows[0].id;
    await db.query(`INSERT INTO pm.participants(message_id, kind, address) VALUES ($1,'from',$2)`, [id, from]);
    for (const to of opts.to ?? []) await db.query(`INSERT INTO pm.participants(message_id, kind, address) VALUES ($1,'to',$2)`, [id, to]);
    return id;
  };

  const server = await startFakePostgrest(db);
  const supabase = createPmClient(server.url, 'fake-service-key', { auth: { persistSession: false } });
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key' });
  try {
    const { senderHistory, senderStandingFor } = await import('../src/lib/communications/email/standing-facts');
    const history = (address: string, referencedIds: string[] = []) => senderHistory(supabase, { address, messageId: null, receivedAt: '2026-12-04T00:00:00Z', referencedIds });
    const fresh = await history('dana@acme.com');
    check('db: no history for a new address', !fresh.repliedBefore && !fresh.answersOurs && fresh.verifiedBefore === 0 && !fresh.confirmed, fresh);

    await insert('sam@valiancemedia.com', { teammate: ids.owner, to: ['dana@acme.com'], auth: { trust: 'trusted' }, mid: 'ours-1@valiancemedia.com' });
    const wrote = await history('dana@acme.com');
    check('db: a verified teammate\'s email to the address is "we wrote to them"', wrote.repliedBefore, wrote);
    const answers = await history('someone@else.example', ['ours-1@valiancemedia.com']);
    check('db: In-Reply-To naming our teammate\'s email is "answers ours"', answers.answersOurs, answers);

    for (let i = 0; i < 3; i++) await insert('ops@birchpartners.com', { auth: { trust: 'trusted' } });
    const three = await history('ops@birchpartners.com');
    check('db: three verified emails before', three.verifiedBefore === 3, three);

    // A busy sender: 300 older unchecked emails, then 3 verified ones. History reads the newest 300.
    await db.query(`WITH m AS (
      INSERT INTO pm.messages(inbox_id, thread_id, provider, provider_email_id, internet_message_id, subject, status, received_at, auth)
      SELECT $1, $2, 'resend', 'busy-' || g, 'busy-' || g || '@mail.example', 'Weekly', 'handled', timestamptz '2026-01-01' + g * interval '1 hour',
        CASE WHEN g > 300 THEN '{"trust":"trusted"}'::jsonb ELSE '{"trust":"untrusted","dkim":"gray"}'::jsonb END
      FROM generate_series(1, 303) g RETURNING id)
      INSERT INTO pm.participants(message_id, kind, address) SELECT id, 'from', 'busy@birchpartners.com' FROM m`, [ids.inbox, thread]);
    const busy = await history('busy@birchpartners.com');
    check('db: history reads a busy sender\'s newest emails first', busy.verifiedBefore === 3, busy);

    // The whole standing for a gray email from Dana, mapped and written to: known.
    const prepared = prepareEmail(email({ from: 'dana@acme.com', name: 'Dana Lee', auth: { spf: 'pass', dkim: 'gray', dmarc: 'none' } }), { trustedAuthservIds: [], ownDomains: OWN });
    const daná = await senderStandingFor(supabase, {
      messageId: randomUUID(), receivedAt: '2026-12-04T10:00:00Z', prepared, ownDomains: OWN, verifiedTeammate: false, mapped: true, machine: false,
      headers: [ses('spf=pass smtp.mailfrom=bounce@acme.com; dkim=none; dmarc=none header.from=acme.com')],
    });
    check('db: a mapped contact we wrote to, unsigned, is known', daná.standing === 'known', daná);
    // Dana's name on a gmail address: the contact's name is found by name.
    const impostor = prepareEmail(email({ from: 'dana.lee.billing@gmail.com', name: 'Dana Lee', auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } }), { trustedAuthservIds: [], ownDomains: OWN });
    const fake = await senderStandingFor(supabase, { messageId: randomUUID(), receivedAt: '2026-12-04T10:00:00Z', prepared: impostor, headers: [], ownDomains: OWN, verifiedTeammate: false, mapped: false, machine: false });
    check('db: Dana Lee on a new address is suspicious', fake.standing === 'suspicious' && fake.signals[0]?.code === 'name_on_new_address', fake);
    // Names that differ only in spacing, a trailing dot or accents still meet Dana Lee.
    for (const variant of ['Dana  Lee', 'Dana Lee.', 'Dána Lée']) {
      const shown = prepareEmail(email({ from: 'billing.dana@outlook.example', name: variant, auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } }), { trustedAuthservIds: [], ownDomains: OWN });
      const found = await senderStandingFor(supabase, { messageId: randomUUID(), receivedAt: '2026-12-04T10:00:00Z', prepared: shown, headers: [], ownDomains: OWN, verifiedTeammate: false, mapped: false, machine: false });
      check(`db: "${variant}" on a new address meets Dana Lee`, found.standing === 'suspicious' && found.signals[0]?.code === 'name_on_new_address', found);
    }
    await db.query(`INSERT INTO pm.contacts(name, email) VALUES ('Zoë Ångström','zoe@acme.com')`);
    const zoe = prepareEmail(email({ from: 'zoe.a@gmail.com', name: 'Zoe Angstrom', auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } }), { trustedAuthservIds: [], ownDomains: OWN });
    const zoeFound = await senderStandingFor(supabase, { messageId: randomUUID(), receivedAt: '2026-12-04T10:00:00Z', prepared: zoe, headers: [], ownDomains: OWN, verifiedTeammate: false, mapped: false, machine: false });
    check('db: a plain "Zoe Angstrom" meets the contact stored as "Zoë Ångström"', zoeFound.standing === 'suspicious', zoeFound);
    const other = prepareEmail(email({ from: 'dana.leeson@outlook.example', name: 'Dana Leeson', auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } }), { trustedAuthservIds: [], ownDomains: OWN });
    const notDana = await senderStandingFor(supabase, { messageId: randomUUID(), receivedAt: '2026-12-04T10:00:00Z', prepared: other, headers: [], ownDomains: OWN, verifiedTeammate: false, mapped: false, machine: false });
    check('db: a looser candidate ("Dana Leeson") is not Dana Lee', notDana.standing === 'verified', notDana);
    // A teammate's name on another address.
    const ceo = prepareEmail(email({ from: 'sam.rivera.ceo@gmail.com', name: 'Sam Rivera', auth: { spf: 'pass', dkim: 'pass', dmarc: 'pass' } }), { trustedAuthservIds: [], ownDomains: OWN });
    const ceoFake = await senderStandingFor(supabase, { messageId: randomUUID(), receivedAt: '2026-12-04T10:00:00Z', prepared: ceo, headers: [], ownDomains: OWN, verifiedTeammate: false, mapped: false, machine: false });
    check('db: a teammate\'s name on a gmail address is suspicious', ceoFake.standing === 'suspicious', ceoFake);
    // DMARC fail with no stamped policy: the From domain's record, looked up.
    const rejected = prepareEmail(email({ from: 'billing@birchpartners.com', auth: { spf: 'fail', dkim: 'gray', dmarc: 'fail' } }), { trustedAuthservIds: [], ownDomains: OWN });
    const lookedUp: string[] = [];
    const viaDns = await senderStandingFor(supabase, {
      messageId: randomUUID(), receivedAt: '2026-12-04T10:00:00Z', prepared: rejected, headers: [], ownDomains: OWN, verifiedTeammate: false, mapped: false, machine: false,
      dmarcLookup: async (domain) => { lookedUp.push(domain); return 'reject'; },
    });
    check('db: a p=reject record found in DNS makes a DMARC fail suspicious', viaDns.standing === 'suspicious' && lookedUp[0] === 'birchpartners.com', { viaDns, lookedUp });

    // "This is really them" and "Report as fake", with Undo, as a person who triages.
    const gray = await insert('dana.lee@gmail.com', { auth: { trust: 'untrusted', dkim: 'gray', standing: 'unverified', signals: [{ code: 'no_proof', text: 'x' }] }, at: '2026-12-04T11:00:00Z' });
    const { setSenderCheck, undoSenderCheck } = await import('../src/lib/communications/sender-checks');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const ctx = { service: supabase, access: (await resolveMemberAccess(supabase, ids.owner))!, memberId: ids.owner };
    const viewer = { service: supabase, access: (await resolveMemberAccess(supabase, ids.viewer))!, memberId: ids.viewer };
    const refused = await setSenderCheck(viewer, thread, gray, 'real').then(() => 0, (error: { status?: number }) => error.status ?? -1);
    check('db: someone who cannot triage the inbox cannot vouch for a sender', refused === 403 || refused === 404, refused);
    try {
      const real = await setSenderCheck(ctx, thread, gray, 'real');
      const after = (await db.query<{ auth: Record<string, unknown> }>('SELECT auth FROM pm.messages WHERE id=$1', [gray])).rows[0].auth;
      check('db: "This is really them" makes the email known, saying who', real.standing === 'known' && after.standing === 'known'
        && /Sam Rivera confirmed/.test(JSON.stringify(after.signals)), { real, after });
      check('db: "This is really them" makes the email trusted too, so trust and standing agree', after.trust === 'trusted', after);
      const later = await history('dana.lee@gmail.com');
      check('db: later email from the address reads as confirmed', later.confirmed, later);
      // Dana's next email from the confirmed address fails its signature check (a broken DKIM key): known, not red.
      const signedBadly = prepareEmail(email({ from: 'dana.lee@gmail.com', name: 'Dana Lee', auth: { spf: 'fail', dkim: 'fail', dmarc: 'fail' } }), { trustedAuthservIds: [], ownDomains: OWN });
      const nextOne = await senderStandingFor(supabase, { messageId: randomUUID(), receivedAt: '2026-12-05T10:00:00Z', prepared: signedBadly, headers: [], ownDomains: OWN, verifiedTeammate: false, mapped: false, machine: false });
      check('db: a confirmed address\'s later email with a failed signature reads known, the failure kept',
        nextOne.standing === 'known' && nextOne.signals.some((signal) => signal.code === 'dkim_failed'), nextOne);
      await undoSenderCheck(ctx, thread, gray);
      const undone = (await db.query<{ auth: Record<string, unknown> }>('SELECT auth FROM pm.messages WHERE id=$1', [gray])).rows[0].auth;
      check('db: Undo puts the standing back', undone.standing === 'unverified' && !undone.sender_check, undone);
      check('db: Undo puts the trust back', undone.trust === 'untrusted', undone);
      await setSenderCheck(ctx, thread, gray, 'fake');
      const reported = (await db.query<{ auth: Record<string, unknown> }>('SELECT auth FROM pm.messages WHERE id=$1', [gray])).rows[0].auth;
      check('db: "Report as fake" makes it suspicious', reported.standing === 'suspicious' && (reported.signals as { code: string }[])[0].code === 'reported_fake', reported);
      const facts = await (await import('../src/lib/communications/speaker')).messageFacts(supabase, gray).catch((error: Error) => ({ error: error.message }));
      check('db: the agent\'s facts carry suspicious, so its plan only proposes', 'standing' in facts && facts.standing === 'suspicious'
        && decideItem({ ...(facts as PolicyMessage), autoApply: true }, { type: 'create_task', intent: 'new_work', addressee: 'company', confidence: 'sure', hasProject: false, projectSource: null }).decision === 'propose', facts);
      // The newest word on the address wins: confirmed on one email, then another reported.
      const second = await insert('dana.lee@gmail.com', { at: '2026-12-04T12:00:00Z' });
      await setSenderCheck(ctx, thread, second, 'real');
      check('db: a confirmation after a report makes the address confirmed', (await history('dana.lee@gmail.com')).confirmed);
      const third = await insert('dana.lee@gmail.com', { at: '2026-12-04T13:00:00Z' });
      await new Promise((resolve) => setTimeout(resolve, 5));
      await setSenderCheck(ctx, thread, third, 'fake');
      const confirmedAfterFake = await history('dana.lee@gmail.com');
      check('db: the newest word wins: reported after confirming is not confirmed', !confirmedAfterFake.confirmed, confirmedAfterFake);
      const afterReport = await senderStandingFor(supabase, { messageId: randomUUID(), receivedAt: '2026-12-05T11:00:00Z', prepared: signedBadly, headers: [], ownDomains: OWN, verifiedTeammate: false, mapped: false, machine: false });
      check('db: "Report as fake" still wins: the next email with a failed signature is suspicious', afterReport.standing === 'suspicious', afterReport);
      // A report on an email a person had confirmed puts the check's own trust back.
      await setSenderCheck(ctx, thread, second, 'fake');
      const reportedConfirmed = (await db.query<{ auth: Record<string, unknown> }>('SELECT auth FROM pm.messages WHERE id=$1', [second])).rows[0].auth;
      check('db: reporting a confirmed email as fake makes it suspicious with the check\'s own trust', reportedConfirmed.standing === 'suspicious' && reportedConfirmed.trust === 'untrusted', reportedConfirmed);
    } catch (error) {
      check('db: sender checks ran', false, (error as Error).message);
    }
  } finally {
    await server.close();
    await db.close();
  }
}

databaseChecks().catch((error) => check('database checks ran', false, (error as Error).stack)).finally(() => {
  if (failures.length) {
    console.error(`email trust: ${passed} checks passed, ${failures.length} failed:`);
    for (const failure of failures) console.error(` - ${failure}`);
    process.exit(1);
  }
  console.log(`email trust: ${passed} checks passed.`);
});
