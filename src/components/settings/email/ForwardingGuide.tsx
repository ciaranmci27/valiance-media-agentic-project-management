'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ChevronRight, Globe, MailOpen, Send } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { StepNumber } from '@/components/ui/StepNumber';
import { Pill } from '@/components/ui/Pill';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { ChoiceCard, ChoiceGroup } from '@/components/ui/Stepper';
import { CopyValueButton, relativeTime } from '@/components/settings/EmailConnectChecklist';
import { mailState } from '@/lib/email-home';
import { currentError } from '@/components/settings/email/inbox-status';
import { forwardingAddress } from '@/lib/communications/email/relay';
import { useDemo } from '@/lib/demo-context';
import { useApp } from '@/lib/store';
import { receivingHref } from '@/components/settings/email/email-links';
import { inboxClient, inboxSettingsClient } from '@/lib/communications/inbox-client';
import { MAIL_HOST_WORDS, gmailConfirmationCode, gmailForwarding, mailHostFromAddress, mailHostFromMx, type MailHost } from '@/lib/email-home';
import type { InboxSettings } from '@/lib/communications/inbox-types';

/**
 * The guided part every email wizard shares: one address to copy, how to
 * forward mail to it at the mail host people actually use (tabs), and a live
 * line that flips from "Waiting for the first email" to "Receiving" the
 * moment mail arrives, with a test send that proves it.
 */

export function RelayPreviewNotice() {
  return (
    <div className="mb-5 rounded-lg bg-white/[0.04] px-4 py-3 text-sm leading-relaxed text-zinc-300">
      <p className="font-medium text-white">Preview only</p>
      <p className="mt-1">An Owner must set up the relay domain first. In your workspace, open Settings, then Email, then Receiving. This demo cannot receive mail.</p>
    </div>
  );
}

/** An address to copy, set apart so it reads as the one thing to take away. */
export function CopyAddress({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg bg-white/[0.04] px-3.5 py-2.5 ring-1 ring-inset ring-white/[0.06]">
      <div className="min-w-0">
        <p className="text-xs text-zinc-400">{label}</p>
        <p className="mt-0.5 break-all font-mono text-sm text-white">{value}</p>
      </div>
      <CopyValueButton value={value} label={`Copy ${value}`} />
    </div>
  );
}

/** One place to click, as the mail host names it, in order: a small picture of where to go. */
function ClickPath({ parts }: { parts: string[] }) {
  return (
    <ol aria-label="Where to click" className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
      {parts.map((part, i) => (
        <li key={`${part}-${i}`} className="flex items-center gap-1.5">
          {i > 0 && <ChevronRight size={12} className="text-zinc-500" aria-hidden="true" />}
          <span className={`rounded-md px-2 py-1 ring-1 ring-inset ${i === parts.length - 1 ? 'bg-brand-500/[0.14] text-brand-200 ring-brand-500/30' : 'bg-white/[0.04] text-zinc-300 ring-white/[0.08]'}`}>{part}</span>
        </li>
      ))}
    </ol>
  );
}

/** The mail host's own field, filled in: what to paste where. */
function FieldMock({ label, value }: { label: string; value: string }) {
  return (
    <div className="mt-2 max-w-md rounded-lg bg-white/[0.03] p-2.5 ring-1 ring-inset ring-white/[0.08]">
      <p className="text-[11px] text-zinc-400">{label}</p>
      <div className="mt-1 flex items-center gap-2 rounded-md bg-white/[0.04] px-2.5 py-1.5 ring-1 ring-inset ring-white/[0.08]">
        <span className="min-w-0 flex-1 break-all font-mono text-xs text-zinc-100">{value}</span>
        <CopyValueButton value={value} label={`Copy ${value}`} />
      </div>
    </div>
  );
}

function Code({ children }: { children: string }) {
  return children.includes('@') ? <span className="break-all font-mono text-zinc-100">{children}</span> : <>{children}</>;
}

interface GuideStep {
  title: string;
  body?: ReactNode;
  path?: string[];
  field?: { label: string; value: string };
  /** Gmail's confirmation code, shown live when it arrives. */
  code?: boolean;
  /** A quieter line under the step (a fallback). */
  note?: ReactNode;
}

const POLL_MS = 8_000;
const GIVE_UP_MS = 3 * 60_000;

/** Only forwarding confirmations can supply a code here. Google handles
 * account verification separately. Never make someone wait for a code. */
