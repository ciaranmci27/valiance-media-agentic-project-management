/**
 * Settings > Email, from where the viewer stands: what each part of the page
 * shows for this person, worked out once from what they may do (their
 * permissions, never changed here) and what is set up. Pure and client-safe,
 * so scripts/verify-email-home.ts checks it alone.
 *
 *  - Your email (everyone who reads mail here): a welcoming "Set up your
 *    inbox" while they have no inbox and read no team inbox; otherwise their
 *    inbox and each team inbox they read; "not set up yet" while receiving is
 *    off and they cannot turn it on.
 *  - Team inboxes (whoever manages shared inboxes).
 *  - Mail setup (whoever sets up receiving, mail rules or sending): "Set up
 *    email in 3 steps" (receiving, your inbox, your first team inbox) that
 *    ticks itself off, then one health line, open with the broken part first
 *    when something needs a fix.
 */

/** A read that is loading (undefined), failed (null) or done. */
export type Loaded<T> = T | null | undefined;

/** What the page needs of an inbox to say how it is doing. */
export interface InboxHealthFields {
  id: string;
  enabled: boolean;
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
export function mailState(inbox: InboxHealthFields): MailState {
  if (!inbox.enabled) return 'off';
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
  viewer: EmailHomeViewer;
  /** The relay domain: '' while receiving is not set up. Any read that carries it will do. */
  relayDomain: Loaded<string>;
  myInboxes: Loaded<InboxHealthFields[]>;
  /** Team inboxes the viewer reads. */
  memberships: Loaded<InboxHealthFields[]>;
  /** Every team inbox, for whoever manages them. */
  teamInboxes: Loaded<InboxHealthFields[]>;
  /** Sending: whether a sending account is ready. */
  sending: Loaded<{ ready: boolean }>;
  /** Setup steps this person chose to skip (kept in their browser). */
  skipped?: readonly SetupStepKey[];
}

export type SetupStepKey = 'receiving' | 'my_inbox' | 'team_inbox';

export const SETUP_STEP_WORDS: Record<SetupStepKey, { title: string; line: string; done: string }> = {
  receiving: {
    title: 'Give the app a mail address',
    line: 'Once for the company: a free Resend address in about 2 minutes, or your own domain. Every inbox forwards to it.',
    done: 'The app can receive mail.',
  },
  my_inbox: {
    title: 'Connect your inbox',
    line: 'Forward a copy of your own mail here. Your mail stays where it is, and we never get your password.',
    done: 'Your mail arrives here.',
  },
  team_inbox: {
    title: 'Add your first team inbox',
    line: 'An address the team shares, like support@. Choose who reads it and who sorts it.',
    done: 'Your team shares an inbox.',
  },
};

export interface SetupStep {
  key: SetupStepKey;
  done: boolean;
  skipped: boolean;
}

export type HealthProblem =
  | { key: 'receiving'; kind: 'not_set_up' | 'unknown' }
  | { key: 'sending'; kind: 'not_set_up' | 'unknown' }
  | { key: 'my_inbox'; kind: 'problem' }
  | { key: 'team_inbox'; kind: 'problem'; inboxId: string };

/**
 * The single next best step for this person, which the page leads with:
 * a read the checklist needs failed (retry it), the first-run checklist, a problem to fix, the welcome into the inbox
 * wizard, the first team inbox, or (blocked) who sets email up. null: all good.
 */
export type EmailHero = 'setup_error' | 'checklist' | 'fix_my_inbox' | 'fix_team_inbox' | 'fix_setup' | 'blocked' | 'connect_inbox' | 'first_team_inbox';

export interface EmailHomeState {
  /** Something the page decides from is still loading. */
  loading: boolean;
  /** null while unknown (loading, or a read failed). */
  receivingSetUp: boolean | null;
  myInbox: MyInboxState | null;
  /** How many team inboxes the viewer reads. */
  sharedRead: number;
  canManageInboxes: boolean;
  /** Sets up receiving, mail rules or sending. */
  canSetup: boolean;
  /**
   * Your email: hidden (nothing to read here), blocked (receiving is not set
   * up and they cannot do it), hero (nothing yet: start the inbox wizard),
   * list (their inboxes).
   */
  yourEmail: 'hidden' | 'blocked' | 'hero' | 'list';
  teamInboxes: boolean;
  /**
   * Mail setup: hidden, the first-run checklist, the one health line, or
   * error: a read the checklist ticks itself from failed, so it says that
   * (with Retry) rather than show steps as not done when they may be.
   */
  setup: 'hidden' | 'checklist' | 'health' | 'error';
  /** Which read failed, for the error's words: receiving's own, or another the checklist needs. */
  setupError: 'receiving' | 'setup' | null;
  /** The checklist's steps this viewer has (only what they may do). */
  steps: SetupStep[];
  /** The step to do now. */
  next: SetupStepKey | null;
  /** What needs a fix, worst first: drives the health line (open, broken row first). */
  problems: HealthProblem[];
  /** The one next best step; null while loading or when nothing waits. */
  hero: EmailHero | null;
}

export function emailHomeState(input: EmailHomeInput): EmailHomeState {
  const { viewer } = input;
  const skipped = new Set(input.skipped ?? []);
  const canSetup = viewer.receiving || viewer.mailRules || viewer.smtp;
  const reads: Loaded<unknown>[] = [
    viewer.receiving || viewer.myInbox || viewer.manageInboxes ? input.relayDomain : true,
    viewer.myInbox ? input.myInboxes : true,
    viewer.sharedYoureIn ? input.memberships : true,
    viewer.manageInboxes ? input.teamInboxes : true,
    viewer.smtp ? input.sending : true,
  ];
  const loading = reads.some((read) => read === undefined);

  const receivingSetUp = typeof input.relayDomain === 'string' ? input.relayDomain !== '' : null;

  const mine = viewer.myInbox ? input.myInboxes : null;
  const myInbox: MyInboxState | null = !mine ? null
    : mine.length === 0 ? 'none'
      : worst(mine.map(mailState));
  const sharedRead = viewer.sharedYoureIn && input.memberships ? input.memberships.length : 0;

  const steps: SetupStep[] = [];
  if (viewer.receiving) steps.push({ key: 'receiving', done: receivingSetUp === true, skipped: false });
  if (viewer.receiving && viewer.myInbox) steps.push({ key: 'my_inbox', done: myInbox !== null && myInbox !== 'none', skipped: skipped.has('my_inbox') });
  if (viewer.receiving && viewer.manageInboxes) {
    steps.push({ key: 'team_inbox', done: !!input.teamInboxes && input.teamInboxes.length > 0, skipped: skipped.has('team_inbox') });
  }
  const open = steps.filter((step) => !step.done && !step.skipped);
  // The checklist is for a first run, so it waits for the reads rather than flashing.
  const checklist = viewer.receiving && (loading || open.length > 0);
  const setupError: EmailHomeState['setupError'] = !checklist || loading ? null
    : input.relayDomain === null ? 'receiving'
      : (viewer.myInbox && input.myInboxes === null) || (viewer.manageInboxes && input.teamInboxes === null) ? 'setup'
        : null;
  const setup: EmailHomeState['setup'] = !canSetup ? 'hidden'
    : setupError ? 'error'
      : checklist ? 'checklist'
        : 'health';
  const next = setup === 'checklist' ? open[0]?.key ?? null : null;

  const readsMail = viewer.myInbox || viewer.sharedYoureIn;
  const checklistHasInbox = setup === 'checklist' && open.some((step) => step.key === 'my_inbox');
  const yourEmail: EmailHomeState['yourEmail'] = !readsMail ? 'hidden'
    : loading ? 'list'
      // Nothing to read, and nothing they can start until someone sets up receiving.
      : receivingSetUp === false && sharedRead === 0 && (myInbox === 'none' || myInbox === null) && !viewer.receiving ? 'blocked'
        // Nothing yet: a welcome that starts the inbox wizard (the checklist says it instead while it shows).
        : viewer.myInbox && myInbox === 'none' && sharedRead === 0 && receivingSetUp !== false && !checklistHasInbox ? 'hero'
          : 'list';

  const problems: HealthProblem[] = [];
  if (viewer.receiving) {
    if (input.relayDomain === null) problems.push({ key: 'receiving', kind: 'unknown' });
    else if (input.relayDomain === '') problems.push({ key: 'receiving', kind: 'not_set_up' });
  }
  if (viewer.smtp) {
    if (input.sending === null) problems.push({ key: 'sending', kind: 'unknown' });
    else if (input.sending && !input.sending.ready) problems.push({ key: 'sending', kind: 'not_set_up' });
  }
  if (myInbox === 'problem') problems.push({ key: 'my_inbox', kind: 'problem' });
  if (viewer.manageInboxes && input.teamInboxes) {
    for (const inbox of input.teamInboxes) if (mailState(inbox) === 'problem') problems.push({ key: 'team_inbox', kind: 'problem', inboxId: inbox.id });
  }

  const hero: EmailHero | null = loading ? null
    : setup === 'error' ? 'setup_error'
      : setup === 'checklist' ? 'checklist'
      : problems.some((p) => p.key === 'my_inbox') ? 'fix_my_inbox'
        : problems.some((p) => p.key === 'team_inbox') ? 'fix_team_inbox'
          : problems.some((p) => p.key === 'receiving' || p.key === 'sending') ? 'fix_setup'
            : yourEmail === 'blocked' ? 'blocked'
              // Whoever runs team inboxes starts the team's first one before their own.
              : viewer.manageInboxes && receivingSetUp === true && input.teamInboxes?.length === 0 ? 'first_team_inbox'
                : yourEmail === 'hero' ? 'connect_inbox'
                  : null;

  return {
    hero,
    loading,
    receivingSetUp,
    myInbox,
    sharedRead,
    canManageInboxes: viewer.manageInboxes,
    canSetup,
    // Only one welcome on the page: the inbox one shows big only when it is the next step.
    yourEmail: yourEmail === 'hero' && hero !== 'connect_inbox' ? 'list' : yourEmail,
    teamInboxes: viewer.manageInboxes,
    setup,
    setupError,
    steps,
    next,
    problems,
  };
}

const SEVERITY: Record<MailState, number> = { problem: 3, waiting: 2, off: 1, receiving: 0 };

/** The worst of several inboxes' states (a person with more than one address). */
function worst(states: MailState[]): MailState {
  return states.reduce((a, b) => (SEVERITY[b] > SEVERITY[a] ? b : a), 'receiving' as MailState);
}

/** Pill words and tone for a mail state, the same on every row. */
export const MAIL_STATE_PILL: Record<MailState, { label: string; tone: 'good' | 'waiting' | 'problem' | 'neutral' }> = {
  receiving: { label: 'Receiving', tone: 'good' },
  waiting: { label: 'No mail yet', tone: 'waiting' },
  problem: { label: 'Problem', tone: 'problem' },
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

/** Gmail's forwarding confirmation code, from its email's subject ("(#123456789) Gmail Forwarding Confirmation ..."). */
export function gmailConfirmationCode(subject: string): string | null {
  if (!/forwarding confirmation/i.test(subject)) return null;
  return subject.match(/#\s?(\d{6,12})/)?.[1] ?? null;
}
