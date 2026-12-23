import { clientUuid } from '@/lib/client-uuid';
import { normalizeAddress, validateClientSenderAddress } from './email/addresses';
import { mergeClientSenders, type ProjectContactAddress } from './mapping';
import { isPublicEmailDomain, validateClientDomain } from './email/public-domains';
import { attentionCounts, draftWaiting, matchesSearch, snippetOf, tabCounts, threadFlags, threadInTab, threadPlace, waitingOf, waitsOnYou, type InboxAttention, type MessageState, type ThreadExtras, type WaitingThread } from './inbox-view';
import { isAgentChoice } from './inbox-types';
import { senderWarning, type SenderStanding } from './sender-standing';
import { makePersonalState } from './make-personal';
import { reopenChange } from './inbox-optimistic';
import { demoTeam } from '@/lib/demo-data';
import type {
  ClientEmailDomain, ClientSenderAddress, ClientSenderAddressList, InboxMessage, InboxReplyDraft, InboxSettings, InboxSettingsInput, InboxSettingsList, InboxSummary, InboxTab,
  MyInboxInput, MyInboxList, PersonalInboxHealth, InboxMember, InboxMemberList, InboxMembershipList,
  InboxLinkedTask, InboxPlanItem, InboxThreadDetail, InboxThreadList, InboxThreadSummary, MxStatus, ProjectEmailAddress, ProjectEmailAddressInput,
  ProjectEmailAddressList, SetThreadProjectRequest, SetThreadProjectResult, TaskSourceEmails, ThreadProject,
  OwnDomain, UnlistedAddress, UnlistedDomain, YourAddress, YourAddressInput, YourAddressList, YourAddressPatchInput,
  InboxFilter, ThreadHandledResult, ThreadHandledUndo,
} from './inbox-types';

/**
 * Demo mode for the Inbox: realistic threads against the demo projects,
 * contacts and tasks, held in memory so every screen and action works
 * without a server. Changes last until the page reloads.
 */

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
/** A Friday as a calendar day (YYYY-MM-DD): the coming one, or `weeks` after it. */
const friday = (weeks: number) => {
  const day = new Date();
  day.setDate(day.getDate() + ((5 - day.getDay() + 7) % 7 || 7) + weeks * 7);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
};

const SARAH = { id: 'a1a1a1a1-0001-4000-8000-000000000001', name: 'Sarah Chen' };
const ATLAS = { id: 'a1a1a1a1-0006-4000-8000-000000000006', name: 'Atlas' };
const SCOUT = { id: 'a1a1a1a1-0007-4000-8000-000000000007', name: 'Scout' };
const CREST = 'c3c3c3c3-0001-4000-8000-000000000001';
const BLOOMWELL = 'c3c3c3c3-0002-4000-8000-000000000002';
const NEOFORGE = 'c3c3c3c3-0003-4000-8000-000000000003';
const SOLSTICE = 'c3c3c3c3-0004-4000-8000-000000000004';
const PROJECT_NAMES: Record<string, string> = {
  [CREST]: 'Crest Financial Rebrand',
  [BLOOMWELL]: 'Bloomwell Health App',
  [NEOFORGE]: 'NeoForge Website',
  [SOLSTICE]: 'Solstice Realty Platform',
};

const INBOX_SCOUT: InboxSummary = { id: '9e9e9e9e-0001-4000-8000-000000000001', name: 'Scout', address: 'scout@example.com', enabled: true, handler: SCOUT, owner: null };
const INBOX_BILLING: InboxSummary = { id: '9e9e9e9e-0002-4000-8000-000000000002', name: 'Billing', address: 'billing@example.com', enabled: true, handler: ATLAS, owner: null };

const TRUSTED = { level: 'trusted' as const, reason: 'DKIM pass aligned with the From domain', spf: 'pass', dkim: 'pass', dmarc: 'pass' };
const UNKNOWN = {
  level: 'unknown' as const, reason: 'No authentication results to rely on', spf: null, dkim: null, dmarc: null,
  standing: 'unverified' as const, signals: [{ code: 'no_proof' as const, text: 'Nothing proved or disproved who sent it.' }],
};
/** A teammate's own mail whose signature failed: the warning is about them, not whoever they forwarded. */
const FORWARDER_FAILED = {
  level: 'untrusted' as const, reason: 'DKIM failed for the From domain', spf: 'pass', dkim: 'fail', dmarc: 'fail',
  standing: 'suspicious' as const,
  signals: [{ code: 'dkim_failed' as const, text: 'The signature from example.com did not check out, so the email may have been changed on the way.' }],
};
/** A promo whose replies go somewhere else: suspicious, with nothing to act on. */
const PROMO_ELSEWHERE = {
  level: 'unknown' as const, reason: 'No authentication results to rely on', spf: null, dkim: null, dmarc: null,
  standing: 'suspicious' as const,
  signals: [{ code: 'reply_to_elsewhere' as const, text: 'Replies go to deals-mailer.example, not stockframe.example, the domain it says it is from.' }],
};
const UNTRUSTED = {
  level: 'untrusted' as const, reason: 'DKIM failed for the From domain', spf: 'softfail', dkim: 'fail', dmarc: 'fail',
  standing: 'suspicious' as const,
  signals: [{ code: 'lookalike_domain' as const, text: 'crestfinancial-billing.com looks like crestfinancial.com, a domain you work with, but it is a different one.' }],
};

let counter = 0;
const id = (prefix: string) => `${prefix}-${String(++counter).padStart(4, '0')}-4000-8000-${String(counter).padStart(12, '0')}`;

type DemoMessage = Omit<Partial<InboxMessage>, 'linked_tasks'> & Pick<InboxMessage, 'subject' | 'received_at' | 'from' | 'new_text'> & {
  linked_tasks?: Omit<InboxLinkedTask, 'project_name'>[];
};

function message({ linked_tasks: links = [], ...partial }: DemoMessage): InboxMessage {
  return {
    id: id('9f9f9f9f'),
    channel: 'email',
    meeting_package: null,
    status: 'handled',
    repeat_pitch: false,
    sent_at: partial.received_at,
    to: [{ address: INBOX_SCOUT.address, name: 'Scout', contact_id: null }],
    cc: [],
    is_forward: false,
    routing_basis: 'sender',
    forwarded_by: null,
    original_sender: null,
    trust: TRUSTED,
    auto_mail_reason: null,
    sorting: null,
    text_body: partial.new_text,
    html_body: null,
    attachments: [],
    triage: null,
    reminders: [],
    reviewed_at: null,
    reviewed_by: null,
    ...partial,
    linked_tasks: links.map((link) => ({ ...link, project_name: link.project_id ? PROJECT_NAMES[link.project_id] ?? 'Project' : null })),
  };
}

const person = (name: string, address: string, contactId: string | null = null) => ({ name, address, contact_id: contactId });
const triage = (partial: Omit<InboxMessage['triage'] & object, 'id' | 'member' | 'created_at' | 'category' | 'questions'> & Partial<Pick<InboxMessage['triage'] & object, 'created_at' | 'category' | 'questions'>>, member = SCOUT) => ({
  id: id('9d9d9d9d'),
  member,
  created_at: partial.created_at ?? hoursAgo(1),
  category: null,
  questions: null,
  ...partial,
});

