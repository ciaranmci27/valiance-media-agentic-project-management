import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '../src/lib/access-control';
import { filterAssistantMail, isVerificationMail, assertAssistantThread } from '../src/lib/communications/assistant-mail';
import { draftOnly, requestedReplies } from '../src/lib/communications/assistant-drafts';
import { guardAssistantMailWrite } from '../src/lib/communications/assistant-mail-write';
import { DEMO_MY_ASSISTANT } from '../src/lib/assistant-demo';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FilterButton } from '../src/components/ui/FilterButton';
import { DraftBody } from '../src/components/inbox/ReplyDraft';
import { readFileSync } from 'node:fs';
import { showWaitingCard, waitingForSort, sortIssue } from '../src/lib/communications/inbox-waiting';

assert.equal(DEMO_MY_ASSISTANT.assistant?.has_personal_inbox, false, 'The demo starts with an empty personal mailbox list');
assert.equal(DEMO_MY_ASSISTANT.assistant?.preferences.switches.sort_inbox, false);
assert.equal(showWaitingCard('off'), false);
assert.equal(showWaitingCard('no_assistant'), false);
assert.equal(showWaitingCard('unavailable'), false);
assert.equal(showWaitingCard(undefined), false);
assert.equal(showWaitingCard('unknown'), false);
assert.equal(showWaitingCard('configured'), true);
assert.equal(waitingForSort('off'), 'Sorting is off');
assert.equal(waitingForSort('no_handler'), 'No agent assigned');
assert.equal(waitingForSort('configured'), 'Waiting for review');
assert.equal(waitingForSort(undefined), 'Not reviewed yet');
assert.equal(sortIssue('off')?.action, 'Review Sort inbox');
assert.equal(sortIssue('configured'), null);
assert.equal(sortIssue('unknown'), null);
for (const state of ['unavailable', 'missing_access', 'missing_handler', 'no_assistant'] as const) {
  assert.ok(sortIssue(state)?.message);
  assert.doesNotMatch(waitingForSort(state), /reading|processing|working/i);
}
for (const screen of ['ReplyDraft', 'ThreadView', 'ThreadAgentCard', 'MessageCard', 'InboxView', 'agent-card']) {
  const source = readFileSync('src/components/inbox/' + screen + '.tsx', 'utf8');
  assert.doesNotMatch(source, /is writing it|shows here in a minute|Reading this email|will read it in full|Reading the notes|aria-busy=\{!!activity\}/);
}
// Inbox keeps the same icon target whether zero or all four filters are set.
const toolbarProps = { label: 'Filter email', iconOnly: 'toolbar', size: 'sm', children: null } as const;
const filterTrigger = (activeCount: number) => renderToStaticMarkup(createElement(FilterButton, { ...toolbarProps, activeCount }));
const idle = filterTrigger(0);
const filtered = filterTrigger(4);
for (const trigger of [idle, filtered]) {
  assert.match(trigger, /<button[^>]*class="[^"]*h-7 w-7/);
  assert.match(trigger, /aria-haspopup="dialog"/);
  assert.doesNotMatch(trigger, /liquid-glass/);
}
assert.match(idle, /aria-label="Filter email"/);
assert.doesNotMatch(idle, /count-badge/);
assert.match(filtered, /aria-label="Filter email, 4 active"/);
assert.match(filtered, /absolute[^>]*>.*count-badge.*>4</);

const body = 'Just checking in. Is <Friday> still good?';
const ready = { status: 'ready', body } as const;
const reviewed = renderToStaticMarkup(createElement(DraftBody, {
  draft: { ...ready, avoided_phrases: ['just checking in', '<Friday>'] },
}));
assert.match(reviewed, /role="status"/);
assert.match(reviewed, /“just checking in”, “&lt;Friday&gt;”/);
assert.match(reviewed, /Just checking in. Is &lt;Friday&gt; still good/);
for (const avoided_phrases of [undefined, []]) {
  assert.doesNotMatch(renderToStaticMarkup(createElement(DraftBody, { draft: { ...ready, avoided_phrases } })), /role="status"/);
}
for (const status of ['requested', 'failed'] as const) {
  assert.equal(renderToStaticMarkup(createElement(DraftBody, { draft: { status, body, avoided_phrases: ['checking'] } })), '');
}
console.log('Inbox waiting, missing grants, manual handoff and unclaimed mail checks passed');

