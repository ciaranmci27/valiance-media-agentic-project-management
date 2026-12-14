'use client';

import { useState, type ReactNode } from 'react';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { SubNav } from '@/components/ui/Tabs';
import { configuredRelay, forwardingAddress, isExampleDomain } from '@/lib/communications/email/relay';
import { gmailForwarding } from '@/lib/email-home';
import { resolveLogo } from '@/lib/logos';

/**
 * Where to turn forwarding on, by the mail host people use (one tab each).
 * The guides' overview of it: the wizard has the exact address to paste.
 * `personal`: one person's own mailbox; otherwise a team address.
 */

type PersonalHost = 'gmail' | 'workspace' | 'outlook' | 'icloud' | 'other';
type SharedHost = 'google' | 'microsoft' | 'other';

function Steps({ children }: { children: ReactNode }) {
  return <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed text-zinc-300 marker:text-zinc-500">{children}</ol>;
}

function Mono({ children }: { children: string }) {
  return <span className="break-words font-mono text-zinc-100">{children}</span>;
}

function HostTitle({ logo, children }: { logo: string; children: string }) {
  return (
    <p className="mb-3 flex items-center gap-2 text-sm font-medium text-white">
      {resolveLogo(logo) && <ProviderLogo provider={logo} size="sm" decorative />}
      {children}
    </p>
  );
}

function GmailInstructions({ target, workspace }: { target: ReactNode; workspace: boolean }) {
  return (
    <Steps>
      <li>In Gmail on a computer, open Settings, then See all settings. Choose Forwarding or Forwarding and POP/IMAP.</li>
      <li>Choose Add a forwarding address, paste {target} and click Next. Choose Proceed and OK if shown. {gmailForwarding.identity}</li>
      <li>{gmailForwarding.address}</li>
      <li>{gmailForwarding.finish}</li>
      {workspace && <li className="text-zinc-400">No forwarding option? Ask your Google Workspace admin whether forwarding is allowed.</li>}
    </Steps>
  );
}

function RelayPrerequisite() {
  return (
    <p className="text-sm leading-relaxed text-zinc-300">
      If your workspace has no relay domain yet, ask an Owner to set it up in Settings under Email, Receiving.
      Then copy the forwarding address from the inbox you’re connecting.
    </p>
  );
}

export function PersonalForwardingTabs({ forwardTo, relayDomain }: {
  relayDomain?: string;
  /** The person's private forwarding address, once they have one. */
  forwardTo?: string | null;
}) {
  const [host, setHost] = useState<PersonalHost>('gmail');
  const destination = forwardingAddress(forwardTo);
  const target = destination ? <Mono>{destination}</Mono> : 'your private forwarding address';
  return (
    <div className="space-y-4">
      {!destination && !configuredRelay(relayDomain ?? '') && <RelayPrerequisite />}
      <div className="-mx-1 overflow-x-auto px-1">
      <SubNav<PersonalHost>
        label="Where your email lives"
        active={host}
        onChange={setHost}
        items={[
          { key: 'gmail', label: 'Gmail' },
          { key: 'workspace', label: 'Work Gmail' },
          { key: 'outlook', label: 'Outlook' },
          { key: 'icloud', label: 'iCloud' },
          { key: 'other', label: 'Other' },
        ]}
      />
      </div>
      <div className="rounded-lg bg-white/[0.03] p-4 ring-1 ring-inset ring-white/[0.06]">
        {(host === 'gmail' || host === 'workspace') && (
          <>
            <HostTitle logo={host === 'gmail' ? 'gmail' : 'google'}>{host === 'gmail' ? 'In Gmail' : 'Gmail at work (Google Workspace)'}</HostTitle>
            <GmailInstructions target={target} workspace={host === 'workspace'} />
          </>
        )}
        {host === 'outlook' && (
          <>
            <HostTitle logo="outlook">In Outlook</HostTitle>
            <Steps>
              <li>Open Outlook on the web, then Settings, Mail, Forwarding.</li>
              <li>Turn on Enable forwarding and paste {target}.</li>
              <li>Tick Keep a copy of forwarded messages, then Save.</li>
              <li className="text-zinc-400">No Forwarding option? Your company may block it: ask whoever runs your email to allow it for you.</li>
            </Steps>
          </>
        )}
        {host === 'icloud' && (
          <>
            <HostTitle logo="icloud">In iCloud Mail</HostTitle>
            <Steps>
              <li>In iCloud Mail on the web, open Settings, then Forwarding.</li>
              <li>Turn on forwarding and paste {target}.</li>
              <li>Leave deleting messages after forwarding off, so iCloud keeps its copy. Save.</li>
            </Steps>
          </>
        )}
        {host === 'other' && (
          <>
            <HostTitle logo="other">Any other email</HostTitle>
            <Steps>
              <li>Find Forwarding in your email&apos;s settings (some call it Redirect or Auto-forward).</li>
              <li>Forward to {target}, and keep a copy if it asks.</li>
              <li>Save. Mail that arrives from now on comes to the app too.</li>
            </Steps>
          </>
        )}
      </div>
    </div>
  );
}

export function SharedForwardingTabs({ example: address }: { example: string }) {
  const example = isExampleDomain(address.split('@')[1] ?? '') ? 'your team address' : address;
  const [host, setHost] = useState<SharedHost>('google');
  return (
    <div className="space-y-4">
      <RelayPrerequisite />
      <div className="-mx-1 overflow-x-auto px-1">
      <SubNav<SharedHost>
        label="Where your team address lives"
        active={host}
        onChange={setHost}
        items={[
          { key: 'google', label: 'Google Workspace' },
          { key: 'microsoft', label: 'Microsoft 365' },
          { key: 'other', label: 'Other' },
        ]}
      />
      </div>
      <div className="rounded-lg bg-white/[0.03] p-4 ring-1 ring-inset ring-white/[0.06]">
        {host === 'google' && (
          <>
            <HostTitle logo="google">If the team address is a Google Group</HostTitle>
            <Steps>
              <li>In Google Groups, open the group for <Mono>{example}</Mono>.</li>
              <li>Add the inbox&apos;s forwarding address as a member of the group, like a teammate.</li>
              <li>Send a test email to the group. You can skip the Gmail steps below.</li>
            </Steps>
            <div className="mt-4">
              <HostTitle logo="gmail">If the team address has its own Gmail mailbox</HostTitle>
              <p className="mb-2 text-sm text-zinc-300">Sign in as <Mono>{example}</Mono>.</p>
              <GmailInstructions target="the team inbox’s forwarding address" workspace />
            </div>
          </>
        )}
        {host === 'microsoft' && (
          <>
            <HostTitle logo="microsoft">Microsoft 365</HostTitle>
            <Steps>
              <li>In the Exchange admin center, open the shared mailbox or group for <Mono>{example}</Mono>.</li>
              <li>Under Mail flow settings, forward to the inbox&apos;s forwarding address and keep a copy.</li>
              <li className="text-zinc-400">Forwarding blocked? Allow automatic forwarding in the outbound spam policy.</li>
            </Steps>
          </>
        )}
        {host === 'other' && (
          <>
            <HostTitle logo="other">Any other mail host</HostTitle>
            <Steps>
              <li>Find Forwarders at your mail host (some call it Aliases or Redirects).</li>
              <li>Forward <Mono>{example}</Mono> to the inbox&apos;s forwarding address, keeping a copy.</li>
              <li>Save. Mail sent from now on comes to the app too.</li>
            </Steps>
          </>
        )}
      </div>
    </div>
  );
}
