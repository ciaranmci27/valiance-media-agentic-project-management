'use client';

import { useState, type ReactNode } from 'react';
import { Send } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { SubNav } from '@/components/ui/Tabs';
import { CopyValueButton, relativeTime } from '@/components/settings/EmailConnectChecklist';
import { currentError } from '@/components/settings/email/inbox-status';
import type { InboxSettings } from '@/lib/communications/inbox-types';

/**
 * The guided part every email wizard shares: one address to copy, how to
 * forward mail to it at the mail host people actually use (tabs), and a live
 * line that flips from "Waiting for the first email" to "Receiving" the
 * moment mail arrives, with a test send that proves it.
 */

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

type Host = 'google' | 'microsoft' | 'other';

function Steps({ children }: { children: ReactNode }) {
  return <ol className="mt-4 list-decimal space-y-2.5 pl-5 text-sm leading-relaxed text-zinc-300 marker:text-zinc-500">{children}</ol>;
}

function Code({ children }: { children: string }) {
  return <span className="break-all font-mono text-zinc-100">{children}</span>;
}

/**
 * How to forward mail at Google Workspace, Microsoft 365 or any other host.
 * `personal`: one person's own mailbox (Gmail, Outlook), never an admin console.
 */
export function ForwardingGuide({ publicAddress, relayAddress, personal = false }: {
  publicAddress: string;
  relayAddress: string;
  personal?: boolean;
}) {
  const [host, setHost] = useState<Host>('google');
  return (
    <div>
      <SubNav<Host>
        label="Where this mail lives"
        active={host}
        onChange={setHost}
        items={[
          { key: 'google', label: personal ? 'Gmail' : 'Google Workspace' },
          { key: 'microsoft', label: personal ? 'Outlook' : 'Microsoft 365' },
          { key: 'other', label: 'Other' },
        ]}
      />
      {host === 'google' && (
        <Steps>
          <li>Open Gmail signed in as <Code>{publicAddress}</Code>.</li>
          <li>Go to Settings, See all settings, then Forwarding and POP/IMAP, and choose Add a forwarding address.</li>
          <li>Paste <Code>{relayAddress}</Code> and confirm. Google sends a confirmation email: it arrives here, so this step turns green.</li>
          <li>Pick Forward a copy of incoming mail, keep Gmail&apos;s copy in the inbox, and Save changes.</li>
          {!personal && <li className="text-zinc-400">Is {publicAddress} a Google Group? Add <Code>{relayAddress}</Code> as a member of the group instead.</li>}
        </Steps>
      )}
      {host === 'microsoft' && (
        <Steps>
          <li>Open Outlook on the web signed in as <Code>{publicAddress}</Code>.</li>
          <li>Go to Settings, Mail, then Forwarding, and turn on Enable forwarding.</li>
          <li>Paste <Code>{relayAddress}</Code>, tick Keep a copy of forwarded messages, and Save.</li>
          {personal
            ? <li className="text-zinc-400">No Forwarding option? Your company may block it: ask whoever runs your email to allow forwarding for you.</li>
            : <li className="text-zinc-400">A shared mailbox, or forwarding blocked? In the Exchange admin center, open the mailbox, then Mail flow settings, and set forwarding there. Your admin may also need to allow automatic forwarding in the outbound spam policy.</li>}
        </Steps>
      )}
      {host === 'other' && (
        <Steps>
          <li>At your mail host, find Forwarders (some call it Aliases or Redirects).</li>
          <li>Forward <Code>{publicAddress}</Code> to <Code>{relayAddress}</Code>, keeping a copy if it offers to.</li>
          <li>Save. Mail sent from now on arrives here too.</li>
        </Steps>
      )}
    </div>
  );
}

type LiveFields = Pick<InboxSettings, 'enabled' | 'verified_at' | 'last_received_at' | 'last_error' | 'last_error_at' | 'verification_code'>;

/** Whether mail reaches this inbox yet. */
export function receivingState(inbox: LiveFields): 'receiving' | 'waiting' | 'error' | 'off' {
  if (!inbox.enabled) return 'off';
  if (inbox.last_received_at || inbox.verified_at) return currentError(inbox) ? 'error' : 'receiving';
  return currentError(inbox) ? 'error' : 'waiting';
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
              {inbox.last_received_at ? `Mail arrived ${relativeTime(inbox.last_received_at)}. It works.` : 'Verified. Mail sent to it from now on arrives here.'}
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