function buildThreads(): InboxThreadDetail[] {
  counter = 0;
  const thread = (detail: Omit<InboxThreadDetail, 'id' | 'state' | 'urgent' | 'untrusted' | 'summary' | 'projects' | 'channel' | 'meeting'> & { summary?: string | null; projects?: ThreadProject[] }): InboxThreadDetail => ({
    id: id('9c9c9c9c'), channel: 'email', meeting: null, state: 'handled', urgent: false, untrusted: false, summary: null, projects: detail.project ? [detail.project] : [], ...detail,
  });
  return [
    thread({
      inbox: INBOX_SCOUT,
      subject: 'Re: Business cards for the April conference',
      summary: 'David asked for 500 business cards for the April 5 conference in Chicago and for the consultation button above the fold on mobile. Lisa has since sent the 14 names and titles, with Jordan Blake now Director of IT. Both are on existing Crest tasks; nothing waits on you.',
      project: { id: CREST, name: PROJECT_NAMES[CREST], source: 'mapped' },
      candidates: [{ project_id: CREST, name: PROJECT_NAMES[CREST], reasons: ['contact', 'domain'] }],
      senders: [],
      messages: [
        message({
          subject: 'Business cards for the April conference',
          received_at: hoursAgo(30),
          from: person('David Lawson', 'david@crestfinancial.com', 'b2b2b2b2-0001-4000-8000-000000000001'),
          cc: [person('Lisa Martinez', 'lisa@crestfinancial.com', 'b2b2b2b2-0006-4000-8000-000000000006')],
          new_text: 'Hi Scout,\n\nWe need 500 business cards printed for the Chicago conference on April 5. Lisa will send the final names and titles this week.\n\nAlso, on the homepage wireframe, can the "Book a consultation" button sit above the fold on mobile too?\n\nThanks,\nDavid',
          triage: triage({ outcome: 'task', urgent: false, summary: 'Two requests: 500 business cards for the April 5 conference (names to follow from Lisa), and the consultation button above the fold on mobile. Both added to existing tasks.', question_for_human: null, suggested_reply: null, created_at: hoursAgo(29) }),
          linked_tasks: [
            { task_id: 'e5e5e5e5-0004-4000-8000-000000000004', relation: 'updated', by: 'agent', title: 'Business card & letterhead design', status: 'todo', project_id: CREST },
            { task_id: 'e5e5e5e5-0005-4000-8000-000000000005', relation: 'updated', by: 'agent', title: 'Website wireframes', status: 'in_progress', project_id: CREST },
          ],
        }),
        message({
          subject: 'Re: Business cards for the April conference',
          received_at: hoursAgo(5),
          from: person('Lisa Martinez', 'lisa@crestfinancial.com', 'b2b2b2b2-0006-4000-8000-000000000006'),
          new_text: 'Attached are the names and titles for the cards. Jordan\'s title changed to Director of IT last week, so please use the new one.\n\nLisa',
          attachments: [
            { id: '9b9b9b9b-0001-4000-8000-000000000001', filename: 'card-names.csv', content_type: 'text/csv', size_bytes: 2_310, kind: 'text', available: true, skipped_reason: null, agent_label: 'Names and titles for 14 cards', content_id: null, sha256: null },
            { id: '9b9b9b9b-0002-4000-8000-000000000002', filename: 'crest-logo-print.pdf', content_type: 'application/pdf', size_bytes: 1_482_112, kind: 'pdf', available: true, skipped_reason: null, agent_label: 'Print logo, CMYK, 1 page', content_id: null, sha256: null },
          ],
          triage: triage({ outcome: 'task', urgent: false, summary: 'Lisa sent the 14 names and titles, with Jordan Blake now Director of IT. Copied into the business card task.', question_for_human: null, suggested_reply: null, created_at: hoursAgo(4) }),
          linked_tasks: [{ task_id: 'e5e5e5e5-0004-4000-8000-000000000004', relation: 'updated', by: 'agent', title: 'Business card & letterhead design', status: 'todo', project_id: CREST }],
        }),
      ],
    }),
    thread({
      inbox: INBOX_SCOUT,
      subject: 'Site is down?',
      project: { id: NEOFORGE, name: PROJECT_NAMES[NEOFORGE], source: 'guessed' },
      candidates: [],
      senders: [],
      messages: [
        message({
          subject: 'Site is down?',
          received_at: hoursAgo(0.6),
          from: person('Andre Williams', 'andre.williams@gmail.com'),
          trust: UNKNOWN,
          new_text: 'Our homepage shows a 500 error right now. Investors are looking at the site this afternoon. Can someone look ASAP?\n\nAndre\nCTO, NeoForge Technologies',
          status: 'needs_human',
          triage: triage({ outcome: 'needs_human', urgent: true, summary: 'Andre (NeoForge CTO, writing from his personal Gmail) reports a 500 error on the homepage before an investor review this afternoon.', question_for_human: 'This came from a personal address I could not map. Is the production site yours to check, and should I open an urgent task?', questions: [
            { question: 'Is the NeoForge production site ours to fix?', why: 'Andre wrote from a personal Gmail that maps to no client.', options: [{ label: 'Yes, open an urgent task', detail: 'On NeoForge, due today, with his screenshot' }, { label: 'No, it is not ours', detail: 'Reply that we do not host it' }, { label: 'Check first, no task yet' }], recommended: 0 },
            { question: 'Remember his Gmail for NeoForge?', options: [{ label: 'Yes, map it to NeoForge' }, { label: 'Not now' }], recommended: 1 },
          ], suggested_reply: 'Hi Andre, thanks for flagging this. We are looking at it now and will update you within the hour.', created_at: hoursAgo(0.5) }),
        }),
      ],
    }),
    thread({
      inbox: INBOX_SCOUT,
      subject: 'Can we move the beta launch to next Friday?',
      project: { id: BLOOMWELL, name: PROJECT_NAMES[BLOOMWELL], source: 'mapped' },
      candidates: [{ project_id: BLOOMWELL, name: PROJECT_NAMES[BLOOMWELL], reasons: ['contact'] }],
      senders: [],
      messages: [
        message({
          subject: 'Can we move the beta launch to next Friday?',
          received_at: hoursAgo(3),
          from: person('Monica Reeves', 'monica@bloomwell.co', 'b2b2b2b2-0002-4000-8000-000000000002'),
          new_text: 'Hi team,\n\nOur compliance review slipped a week. Could we move the beta launch to next Friday, and would that change the cost?\n\nMonica',
          status: 'needs_human',
          triage: triage({ outcome: 'needs_human', urgent: false, summary: 'Monica asks to move the beta launch a week (compliance review slipped) and whether it changes the cost. Noted on the launch task; the new date waits for you, and the cost is yours to answer.', question_for_human: null, suggested_reply: null, created_at: hoursAgo(2.8) }),
          plan: {
            id: '9d9d9d9d-0001-4000-8000-000000000001',
            status: 'applied',
            created_at: hoursAgo(2.8),
            items: [
              {
                id: '9d9d9d9d-0101-4000-8000-000000000001', type: 'comment', intent: 'change', decision: 'apply', decision_reason: 'Within scope.', state: 'done',
                label: 'Comment on Beta launch', evidence: 'Our compliance review slipped a week.', project_id: BLOOMWELL, project_name: PROJECT_NAMES[BLOOMWELL],
                task_id: '7c7c7c7c-0201-4000-8000-000000000001', target_title: 'Beta launch', error: null,
              },
              {
                id: '9d9d9d9d-0102-4000-8000-000000000002', type: 'add_reminder', intent: 'waiting_on', decision: 'apply_unsure', decision_reason: 'Applied, not sure.', state: 'done',
                label: 'Reminder: Confirm the compliance sign-off with Monica', evidence: null, project_id: BLOOMWELL, project_name: PROJECT_NAMES[BLOOMWELL],
                task_id: null, error: null,
              },
              {
                id: '9d9d9d9d-0103-4000-8000-000000000003', type: 'update_task', intent: 'change', decision: 'propose', decision_reason: 'A person set this, so the change waits for your OK.', state: 'pending',
                label: 'Change due date on Beta launch', evidence: 'Could we move the beta launch to next Friday', project_id: BLOOMWELL, project_name: PROJECT_NAMES[BLOOMWELL],
                task_id: '7c7c7c7c-0201-4000-8000-000000000001', target_title: 'Beta launch', error: null,
                // Due this Friday now; Monica asks for a week later.
                changes: [{ field: 'due_date', from: friday(0), to: friday(1) }],
              },
            ],
          },
          reply_points: [
            { id: '9d9d9d9d-0201-4000-8000-000000000001', who: 'Monica', what: 'Whether moving the launch changes the cost', kind: 'decision', by_when: null, urgent: false, to_agent: false, note: null, state: 'open' },
          ],
        }),
      ],
    }),
    thread({
      inbox: INBOX_SCOUT,
      subject: 'Quick question about IDX listings',
      project: { id: SOLSTICE, name: PROJECT_NAMES[SOLSTICE], source: 'mapped' },
      candidates: [{ project_id: SOLSTICE, name: PROJECT_NAMES[SOLSTICE], reasons: ['contact'] }],
      senders: [],
      messages: [
        message({
          subject: 'Quick question about IDX listings',
          received_at: hoursAgo(7),
          from: person('Rachel Kim', 'rachel@solsticerealty.com', 'b2b2b2b2-0004-4000-8000-000000000004'),
          new_text: 'Will sold listings stay visible on the new site, or only active ones? Some of our agents like showing recent sales.\n\nRachel',
          html_body: '<div style="font-family:Georgia,serif;font-size:15px;color:#1f2937"><p>Will <b>sold listings</b> stay visible on the new site, or only active ones? Some of our agents like showing recent sales.</p><p>Rachel</p><img src="https://tracker.example.com/open.gif" width="1" height="1" alt=""><table style="margin-top:16px;border-top:1px solid #e5e7eb"><tr><td style="padding-top:8px;color:#6b7280;font-size:12px">Rachel Kim, Broker-owner<br>Solstice Realty</td></tr></table></div>',
          triage: triage({ outcome: 'needs_reply', urgent: false, summary: 'Rachel asks whether sold listings stay visible on the new site. The IDX research task says the feed includes sold listings for 12 months.', question_for_human: null, suggested_reply: 'Hi Rachel,\n\nYes. The new IDX feed includes sold listings for the past 12 months, and each agent profile can show their recent sales alongside active listings.\n\nBest,\nSarah', created_at: hoursAgo(6.5) }),
        }),
      ],
    }),
    thread({
      inbox: INBOX_BILLING,
      subject: 'Updated bank details for invoice payments',
      project: null,
      candidates: [],
      senders: [],
      messages: [
        message({
          subject: 'Updated bank details for invoice payments',
          received_at: hoursAgo(9),
          from: person('Crest Accounts', 'accounts@crestfinancial-billing.com'),
          to: [person('Billing', INBOX_BILLING.address)],
          trust: UNTRUSTED,
          status: 'needs_human',
          new_text: 'Hello,\n\nPlease update our remittance details. All future invoice payments should go to the new account below, effective immediately.\n\nAccounts Payable',
          triage: triage({ outcome: 'needs_human', urgent: false, summary: 'Asks to change where invoice payments go. The domain only looks like Crest\'s, and the email check failed. Treat as likely fraud.', question_for_human: 'Do not act on this without calling David at Crest on a known number. Want me to flag it on the Crest project?', suggested_reply: null, created_at: hoursAgo(8.8) }, ATLAS),
        }),
      ],
    }),
    thread({
      inbox: INBOX_SCOUT,
      subject: 'Partnership idea for your agency',
      project: null,
      candidates: [],
      senders: [],
      messages: [
        message({
          subject: 'Partnership idea for your agency',
          received_at: hoursAgo(1.5),
          from: person('Priya Nair', 'priya@lumenstudio.design'),
          trust: UNKNOWN,
          status: 'new',
          new_text: 'Hi there, I run a small motion design studio and would love to talk about white-label animation work for your web projects. Do you have 20 minutes next week?\n\nPriya',
        }),
      ],
    }),
    thread({
      inbox: INBOX_SCOUT,
      subject: 'Fwd: Brand files for both sites',
      project: { id: CREST, name: PROJECT_NAMES[CREST], source: 'person' },
      candidates: [
        { project_id: CREST, name: PROJECT_NAMES[CREST], reasons: ['contact'] },
        { project_id: NEOFORGE, name: PROJECT_NAMES[NEOFORGE], reasons: ['domain'] },
      ],
      senders: [],
      messages: [
        message({
          subject: 'Fwd: Brand files for both sites',
          received_at: hoursAgo(50),
          from: person('Sarah Chen', 'sarah@example.com'),
          is_forward: true,
          routing_basis: 'forwarded_original',
          forwarded_by: { member_id: SARAH.id, name: SARAH.name },
          original_sender: { name: 'Jordan Blake', address: 'jordan@crestfinancial.com' },
          new_text: 'Forwarding Jordan\'s files.\n\n---------- Forwarded message ---------\nFrom: Jordan Blake <jordan@crestfinancial.com>\nSubject: Brand files for both sites\n\nHere are the final brand files. The large source file was too big for email, I will share a link.\n\nJordan',
          attachments: [
            { id: '9b9b9b9b-0003-4000-8000-000000000003', filename: 'brand-colors.png', content_type: 'image/png', size_bytes: 284_221, kind: 'image', available: true, skipped_reason: null, agent_label: 'Palette swatches: navy, gold, slate', content_id: null, sha256: null },
            { id: '9b9b9b9b-0004-4000-8000-000000000004', filename: 'brand-source.ai', content_type: 'application/postscript', size_bytes: 61_202_000, kind: 'other', available: false, skipped_reason: 'over_size_cap', agent_label: null, content_id: null, sha256: null },
          ],
          triage: triage({ outcome: 'task', urgent: false, summary: 'Jordan sent the final brand palette; the source file was over the size limit and was not stored. Palette added to the guidelines task.', question_for_human: null, suggested_reply: null, created_at: hoursAgo(49) }),
          linked_tasks: [{ task_id: 'e5e5e5e5-0003-4000-8000-000000000003', relation: 'updated', by: 'agent', title: 'Brand guidelines document', status: 'in_progress', project_id: CREST }],
          reviewed_at: hoursAgo(48),
          reviewed_by: SARAH,
        }),
      ],
    }),
    // A prospect: a teammate forwarded her first email, then she replied directly. One
    // conversation, first read as work, and a reply draft written and not yet copied.
    thread({
      inbox: INBOX_SCOUT,
      subject: 'Re: Marketing and DTC help',
      project: null,
      candidates: [],
      senders: [],
      messages: [
        message({
          subject: 'Fwd: Marketing and DTC help',
          received_at: hoursAgo(30),
          from: person('Sarah Chen', 'sarah@example.com'),
          is_forward: true,
          routing_basis: 'forwarded_original',
          forwarded_by: { member_id: SARAH.id, name: SARAH.name },
          original_sender: { name: 'Maya Torres', address: 'maya@harborbrew.example' },
          new_text: 'New lead, see below.\n\n---------- Forwarded message ---------\nFrom: Maya Torres <maya@harborbrew.example>\nSubject: Marketing and DTC help\n\nHi Sarah,\n\nWe sell cold brew in 40 stores and want to grow our direct to consumer sales online. Do you take on brands our size? Happy to share numbers on a call.\n\nMaya Torres\nHarbor Brew',
          triage: triage({ outcome: 'needs_human', urgent: false, category: 'work', summary: 'Maya Torres (Harbor Brew, cold brew in 40 stores) asks whether we help brands her size grow direct to consumer sales, and offers a call.', question_for_human: 'Maya is a new prospect with no project yet. Do you want to take the call?', suggested_reply: null, created_at: hoursAgo(29.5) }),
          reviewed_at: hoursAgo(1),
          reviewed_by: SARAH,
        }),
        message({
          subject: 'Re: Marketing and DTC help',
          received_at: hoursAgo(6),
          from: person('Maya Torres', 'maya@harborbrew.example'),
          new_text: 'Hi Sarah,\n\nFollowing up on my note. Any morning next week works for a call, Tuesday is best.\n\nThanks,\nMaya',
          triage: triage({ outcome: 'no_action', urgent: false, category: 'fyi', summary: 'Maya follows up with times for a call. You already booked it for Tuesday at 11am, so the earlier question is settled.', question_for_human: null, suggested_reply: null, created_at: hoursAgo(0.9) }),
        }),
      ],
      reply_draft: {
        id: '9a9a9a9a-0301-4000-8000-000000000001',
        status: 'ready',
        instructions: 'I booked a call with her and sent her an invite for 11am PST on Tuesday',
        body: 'Hi Maya,\n\nThanks for following up. I booked us a call for Tuesday at 11am PST and sent you a calendar invite. Bring whatever numbers you are happy to share and we will walk through where direct sales could grow.\n\nTalk soon,\nSarah',
        failure: null,
        requested_by: SARAH,
        drafted_by: SCOUT,
        created_at: hoursAgo(0.92),
        completed_at: hoursAgo(0.9),
        copied_at: null,
      },
    }),
    thread({
      inbox: INBOX_SCOUT,
      subject: 'Your weekly design digest',
      project: null,
      candidates: [],
      senders: [],
      messages: [
        message({
          subject: 'Your weekly design digest',
          received_at: hoursAgo(20),
          from: person('Dribbble Digest', 'digest@dribbble.example'),
          trust: TRUSTED,
          status: 'ignored',
          auto_mail_reason: 'List-Unsubscribe header (newsletter)',
          new_text: 'Top shots this week: 12 landing pages, 8 dashboards and a very good logo animation.',
        }),
      ],
    }),
    // A teammate's forward whose own signature failed, sent to a long list: the warning names the forwarder.
    thread({
      inbox: INBOX_SCOUT,
      subject: 'Fwd: Signed statement of work for phase two',
      project: { id: BLOOMWELL, name: PROJECT_NAMES[BLOOMWELL], source: 'person' },
      candidates: [{ project_id: BLOOMWELL, name: PROJECT_NAMES[BLOOMWELL], reasons: ['contact'] }],
      senders: [],
      messages: [
        message({
          subject: 'Fwd: Signed statement of work for phase two',
          received_at: hoursAgo(26),
          from: person('Sarah Chen', 'sarah@example.com'),
          to: [
            person('Scout', INBOX_SCOUT.address), person('Monica Reeves', 'monica@bloomwell.co'), person('Dev Patel', 'dev@bloomwell.co'),
            person('Grace Liu', 'grace@bloomwell.co'), person('Omar Haddad', 'omar@bloomwell.co'), person('Tess Moreno', 'tess@bloomwell.co'),
            person('Ian Brooks', 'ian@bloomwell.co'), person('Nina Park', 'nina@bloomwell.co'), person('Leo Grant', 'leo@bloomwell.co'),
          ],
          cc: [person('Finance', 'finance@bloomwell.co'), person('Legal', 'legal@bloomwell.co'), person('Ravi Shah', 'ravi@bloomwell.co'), person('Ada Kim', 'ada@bloomwell.co'), person('Ben Ortiz', 'ben@bloomwell.co')],
          is_forward: true,
          routing_basis: 'forwarded_original',
          forwarded_by: { member_id: SARAH.id, name: SARAH.name },
          original_sender: { name: 'Monica Reeves', address: 'monica@bloomwell.co' },
          trust: FORWARDER_FAILED,
          status: 'needs_human',
          new_text: 'Signed SOW attached, see below.\n\n---------- Forwarded message ---------\nFrom: Monica Reeves <monica@bloomwell.co>\nSubject: Signed statement of work for phase two\n\nHi all, the signed statement of work for phase two is attached. Kickoff is the week of the 15th.\n\nMonica',
          triage: triage({ outcome: 'needs_human', urgent: false, category: 'work', summary: 'Monica sent the signed phase two statement of work; kickoff is the week of the 15th.', question_for_human: 'Should I set up the phase two kickoff task for the week of the 15th?', suggested_reply: null, created_at: hoursAgo(25.5) }),
        }),
      ],
    }),
    // A promo whose replies go elsewhere: suspicious, but filtered and nothing to act on, so its shield is grey.
    thread({
      inbox: INBOX_SCOUT,
      subject: 'Flash sale: 60% off every stock photo plan',
      project: null,
      candidates: [],
      senders: [],
      messages: [
        message({
          subject: 'Flash sale: 60% off every stock photo plan',
          received_at: hoursAgo(14),
          from: person('StockFrame Deals', 'deals@stockframe.example'),
          trust: PROMO_ELSEWHERE,
          status: 'ignored',
          auto_mail_reason: 'List-Unsubscribe header (newsletter)',
          new_text: 'This weekend only: 60% off every StockFrame plan. Unlimited downloads, commercial license included.',
        }),
      ],
    }),
    // A meeting: its notes and transcript, what the agent took from it.
    {
      ...thread({
        inbox: INBOX_SCOUT,
        subject: 'Bloomwell weekly sync',
        project: { id: BLOOMWELL, name: PROJECT_NAMES[BLOOMWELL], source: 'mapped' },
        candidates: [{ project_id: BLOOMWELL, name: PROJECT_NAMES[BLOOMWELL], reasons: ['contact'] }],
        senders: [],
        messages: [
          message({
            channel: 'meeting',
            meeting_package: 'notes',
            subject: 'Meeting summary: Bloomwell weekly sync',
            received_at: hoursAgo(3.4),
            from: person('Sarah Chen', 'sarah@example.com'),
            new_text: 'Gemini notes for the weekly sync.\nMonica confirmed the beta launch moves to next Friday. Dev will send the updated API keys by Wednesday.',
            status: 'handled',
          }),
          message({
            channel: 'meeting',
            meeting_package: 'transcript',
            subject: 'Meeting transcript: Bloomwell weekly sync',
            received_at: hoursAgo(3.3),
            from: person('Sarah Chen', 'sarah@example.com'),
            new_text: 'Transcript of the weekly sync.',
            status: 'needs_human',
            attachments: [{ id: '9b9b9b9b-0101-4000-8000-000000000101', filename: 'bloomwell-weekly-sync.txt', content_type: 'text/plain', size_bytes: 3_420, kind: 'text', available: true, skipped_reason: null, agent_label: null, content_id: null, sha256: null }],
            triage: triage({ outcome: 'needs_human', urgent: false, category: 'work', summary: 'The beta launch moves to next Friday, and Dev owes the updated API keys by Wednesday.', question_for_human: null, suggested_reply: null, created_at: hoursAgo(3.2) }),
          }),
        ],
      }),
      channel: 'meeting' as const,
      meeting: {
        title: 'Bloomwell weekly sync',
        starts_at: hoursAgo(4),
        ends_at: hoursAgo(3.25),
        organizer: { name: 'Monica Reeves', address: 'monica@bloomwell.co' },
        doc_url: 'https://docs.google.com/document/d/demo-bloomwell-sync',
        dismissed: null,
        attendees: [
          { name: 'Monica Reeves', address: 'monica@bloomwell.co' }, { name: 'Sarah Chen', address: 'sarah@example.com' },
          { name: 'Dev Patel', address: 'dev@bloomwell.co' }, { name: 'Grace Liu', address: 'grace@bloomwell.co' },
          { name: 'Omar Haddad', address: 'omar@bloomwell.co' }, { name: 'Tess Moreno', address: 'tess@bloomwell.co' },
        ],
      },
    },
    // An email with a full plan: new work in a group, updates with from and to, reminders, a lead,
    // housekeeping, one done, one failed, two the rules did not allow, and the plan before a send back.
    thread({
      inbox: INBOX_SCOUT,
      subject: 'Spring launch: dates, photos and a new contact',
      project: { id: CREST, name: PROJECT_NAMES[CREST], source: 'mapped' },
      candidates: [{ project_id: CREST, name: PROJECT_NAMES[CREST], reasons: ['contact'] }],
      senders: [],
      messages: [
        message({
          subject: 'Spring launch: dates, photos and a new contact',
          received_at: hoursAgo(1.5),
          from: person('David Park', 'david@crestfinancial.com', 'b2b2b2b2-0001-4000-8000-000000000001'),
          status: 'needs_human',
          new_text: 'Hi Sarah,\n\nWe would like to run the spring launch on the 12th: launch email, a photo shoot, and the brand guidelines pushed to the 15th so legal can sign off. Dana Lee at Acme Labs wants to talk about a similar project.\n\nThe updated logo files are attached.\n\nDavid',
          triage: triage({ outcome: 'needs_human', urgent: false, category: 'work', summary: 'David wants the spring launch on the 12th (email and photo shoot), the brand guidelines moved to the 15th for legal, and introduces Dana Lee at Acme Labs as a lead.', question_for_human: null, suggested_reply: null, created_at: hoursAgo(1.4) }),
          plan: {
            id: 'aeaeaeae-0003-4000-8000-000000000003',
            status: 'partial',
            created_at: hoursAgo(1.4),
            summary: 'David wants the spring launch on the 12th.',
            items: [
              demoItem('01', { type: 'create_task', intent: 'new_work', title: 'Run the spring launch', label: 'New task: Run the spring launch', due_date: '2026-12-12', suggested_assignee: SARAH, evidence: 'We would like to run the spring launch on the 12th' }),
              demoItem('02', { type: 'create_task', intent: 'new_work', title: 'Write the launch email copy', label: 'New task: Write the launch email copy', parent_item_id: '9d9d9d9d-0301-4000-8000-000000000301', parent_title: 'Run the spring launch' }),
              demoItem('03', { type: 'create_task', intent: 'new_work', title: 'Book the product photo shoot', label: 'New task: Book the product photo shoot', parent_item_id: '9d9d9d9d-0301-4000-8000-000000000301', parent_title: 'Run the spring launch', decision_reason: 'The agent is not sure of this one: check it.' }),
              demoItem('04', { type: 'create_task', intent: 'new_work', title: 'Swap the homepage hero image', label: 'New task: Swap the homepage hero image', decision_reason: "Looks like 'Swap the hero image', already open." }),
              demoItem('05', { type: 'update_task', intent: 'change', label: 'Change due date and priority on Brand guidelines document', task_id: 'e5e5e5e5-0003-4000-8000-000000000003', target_title: 'Brand guidelines document',
                changes: [{ field: 'due_date', from: '2026-12-12', to: '2026-12-15' }, { field: 'priority', from: 'medium', to: 'high' }], evidence: 'the brand guidelines pushed to the 15th so legal can sign off' }),
              demoItem('06', { type: 'comment', intent: 'change', label: 'Comment on Brand guidelines document', task_id: 'e5e5e5e5-0003-4000-8000-000000000003', target_title: 'Brand guidelines document', body: 'David: legal needs until the 15th to sign off on the guidelines.' }),
              demoItem('07', { type: 'attach_file', intent: 'change', label: 'Files on Brand guidelines document', task_id: 'e5e5e5e5-0003-4000-8000-000000000003', target_title: 'Brand guidelines document', file_count: 2 }),
              demoItem('08', { type: 'add_reminder', intent: 'waiting_on', title: 'Confirm the photo shoot date with David', label: 'Reminder: Confirm the photo shoot date with David', remind_on: '2026-12-09', remind_at: '09:00' }),
              demoItem('09', { type: 'update_reminder', intent: 'change', label: 'Move reminder: Send David the launch plan', changes: [{ field: 'remind_on', to: '2026-12-10' }, { field: 'remind_at', to: '14:00' }] }),
              demoItem('10', { type: 'create_lead', intent: 'new_business', label: 'New lead: Dana Lee', project_id: null, lead: { name: 'Dana Lee', company: 'Acme Labs' }, decision_reason: 'From a prospect, not a client yet, so it waits for your OK.' }),
              demoItem('11', { type: 'file_project', intent: 'context', label: `File on ${PROJECT_NAMES[CREST]}` }),
              demoItem('12', { type: 'propose_mapping', intent: 'context', label: `Remember david@crestfinancial.com for ${PROJECT_NAMES[CREST]}` }),
              demoItem('13', { type: 'create_task', intent: 'new_work', title: 'Draft the launch timeline', label: 'New task: Draft the launch timeline', decision: 'apply', decision_reason: 'Applied automatically. You can undo it.', state: 'done', task_id: 'e5e5e5e5-0004-4000-8000-000000000004' }),
              demoItem('14', { type: 'update_task', intent: 'change', label: 'Change project on Website wireframes', task_id: 'e5e5e5e5-0005-4000-8000-000000000005', target_title: 'Website wireframes', decision: 'apply', decision_reason: 'Applied automatically. You can undo it.', state: 'failed',
                error: 'That task waits on another task in this project, so it cannot move on its own.', changes: [{ field: 'project', from: PROJECT_NAMES[CREST], to: PROJECT_NAMES[NEOFORGE] }] }),
              demoItem('15', { type: 'create_task', intent: 'new_work', title: 'Plan the spring launch', label: 'New task: Plan the spring launch', decision: 'reject', decision_reason: "Already suggested: 'Run the spring launch'.", state: 'skipped' }),
              demoItem('16', { type: 'mute_conversation', intent: 'noise', label: 'Mute this conversation', decision: 'reject', decision_reason: 'Only the Owner mutes a conversation.', state: 'skipped' }),
              demoItem('17', { type: 'add_reminder', intent: 'waiting_on', title: 'Ask David for the print sizes', label: 'Reminder: Ask David for the print sizes', remind_on: '2026-12-11', state: 'dismissed' }),
            ],
            earlier: {
              id: 'aeaeaeae-0004-4000-8000-000000000004',
              status: 'applied',
              created_at: hoursAgo(1.45),
              summary: 'David wants the spring launch soon.',
              items: [
                demoItem('21', { type: 'create_task', intent: 'new_work', title: 'Run the spring launch', label: 'New task: Run the spring launch', state: 'expired', sent_back: true }),
                demoItem('22', { type: 'add_reminder', intent: 'waiting_on', title: 'Ask David for the launch date', label: 'Reminder: Ask David for the launch date', state: 'expired', sent_back: true }),
                demoItem('23', { type: 'link_task', intent: 'context', label: 'Link Brand guidelines document', task_id: 'e5e5e5e5-0003-4000-8000-000000000003', target_title: 'Brand guidelines document', decision: 'apply', state: 'done' }),
              ],
            },
          },
        }),
      ],
    }),
  ];
}