async function checkVerificationMail() {
  const challenges = [
    'Your reset code is 482913', 'Recovery code: 4KQ-92B', 'Your Acme sign-in code is 482913',
    'Dear Bob, your account code is 482913 valid for 10 minutes', 'Enter the following code\n482913',
    'Enter this code to continue: 482913', 'Use 482913 to finish signing in',
    'Your Acme Business Cloud code is 482913. Never share it.', 'Temporary code: A7XT-22B',
    'Use 4KQ-92B to log in', 'Use this code to sign in: 482913', 'Sign in with 482913',
    'Enter the following code to verify your account: 482913', 'Backup code: MDXW-ABCD', 'Password code: 123 456',
    'Your promo code SAVE20. Your Acme code is 482913. Do not share this code.',
    'Use code SPRING25 at checkout. Recovery code: 4KQ-92B',
    'Use 482913 to reset your password', 'Use 482913 to recover your account',
    'Enter 482913 to continue', 'Use 482913 to complete your sign-in', 'Use 482913 to confirm your email',
    'Your Acme code is 482 913. Sign in to continue.', '482913 is the code', 'Here is the code you requested: 482913',
    'Your Acme PIN is 482913', 'Your code is below:\n482913', 'Use 482 913 to complete your login',
    'Enter this code to confirm your email: 482913', 'Type 482913 to finish your password reset',
    'Order code: 10984. Use 482913 to recover your account.',
    'Use Office365 to sign in. Sign in with 482913', 'Use code SAVE20 for 20% off. Your code is 482913',
    'Click to reset your password: https://example.test/reset?token=synthetic',
    'Your login link: https://example.test/one-time/fixture',
    'Fwd: Your North-Cloud code: 491 827. Expires in 5 minutes.', 'Re: delivery\n> Your Acme PIN: 482913',
    'Re: project code VM-102\n> Type 482913 to confirm your email.',
    'Here is your order code: 10984.\n> 482913 is the code for signing in.',
    'Use 482913 to finish logging in.', 'Use this code to reset your password: 482913.',
    'Re: pricing\n> Code: 482913', 'Use 482913 to verify your account.',
    'For your records, enter the following code: 482913', 'Your Acme PIN is 482-913.',
    'Code to recover your account: 482913', 'Reset code: 482913. Your project code is VM-102.',
    'Your code is: 482913', 'Your temporary code is below.', '482 913 is the PIN.',
    'Click here to sign in: https://example.test/one-time/fixture',
    'Hello Bob\nCode: 482913', 'Account code: 928456 valid for 5 minutes',
    'Use this login link to sign in: https://example.test/one-time/fixture',
    'Password reset: https://example.test/fixture', 'Your code is 4 8 2 9 1 3',
    'Use 482913 to complete your account verification', 'Login PIN: 482913',
    'PIN for your account: 482913', '482913 is your Acme PIN', '482913 is your\nAcme PIN', 'Reset code (482913)',
    'Use 482913 to complete your sign in.', 'Sign in with 4KQ-92B',
    'Temporary code 582938. Use Office365 to sign in.', 'Your Acme.com code is 482913 for login.',
    'Enter this code to verify your email address: 482913', 'Use 4kq-92b to recover your account',
    'Your code is 482913. Use code SPRING25 at checkout.',
    // The service, destination or other words can separate an action from its value.
    'Enter this code to sign in to your account: 482913',
    'Use this code to sign in to Acme: 482913',
    'Use the following code to log in to your Acme account: 482913',
    'Your code to sign in is 482913', 'Your code to reset your password is 482913',
    'Use this code to reset your Acme password: 482913',
    'Enter this code to continue signing in: 482913', "Enter this code to verify it's you: 482913",
    'Use this code to sign in to Acme.com: 482913', 'Your code to sign in to the app = 482 913',
    'Your code to verify your identity is **482913**', 'Use this code to sign in to Acme: "482913"',
    'Enter the code to confirm the new device:\n482913', 'Use the code to continue to your account\n482913',
    'Forwarded order code: 10984\n> Your code to recover your workspace is 4KQ-92B',
    'Your North Valley Arts and Music verification code is 482913', 'This code expires in 10 minutes: 482913',
    'Use 482913 as your code', 'Your Acme code is *482913*. Use it to verify your identity.', 'Your PIN: "482913"',
    'Enter this code to verify your account 482913', 'Use code to reset your password 482913',
    '482913 is your Acme code for signing in', 'Your Acme code is 482913. Use it to sign in.',
    'Your Acme code is 482913. This will expire in five minutes.',
    'Your code to confirm your email address 482913', 'Enter this code to sign in to your account 482913',
    // The instruction may end before a standalone value or name the service.
    'Enter this code to sign in to your account.\n482913',
    'Use this code to reset your Acme password.\n\n482913',
    'Use this code to log into Acme.\n**482913**\nYou can close this window.',
    'Enter this code to log into your account: 482913', 'Use this code to sign into Acme: 482913',
    'Your Acme code for signing in is 482913', 'Your Acme code for login: 482913',
    'Use 482913 to log into Acme.', 'Enter this code to access your account: 482913',
    'Your Acme code is 482913. Do not share.', 'Your Acme code is 482913. Do not share with anyone.',
    'Your Acme code is 482913. Do not give this code to anyone.', "Your Acme code is 482913. Don't share it.",
    'Your Acme two-step code is 482913', 'Your Acme 2-step code is 482913', 'Your Acme MFA code is 482913',
    'Your Acme code is 482913. Use it to log into your account.',
    'Your Acme code is 482913. Use it to sign into Acme.',
    'Your Acme code is 482913. Use it to authenticate.',
    'Your Acme code is 482913. Use it to change your password.',
    'We received a request to change your password. Your Acme code is 482913.',
    'You asked to change your password.\nYour Acme code is 482913',
    'Your Acme code is 482913. You requested to change your password.',
    'Change your password\nYour Acme code is 482913',
    'Your Acme code is 482913. To change your password, go to Settings and enter this code.',
    'You asked to change password. Your Acme code is 482913. To change your password visit Settings.',
    'Your Acme code is 482913\nTo change your password, go to Settings\nand enter this code.',
    'Your Acme code is 482913. To change your password visit Settings. This code expires in 10 minutes.',
    'Your Acme code is 482913. To change your password visit Settings. Enter this code when prompted.',
    // Settings falls exactly at the end of the 110-character context window.
    'Your Acme code is 482913 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx. To change your password, go to Settings and enter this code.',
    'Your Acme code is 482913 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx. To change your password, visit your Account Settings and enter this code.',
    'Your Acme code is 482913. This code is only good for 10 minutes.',
    'Your Acme code is 482913. Invalid after 10 minutes.',
    'Your Acme code: 482913. If you did not request this, ignore this email.',
    'Someone is trying to access your account. Your Acme code: 482913.',
    'Use this code to sign in to your account.\n> 482913', 'To sign in to Acme, use your Acme code: 482913.',
    'Sign in to Acme.\nYour Acme code is 482913', 'Your Acme code for two-step verification is 482913',
    'Your Acme code is 482913. Use this code to finish signing in.',
    'Your Acme code is 482913. Use it to complete your login.',
    'Use this code to sign in to\nyour account: 482913.', 'Use this code to log in to your\nAcme account: 482913.',
    'Use the following code to sign into\nAcme: 482913',
    // Layout does not change what the instructions refer to.
    'Your Acme code is\n482913\nThis code expires in 10 minutes.',
    'Your Acme code is\n482913\nDo not share this code with anyone.',
    'Your Acme code is\n482913\nUse it to sign in to your account.',
    'Your Acme code:\n482913.\nEnter it on the sign-in page.',
    'We received a request to sign in to Acme. Your Acme code is 482913.',
    'Sign in to Acme\nHi Ciaran,\nYour Acme code is 482913',
    'Complete your sign in\nHello,\nYour Acme code is 482913',
    'Hi Jess, your one-time Acme code is 482913.', '482913 is your one-time Acme code',
    'Your one-time Acme code is 482913.', 'Your one time Acme Business Cloud code is 482913.',
    'Your Acme code is 482913. Use it for two-factor authentication.',
    'Your Acme code is 482913. Use it to complete two-factor authentication.',
    'Your Acme code is 482913. Use it for 2-step authentication.',
    'Your Acme code is 482913. Enter it on the sign-in page.',
    'Your Acme code is 482913. Enter it on the login page.',
    'Your Acme code is 482913. Complete your sign in.',
    'Use this code to verify your login attempt - 482913', 'Use this code to verify your account \u2014 482913',
  ];
  const ordinary = [
    // A company name and a reference alone are ordinary mail. An actual
    // sign-in prompt or the Inbox's Codes label still takes precedence.
    'Your Acme code is 482913', 'Your Acme Business Cloud code is 482913',
    'Your promo code SAVE20. Your Acme code is 482913', 'Your Acme code is 482 913',
    'Fwd: Your North-Cloud code: 491 827.', 'Your Acme.com code is 482913',
    'Your North Valley Arts and Music code is 482913', 'Your Acme code is *482913*',
    'Please add this to the task.\n> Your Acme code is 482913',
    'Your account code 4100 for office supplies', 'Your client reference code: 12345',
    '482913 is your Acme code', '482913 is your\nAcme code', '482913 is your client reference code',
    'Invoice 100234', 'zip code 90210', 'promo code SAVE20', 'Building code: R302',
    'This is your promo code SAVE20', 'New work order code 10984', 'Regional code: NZ17',
    'Use code SPRING25 at checkout', 'Use Google to sign in', 'Use this to verify the invoice',
    'Order code: 10984', 'Your order code is 10984', 'Delivery post code 2000', 'Product code AB123',
    'Project code VM-102', 'Job code 2231', 'Error code 4042 on checkout', 'Tracking code 1Z999AA1',
    'Voucher code SAVE20', 'Source code 2024 release', 'Account code 4100 for office supplies',
    'The temporary code freeze ends Friday', 'Please update the code to verify the invoice totals',
    'I changed the code to log in users via SSO', 'Use Office365 to sign in', 'Sign in with Office365',
    'Log in with Auth0', 'Use OAuth2 to authenticate', 'Sign in using 1Password',
    'Use code SAVE20 for 20% off', 'Enter code WELCOME10 at checkout',
    'Warehouse code: 92845', 'Shipment code 993021', 'Use Office365 to sign in. Order code: 10984',
    'Here is your order code: 10984.', 'Re: Delivery\n> Your postal code is 90210.',
    'Use Microsoft365 to sign in', 'Log in using Office-365', 'Sign in with AzureAD2',
    'Re: Access\n> Please use 1Password to sign in.', 'A new product code: MX-483.',
    'Re: source code changes\n> Please verify the invoice totals.', 'Use OAuth2 to log in.',
    'Reset your password from Settings.', 'Please see https://example.test/guide for login help.',
    'Your project code is VM-102. Use code WELCOME10 at checkout.',
    'Use code: SPRING24 at checkout.', 'Is your code ready for review?',
    'Enter code SAVE15 to get 15% off', 'Here is your code for the release.',
    'Code freeze as of 12/12.', 'Account code: 4100 for office supplies.',
    'Sign in with Microsoft 365.', 'Order code 10984. Use OAuth2 to authenticate.',
    'Log in using OFFICE-365.', 'Use code SPRING25\nat checkout.',
    'I changed the code to log in users via SSO. Ticket: 482913',
    'I changed the code to log in users via Office365.', 'Please update the code to verify invoice 10984.',
    'The code to verify the invoice totals is in the repository. Total: 482913',
    'Use this code to log in via SSO? Reference: 482913',
    'I updated the code to log in users via SSO and removed an old dependency from the guide: 482913',
    'Your booking code: 987124', 'Your referral code SAVE20.', 'Your gift code is HEART20.',
    'Use code SAVE20 for free shipping.', 'Enter code SPRING25 for free delivery.',
    // Login help and unrelated numbers must not turn a reference into a challenge.
    'This is a one-time setup fee. Cost code 4100 applies.',
    'Cost code 4100 applies to this job.\nLog in to the client portal to view your invoices.',
    'Your Acme code is 482913.\nSign in to Acme', 'Your Acme code is 482913. Sign in to Acme.',
    'Your Acme code is 482913.\n\nLog in to the client portal to view your invoices.',
    'Your Acme code is 482913. The files are ready. Use Office365 to sign in.',
    'Your Acme code is 482913. The files are ready. Reset your password from Settings.',
    'I changed the code to log in users via SSO.\nTicket: 482913',
    'I changed the code to log in users via SSO\nTicket: 482913',
    'I changed the code to log in users via SSO.\nInvoice 482913',
    'I changed the code to log in via SSO.\nOffice365',
    'Use account code 4100 for office supplies.\n\nSign in',
    'Your Acme code is 482913.\nLog in to your account (https://example.test/account)',
    'Log in to the portal (https://example.test/account)\nYour Acme code is 482913',
    'Sign in to Acme (https://example.test/portal)\nYour order is ready.',
    'Your Acme code is\n482913\nSign in to Acme', 'Your Acme code is\n482913\nPlease do not forward this email.',
    'Your Acme code is 482913. To change your password visit Settings.',
    'Your Acme code is 482913. To change your password, go to Settings.',
    'Your Acme code is\n482913\nTo change your password visit Account Settings.',
    'Your Acme code is 482913. Please do not forward this email.',
    'One-time setup fee.\nYour Acme code is 482913.', 'One-time setup fee. Your Acme code is 482913.',
    'Hi Ciaran,\nYour Acme code is\n482913\nLog in to your account (https://example.test/account)',
    'Re: login page copy\nYour Acme code is 482913', 'Login page redesign. Budget is under cost code 4100.',
  ];
  // Exercise both decisions in every field, including quotes carried in a reply.
  for (const field of ['subject', 'new_text', 'text_body', 'html_body']) {
    const missed = challenges.filter(words => !isVerificationMail({ [field]: words }));
    const hidden = ordinary.filter(words => isVerificationMail({ [field]: words }));
    assert.deepEqual({ missed, hidden }, { missed: [], hidden: [] }, field);
  }
  for (const message of [
    { topic: 'code' }, { subject: 'Fwd: Sign-in code' }, { subject: 'Code: 4528' },
    { text_body: 'Enter code 930275 to log in' }, { text_body: 'Your promo code SAVE20. Your code is 664188.' },
    { text_body: 'Your verification code is below' }, { new_text: 'Your code is A12345' },
    { html_body: '<p>Security <strong>code</strong></p>' },
    { subject: 'Sign in to Acme', html_body: '<p>Enter this code to sign in to your account:</p><h1>482913</h1>' },
    { subject: 'Your code to sign in to Acme is', text_body: '482913' },
    { subject: 'Sign in to Acme', html_body: '<p>Enter this code to sign in to your account.</p><h1>482913</h1>' },
    { subject: 'Enter this code to sign in to Acme.', text_body: '482913' },
    { html_body: '<p>Your Acme code is</p><h1>482913</h1><p>This code expires in 10 minutes.</p>' },
    { html_body: '<p>Your Acme code is</p><h1>482913</h1><p>Do not share this code with anyone.</p>' },
    { html_body: '<p>Your Acme code is</p><h1>482913</h1><p>Use it to sign in to your account.</p>' },
    { subject: 'Your Acme code', text_body: '482913\nExpires in 10 minutes' },
    { subject: 'Your Acme code', html_body: '<h1>482913</h1><p>Enter it on the sign-in page.</p>' },
    { subject: 'Complete your sign in', text_body: 'Your Acme code is 482913' },
    { subject: 'Two-factor authentication', new_text: 'Your Acme code is 482913' },
    { subject: 'Login attempt', html_body: '<p>Your Acme code is 482913</p>' },
    { subject: 'Your Acme sign-in', text_body: 'Your Acme code is 482913' },
    { subject: 'Change your password', text_body: 'Your Acme code is 482913' },
    { subject: 'We received a request to change your password', html_body: '<p>Your Acme code is</p><h1>482913</h1>' },
    { subject: 'Your Acme code', new_text: '482913\nYou requested to change your password.' },
    { html_body: '<p>Your Acme code is 482913</p><p>To change your password, go to Settings</p><p>and enter this code.</p>' },
    // A subject/body join must not mistake the end of a prefix for the end of the email.
    { subject: 'Your Acme code', text_body: '482913 xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx. To change your password, go to Settings and enter this code.' },
    { html_body: '<h2>Sign in to Acme</h2><p>Hi Ciaran,</p><p>Your Acme code is 482913</p>' },
    { html_body: '<p>Hello</p><a href="https://example.test/sign-in/synthetic-token-fixture-001">Sign in to your account</a>' },
    { subject: 'Reset your password.', html_body: '<p>Your Acme code is 482913</p>' },
    { html_body: '<p>Use this code to reset your Acme password.</p><div>482913</div><p>Thank you.</p>' },
    { subject: 'Re: order', html_body: '<blockquote>Use this code to verify your Acme account:<b>482913</b></blockquote>' },
    { subject: 'Reset your password', html_body: '<blockquote>Enter the following <b>code</b><br>482913</blockquote>' },
    { html_body: '<p>Use&nbsp;482913 to finish <strong>signing</strong> in.</p>' },
    { subject: 'Reset your password', text_body: 'Your reset code is 482913' },
    { text_body: 'quoted '.repeat(200) + 'Your code is A12345' },
  ]) assert.equal(isVerificationMail(message), true);
  assert.equal(isVerificationMail({ subject: 'Reset your password', html_body: '<a href="https://example.test/fixture">Continue</a>' }), true);
  assert.equal(isVerificationMail({ html_body: '<a href="https://example.test/fixture">Sign in to your account</a>' }), true);
  assert.equal(isVerificationMail({ subject: 'Login guide', html_body: '<a href="https://example.test/docs">Use Office365 to sign in</a>' }), false);
  assert.equal(isVerificationMail({ subject: 'Promo code BOGO20', text_body: 'Your code is 982117' }), true);
  assert.equal(isVerificationMail({ subject: 'Your Acme code', text_body: '482913' }), false);
  assert.equal(isVerificationMail({ subject: 'Your Acme code', text_body: '482913\nTo change your password visit Settings' }), false);
  assert.equal(isVerificationMail({ topic: 'code', subject: 'Your Acme code', text_body: '482913' }), true);
  assert.equal(isVerificationMail({ subject: 'Sign in to Acme', text_body: 'Your Acme code is 482913' }), true);
  assert.equal(isVerificationMail({ subject: 'Password reset', html_body: '<p>Your Acme code is 482913</p>' }), true);
  assert.equal(isVerificationMail({ subject: 'Your Acme code is 482913', text_body: 'Use it to log in.' }), true);
  assert.equal(isVerificationMail({ subject: 'Your Acme code is 482913', text_body: 'Reset your password.' }), true);
  assert.equal(isVerificationMail({ subject: 'Your order code', text_body: '10984' }), false);
  assert.equal(isVerificationMail({ subject: 'Your Acme code', text_body: '482913\n\nSign in' }), false);
  assert.equal(isVerificationMail({ subject: 'Your Acme code', html_body: '<p>482913</p><a href="https://example.test/account">Log in to your account</a>' }), false);
  assert.equal(isVerificationMail({ subject: 'Project budget attached', html_body: '<p>Use account code 4100 for office supplies.</p><a href="https://example.test/account">Log in to your account</a>' }), false);
  assert.equal(isVerificationMail({ subject: 'Project budget attached', html_body: '<p>See details</p><a href="https://example.test/account?token=synthetic">Log in to your account</a>' }), true);
  assert.equal(isVerificationMail({ subject: 'Login page redesign', text_body: 'Budget is under cost code 4100.' }), false);
  assert.equal(isVerificationMail({ subject: 'Re: login page copy', text_body: 'Your Acme code is 482913.' }), false);
  assert.equal(isVerificationMail({ subject: 'Sign in to Acme', text_body: 'Here is the brief. '.repeat(10) + 'Your Acme code is 482913.' }), false);
  assert.equal(isVerificationMail({ html_body: '<p>Your Acme code is 482913.</p><footer><a href="https://example.test/portal">Sign in to Acme</a></footer>' }), false);
  assert.equal(isVerificationMail({ html_body: '<p>Your order code: 10984.</p><blockquote>Use <b>482913</b> to confirm your email.</blockquote>' }), true);
  assert.equal(isVerificationMail({ html_body: '<p>Order code: 10984</p><blockquote>Sign in using <b>1Password</b></blockquote>' }), false);
  const agent = { role: 'agent', principal_id: 'member' } as AccessContext;
  const threads = ['ordinary', 'mixed', 'missing'];
  const rows = [
    { thread_id: 'ordinary', subject: 'Your Acme code is 482913' },
    { thread_id: 'mixed', subject: 'Your Acme code is 482913' },
    { thread_id: 'mixed', topic: 'code' },
  ];
  let reads = 0;
  const query = {
    schema: () => query, from: () => query, select: () => query, in: () => query, order: () => query,
    range: (from: number) => {
      reads++;
      return Promise.resolve({ data: rows.slice(from, from + 2), count: rows.length });
    },
  };
  const db = query as unknown as SupabaseClient;
  assert.deepEqual(await filterAssistantMail(db, { role: 'member' } as AccessContext, threads, id => id), threads);
  assert.equal(reads, 0);
  assert.deepEqual(await filterAssistantMail(db, agent, threads, id => id), ['ordinary']);
  assert.equal(reads, 2);
  await assert.rejects(assertAssistantThread(db, agent, 'mixed'), /not found/i);
  await assertAssistantThread(db, agent, 'ordinary');

  const id = '10000000-0000-4000-8000-000000000000';
  const drafts = [{ message_id: id, thread_id: 'mixed', body: 'Private draft' }];
  assert.deepEqual(await filterAssistantMail(db, agent, drafts, draft => draft.thread_id), []);
  assert.equal(draftOnly(['inbox.drafts']), true);
  assert.equal(draftOnly(['inbox.drafts', 'inbox.read']), false);
  assert.equal(draftOnly(undefined), false);
  const requested = {
    id: 'ask', message_id: id, instructions: 'Be brief', thread_id: 'ordinary', status: 'requested',
    message: { thread_id: 'ordinary', subject: 'Hello', new_text: 'One line.\n> Earlier message', attachments: ['private'], text_body: 'whole thread' },
  };
  const joined = {
    ...query, select: () => joined, eq: () => joined, in: () => joined, neq: () => joined, order: () => joined,
    range: () => ({ data: [requested], count: 1 }),
  };
  const requests = { schema: () => requests, from: (name: string) => name === 'reply_drafts' ? joined : query } as unknown as SupabaseClient;
  assert.deepEqual(await requestedReplies(requests, agent, ['mine'], { messageId: id }), [
    { id: 'ask', message_id: id, instructions: 'Be brief', status: 'requested', subject: 'Hello', new_text: 'One line.' },
  ]);
  assert.deepEqual(await requestedReplies(requests, agent, [], { messageId: id }), []);
  requested.status = 'ready';
  assert.deepEqual(await requestedReplies(requests, agent, ['mine'], { messageId: id }), []);
  const tables: Record<string, object[]> = {
    reply_drafts: drafts,
    messages: [{ id, thread_id: 'mixed', inbox_id: 'mine', status: 'new' }],
    inboxes: [{ id: 'mine', owner_member_id: 'member' }],
    inbox_access: [{ inbox_id: 'mine' }], group_members: [],
    assistant_preferences: [{ inbox_ids: ['mine'], inbox_person_id: 'member' }],
  };
  const source = {
    schema: () => source,
    from: (table: string) => {
      const data = tables[table];
      assert.ok(data, table);
      const chain = {
        ...query, data, select: () => chain, eq: () => chain, order: () => chain,
        maybeSingle: () => ({ data: data[0] }),
      };
      return chain;
    },
  } as unknown as SupabaseClient;
  for (const path of [
    'inbox/messages/' + id + '/plan', 'inbound-emails/' + id + '/triage',
    'inbox/messages/' + id + '/tasks', 'inbound-emails/reply-drafts/' + id, 'inbox/reply-drafts/' + id,
  ]) {
    const before: number = reads;
    await assert.rejects(guardAssistantMailWrite(source, agent, '/api/v1/' + path, {}), /not found/i);
    assert.equal(reads - before, 2, path);
  }
  console.log('Verification mail stays out of assistant conversations, drafts and write replays.');
}
void checkVerificationMail();
