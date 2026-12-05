'use client';

import { useState, type ReactNode } from 'react';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { SubNav } from '@/components/ui/Tabs';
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

export function PersonalForwardingTabs({ forwardTo }: {
  /** The person's private forwarding address, once they have one. */
  forwardTo?: string | null;
}) {
  const [host, setHost] = useState<PersonalHost>('gmail');
  const target = forwardTo ? <Mono>{forwardTo}</Mono> : 'your private forwarding address';
  return (
    <div className="space-y-4">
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
        {host === 'gmail' && (
          <>
            <HostTitle logo="gmail">In Gmail</HostTitle>
            <Steps>
              <li>Open Settings, then See all settings, then Forwarding and POP/IMAP.</li>
              <li>Choose Add a forwarding address and paste {target}.</li>
              <li>Gmail sends a confirmation code. It shows in the setup wizard (or your Inbox); paste it into Gmail&apos;s Verify box.</li>
              <li>Pick Forward a copy of incoming mail and keep Gmail&apos;s copy in the inbox. Save.</li>
            </Steps>
          </>
        )}
        {host === 'workspace' && (
          <>
            <HostTitle logo="google">Gmail at work (Google Workspace)</HostTitle>
            <Steps>
              <li>The same steps as Gmail: Settings, Forwarding and POP/IMAP, Add a forwarding address.</li>
              <li>Paste {target}.</li>
              <li>Gmail sends a confirmation code. It shows in the setup wizard (or your Inbox); paste it into Gmail&apos;s Verify box.</li>
              <li>Pick Forward a copy of incoming mail and keep Gmail&apos;s copy in the inbox. Save.</li>
              <li className="text-zinc-400">No forwarding option? Your company turned it off. Ask whoever runs your email to allow forwarding for you.</li>
            </Steps>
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

export function SharedForwardingTabs({ example }: { example: string }) {
  const [host, setHost] = useState<SharedHost>('google');
  return (
    <div className="space-y-4">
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
            <HostTitle logo="google">A Google Group</HostTitle>
            <Steps>
              <li>In Google Groups, open the group for <Mono>{example}</Mono>.</li>
              <li>Add the inbox&apos;s forwarding address as a member of the group, like a teammate.</li>
              <li>That&apos;s it. Everyone in the group still gets every email; the app gets a copy too.</li>
            </Steps>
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