/** One of the demo plan's items: a waiting suggestion on Crest unless it says otherwise. */
function demoItem(n: string, partial: Partial<InboxPlanItem> & Pick<InboxPlanItem, 'type' | 'intent' | 'label'>): InboxPlanItem {
  return {
    id: `9d9d9d9d-03${n}-4000-8000-000000000${n.padStart(3, '3')}`,
    decision: 'propose',
    decision_reason: 'A suggestion: nothing happens until you add it.',
    state: 'pending',
    evidence: null,
    project_id: CREST,
    project_name: partial.project_id === null ? null : PROJECT_NAMES[CREST],
    task_id: null,
    error: null,
    ...partial,
  };
}

const DEMO_TEAM_EMAILS = new Set(['sarah@example.com', INBOX_SCOUT.address, INBOX_BILLING.address]);

function withSenders(detail: InboxThreadDetail): InboxThreadDetail {
  const seen = new Map<string, string>();
  for (const m of [...detail.messages].reverse()) {
    // A teammate's forward offers the original sender.
    const from = m.original_sender ?? m.from;
    if (!from || DEMO_TEAM_EMAILS.has(from.address) || seen.has(from.address)) continue;
    seen.set(from.address, from.name);
  }
  const senders = [...seen.entries()].map(([address, name]) => {
    const host = address.split('@')[1];
    const publicHost = !validateClientDomain(host).ok;
    const contactIds = detail.messages.filter((m) => m.from?.address === address && m.from.contact_id).map((m) => m.from!.contact_id!);
    return {
      address,
      name,
      domain: host,
      domain_is_public: publicHost,
      contact_ids: [...new Set(contactIds)],
      mapped_project_ids: [...new Set([
        ...(contactIds.length && detail.project ? [detail.project.id] : []),
        ...demoSenders.filter((row) => row.address === address).map((row) => row.project_id),
      ])],
      domain_project_ids: demoDomains.filter((d) => d.domain === host).map((d) => d.project_id),
    };
  });
  const states = detail.messages.map(stateOf);
  const flags = threadFlags(states, extrasOf(detail));
  return {
    ...detail, senders, state: flags.state, urgent: flags.urgent, untrusted: flags.untrusted, standing: flags.standing,
    sender_warning: senderWarning(detail.messages.map((m) => ({
      sender: m.from, original: m.routing_basis === 'forwarded_original' ? m.original_sender : null, forwarder: m.forwarded_by?.name,
      standing: messageStanding(m), signals: m.trust.signals ?? [],
    }))),
  };
}