function GmailCode({ inboxId, receiving = false }: { inboxId?: string; receiving?: boolean }) {
  const { isDemoMode } = useDemo();
  const client = useMemo(() => inboxClient(isDemoMode), [isDemoMode]);
  const [code, setCode] = useState<{ code: string; threadId: string } | null>(null);
  const [stopped, setStopped] = useState<'not_reader' | 'timed_out' | null>(null);
  const looking = !!inboxId && !code && !receiving && !stopped;
  useEffect(() => {
    if (!looking) return;
    let cancelled = false;
    const startedAt = Date.now();
    const look = () => {
      if (Date.now() - startedAt > GIVE_UP_MS) { setStopped('timed_out'); return; }
      if (document.visibilityState !== 'visible') return;
      client.listThreads({ inboxId: inboxId!, projectId: null, tab: 'everything', search: 'Forwarding Confirmation', limit: 5, offset: 0 }).then((list) => {
        if (cancelled) return;
        for (const thread of list.threads) {
          const found = gmailConfirmationCode(thread.subject);
          if (found) { setCode({ code: found, threadId: thread.id }); return; }
        }
      }, (error: unknown) => {
        // Not one of its readers: no amount of looking will show it.
        if (!cancelled && (error as { status?: number }).status === 403) setStopped('not_reader');
        // Anything else looks again on the next tick.
      });
    };
    look();
    const timer = setInterval(look, POLL_MS);
    return () => { cancelled = true; clearInterval(timer); };
  }, [client, inboxId, looking]);

  if (code) {
    return (
      <div className="mt-2 flex max-w-md flex-wrap items-center gap-3 rounded-lg bg-emerald-500/[0.08] p-3 ring-1 ring-inset ring-emerald-500/25" aria-live="polite">
        <ProviderLogo provider="gmail" size="sm" decorative badge="done" />
        <div className="min-w-0 flex-1">
          <p className="text-xs text-zinc-300">Forwarding code for Gmail’s Verify box</p>
          <p className="mt-0.5 font-mono text-lg tracking-wider text-white">{code.code}</p>
        </div>
        <CopyValueButton value={code.code} label={`Copy ${code.code}`} />
      </div>
    );
  }
  return (
    <div className="mt-2 flex max-w-md items-center gap-3 rounded-lg bg-white/[0.03] p-3 ring-1 ring-inset ring-white/[0.08]" aria-live="polite">
      <ProviderLogo provider="gmail" size="sm" decorative />
      <p className="min-w-0 flex-1 text-xs text-zinc-400">
        {stopped === 'not_reader'
          ? 'If Gmail requests confirmation, ask someone who can read this inbox to check for the forwarding message.'
          : <>Need the confirmation message? <a href={inboxId ? `/inbox?inbox=${encodeURIComponent(inboxId)}` : '/inbox'} target="_blank" rel="noreferrer" className="rounded text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Open the Inbox</a> and look for Gmail Forwarding Confirmation.</>}
      </p>
    </div>
  );
}

function gmailSteps(publicAddress: string, relay: string, workspace: boolean): GuideStep[] {
  return [
    {
      title: 'Open Gmail’s forwarding settings',
      body: <>On a computer, open Gmail for <Code>{publicAddress}</Code>. Under See all settings, choose Forwarding or Forwarding and POP/IMAP.</>,
      path: ['Settings', 'See all settings', 'Forwarding'],
    },
    {
      title: 'Add the app’s address',
      body: <>Click Add a forwarding address, paste the inbox’s forwarding address and click Next. Choose Proceed and OK if shown. {gmailForwarding.identity}</>,
      field: { label: 'Forwarding address', value: relay },
      note: workspace ? 'No forwarding option? Ask your Google Workspace admin whether forwarding is allowed.' : undefined,
    },
    {
      title: 'Confirm the address if asked',
      body: gmailForwarding.address,
      code: true,
    },
    {
      title: 'Turn on forwarding',
      body: <>Refresh Gmail settings. Choose “Forward a copy of incoming mail to” and select <Code>{relay}</Code>. Keep Gmail’s copy in your inbox and click Save Changes.</>,
      path: ['Forward a copy of incoming mail to', 'Keep Gmail’s copy in the Inbox', 'Save Changes'],
    },
  ];
}

function stepsFor(host: MailHost, publicAddress: string, relay: string, personal: boolean): GuideStep[] {
  if (host === 'gmail') return gmailSteps(publicAddress, relay, false);
  if (host === 'google-workspace') {
    if (personal) return gmailSteps(publicAddress, relay, true);
    return [
      {
        title: 'If this address is a Google Group',
        body: <>Open the group for <Code>{publicAddress}</Code> in Google Groups. Add the inbox’s forwarding address as a member, then send a test email to the group. Skip the Gmail steps.</>,
        path: ['groups.google.com', 'Your group', 'Members', 'Add members'],
        field: { label: 'Group members', value: relay },
      },
      {
        title: 'If this address has its own Gmail mailbox',
        body: <>Open Gmail for <Code>{publicAddress}</Code>. Open Forwarding or Forwarding and POP/IMAP and add the app’s address. {gmailForwarding.identity}</>,
        path: ['Settings', 'See all settings', 'Forwarding', 'Add a forwarding address'],
        field: { label: 'Forwarding address', value: relay },
      },
      {
        title: 'Finish in Gmail if you use a mailbox',
        body: gmailForwarding.address,
        code: true,
        note: gmailForwarding.finish,
      },
    ];
  }
  if (host === 'microsoft') {
    if (!personal) {
      return [
        {
          title: 'Open the shared mailbox in the Microsoft 365 admin center',
          body: <>An admin opens admin.microsoft.com, then Teams &amp; groups, Shared mailboxes, and picks <Code>{publicAddress}</Code>.</>,
          path: ['admin.microsoft.com', 'Teams & groups', 'Shared mailboxes', publicAddress],
        },
        {
          title: 'Turn on email forwarding',
          body: 'Under Email forwarding, click Edit, turn on Forward all emails sent to this mailbox, paste the inbox’s forwarding address, and tick Keep a copy of forwarded email in this mailbox. Save.',
          path: ['Email forwarding', 'Edit', 'Forward all emails sent to this mailbox'],
          field: { label: 'Forwarding email address', value: relay },
          note: 'Mail never arrives? Microsoft 365 blocks automatic forwarding outside the company by default: in the Microsoft Defender portal, the outbound spam policy needs Automatic forwarding set to On.',
        },
      ];
    }
    return [
      { title: 'Open Outlook’s mail settings', body: <>Open Outlook on the web (outlook.com, or outlook.office.com for work mail) for <Code>{publicAddress}</Code>, then the gear at the top right.</>, path: ['Settings', 'Mail', 'Forwarding'] },
      {
        title: 'Turn on forwarding',
        body: 'Turn on Enable forwarding, paste the inbox’s forwarding address, tick Keep a copy of forwarded messages, and Save. Outlook needs no confirmation code.',
        path: ['Enable forwarding', 'Keep a copy of forwarded messages', 'Save'],
        field: { label: 'Forward my email to', value: relay },
        note: 'No Forwarding option, or it is greyed out? Use a rule instead: Settings, Mail, Rules, Add new rule, apply it to all messages, and forward to the inbox’s private forwarding address. If mail still doesn’t arrive, ask your email admin whether forwarding is allowed.',
      },
    ];
  }
  if (host === 'icloud') {
    return [
      { title: 'Open Forwarding in iCloud Mail', body: <>In iCloud Mail on the web (icloud.com/mail, for <Code>{publicAddress}</Code>), open Settings, then Forwarding.</>, path: ['iCloud Mail on the web', 'Settings', 'Forwarding'] },
      {
        title: 'Forward your email',
        body: 'Tick Forward my email to, paste the inbox’s forwarding address, leave Delete messages after forwarding unticked so iCloud keeps its copy, and click Done.',
        path: ['Forward my email to', 'Done'],
        field: { label: 'Forward my email to', value: relay },
      },
    ];
  }
  return [
    { title: 'Find forwarding at your mail host', body: 'Look in its settings for Forwarding. Some call it Forwarders, Aliases or Redirects.', path: ['Settings', 'Forwarding'] },
    {
      title: 'Forward a copy to the app',
      body: <>Forward <Code>{publicAddress}</Code> to its private forwarding address, keeping a copy if it offers to, and save. If it sends a confirmation email, it arrives here: open it in the Inbox and follow its link.</>,
      field: { label: 'Forward to', value: relay },
      note: <>Can&apos;t forward? Ask your email provider to add a forwarding rule or an alias that sends mail for <Code>{publicAddress}</Code> to <Code>{relay}</Code>.</>,
    },
  ];
}

/**
 * How to forward mail at the host people actually use: a logo for each one
 * (picked for them from their address, or their domain's mail records when
 * this person may look them up), then that host's own steps in its own
 * words, with where to click and what to paste. Forwarding only, for every
 * host: the app never asks for a password or mailbox access.
 * `personal`: one person's own mailbox; otherwise a team address.
 * `inboxId`: the inbox the mail goes to, so Gmail's code shows live.
 */
export function ForwardingGuide({ publicAddress, relayAddress, personal = false, inboxId, receiving = false }: {
  publicAddress: string;
  relayAddress: string;
  personal?: boolean;
  inboxId?: string;
  /** The inbox already gets mail: no waiting on Gmail's code. */
  receiving?: boolean;
}) {
  const { isDemoMode } = useDemo();
  const settings = useMemo(() => inboxSettingsClient(isDemoMode), [isDemoMode]);
  const fromAddress = mailHostFromAddress(publicAddress);
  const [host, setHost] = useState<MailHost | null>(fromAddress);
  const [guessed, setGuessed] = useState<'address' | 'mx' | null>(fromAddress ? 'address' : null);

  // A company domain: its MX records say where its mail lives (when this person may look them up).
  const domain = publicAddress.split('@')[1]?.trim().toLowerCase() ?? '';
  useEffect(() => {
    if (fromAddress || !domain || !forwardingAddress(publicAddress)) return;
    let cancelled = false;
    settings.mx(domain).then((status) => {
      const found = mailHostFromMx(status.records);
      if (!cancelled && found) { setHost((current) => current ?? found); setGuessed('mx'); }
    }, () => { /* They pick it themselves. */ });
    return () => { cancelled = true; };
  }, [settings, domain, fromAddress, publicAddress]);

  // A company domain puts the company hosts first; a free address its own host first.
  const order: MailHost[] = fromAddress ? ['gmail', 'microsoft', 'icloud', 'google-workspace', 'other'] : ['google-workspace', 'microsoft', 'gmail', 'icloud', 'other'];
  const destination = forwardingAddress(relayAddress);
  if (!destination && !isDemoMode) return null;
  const mailbox = forwardingAddress(publicAddress) ?? (personal ? 'your account' : 'the team mailbox');
  const steps = host ? stepsFor(host, mailbox, destination ?? 'your private forwarding address', personal) : [];
  const logo = host ? MAIL_HOST_WORDS[host].logo : null;

  return (
    <div className="space-y-6">
      <div>
        <p className="text-sm font-medium text-white">Where does {personal ? 'your' : 'this'} mail live?</p>
        {guessed && host && forwardingAddress(publicAddress) && (
          <p className="mt-1 text-xs text-zinc-400">{guessed === 'address' ? `Picked from ${publicAddress}.` : `Picked from ${domain}'s mail settings.`} Change it if that is wrong.</p>
        )}
        <ChoiceGroup label="Where this mail lives" className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
          {order.map((key, i) => (
            <ChoiceCard key={key} id={`mail-host-${key}`} selected={host === key} focusable={host === key || (host === null && i === 0)}
              onSelect={() => { setHost(key); setGuessed(null); }}
              icon={MAIL_HOST_WORDS[key].logo ? <ProviderLogo provider={MAIL_HOST_WORDS[key].logo as string} size="md" decorative /> : <Globe size={18} />}
              title={MAIL_HOST_WORDS[key].label} description={MAIL_HOST_WORDS[key].line} />
          ))}
        </ChoiceGroup>
      </div>

      {host && (
        <ol className="space-y-3" aria-label={`Forwarding at ${MAIL_HOST_WORDS[host].label}`}>
          {steps.map((step, i) => (
            <li key={step.title} className="animate-slideInUp rounded-xl bg-white/[0.02] p-4 ring-1 ring-inset ring-white/[0.06]">
              <div className="flex items-start gap-3">
                <StepNumber n={i + 1} />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium text-white">
                    {logo ? <ProviderLogo provider={logo} size="sm" decorative /> : <Globe size={14} className="text-zinc-400" aria-hidden="true" />}
                    {step.title}
                  </p>
                  {step.body && <p className="mt-1 text-sm leading-relaxed text-zinc-300">{step.body}</p>}
                  {step.path && <ClickPath parts={step.path} />}
                  {step.field && destination && <FieldMock label={step.field.label} value={step.field.value} />}
                  {step.code && destination && <GmailCode inboxId={inboxId} receiving={receiving} />}
                  {step.note && <p className="mt-2 text-xs leading-relaxed text-zinc-400">{step.note}</p>}
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

type LiveFields = Pick<InboxSettings, 'id' | 'enabled' | 'verified_at' | 'last_received_at' | 'last_error' | 'last_error_at' | 'verification_code'>;

/** Whether mail reaches this inbox yet. */
export function receivingState(inbox: LiveFields): 'receiving' | 'waiting' | 'error' | 'off' {
  const state = mailState({ id: inbox.id, enabled: inbox.enabled, last_received_at: inbox.last_received_at,
    verified_at: inbox.verified_at, last_error: inbox.last_error, last_error_at: inbox.last_error_at });
  return state === 'problem' ? 'error' : state;
}

/**
 * The live line: waiting is the next step (send a test), never a problem;
 * receiving leads with the relay's logo and a check; an error says the fix.
 */
export function ReceivingStatus({ inbox, testAddress }: { inbox: LiveFields; testAddress: string }) {
  const state = receivingState(inbox);
  // The code in the subject verifies the inbox even before a real email arrives.
  const mailto = `mailto:${testAddress}?subject=${encodeURIComponent(`Test ${inbox.verification_code}`)}`;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl bg-white/[0.03] p-4 ring-1 ring-inset ring-white/[0.06]" aria-live="polite">
      <ProviderLogo provider="resend" size="lg" tile decorative badge={state === 'receiving' ? 'done' : state === 'error' ? 'problem' : 'waiting'} />
      <div className="min-w-[12rem] flex-1">
        {state === 'receiving' && (
          <>
            <Pill tone="good" dot>Receiving</Pill>
            <p className="mt-1.5 text-sm text-zinc-300">
              {inbox.last_received_at ? `Mail arrived ${relativeTime(inbox.last_received_at)}. It works.` : 'Forwarding verified. No email yet.'}
            </p>
          </>
        )}
        {state === 'waiting' && (
          <>
            <Pill tone="waiting" dot>Waiting for the first email</Pill>
            <p className="mt-1.5 text-sm text-zinc-400">Send a test from any address. This turns green on its own when it arrives.</p>
          </>
        )}
        {state === 'error' && (
          <>
            <Pill tone="problem" dot>Mail is not arriving</Pill>
            <p className="mt-1.5 text-sm text-zinc-300">{currentError(inbox)}</p>
            <p className="mt-1 text-xs text-zinc-400">Check the forwarding points at the address above, then send another test.</p>
          </>
        )}
        {state === 'off' && (
          <>
            <Pill tone="neutral" dot>Off</Pill>
            <p className="mt-1.5 text-sm text-zinc-400">Mail sent to it is dropped, not queued. Turn it on to receive again.</p>
          </>
        )}
      </div>
      {state !== 'receiving' && state !== 'off' && (
        <Button href={mailto} variant="secondary" size="sm" icon={<Send size={14} aria-hidden="true" />}>Send a test email</Button>
      )}
    </div>
  );
}

/**
 * The line anyone but an Owner reads while email is off, in place of a setup
 * button: who turns it on, by name (the Settings cards, the Inbox, a wizard).
 */
export function useTurnOnLine(): string {
  const { team } = useApp();
  const owners = team.filter((m) => m.role === 'owner' && m.status !== 'suspended').map((m) => m.name);
  const ask = owners.length === 0 ? '' : owners.length === 1 ? owners[0] : `${owners.slice(0, -1).join(', ')} or ${owners[owners.length - 1]}`;
  return `Ask ${ask || 'an Owner'} to set up the relay domain in Settings, then Email, then Receiving. Then return here for your forwarding address.`;
}

/**
 * An inbox wizard's first step while email is off for the company: an Owner
 * turns it on here (the receiving setup, which comes back to this wizard when
 * done, `next`); anyone else reads who does.
 */
export function ReceivingNotReady({ canSetUp, next }: { canSetUp: boolean; next: string }) {
  const line = useTurnOnLine();
  return (
    <EmptyState icon={<MailOpen />} title={canSetUp ? 'Set up your relay domain first' : 'Your workspace needs a relay domain'}
      description={canSetUp
        ? 'Choose where your workspace receives mail. Then come back here for this inbox’s forwarding address and instructions.'
        : line}
      action={canSetUp ? <Button size="sm" href={receivingHref(next)}>Set up relay domain</Button> : undefined} />
  );
}
