/**
 * Email, from where the viewer stands: what Settings > Email and the Inbox's
 * empty state show this person, worked out once from what they may do (their
 * permissions, never changed here) and what is set up, so the two pages can
 * never disagree. Pure and client-safe, so scripts/verify-email-home.ts checks
 * it alone.
 *
 *  - Your inbox (whoever may connect their own): Connect your inbox, or their
 *    own inbox(es) with how each is doing. Team inboxes never show here.
 *  - Team inboxes: every one for whoever manages them, else the ones this
 *    person is in (never hidden, so the model is learnable).
 *  - While receiving is off, the Owner keeps the same buttons (each wizard
 *    starts by turning email on); anyone else sees one calm line instead.
 *  - The health line (whoever sets up receiving, mail rules or sending), at the
 *    bottom, or at the top when receiving needs attention.
 */

import { configuredRelay, forwardingAddress } from './communications/email/relay';

/** A read that is loading (undefined), failed (null) or done. */
export type Loaded<T> = T | null | undefined;

/** What the page needs of an inbox to say how it is doing. */
export interface InboxHealthFields {
  id: string;
  enabled: boolean;
  routing_address?: string;
  current_relay?: boolean;
  verified_at?: string | null;
  last_received_at: string | null;
  last_error?: string | null;
  last_error_at?: string | null;
}

export type MailState = 'receiving' | 'waiting' | 'problem' | 'off';
export type MyInboxState = 'none' | MailState;

/** The inbox's last error, while no email has arrived since it. */
function hasCurrentError(inbox: InboxHealthFields): boolean {
  if (!inbox.last_error) return false;
  return !(inbox.last_error_at && inbox.last_received_at && inbox.last_received_at > inbox.last_error_at);
}

/** Whether mail reaches an inbox: off, a current error, mail (or a verified forward) seen, or waiting for the first email. */
export function mailState(inbox: InboxHealthFields, demo = false): MailState {
  if (!inbox.enabled) return 'off';
  if (!demo && inbox.routing_address !== undefined && !forwardingAddress(inbox.routing_address)) return 'problem';
  if (hasCurrentError(inbox)) return 'problem';
  if (inbox.last_received_at || inbox.verified_at) return 'receiving';
  return 'waiting';
}

export interface EmailHomeViewer {
  /** inbound_email.personal: may connect their own inbox. */
  myInbox: boolean;
  /** Reads shared inboxes they are in (the list of theirs). */
  sharedYoureIn: boolean;
  /** inbound_email.manage: Team inboxes. */
  manageInboxes: boolean;
  /** inbound_email.setup (and not demo mode): the relay domain. */
  receiving: boolean;
  /** inbound_email.setup: mail rules. */
  mailRules: boolean;
  /** smtp.manage (and not demo mode). */
  smtp: boolean;
}

export interface EmailHomeInput {
  /** The sample wizards can illustrate setup without real receiving credentials. */
  demo?: boolean;
  viewer: EmailHomeViewer;
  /** The relay domain: '' while receiving is not set up. Any read that carries it will do. */
  relayDomain: Loaded<string>;
  myInboxes: Loaded<InboxHealthFields[]>;
  /** Team inboxes the viewer reads. */
  memberships: Loaded<InboxHealthFields[]>;
  /** Every team inbox, for whoever manages them. */
  teamInboxes: Loaded<InboxHealthFields[]>;
  /** Teammates' own inboxes, for an Owner: they only show whether mail arrives. */
  personalInboxes?: InboxHealthFields[];
  /** Sending: whether a sending account is ready. */
  sending: Loaded<{ ready: boolean }>;
}

export type HealthProblem =
  | { key: 'receiving'; kind: 'not_set_up' | 'unknown' }
  | { key: 'sending'; kind: 'not_set_up' | 'unknown' }
  | { key: 'my_inbox'; kind: 'problem' }
  | { key: 'team_inbox'; kind: 'problem'; inboxId: string };

export interface EmailHomeState {
  /** Something the page decides from is still loading: skeletons, never an empty state. */
  loading: boolean;
  /** A read the page decides from failed: "Couldn't load your email setup" with Retry. */
  failed: boolean;
  /** null while unknown (loading, a read failed, or nothing this person reads carries it). */
  receivingSetUp: boolean | null;
  /**
   * The setup buttons (Connect your inbox, Add a team inbox): ready, also for
   * an Owner while receiving is off (the wizard starts with it); blocked: one
   * calm line instead, as receiving is off and someone else turns it on.
   */
  actions: 'ready' | 'blocked';
  /** Your inbox: hidden (may not connect one), connect (none yet), list (theirs, or loading). */
  yourInbox: 'hidden' | 'connect' | 'list';
  myInbox: MyInboxState | null;
  /** Team inboxes: manage (every one, New inbox), read (the ones they are in), hidden. */
  team: 'hidden' | 'manage' | 'read';
  /** How many team inboxes that card lists. */
  teamCount: number;
  /** When mail last arrived at an inbox that is receiving: proof that delivery works. null: none seen. */
  lastMailAt: string | null;
  /** Sets up receiving, mail rules or sending. */
  canSetup: boolean;
  /** The health line: hidden, at the bottom, or at the top when receiving needs attention. */
  health: 'hidden' | 'top' | 'bottom';
  /** What needs a fix, worst first: drives the health line (open, broken row first). */
  problems: HealthProblem[];
}