function stateOf(m: InboxMessage): MessageState {
  return {
    status: m.status, reviewed_at: m.reviewed_at, outcome: m.triage?.outcome ?? null, urgent: m.triage?.urgent ?? false, trust: m.trust.level, standing: messageStanding(m),
    kind: m.sorting?.kind ?? null, topic: m.sorting?.topic ?? null, category: m.triage?.category ?? null,
    ever_work: m.triage?.category === 'work',
  };
}

const DEMO_AGENTS = new Set([ATLAS.id, SCOUT.id]);

/** What a demo thread holds beyond its messages: a written draft still waiting on a person, by the server's rule. */
function extrasOf(detail: InboxThreadDetail): ThreadExtras {
  return {
    draft_ready: draftWaiting(detail.reply_draft ? [detail.reply_draft] : [], detail.messages.map((m) => ({
      received_at: m.received_at,
      reviewed_at: m.reviewed_at,
      reviewed_by_person: !!m.reviewed_by && !DEMO_AGENTS.has(m.reviewed_by.id),
    }))),
  };
}

let demoDomains: ClientEmailDomain[] = [
  { id: '9a9a9a9a-0001-4000-8000-000000000001', domain: 'crestfinancial.com', project_id: CREST, created_at: hoursAgo(400) },
  { id: '9a9a9a9a-0002-4000-8000-000000000002', domain: 'bloomwell.co', project_id: BLOOMWELL, created_at: hoursAgo(300) },
  { id: '9a9a9a9a-0003-4000-8000-000000000003', domain: 'neoforge.io', project_id: NEOFORGE, created_at: hoursAgo(200) },
];
/** The demo projects' contact addresses, as project_contacts and contact_emails would give them. */
const DEMO_CONTACT_ADDRESSES: (ProjectContactAddress & { project_id: string })[] = [
  { project_id: CREST, address: 'david@crestfinancial.com', contact_id: 'b2b2b2b2-0001-4000-8000-000000000001', contact_name: 'David Lawson' },
  { project_id: CREST, address: 'lisa@crestfinancial.com', contact_id: 'b2b2b2b2-0006-4000-8000-000000000006', contact_name: 'Lisa Martinez' },
  { project_id: BLOOMWELL, address: 'monica@bloomwell.co', contact_id: 'b2b2b2b2-0002-4000-8000-000000000002', contact_name: 'Monica Reeves' },
  { project_id: SOLSTICE, address: 'rachel@solsticerealty.com', contact_id: 'b2b2b2b2-0004-4000-8000-000000000004', contact_name: 'Rachel Kim' },
];
let demoSenders: { id: string; address: string; project_id: string; created_at: string }[] = [
  { id: '9a9a9a9a-0101-4000-8000-000000000001', address: 'andre.williams@gmail.com', project_id: NEOFORGE, created_at: hoursAgo(150) },
];
let demoAddresses: ProjectEmailAddress[] = [
  {
    id: '9b9b9b9b-0001-4000-8000-000000000001', project_id: CREST, inbox_id: INBOX_SCOUT.id, routing_local_part: 'crest',
    routing_domain: 'relay.example.com', routing_address: 'crest@relay.example.com', public_address: 'crest@example.com', owner_member_id: null,
    enabled: true, last_received_at: hoursAgo(2), created_at: hoursAgo(380), updated_at: hoursAgo(380),
  },
];
let threads: InboxThreadDetail[] | null = null;
const store = () => (threads ??= buildThreads());

