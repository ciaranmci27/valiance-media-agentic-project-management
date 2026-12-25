'use client';

import { configuredRelay } from '@/lib/communications/email/relay';
import { useId, useState, type ReactNode } from 'react';
import { AtSign, ChevronDown, Filter, MailOpen, Send, Server } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Pill } from '@/components/ui/Pill';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { ActionRow, LinkRow, RowList, plural, type Read } from '@/components/settings/email/overview-rows';
import { MAIL_STATE_PILL, type HealthProblem } from '@/lib/email-home';
import { formatAgo } from '@/lib/time-format';
import type { YourAddressList } from '@/lib/communications/inbox-types';
import type { InboxSenderRule } from '@/lib/communications/inbox-rules';
import type { SmtpAccountSafe } from '@/lib/email/types';

/**
 * Settings > Email, for whoever sets up mail (inbound_email.setup and
 * smtp.manage, Owners by default): one line while everything works, with
 * Manage opening the pages behind it (Receiving, Sending, Mail rules,
 * Your addresses). When a part is not set up or failed to load, the
 * card starts open with that part first and a Fix (or Set up) button.
 */

export interface SmtpState {
  accounts: SmtpAccountSafe[];
  encryptionConfigured: boolean;
}

/** false: this person does not see that part. */
type Part<T> = Read<T> | false;

interface SetupRow {
  key: string;
  href: string;
  icon: ReactNode;
  title: string;
  /** Its line: what it does now, or what is wrong. */
  meta: ReactNode;
  /** Not set up, or could not be checked. */
  broken: boolean;
  /** The button on a broken row. */
  fix?: string;
  /** Its part of the one-line summary while it works. */
  summary?: string;
}

export function receivingSetupRow(relay: Read<string>, lastMailAt: string | null = null): SetupRow {
  const row = { key: 'receiving', href: EMAIL_PAGES.receiving, icon: <MailOpen />, title: 'Receiving' };
  if (relay === undefined) return { ...row, meta: 'Checking', broken: false };
  if (relay === null) return { ...row, meta: "We couldn't check that the app can receive mail.", broken: true, fix: 'Fix' };
  const domain = configuredRelay(relay);
  if (!domain) {
    return { ...row, meta: 'Set up a relay domain first to get forwarding instructions for each inbox.', broken: true, fix: 'Set up relay domain' };
  }
  if (lastMailAt) {
    return { ...row, meta: <span className="wrap-anywhere">Mail is arriving through {domain}. Last email {formatAgo(lastMailAt, { midSentence: true })}.</span>, broken: false, summary: `Receiving through ${domain}` };
  }
  return { ...row, meta: <span className="wrap-anywhere">Domain saved: {domain}. No email has reached your inboxes yet. Send a test to one of them, or open this to check the setup.</span>, broken: false, summary: `Domain saved: ${domain}` };
}