/**
 * The relay domain from whichever read carries it first: receiving's own (for
 * whoever sets it up), the team inboxes' or your inbox's. null once those
 * failed; undefined while loading or when nothing read carries it.
 */
export function pickRelayDomain(viewer: Pick<EmailHomeViewer, 'receiving'>, reads: {
  relay: Loaded<string>;
  teamInboxes: Loaded<{ relay_domain: string }>;
  myInboxes: Loaded<{ relay_domain: string }>;
}): Loaded<string> {
  if (viewer.receiving) return reads.relay;
  if (reads.teamInboxes) return reads.teamInboxes.relay_domain;
  if (reads.myInboxes) return reads.myInboxes.relay_domain;
  return reads.teamInboxes === null || reads.myInboxes === null ? null : undefined;
}

export function emailHomeState(input: EmailHomeInput): EmailHomeState {
  const { viewer } = input;
  const canSetup = viewer.receiving || viewer.mailRules || viewer.smtp;
  const team: EmailHomeState['team'] = viewer.manageInboxes ? 'manage' : viewer.sharedYoureIn ? 'read' : 'hidden';
  const teamRead = team === 'manage' ? input.teamInboxes : team === 'read' ? input.memberships : true;
  const reads: Loaded<unknown>[] = [
    viewer.receiving ? input.relayDomain : true,
    viewer.myInbox ? input.myInboxes : true,
    teamRead,
    viewer.smtp ? input.sending : true,
  ];
  const loading = reads.some((read) => read === undefined);
  // Receiving's own read failing is the Owner's red Check on the health line, not a page error.
  const failed = !loading && ((viewer.myInbox && input.myInboxes === null) || teamRead === null);

  const receivingSetUp = typeof input.relayDomain === 'string' ? !!configuredRelay(input.relayDomain) : null;
  const actions: EmailHomeState['actions'] = receivingSetUp === false && !viewer.receiving && !input.demo ? 'blocked' : 'ready';

  const mine = viewer.myInbox ? input.myInboxes : null;
  const myInbox: MyInboxState | null = !mine ? null
    : mine.length === 0 ? 'none'
      : worst(mine.map((item) => mailState(item, input.demo)));
  const yourInbox: EmailHomeState['yourInbox'] = !viewer.myInbox ? 'hidden' : myInbox === 'none' ? 'connect' : 'list';
  const teamCount = Array.isArray(teamRead) ? teamRead.length : 0;

  const problems: HealthProblem[] = [];
  if (viewer.receiving) {
    if (input.relayDomain === null) problems.push({ key: 'receiving', kind: 'unknown' });
    else if (receivingSetUp === false) problems.push({ key: 'receiving', kind: 'not_set_up' });
  }
  if (viewer.smtp) {
    if (input.sending === null) problems.push({ key: 'sending', kind: 'unknown' });
    else if (input.sending && !input.sending.ready) problems.push({ key: 'sending', kind: 'not_set_up' });
  }
  if (myInbox === 'problem') problems.push({ key: 'my_inbox', kind: 'problem' });
  if (viewer.manageInboxes && input.teamInboxes) {
    for (const inbox of input.teamInboxes) if (mailState(inbox, input.demo) === 'problem') problems.push({ key: 'team_inbox', kind: 'problem', inboxId: inbox.id });
  }
  // Only mail through the domain saved now counts: an inbox still on an old one says nothing about this one.
  const relay = typeof input.relayDomain === 'string' ? configuredRelay(input.relayDomain) : null;
  const lastMailAt = [...(mine ?? []), ...(input.teamInboxes ?? []), ...(input.personalInboxes ?? [])]
    .filter((item) => !!relay && mailState(item, input.demo) === 'receiving' && (item.current_relay ?? configuredRelay(item.routing_address?.split('@')[1] ?? '') === relay)).map((item) => item.last_received_at ?? item.verified_at ?? '')
    .reduce((latest, at) => (at > latest ? at : latest), '') || null;
  const health: EmailHomeState['health'] = !canSetup ? 'hidden'
    : problems.some((p) => p.key === 'receiving') ? 'top'
      : 'bottom';

  return { loading, failed, receivingSetUp, actions, yourInbox, myInbox, team, teamCount, lastMailAt, canSetup, health, problems };
}