const ROUTING_LOCAL_PART = /^[a-z0-9]([a-z0-9._-]{0,62}[a-z0-9])?$/;

/** The demo's checks mirror the server's: a valid local part, one owner per routing address. */
function demoAddressRow(base: ProjectEmailAddress, input: Partial<ProjectEmailAddressInput>): ProjectEmailAddress {
  const publicAddress = input.public_address !== undefined ? (input.public_address?.trim().toLowerCase() || null) : base.public_address;
  if (publicAddress && !normalizeAddress(publicAddress)) throw new Error('Enter the public address in full, such as acme@yourdomain.com.');
  const typed = input.routing_local_part !== undefined ? input.routing_local_part.trim().toLowerCase() : base.routing_local_part;
  const local = typed || (publicAddress ? publicAddress.split('@')[0].replace(/[^a-z0-9._-]/g, '') : '');
  if (!local) throw new Error('Enter the routing address, such as acme, or a public address to take it from.');
  if (!ROUTING_LOCAL_PART.test(local)) throw new Error('Use letters, numbers, dots, dashes or underscores');
  const routing = `${local}@${base.routing_domain}`;
  if (settings.some((inbox) => inbox.routing_address === routing)) throw new Error('An inbox already uses that routing address.');
  if (demoAddresses.some((row) => row.id !== base.id && row.routing_address === routing)) throw new Error('Another project email address already uses that routing address.');
  return {
    ...base,
    inbox_id: input.inbox_id ?? base.inbox_id,
    routing_local_part: local,
    routing_address: routing,
    public_address: publicAddress,
    enabled: input.enabled ?? base.enabled,
    // A new route waits for its first email again, as on the server.
    last_received_at: routing === base.routing_address && publicAddress === base.public_address ? base.last_received_at : null,
    updated_at: new Date().toISOString(),
  };
}

const waitingSuggestionCount = (detail: InboxThreadDetail) =>
  detail.messages.reduce((total, m) => total + (m.plan?.items ?? []).filter((item) => (item.state === 'pending' || item.state === 'accepting') && item.type !== 'ask' && item.type !== 'reply_owed').length, 0);

/** The thread as the one waiting rule reads it (the demo's person triages every inbox). */
function demoWaiting(detail: InboxThreadDetail): WaitingThread {
  return waitingOf(threadFlags(detail.messages.map(stateOf), extrasOf(detail)), {
    suggestion_count: waitingSuggestionCount(detail),
    confirm_project: isAgentChoice(detail.project?.source),
  });
}

function summary(detail: InboxThreadDetail): InboxThreadSummary {
  const flags = threadFlags(detail.messages.map(stateOf), extrasOf(detail));
  const waiting = demoWaiting(detail);
  const latest = detail.messages[detail.messages.length - 1];
  return {
    id: detail.id,
    inbox_id: detail.inbox.id,
    inbox_name: detail.inbox.name,
    channel: detail.channel,
    meeting: detail.meeting ? {
      title: detail.meeting.title, starts_at: detail.meeting.starts_at, ends_at: detail.meeting.ends_at,
      organizer: detail.meeting.organizer, doc_url: detail.meeting.doc_url, dismissed: detail.meeting.dismissed,
    } : null,
    subject: detail.meeting?.title || latest.subject || detail.subject,
    project: detail.project,
    projects: detail.projects.map(({ address: _address, ...project }) => project),
    last_message_at: latest.received_at,
    message_count: detail.messages.length,
    sender: latest.original_sender ?? (latest.from ? { name: latest.from.name, address: latest.from.address } : null),
    snippet: snippetOf(latest.new_text || latest.text_body),
    state: flags.state,
    needs_you: flags.needs_you,
    needs_reply: flags.needs_reply,
    has_new: flags.has_new,
    urgent: flags.urgent,
    untrusted: flags.untrusted,
    standing: flags.standing,
    sender_warning: senderWarning(detail.messages.map((m) => ({
      sender: m.from, original: m.routing_basis === 'forwarded_original' ? m.original_sender : null, forwarder: m.forwarded_by?.name,
      standing: messageStanding(m), signals: m.trust.signals ?? [],
    }))),
    draft_ready: flags.draft_ready,
    attachment_count: detail.messages.reduce((total, m) => total + m.attachments.length, 0),
    task_count: new Set(detail.messages.flatMap((m) => m.linked_tasks.map((task) => task.task_id))).size,
    reminder_count: 0,
    suggestion_count: waiting.suggestion_count,
    confirm_project: waiting.confirm_project,
    reviewed: flags.reviewed,
    can_triage: true,
    waits_on_you: waitsOnYou(waiting),
    place: threadPlace(flags),
    summary: detail.summary,
  };
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 180));