export function MailSetupCard({ problems, lastMailAt, relay, smtp, rules, addresses }: {
  /** What needs a fix (emailHomeState): those rows come first, with a Fix button, and the card starts open. */
  problems: HealthProblem[];
  /** When mail last arrived (emailHomeState): delivery works. */
  lastMailAt: string | null;
  relay: Part<string>;
  smtp: Part<SmtpState>;
  /** 'demo': rules are off in demo mode. */
  rules: Part<InboxSenderRule[]> | 'demo';
  addresses: Part<YourAddressList>;
}) {
  const bodyId = useId();
  /** null until the person opens or closes it; until then it follows whether anything needs fixing. */
  const [choice, setChoice] = useState<boolean | null>(null);

  const problem = (key: HealthProblem['key']) => problems.some((p) => p.key === key);
  const rows: SetupRow[] = [];
  if (relay !== false) rows.push(receivingSetupRow(relay, lastMailAt));
  if (smtp !== false) {
    const main = smtp ? smtp.accounts.find((account) => account.is_default) ?? smtp.accounts[0] : undefined;
    const others = smtp ? smtp.accounts.length - 1 : 0;
    rows.push(smtp === undefined
      ? { key: 'sending', href: EMAIL_PAGES.sending, icon: <Send />, title: 'Sending', meta: 'Checking', broken: false }
      : smtp === null
        ? { key: 'sending', href: EMAIL_PAGES.sending, icon: <Send />, title: 'Sending', meta: 'Could not check sending', broken: problem('sending'), fix: 'Check' }
        : !smtp.encryptionConfigured || !main
          ? { key: 'sending', href: EMAIL_PAGES.sending, icon: <Send />, title: 'Sending', meta: 'Not set up yet. Invoices, the client portal and notifications need it to send email.', broken: problem('sending'), fix: 'Set up sending' }
          : {
            key: 'sending', href: EMAIL_PAGES.sending, icon: <Send />, title: 'Sending', broken: false, summary: `Sending from ${main.from_email}`,
            meta: <span className="break-all">Invoices, portal and notification email from {main.from_email}{others > 0 ? ` and ${plural(others, 'other account', 'other accounts')}` : ''}</span>,
          });
  }
  if (rules !== false) {
    const on = Array.isArray(rules) ? rules.filter((rule) => !rule.disabled_at).length : 0;
    const off = Array.isArray(rules) ? rules.length - on : 0;
    rows.push(rules === 'demo'
      ? { key: 'rules', href: EMAIL_PAGES.rules, icon: <Filter />, title: 'Mail rules', meta: 'Off in demo mode', broken: false }
      : rules === undefined
        ? { key: 'rules', href: EMAIL_PAGES.rules, icon: <Filter />, title: 'Mail rules', meta: 'Checking', broken: false }
        : rules === null
          ? { key: 'rules', href: EMAIL_PAGES.rules, icon: <Filter />, title: 'Mail rules', meta: 'Could not load the rules', broken: true, fix: 'Check' }
          : {
            key: 'rules', href: EMAIL_PAGES.rules, icon: <Filter />, title: 'Mail rules', broken: false,
            meta: rules.length === 0 ? 'No rules yet. They are made as you sort mail.' : off > 0 ? `${plural(on, 'rule', 'rules')} on, ${off} off` : `${plural(on, 'rule', 'rules')} on`,
            summary: plural(on, 'mail rule', 'mail rules'),
          });
  }
  if (addresses !== false) {
    const total = addresses ? addresses.addresses.length : 0;
    const domains = addresses ? addresses.domains.length : 0;
    rows.push({
      key: 'addresses', href: EMAIL_PAGES.addresses, icon: <AtSign />, title: 'Your addresses', broken: addresses === null,
      meta: addresses === undefined ? 'Checking' : addresses === null ? 'Could not load the addresses'
        : total === 0 ? 'No addresses yet. Add the addresses mail comes in on.'
          : [plural(total, 'address', 'addresses'), ...(domains > 0 ? [plural(domains, 'domain', 'domains')] : [])].join(', '),
    });
  }

  const checking = rows.some((row) => row.meta === 'Checking');
  const broken = rows.filter((row) => row.broken);
  const open = choice ?? broken.length > 0;
  // Broken first, in their own order; then the rest.
  const ordered = [...broken, ...rows.filter((row) => !row.broken)];
  const summary = rows.map((row) => row.summary).filter(Boolean).join(' · ');

  const state = rules === 'demo' ? <Pill tone="neutral">Preview</Pill>
    : checking ? null
    : broken.length > 0 ? <Pill tone="problem" dot>Needs a fix</Pill>
    : problem('my_inbox') || problem('team_inbox') ? <Pill tone="waiting" dot>Check inboxes</Pill>
    : relay !== false && !lastMailAt ? <Pill tone="waiting" dot>{MAIL_STATE_PILL.waiting.label}</Pill>
    : relay !== false ? <Pill tone="good" dot>Working</Pill> : <Pill tone="neutral" dot>Configured</Pill>;

  const description = checking ? 'Checking'
    : broken.length > 0 ? `${broken.map((row) => row.title).join(' and ')} ${broken.length === 1 ? 'needs' : 'need'} a look.`
      : summary || 'How mail reaches the app and how the app sends it.';

  return (
    <Card title="Mail setup" icon={<Server />} id="mail-setup" afterTitle={state}
      description={<span className="break-all">{description}</span>}
      action={(
        <Button size="sm" variant="ghost" aria-expanded={open} aria-controls={bodyId} onClick={() => setChoice(!open)}
          icon={<ChevronDown size={14} aria-hidden="true" className={`transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} />}>
          {open ? 'Hide' : 'Manage'}
        </Button>
      )}
      bodyClassName={open ? undefined : 'p-0'}>
      <div id={bodyId} hidden={!open}>
        {open && (
          <RowList label="Mail setup">
            {ordered.map((row, index) => (row.broken ? (
              <ActionRow key={row.key} icon={row.icon} title={row.title} meta={row.meta}
                actions={<Button size="sm" variant={index === 0 ? 'primary' : 'secondary'} href={row.href}>{row.fix ?? 'Fix'}</Button>} />
            ) : (
              <LinkRow key={row.key} href={row.href} icon={row.icon} title={row.title} meta={row.meta} />
            )))}
          </RowList>
        )}
      </div>
    </Card>
  );
}