const SEVERITY: Record<MailState, number> = { problem: 3, waiting: 2, off: 1, receiving: 0 };

/** The worst of several inboxes' states (a person with more than one address). */
function worst(states: MailState[]): MailState {
  return states.reduce((a, b) => (SEVERITY[b] > SEVERITY[a] ? b : a), 'receiving' as MailState);
}

/** Pill words and tone for a mail state, the same on every row. */
export const MAIL_STATE_PILL: Record<MailState, { label: string; tone: 'good' | 'waiting' | 'problem' | 'neutral' }> = {
  receiving: { label: 'Receiving', tone: 'good' },
  waiting: { label: 'Waiting for the first email', tone: 'waiting' },
  problem: { label: 'Needs a fix', tone: 'problem' },
  off: { label: 'Off', tone: 'neutral' },
};


/** The one promise every personal inbox screen makes, in plain words. */
export const FORWARDING_PROMISE = 'Your mail stays in Gmail or Outlook. You add a forwarding rule that sends us a copy; we never get your password or access to your mailbox, and if you stop forwarding, nothing new arrives.';

// ── Where someone's mail lives (the wizards' forwarding steps) ──────────────

/** The mail hosts the wizards show forwarding steps for; anything else is Other. */
export const MAIL_HOSTS = ['gmail', 'google-workspace', 'microsoft', 'icloud', 'other'] as const;
export type MailHost = (typeof MAIL_HOSTS)[number];

export const MAIL_HOST_WORDS: Record<MailHost, { label: string; logo: string | null; line: string }> = {
  gmail: { label: 'Gmail', logo: 'gmail', line: 'An @gmail.com address' },
  'google-workspace': { label: 'Google Workspace', logo: 'google-workspace', line: 'Company mail in Gmail' },
  microsoft: { label: 'Outlook or Microsoft 365', logo: 'microsoft-365', line: 'Outlook.com or work Outlook' },
  icloud: { label: 'iCloud Mail', logo: 'icloud', line: '@icloud.com or @me.com' },
  other: { label: 'Other', logo: null, line: 'Any other mail host' },
};

const FREE_MAIL: Record<string, MailHost> = {
  'gmail.com': 'gmail', 'googlemail.com': 'gmail',
  'outlook.com': 'microsoft', 'hotmail.com': 'microsoft', 'live.com': 'microsoft', 'msn.com': 'microsoft', 'hotmail.co.uk': 'microsoft', 'outlook.co.uk': 'microsoft',
  'icloud.com': 'icloud', 'me.com': 'icloud', 'mac.com': 'icloud',
};

/** The host an address's own domain gives away (gmail.com is Gmail); null for a company domain, which needs its MX records. */
export function mailHostFromAddress(address: string): MailHost | null {
  const domain = address.trim().toLowerCase().split('@')[1] ?? '';
  return FREE_MAIL[domain] ?? null;
}

/** The host a company domain's MX records point at; null when they name none we know. */
export function mailHostFromMx(records: readonly { exchange: string }[]): MailHost | null {
  for (const { exchange } of records) {
    const host = exchange.toLowerCase().replace(/\.$/, '');
    if (/(^|\.)(google\.com|googlemail\.com)$/.test(host)) return 'google-workspace';
    if (/(^|\.)(outlook\.com|office365\.us)$/.test(host)) return 'microsoft';
    if (/(^|\.)icloud\.com$/.test(host)) return 'icloud';
  }
  return null;
}

// Used by both the forwarding wizard and the personal and team help pages.
export const gmailForwarding = {
  identity: 'If Google asks you to confirm your identity, use the method it offers, such as a phone prompt or text. Enter sign-in codes only on Google.',
  address: 'If Gmail asks you to confirm the address, open the confirmation link in the app’s Inbox or enter the forwarding code in Gmail’s Verify box. If you can already select the address, skip this step.',
  finish: 'Refresh Gmail settings. Select “Forward a copy of incoming mail to” and choose the app’s address. Keep Gmail’s copy in your inbox and click Save Changes.',
};

/** Gmail's forwarding confirmation code, from its email's subject ("(#123456789) Gmail Forwarding Confirmation ..."). */
export function gmailConfirmationCode(subject: string): string | null {
  if (!/forwarding confirmation/i.test(subject)) return null;
  return subject.match(/#\s?(\d{6,12})/)?.[1] ?? null;
}