export const demoInbox = {
  async listThreads(filters: { inboxId: string | null; projectId: string | null; tab: InboxTab; state?: InboxFilter | null; search: string; limit: number; offset: number }): Promise<InboxThreadList> {
    await pause();
    const scoped = store()
      .filter((t) => !filters.inboxId || t.inbox.id === filters.inboxId)
      .filter((t) => !filters.projectId || t.project?.id === filters.projectId)
      // As on the server: subject, sender, project, inbox, the agent's summary and the emails' text.
      .filter((t) => matchesSearch(filters.search, [
        ...t.messages.map((m) => m.subject),
        ...t.messages.flatMap((m) => [m.from?.name, m.from?.address, m.new_text || m.text_body]),
        t.project?.name,
        t.inbox.name,
        t.summary,
      ]))
      .map((t) => ({ detail: t, flags: threadFlags(t.messages.map(stateOf), extrasOf(t)), waits: waitsOnYou(demoWaiting(t)) }))
      // What waits on you first, then newest activity first.
      .sort((a, b) => Number(b.waits) - Number(a.waits) || (summary(a.detail).last_message_at < summary(b.detail).last_message_at ? 1 : -1));
    const counts = tabCounts(scoped.map((t) => ({ flags: t.flags, project_id: t.detail.project?.id ?? null })));
    const inTab = scoped.filter((t) => threadInTab(t.flags, t.detail.project?.id ?? null, filters.tab)
      && (!filters.state || threadInTab(t.flags, t.detail.project?.id ?? null, filters.state)));
    return {
      inboxes: [INBOX_SCOUT, INBOX_BILLING],
      threads: inTab.slice(filters.offset, filters.offset + filters.limit).map((t) => summary(t.detail)),
      total: inTab.length,
      counts,
      latest_code: null,
      waiting: inTab.filter((t) => t.waits).length,
    };
  },

  async threadDetail(threadId: string): Promise<InboxThreadDetail> {
    await pause();
    const detail = store().find((t) => t.id === threadId);
    if (!detail) throw new Error('Thread not found');
    return structuredClone(withSenders(detail));
  },

  async setProject(threadId: string, request: SetThreadProjectRequest): Promise<SetThreadProjectResult> {
    await pause();
    const detail = store().find((t) => t.id === threadId);
    if (!detail) throw new Error('Thread not found');
    detail.project = { id: request.project_id, name: PROJECT_NAMES[request.project_id] ?? 'Project', source: 'person' };
    detail.projects = [detail.project];
    let rememberedDomain: SetThreadProjectResult['remembered_domain'] = null;
    if (request.remember_domain) {
      const valid = validateClientDomain(request.remember_domain.domain);
      if (!valid.ok) throw new Error(valid.error);
      const added = request.remember_domain.project_ids.filter((projectId) => !demoDomains.some((d) => d.domain === valid.domain && d.project_id === projectId));
      demoDomains = [...demoDomains, ...added.map((projectId) => ({ id: clientUuid(), domain: valid.domain, project_id: projectId, created_at: new Date().toISOString() }))];
      rememberedDomain = { domain: valid.domain, added_project_ids: added };
    }
    return {
      project: detail.project,
      remembered_sender: request.remember_sender
        ? { contact_id: clientUuid(), created_contact: true, linked_project_ids: request.remember_sender.project_ids }
        : null,
      remembered_domain: rememberedDomain,
    };
  },

  async addProject(threadId: string, request: SetThreadProjectRequest): Promise<SetThreadProjectResult> {
    await pause();
    const detail = store().find((t) => t.id === threadId);
    if (!detail) throw new Error('Thread not found');
    const project = { id: request.project_id, name: PROJECT_NAMES[request.project_id] ?? 'Project', source: 'person' as const };
    // A person's project ranks first; the agent's choices and the rest follow.
    detail.projects = [project, ...detail.projects.filter((p) => p.id !== project.id)];
    detail.project = detail.projects[0];
    return { project, remembered_sender: null, remembered_domain: null };
  },

  /** A person resolves one plan item: accepted or dismissed (a proposal), or undone (applied). */
  async resolvePlanItem(itemId: string, state: 'accepted' | 'dismissed' | 'undone'): Promise<{ undone?: boolean }> {
    await pause();
    const item = store().flatMap((t) => t.messages.flatMap((m) => m.plan?.items ?? [])).find((i) => i.id === itemId);
    if (!item) throw new Error('Not found');
    item.state = state;
    return state === 'undone' ? { undone: true } : {};
  },

  async undoPlan(planId: string): Promise<{ items: unknown[] }> {
    await pause();
    const plan = store().flatMap((t) => t.messages.map((m) => m.plan)).find((p) => p?.id === planId);
    if (!plan) throw new Error('Not found');
    for (const item of plan.items) if (item.state === 'done' || item.state === 'accepted') item.state = 'undone';
    plan.status = 'undone';
    return { items: [] };
  },

  async resolveReplyPoint(pointId: string): Promise<{ resolved: true }> {
    await pause();
    const point = store().flatMap((t) => t.messages.flatMap((m) => m.reply_points ?? [])).find((p) => p.id === pointId);
    if (!point) throw new Error('Not found');
    point.state = 'resolved';
    return { resolved: true };
  },

  async removeProject(threadId: string, projectId: string): Promise<{ removed: boolean }> {
    await pause();
    const detail = store().find((t) => t.id === threadId);
    if (!detail) throw new Error('Thread not found');
    if (detail.messages.some((m) => m.linked_tasks.some((task) => task.project_id === projectId))) {
      throw new Error('A task on that project is linked to this thread. Unlink the task, or move it, first.');
    }
    const before = detail.projects.length;
    detail.projects = detail.projects.filter((p) => p.id !== projectId);
    detail.project = detail.projects[0] ?? null;
    return { removed: detail.projects.length < before };
  },

  /** The first copy of a written draft is kept, as on the server. */
  async markDraftCopied(threadId: string, draftId: string): Promise<InboxReplyDraft> {
    await pause();
    const draft = store().find((t) => t.id === threadId)?.reply_draft;
    if (!draft || draft.id !== draftId) throw new Error('Draft not found');
    if (draft.status !== 'ready') throw new Error('Only a written draft can be copied');
    draft.copied_at ??= new Date().toISOString();
    return structuredClone(draft);
  },

  async markHandled(threadId: string): Promise<ThreadHandledResult> {
    await pause();
    const detail = store().find((t) => t.id === threadId);
    if (!detail) throw new Error('Thread not found');
    let handled = 0;
    let reviewed = 0;
    const messages: ThreadHandledUndo['messages'] = [];
    for (const m of detail.messages) {
      const before = { id: m.id, status: m.status as 'new' | 'needs_human' | 'handled', unreviewed: !m.reviewed_at };
      let changed = false;
      if (m.status === 'new' || m.status === 'needs_human') { m.status = 'handled'; handled++; changed = true; }
      if (m.status === 'handled' && !m.reviewed_at) { m.reviewed_at = new Date().toISOString(); m.reviewed_by = SARAH; reviewed++; changed = true; }
      if (changed) messages.push(before);
    }
    return { handled, reviewed, closed_reminders: [], undo: { messages, reminders: [] } };
  },

  async undoHandled(threadId: string, undo: ThreadHandledUndo): Promise<{ reopened: number; reminders: number }> {
    await pause();
    const detail = store().find((t) => t.id === threadId);
    if (!detail) throw new Error('Thread not found');
    let reopened = 0;
    for (const back of undo.messages) {
      const m = detail.messages.find((message) => message.id === back.id);
      if (!m || m.status !== 'handled') continue;
      m.status = back.status;
      if (back.unreviewed) { m.reviewed_at = null; m.reviewed_by = null; }
      reopened++;
    }
    return { reopened, reminders: 0 };
  },

  /** As the server's reopenThread: the newest handled email needs you again; nothing else changes. */
  async reopenThread(threadId: string): Promise<{ message_id: string }> {
    await pause();
    const detail = store().find((t) => t.id === threadId);
    if (!detail) throw new Error('Thread not found');
    const change = reopenChange(detail.messages);
    if (!change) throw new Error('It already waits on someone');
    const m = detail.messages.find((message) => message.id === change.messages[0].id)!;
    m.status = 'needs_human';
    m.reviewed_at = null;
    m.reviewed_by = null;
    return { message_id: m.id };
  },

  async sendBack(threadId: string, messageId: string | null): Promise<{ message_id: string }> {
    await pause();
    const detail = store().find((t) => t.id === threadId);
    const target = messageId ? detail?.messages.find((m) => m.id === messageId) : detail?.messages[detail.messages.length - 1];
    if (!target) throw new Error('Message not found');
    if (target.status === 'new') throw new Error('It is already waiting for the agent');
    target.status = 'new';
    target.reviewed_at = null;
    target.reviewed_by = null;
    return { message_id: target.id };
  },

  async moveToInbox(threadId: string, messageId: string): Promise<{ message_id: string }> {
    await pause();
    const target = store().find((t) => t.id === threadId)?.messages.find((m) => m.id === messageId);
    if (!target) throw new Error('Message not found');
    if (target.status !== 'ignored') throw new Error('It is already in the Inbox');
    target.status = 'new';
    target.reviewed_at = null;
    target.reviewed_by = null;
    return { message_id: target.id };
  },

  async attentionCount(): Promise<InboxAttention> {
    return attentionCounts(store().map(demoWaiting));
  },

  async taskSources(taskId: string): Promise<TaskSourceEmails> {
    await pause();
    const emails = store().flatMap((t) => t.messages
      .flatMap((m) => m.linked_tasks.filter((link) => link.task_id === taskId).map((link) => ({
        message_id: m.id,
        thread_id: t.id,
        inbox_id: t.inbox.id,
        channel: t.channel,
        meeting_title: t.meeting?.title ?? null,
        meeting_starts_at: t.meeting?.starts_at ?? null,
        subject: m.subject,
        from: m.from ? { name: m.from.name, address: m.from.address } : null,
        received_at: m.received_at,
        relation: link.relation,
        by: link.by,
        linked_at: m.received_at,
        linked_by: null,
      }))));
    return { link_count: emails.length, emails };
  },

  async listDomains(projectId: string): Promise<ClientEmailDomain[]> {
    await pause();
    return demoDomains.filter((d) => d.project_id === projectId).sort((a, b) => a.domain.localeCompare(b.domain));
  },

  async addDomain(projectId: string, input: string): Promise<ClientEmailDomain> {
    await pause();
    const valid = validateClientDomain(input);
    if (!valid.ok) throw new Error(valid.error);
    if (demoDomains.some((d) => d.project_id === projectId && d.domain === valid.domain)) throw new Error(`${valid.domain} is already on this project.`);
    const row = { id: clientUuid(), domain: valid.domain, project_id: projectId, created_at: new Date().toISOString() };
    demoDomains = [...demoDomains, row];
    return row;
  },

  async removeDomain(projectId: string, domainId: string): Promise<void> {
    await pause();
    demoDomains = demoDomains.filter((d) => !(d.id === domainId && d.project_id === projectId));
  },

  async listSenders(projectId: string): Promise<ClientSenderAddressList> {
    await pause();
    return {
      addresses: mergeClientSenders(
        DEMO_CONTACT_ADDRESSES.filter((row) => row.project_id === projectId),
        demoSenders.filter((row) => row.project_id === projectId),
        true,
      ),
    };
  },

  async addSender(projectId: string, input: string): Promise<ClientSenderAddress> {
    await pause();
    const valid = validateClientSenderAddress(input);
    if (!valid.ok) throw new Error(valid.error);
    if (DEMO_TEAM_EMAILS.has(valid.address)) throw new Error(`${valid.address} is one of your own addresses, not a client's.`);
    if (demoSenders.some((row) => row.project_id === projectId && row.address === valid.address)) throw new Error(`${valid.address} is already on this project.`);
    if (DEMO_CONTACT_ADDRESSES.some((row) => row.project_id === projectId && row.address === valid.address)) {
      throw new Error(`${valid.address} belongs to a contact on this project, so it already routes here.`);
    }
    const row = { id: clientUuid(), address: valid.address, project_id: projectId, created_at: new Date().toISOString() };
    demoSenders = [...demoSenders, row];
    return { address: row.address, source: 'manual', id: row.id, contact_id: null, contact_name: null, created_at: row.created_at };
  },

  async removeSender(projectId: string, senderId: string): Promise<void> {
    await pause();
    demoSenders = demoSenders.filter((row) => !(row.id === senderId && row.project_id === projectId));
  },

  async listAddresses(projectId: string): Promise<ProjectEmailAddressList> {
    await pause();
    return structuredClone({
      relay_domain: relay,
      addresses: demoAddresses.filter((row) => row.project_id === projectId),
      inboxes: settings.map((inbox) => ({ id: inbox.id, name: inbox.name, address: inbox.address, enabled: inbox.enabled })),
    });
  },

  async addAddress(projectId: string, input: ProjectEmailAddressInput): Promise<ProjectEmailAddress> {
    await pause();
    const now = new Date().toISOString();
    const row = demoAddressRow({
      id: clientUuid(), project_id: projectId, inbox_id: input.inbox_id, routing_local_part: '', routing_domain: relay,
      routing_address: '', public_address: null, owner_member_id: null, enabled: true, last_received_at: null, created_at: now, updated_at: now,
    }, input);
    demoAddresses = [...demoAddresses, row];
    return structuredClone(row);
  },

  async updateAddress(projectId: string, addressId: string, input: Partial<ProjectEmailAddressInput>): Promise<ProjectEmailAddress> {
    await pause();
    const base = demoAddresses.find((row) => row.id === addressId && row.project_id === projectId);
    if (!base) throw new Error('Address not found');
    const row = demoAddressRow(base, input);
    demoAddresses = demoAddresses.map((existing) => (existing.id === addressId ? row : existing));
    return structuredClone(row);
  },

  async removeAddress(projectId: string, addressId: string): Promise<void> {
    await pause();
    demoAddresses = demoAddresses.filter((row) => !(row.id === addressId && row.project_id === projectId));
  },
};

// -- Settings ----------------------------------------------------------------

let relay = 'relay.example.com';

/** An inbox's handlers and defaults in demo mode: its one handler as the primary, no defaults. */
function demoHandlers(primary: string | null, extra: InboxSettingsInput['handlers'] = []) {
  return {
    handlers: [
      ...(primary ? [{ member_id: primary, group_id: null, is_primary: true }] : []),
      ...(extra ?? []).filter((h) => h.group_id || h.member_id !== primary).map((h) => ({ member_id: h.member_id ?? null, group_id: h.group_id ?? null, is_primary: false })),
    ],
    default_assignee_member_id: null,
    default_assignee_group_id: null,
    default_project_id: null,
    decision_member_id: null,
    decision_group_id: null,
  };
}

let settings: InboxSettings[] = [
  {
    id: INBOX_SCOUT.id, name: 'Scout', address: INBOX_SCOUT.address, routing_local_part: 'scout', routing_domain: relay,
    routing_address: `scout@${relay}`, handler_member_id: SCOUT.id, enabled: true, retention_days: 90, max_attachment_mb: 25,
    agent_readable_types: ['image', 'pdf', 'text'], summary_interval_minutes: 30, filter_auto_mail: true, aliases: [], triage_mode: 'legacy', auto_apply: false, verification_code: 'VM-7K2Q',
    verified_at: hoursAgo(240), last_received_at: hoursAgo(0.6), last_error: null, last_error_at: null,
    access_member_ids: [SCOUT.id, SARAH.id], message_count: 9, project_address_count: 0, created_at: hoursAgo(300), owner_member_id: null,
    ...demoHandlers(SCOUT.id),
  },
  {
    id: INBOX_BILLING.id, name: 'Billing', address: INBOX_BILLING.address, routing_local_part: 'billing', routing_domain: relay,
    routing_address: `billing@${relay}`, handler_member_id: ATLAS.id, enabled: true, retention_days: 180, max_attachment_mb: 10,
    agent_readable_types: ['pdf'], summary_interval_minutes: 60, filter_auto_mail: true, aliases: [], triage_mode: 'legacy', auto_apply: false, verification_code: 'VM-3XPA',
    verified_at: null, last_received_at: hoursAgo(9), last_error: 'Attachment invoice-scan.tiff was over the 10 MB limit and was not stored',
    last_error_at: hoursAgo(9), access_member_ids: [ATLAS.id], message_count: 1, project_address_count: 0, created_at: hoursAgo(20), owner_member_id: null,
    ...demoHandlers(ATLAS.id),
  },
];

/** Your own inboxes in demo mode, and the workspace switch. */
let mine: InboxSettings[] = [];
let ownersReadPersonal = false;

/**
 * Make it personal as the demo's Owner sees it: who reads each shared inbox
 * (by name and as handlers) and whose it can become. An inbox handled by a
 * group is not offered here (the demo keeps no group members).
 */
function withMakePersonal(inbox: InboxSettings): InboxSettings {
  if (inbox.handlers.some((handler) => handler.group_id)) return inbox;
  const ids = [...new Set([...inbox.access_member_ids, ...inbox.handlers.map((handler) => handler.member_id).filter((id): id is string => !!id)])];
  const readers = ids.flatMap((id) => {
    const member = demoTeam.find((m) => m.id === id);
    return member ? [{ member_id: member.id, name: member.name, is_agent: member.role === 'agent', works_for: member.delegate_of ?? null, group: null }] : [];
  });
  return { ...inbox, make_personal: makePersonalState(readers, SARAH.id) };
}

function applyInput(base: InboxSettings, input: InboxSettingsInput): InboxSettings {
  const local = input.routing_local_part || input.address.split('@')[0].replace(/[^a-z0-9._-]/g, '');
  const domain = input.routing_domain || relay;
  const moved = local !== base.routing_local_part || domain !== base.routing_domain;
  const access = [...new Set([...input.access_member_ids, ...(input.handler_member_id ? [input.handler_member_id] : [])])];
  const { handlers, ...rest } = input;
  const kept = demoHandlers(input.handler_member_id, handlers ?? base.handlers.filter((h) => !h.is_primary).map((h) => ({ member_id: h.member_id ?? undefined, group_id: h.group_id ?? undefined })));
  const pick = <K extends keyof InboxSettings>(key: K) => (rest[key as keyof typeof rest] !== undefined ? rest[key as keyof typeof rest] : base[key]) as InboxSettings[K];
  return {
    ...base,
    ...rest,
    handlers: kept.handlers,
    default_assignee_member_id: pick('default_assignee_member_id'),
    default_assignee_group_id: pick('default_assignee_group_id'),
    default_project_id: pick('default_project_id'),
    decision_member_id: pick('decision_member_id'),
    decision_group_id: pick('decision_group_id'),
    auto_apply: pick('auto_apply'),
    routing_local_part: local,
    routing_domain: domain,
    routing_address: `${local}@${domain}`,
    verified_at: moved ? null : base.verified_at,
    access_member_ids: access,
  };
}

/** The demo's members of a shared inbox: its readers and handlers, by the names the demo knows. */
const DEMO_NAMES = new Map<string, { name: string; agent: boolean }>([
  [SARAH.id, { name: SARAH.name, agent: false }], [ATLAS.id, { name: ATLAS.name, agent: true }], [SCOUT.id, { name: SCOUT.name, agent: true }],
]);

function demoMembers(inbox: InboxSettings): InboxMember[] {
  const handlers = new Set([inbox.handler_member_id, ...inbox.handlers.map((h) => h.member_id)].filter((id): id is string => !!id));
  return [...new Set([...inbox.access_member_ids, ...handlers])].map((id): InboxMember => ({
    kind: 'person', id, name: DEMO_NAMES.get(id)?.name ?? 'Teammate', role: handlers.has(id) ? 'handler' : 'member',
    ...(DEMO_NAMES.get(id)?.agent ? { is_agent: true } : {}), ...(inbox.handler_member_id === id ? { is_primary: true } : {}),
  })).sort((a, b) => (a.role === b.role ? a.name.localeCompare(b.name) : a.role === 'handler' ? -1 : 1));
}

export const demoInboxSettings = {
  async members(inboxId: string): Promise<InboxMemberList> {
    await pause();
    const inbox = settings.find((s) => s.id === inboxId);
    if (!inbox) throw new Error('Inbox not found');
    return { inbox_id: inboxId, members: demoMembers(inbox) };
  },
  async setMember(inboxId: string, input: { member_id?: string; group_id?: string; role?: 'member' | 'handler' }): Promise<InboxMemberList> {
    await pause();
    const inbox = settings.find((s) => s.id === inboxId);
    if (!inbox) throw new Error('Inbox not found');
    if (!input.member_id) throw new Error('Groups are not in the demo workspace.');
    const id = input.member_id;
    const others = inbox.handlers.filter((h) => h.member_id !== id);
    const updated: InboxSettings = {
      ...inbox,
      access_member_ids: [...new Set([...inbox.access_member_ids, id])],
      handlers: input.role === 'handler' ? [...others, { member_id: id, group_id: null, is_primary: false }] : others,
      handler_member_id: input.role !== 'handler' && inbox.handler_member_id === id ? null : inbox.handler_member_id,
    };
    settings = settings.map((s) => (s.id === inboxId ? updated : s));
    return { inbox_id: inboxId, members: demoMembers(updated) };
  },
  async removeMember(inboxId: string, memberId: string): Promise<InboxMemberList> {
    await pause();
    const inbox = settings.find((s) => s.id === inboxId);
    if (!inbox) throw new Error('Inbox not found');
    const updated: InboxSettings = {
      ...inbox,
      access_member_ids: inbox.access_member_ids.filter((id) => id !== memberId),
      handlers: inbox.handlers.filter((h) => h.member_id !== memberId),
      handler_member_id: inbox.handler_member_id === memberId ? null : inbox.handler_member_id,
    };
    settings = settings.map((s) => (s.id === inboxId ? updated : s));
    return { inbox_id: inboxId, members: demoMembers(updated) };
  },
  async memberships(): Promise<InboxMembershipList> {
    await pause();
    // The demo signs in as an Owner who is in the first shared inbox.
    return {
      inboxes: settings.slice(0, 1).map((inbox) => ({
        id: inbox.id, name: inbox.name, address: inbox.address, enabled: inbox.enabled, role: 'member' as const,
        members: demoMembers(inbox), last_received_at: inbox.last_received_at,
      })),
    };
  },
  async list(): Promise<InboxSettingsList> {
    await pause();
    const inboxes = settings.map((inbox) => withMakePersonal({ ...inbox, project_address_count: allYourAddresses().filter((row) => row.inbox_id === inbox.id).length }));
    return structuredClone({ relay_domain: relay, inboxes });
  },
  async create(input: InboxSettingsInput): Promise<InboxSettings> {
    await pause();
    if (settings.some((s) => s.address === input.address.toLowerCase())) throw new Error('An inbox already uses that address.');
    const blank: InboxSettings = {
      ...settings[0], id: clientUuid(), routing_local_part: '', routing_domain: '', verified_at: null,
      verification_code: `VM-${Math.random().toString(36).slice(2, 6).toUpperCase().replace(/[^A-Z0-9]/g, 'Q').padEnd(4, 'Q')}`,
      last_received_at: null, last_error: null, last_error_at: null, message_count: 0, created_at: new Date().toISOString(),
    };
    const created = applyInput(blank, input);
    settings = [...settings, created];
    return structuredClone(created);
  },
  async update(inboxId: string, input: InboxSettingsInput): Promise<InboxSettings> {
    await pause();
    const base = settings.find((s) => s.id === inboxId);
    if (!base) throw new Error('Inbox not found');
    const updated = applyInput(base, input);
    settings = settings.map((s) => (s.id === inboxId ? updated : s));
    return structuredClone(updated);
  },
  async setRelay(domain: string): Promise<{ relay_domain: string }> {
    await pause();
    relay = domain.trim().toLowerCase();
    return { relay_domain: relay };
  },
  /** A shared inbox becomes someone's personal inbox: the demo Owner's lands in Your inbox; anyone else's leaves the list. */
  async makePersonal(inboxId: string, personId: string): Promise<PersonalInboxHealth> {
    await pause();
    const base = settings.find((inbox) => inbox.id === inboxId);
    if (!base) throw new Error('Inbox not found');
    const losing = withMakePersonal(base).make_personal?.losing ?? [];
    if (losing.length) throw new Error('Someone else reads it and would lose access. Take them out first.');
    settings = settings.filter((inbox) => inbox.id !== inboxId);
    const made: InboxSettings = {
      ...base, owner_member_id: personId, access_member_ids: base.access_member_ids.filter((id) => id !== personId),
      ...demoHandlers(base.handler_member_id === personId ? null : base.handler_member_id),
      handler_member_id: base.handler_member_id === personId ? null : base.handler_member_id,
    };
    if (personId === SARAH.id) mine = [...mine, made];
    const owner = demoTeam.find((m) => m.id === personId);
    const { id, name, address, enabled, verified_at, last_received_at, last_error, last_error_at, message_count, created_at } = made;
    return { id, name, address, owner: owner ? { id: owner.id, name: owner.name } : null, enabled, verified_at, last_received_at, last_error, last_error_at, message_count, created_at };
  },
  // Personal inboxes: the demo signs in as an Owner with no personal inbox
  // yet; one connected here lasts until a reload.
  async switchPersonal(inboxId: string, enabled: boolean): Promise<PersonalInboxHealth> {
    await pause();
    const base = mine.find((inbox) => inbox.id === inboxId);
    if (!base) throw new Error('Inbox not found');
    mine = mine.map((inbox) => (inbox.id === inboxId ? { ...inbox, enabled } : inbox));
    const { id, name, address, verified_at, last_received_at, last_error, last_error_at, message_count, created_at } = base;
    return { id, name, address, owner: null, enabled, verified_at, last_received_at, last_error, last_error_at, message_count, created_at };
  },
  async setPersonalPolicy(ownersRead: boolean): Promise<{ owners_read_personal: boolean }> {
    await pause();
    ownersReadPersonal = ownersRead;
    return { owners_read_personal: ownersRead };
  },
  async myInboxes(): Promise<MyInboxList> {
    await pause();
    return structuredClone({ relay_domain: relay, inboxes: mine, owners_read_personal: ownersReadPersonal });
  },
  async createMine(input: MyInboxInput): Promise<InboxSettings> {
    await pause();
    const local = input.address.split('@')[0].replace(/[^a-z0-9._-]/g, '') || 'inbox';
    const created: InboxSettings = {
      ...settings[0], id: clientUuid(), name: 'You', address: input.address.toLowerCase(), routing_local_part: local, routing_domain: relay,
      routing_address: `${local}@${relay}`, handler_member_id: input.handler_member_id, enabled: input.enabled, aliases: [], verified_at: null,
      verification_code: 'VM-DEMO', last_received_at: null, last_error: null, last_error_at: null, message_count: 0, project_address_count: 0,
      access_member_ids: [...new Set([...input.access_member_ids, ...(input.handler_member_id ? [input.handler_member_id] : [])])],
      created_at: new Date().toISOString(), owner_member_id: 'demo-you', triage_mode: 'plans', auto_apply: input.auto_apply ?? false, ...demoHandlers(input.handler_member_id),
    };
    mine = [...mine, created];
    return structuredClone(created);
  },
  async updateMine(inboxId: string, input: MyInboxInput): Promise<InboxSettings> {
    await pause();
    const base = mine.find((inbox) => inbox.id === inboxId);
    if (!base) throw new Error('Inbox not found');
    const updated: InboxSettings = {
      ...base, address: input.address.toLowerCase(), handler_member_id: input.handler_member_id, enabled: input.enabled,
      auto_apply: input.auto_apply ?? base.auto_apply,
      handlers: demoHandlers(input.handler_member_id).handlers,
      access_member_ids: [...new Set([...input.access_member_ids, ...(input.handler_member_id ? [input.handler_member_id] : [])])],
    };
    mine = mine.map((inbox) => (inbox.id === inboxId ? updated : inbox));
    return structuredClone(updated);
  },
  async removeMine(inboxId: string): Promise<void> {
    await pause();
    mine = mine.filter((inbox) => inbox.id !== inboxId);
  },
  async mx(domain: string): Promise<MxStatus> {
    await pause();
    return domain.endsWith('example.com')
      ? { domain, found: true, records: [{ exchange: 'inbound-smtp.us-east-1.amazonaws.com', priority: 10 }], error: null }
      : { domain, found: false, records: [], error: null };
  },

  // Your addresses: the project rows above plus addresses with no project
  // (some keep the relay address a project once gave them), your domains and
  // addresses that are not yours.
  async yourAddresses({ review = false }: { review?: boolean } = {}): Promise<YourAddressList> {
    await pause();
    return structuredClone({
      addresses: allYourAddresses(),
      domains: demoOwnDomains,
      inboxes: settings.map(({ id, name, routing_address, enabled, handler_member_id }) => ({ id, name, routing_address, enabled, handler_member_id })),
      unlisted: review ? demoUnlistedByDomain() : [],
      relay_domain: relay,
    });
  },
  async addYourAddress(input: YourAddressInput): Promise<YourAddress> {
    await pause();
    const address = normalizeAddress(input.address);
    if (!address) throw new Error('Enter the address in full, such as hello@yourdomain.com.');
    if (allYourAddresses().some((row) => row.address === address)) throw new Error(`${address} is already one of your addresses.`);
    if (settings.some((inbox) => inbox.address === address || inbox.routing_address === address)) throw new Error(`${address} is an inbox's own address.`);
    const inbox = input.inbox_id ? settings.find((row) => row.id === input.inbox_id) : primaryInbox();
    if (!inbox) throw new Error(input.inbox_id ? 'Choose the inbox this address delivers to.' : 'Set up an inbox first.');
    demoIgnored.delete(address);
    if (input.project_id) {
      const now = new Date().toISOString();
      const row = demoAddressRow({
        id: clientUuid(), project_id: input.project_id, inbox_id: inbox.id, routing_local_part: '', routing_domain: relay,
        routing_address: '', public_address: null, owner_member_id: input.owner_member_id, enabled: true, last_received_at: null, created_at: now, updated_at: now,
      }, { public_address: address });
      demoAddresses = [...demoAddresses, row];
      return structuredClone(fromProjectRow(row));
    }
    const row: YourAddress = {
      id: clientUuid(), address, project_id: null, owner_member_id: input.owner_member_id, routing_address: null,
      inbox_id: inbox.id, enabled: true, last_received_at: null,
    };
    demoForwarders = [...demoForwarders, row];
    return structuredClone(row);
  },
  /** As on the server: a project brings a relay address of its own; losing the project keeps it. */
  async updateYourAddress(addressId: string, input: YourAddressPatchInput): Promise<YourAddress> {
    await pause();
    const projectRow = demoAddresses.find((row) => row.id === addressId);
    const forwarder = demoForwarders.find((row) => row.id === addressId);
    if (!projectRow && !forwarder) throw new Error('Address not found');
    if (input.inbox_id && !settings.some((inbox) => inbox.id === input.inbox_id)) throw new Error('Choose the inbox this address delivers to.');
    const current = projectRow ? fromProjectRow(projectRow) : forwarder!;
    const next: YourAddress = { ...current, ...input };
    if (!next.project_id) {
      demoAddresses = demoAddresses.filter((existing) => existing.id !== addressId);
      demoForwarders = forwarder ? demoForwarders.map((existing) => (existing.id === addressId ? next : existing)) : [...demoForwarders, next];
      return structuredClone(next);
    }
    if (projectRow) {
      const row: ProjectEmailAddress = {
        ...projectRow, project_id: next.project_id, owner_member_id: next.owner_member_id, inbox_id: next.inbox_id, enabled: next.enabled,
        updated_at: new Date().toISOString(),
      };
      demoAddresses = demoAddresses.map((existing) => (existing.id === addressId ? row : existing));
      return structuredClone(fromProjectRow(row));
    }
    const now = new Date().toISOString();
    const kept = next.routing_address;
    const base: ProjectEmailAddress = {
      id: addressId, project_id: next.project_id, inbox_id: next.inbox_id,
      routing_local_part: kept ? kept.split('@')[0] : '', routing_domain: kept ? kept.split('@')[1] : relay, routing_address: kept ?? '',
      public_address: next.address, owner_member_id: next.owner_member_id, enabled: next.enabled,
      last_received_at: kept ? next.last_received_at : null, created_at: now, updated_at: now,
    };
    const row = kept ? base : demoAddressRow(base, { public_address: next.address });
    demoForwarders = demoForwarders.filter((existing) => existing.id !== addressId);
    demoAddresses = [...demoAddresses, row];
    return structuredClone(fromProjectRow(row));
  },
  async removeYourAddress(addressId: string): Promise<void> {
    await pause();
    const removed = allYourAddresses().find((row) => row.id === addressId);
    if (!removed) throw new Error('Address not found');
    demoAddresses = demoAddresses.filter((row) => row.id !== addressId);
    demoForwarders = demoForwarders.filter((row) => row.id !== addressId);
    demoIgnored.add(removed.address);
  },
  async ignoreAddress(input: string): Promise<void> {
    await pause();
    const address = normalizeAddress(input);
    if (!address) throw new Error('Enter the address in full.');
    demoIgnored.add(address);
  },
  async addOwnDomain(input: string): Promise<OwnDomain> {
    await pause();
    const domain = input.trim().toLowerCase().replace(/^@/, '');
    if (!DOMAIN_PATTERN.test(domain)) throw new Error('Enter a domain such as yourdomain.com.');
    if (!validateClientDomain(domain).ok) throw new Error('A public email domain (like gmail.com) cannot be yours.');
    if (demoDomains.some((row) => row.domain === domain)) throw new Error(`${domain} is a client's domain on a project.`);
    if (demoOwnDomains.some((row) => row.domain === domain)) throw new Error(`${domain} is already one of your domains.`);
    const row: OwnDomain = { id: clientUuid(), domain, created_at: new Date().toISOString() };
    demoOwnDomains = [...demoOwnDomains, row].sort((a, b) => a.domain.localeCompare(b.domain));
    return structuredClone(row);
  },
  async removeOwnDomain(domainId: string): Promise<void> {
    await pause();
    if (!demoOwnDomains.some((row) => row.id === domainId)) throw new Error('Domain not found');
    demoOwnDomains = demoOwnDomains.filter((row) => row.id !== domainId);
  },
};

const DOMAIN_PATTERN = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

let demoForwarders: YourAddress[] = [
  {
    id: '9b9b9b9b-0101-4000-8000-000000000001', address: 'sarah@example.com', project_id: null, owner_member_id: SARAH.id,
    routing_address: null, inbox_id: INBOX_SCOUT.id, enabled: true, last_received_at: hoursAgo(5),
  },
];
let demoOwnDomains: OwnDomain[] = [];
const demoIgnored = new Set<string>();
const demoUnlisted: UnlistedAddress[] = [
  { address: 'hello@example.com', messages: 3, last_seen: hoursAgo(26), inbox_id: INBOX_SCOUT.id },
  { address: 'info@example.com', messages: 2, last_seen: hoursAgo(50), inbox_id: INBOX_SCOUT.id },
  { address: 'accounts@example.com', messages: 2, last_seen: hoursAgo(70), inbox_id: INBOX_BILLING.id },
  { address: 'careers@example.com', messages: 1, last_seen: hoursAgo(120), inbox_id: INBOX_SCOUT.id },
  // Never suggested: a public mail domain is nobody's, as on the server.
  { address: 'someone@gmail.com', messages: 1, last_seen: hoursAgo(30), inbox_id: INBOX_SCOUT.id },
];

/**
 * Unlisted addresses as the server's review returns them, by domain: not
 * listed or dismissed, and never on a domain of yours, a client's or a
 * public mail service's. Each names the inbox its latest mail arrived at.
 */
function demoUnlistedByDomain(): UnlistedDomain[] {
  const listed = new Set(allYourAddresses().map((row) => row.address));
  const notOurs = new Set([relay, ...demoOwnDomains.map((row) => row.domain), ...demoDomains.map((row) => row.domain)]);
  const byDomain = new Map<string, UnlistedAddress[]>();
  for (const row of demoUnlisted) {
    const domain = row.address.split('@')[1] ?? '';
    if (listed.has(row.address) || demoIgnored.has(row.address) || notOurs.has(domain) || isPublicEmailDomain(domain)) continue;
    byDomain.set(domain, [...(byDomain.get(domain) ?? []), row]);
  }
  return [...byDomain.entries()]
    .map(([domain, addresses]) => ({ domain, addresses: [...addresses].sort((a, b) => b.last_seen.localeCompare(a.last_seen)) }))
    .sort((a, b) => b.addresses.length - a.addresses.length);
}

function primaryInbox(): InboxSettings | null {
  return settings.find((inbox) => inbox.enabled) ?? settings[0] ?? null;
}

function fromProjectRow(row: ProjectEmailAddress): YourAddress {
  return {
    id: row.id, address: row.public_address ?? row.routing_address, project_id: row.project_id, owner_member_id: row.owner_member_id,
    routing_address: row.routing_address, inbox_id: row.inbox_id, enabled: row.enabled, last_received_at: row.last_received_at,
  };
}

function allYourAddresses(): YourAddress[] {
  return [...demoAddresses.map(fromProjectRow), ...demoForwarders];
}

/** The demo's email standing: its own, else read from its check level. */
function messageStanding(m: InboxMessage): SenderStanding {
  return m.trust.standing ?? (m.trust.level === 'trusted' ? 'verified' : 'unverified');
}
