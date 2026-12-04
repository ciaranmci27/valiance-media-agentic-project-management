'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AtSign, ChevronRight, Filter, Inbox, MailOpen, Plus, Send, Server, UserRound, Users, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Card, CardRow } from '@/components/ui/Card';
import { EMAIL_PAGES, settingsHrefForSection, useSettingsAccess } from '@/components/settings/settings-groups';
import { STATUS_DOT, worstStatus } from '@/components/settings/email/inbox-status';
import { SharedInboxesYoureIn } from '@/components/settings/email/SharedInboxesYoureIn';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { inboxClient, inboxSettingsClient } from '@/lib/communications/inbox-client';
import { OWNERS_READ_PERSONAL_LINE, type InboxSettingsList, type MyInboxList, type YourAddressList } from '@/lib/communications/inbox-types';
import type { InboxSenderRule } from '@/lib/communications/inbox-rules';
import type { SmtpAccountSafe } from '@/lib/email/types';

/**
 * Settings > Email, by role (every part a grantable permission):
 * - everyone: My inbox (connect your own) and the shared inboxes you're in;
 * - whoever manages shared inboxes (Owners and Admins): Shared inboxes, the
 *   personal inbox switch and your addresses;
 * - Owners: Mail server (receiving setup, mail rules and sending).
 * Each row links to its page with a live status line.
 */

/** A read that is loading (undefined), failed (null) or done. */
type Read<T> = T | null | undefined;

interface SmtpState {
  accounts: SmtpAccountSafe[];
  encryptionConfigured: boolean;
}

async function readSmtp(): Promise<SmtpState> {
  const response = await fetch('/api/smtp', { cache: 'no-store' });
  if (!response.ok) throw new Error('Could not load sending');
  const data = await response.json();
  return { accounts: data.accounts ?? [], encryptionConfigured: !!data.encryptionConfigured };
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function EmailOverview() {
  const router = useRouter();
  const { show } = useSettingsAccess();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const { team } = useApp();
  const settings = useMemo(() => inboxSettingsClient(isDemoMode), [isDemoMode]);
  const inbox = useMemo(() => inboxClient(isDemoMode), [isDemoMode]);
  const isOwner = access?.role === 'owner';

  const [inboxes, setInboxes] = useState<Read<InboxSettingsList>>(undefined);
  const [addresses, setAddresses] = useState<Read<YourAddressList>>(undefined);
  const [rules, setRules] = useState<Read<InboxSenderRule[]>>(undefined);
  const [smtp, setSmtp] = useState<Read<SmtpState>>(undefined);
  const [mine, setMine] = useState<Read<MyInboxList>>(undefined);
  const [relay, setRelay] = useState<Read<string>>(undefined);
  // The one fix a new install needs before any mail setup: shown once, in place of several load errors.
  const [setupError, setSetupError] = useState<string | null>(null);

  // Old links to a section (/settings/email#email-inboxes) open its page now.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    const target = id ? settingsHrefForSection(id) : null;
    if (target && target !== EMAIL_PAGES.overview) router.replace(`${target}${window.location.hash}`);
  }, [router]);

  useEffect(() => {
    let cancelled = false;
    const settle = <T,>(on: boolean, promise: () => Promise<T>, set: (value: T | null) => void) => {
      if (!on) return;
      promise().then((value) => { if (!cancelled) set(value); }, (error: unknown) => {
        if (cancelled) return;
        set(null);
        if (error instanceof Error && error.message.includes('not set up in Supabase')) setSetupError(error.message);
      });
    };
    settle(show.emailInboxes, () => settings.list(), setInboxes);
    settle(show.emailInboxes, () => settings.yourAddresses(), setAddresses);
    settle(show.mailRules && !isDemoMode, () => inbox.senderRules().then((data) => data.rules), setRules);
    settle(show.myInbox, () => settings.myInboxes(), setMine);
    settle(show.receiving, () => settings.relayDomain().then((data) => data.relay_domain), setRelay);
    settle(show.smtp, readSmtp, setSmtp);
    return () => { cancelled = true; };
  }, [show.emailInboxes, show.mailRules, show.myInbox, show.receiving, show.smtp, isDemoMode, settings, inbox]);

  // ─── Status lines ───────────────────────────────────────────────────────────

  const sharedLine = (): ReactNode => {
    if (inboxes === undefined) return 'Checking';
    if (inboxes === null) return 'Could not load the shared inboxes';
    const list = inboxes.inboxes;
    if (list.length === 0) return 'None yet. Make one for support@, billing@ or any team address.';
    const status = worstStatus(list);
    return (
      <>
        <span className="text-zinc-200">{plural(list.length, 'inbox', 'inboxes')}</span>
        <span aria-hidden="true" className={`inline-block h-2 w-2 flex-shrink-0 rounded-full ${STATUS_DOT[status.tone]}`} />
        <span className={status.tone === 'on' ? 'text-emerald-300' : status.tone === 'error' ? 'text-red-300' : undefined}>{status.text}</span>
      </>
    );
  };

  const mineLine = (): ReactNode => {
    if (mine === undefined) return 'Checking';
    if (mine === null) return 'Could not load your inbox';
    if (mine.inboxes.length === 0) return 'Not connected yet. It takes about two minutes.';
    const status = worstStatus(mine.inboxes);
    const address = mine.inboxes.length === 1 ? mine.inboxes[0].address : plural(mine.inboxes.length, 'address', 'addresses');
    const handler = mine.inboxes[0].handler_member_id ? team.find((m) => m.id === mine.inboxes[0].handler_member_id)?.name : null;
    return (
      <>
        <span className="text-zinc-200 break-all">{address}</span>
        <span aria-hidden="true" className={`inline-block h-2 w-2 flex-shrink-0 rounded-full ${STATUS_DOT[status.tone]}`} />
        <span className={status.tone === 'on' ? 'text-emerald-300' : status.tone === 'error' ? 'text-red-300' : undefined}>{status.text}</span>
        {handler && <span>{handler} sorts it</span>}
      </>
    );
  };

  const personalLine = (): ReactNode => {
    if (inboxes === undefined) return 'Checking';
    if (inboxes === null) return 'Could not load personal inboxes';
    const list = inboxes.personal ?? [];
    const who = list.length === 0 ? 'None connected yet' : plural(list.length, 'teammate connected one', 'teammates connected one');
    return `${who}. ${inboxes.owners_read_personal ? 'Owners can read them.' : 'Private to each owner.'}`;
  };

  const addressesLine = (): ReactNode => {
    if (addresses === undefined) return 'Checking';
    if (addresses === null) return 'Could not load your addresses';
    const total = addresses.addresses.length;
    const withProject = addresses.addresses.filter((row) => row.project_id).length;
    const domains = addresses.domains.length;
    return [
      total === 0 ? 'No addresses yet' : plural(total, 'address', 'addresses'),
      ...(total > 0 ? [`${withProject} with a project`] : []),
      ...(domains > 0 ? [plural(domains, 'domain', 'domains')] : []),
    ].join(', ');
  };

  const receivingLine = (): ReactNode => {
    if (relay === undefined) return 'Checking';
    if (relay === null) return 'Could not load receiving';
    if (!relay) return <span className="text-amber-300">Not set up yet. Do this first: every inbox needs it.</span>;
    return <><span className="text-zinc-200 break-all">Mail arrives on {relay}</span></>;
  };

  const rulesLine = (): ReactNode => {
    if (isDemoMode) return 'Off in demo mode';
    if (rules === undefined) return 'Checking';
    if (rules === null) return 'Could not load the rules';
    const on = rules.filter((rule) => !rule.disabled_at).length;
    const off = rules.length - on;
    if (rules.length === 0) return 'No rules yet. Rules are made as you sort mail.';
    return off > 0 ? `${plural(on, 'rule', 'rules')} on, ${off} off` : `${plural(on, 'rule', 'rules')} on`;
  };

  const sendingLine = (): ReactNode => {
    if (smtp === undefined) return 'Checking';
    if (smtp === null) return 'Could not load sending';
    if (!smtp.encryptionConfigured) return 'Not set up yet';
    if (smtp.accounts.length === 0) return 'No sending account yet';
    const main = smtp.accounts.find((account) => account.is_default) ?? smtp.accounts[0];
    const more = smtp.accounts.length - 1;
    return (
      <>
        <span>Invoices, portal and notification email from <span className="text-zinc-200 break-all">{main.from_email}</span></span>
        {more > 0 && <span>{`and ${plural(more, 'other account', 'other accounts')}`}</span>}
      </>
    );
  };

  const mailServer = show.receiving || show.mailRules || show.smtp;
  const myInboxNone = mine?.inboxes.length === 0;
  const added = isOwner ? inboxes?.added_by_update ?? 0 : 0;

  return (
    <div className="space-y-6">
      {setupError && (
        <p role="alert" className="rounded-lg bg-amber-500/[0.14] px-4 py-3 text-sm leading-relaxed text-amber-300">{setupError}</p>
      )}

      {(show.myInbox || show.sharedYoureIn) && (
        <CardRow className={show.myInbox && show.sharedYoureIn ? 'lg:grid-cols-2' : ''}>
          {show.myInbox && (
            <Card fill title="My inbox" icon={<UserRound />} id="my-inbox"
              description="Your own mailbox, forwarded here so you can sort mail with your work.">
              <ul className="rounded-lg border border-white/[0.08]">
                <Row href={EMAIL_PAGES.mine} icon={Inbox} title={myInboxNone ? 'Connect your own inbox' : 'Your inbox'} status={mineLine()} />
              </ul>
              {mine?.owners_read_personal && mine.inboxes.length > 0 && <p className="mt-3 text-xs text-zinc-400">{OWNERS_READ_PERSONAL_LINE}.</p>}
            </Card>
          )}
          {show.sharedYoureIn && <SharedInboxesYoureIn myId={access?.member_id ?? null} canManage={show.emailInboxes} isOwner={isOwner} />}
        </CardRow>
      )}

      {show.emailInboxes && (
        <Card title="Shared inboxes" icon={<Users />} id="manage-shared"
          description="Team addresses like support@. Like a group: you choose who is in each one, and only they read it."
          action={<Button size="sm" href={EMAIL_PAGES.newShared} icon={<Plus size={14} aria-hidden="true" />}>New shared inbox</Button>}>
          {added > 0 && (
            <p role="status" className="mb-3 rounded-lg bg-white/[0.03] px-4 py-3 text-sm text-zinc-300 ring-1 ring-inset ring-white/[0.06]">
              {added === 1 ? '1 person was' : `${added} people were`} added as members so nobody lost access; remove anyone who should not be here.{' '}
              <Link href={EMAIL_PAGES.handler} className="rounded text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Review members</Link>
            </p>
          )}
          <ul className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08]">
            <Row href={EMAIL_PAGES.handler} icon={Inbox} title="Shared inboxes" status={sharedLine()} />
            {show.personalInboxes && <Row href={EMAIL_PAGES.personal} icon={UserRound} title="Personal inboxes" status={personalLine()} />}
            <Row href={EMAIL_PAGES.addresses} icon={AtSign} title="Your addresses" status={addressesLine()} />
          </ul>
        </Card>
      )}

      {mailServer && (
        <Card title="Mail server" icon={<Server />} id="mail-server" description="How mail reaches the app and how the app sends it. Set up once, usually by an Owner.">
          <ul className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08]">
            {show.receiving && <Row href={EMAIL_PAGES.receiving} icon={MailOpen} title="Receiving" status={receivingLine()} />}
            {show.mailRules && <Row href={EMAIL_PAGES.rules} icon={Filter} title="Mail rules" status={rulesLine()} />}
            {show.smtp && <Row href={EMAIL_PAGES.sending} icon={Send} title="Sending" status={sendingLine()} />}
          </ul>
        </Card>
      )}
    </div>
  );
}

function Row({ href, icon: Icon, title, status }: { href: string; icon: LucideIcon; title: string; status: ReactNode }) {
  return (
    <li>
      <Link
        href={href}
        className="group flex items-center gap-3 rounded-lg px-4 py-3 transition-colors hover:bg-white/[0.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
      >
        <Icon size={18} className="flex-shrink-0 text-zinc-400" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-white">{title}</span>
          <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-400">{status}</span>
        </span>
        <ChevronRight size={16} className="flex-shrink-0 text-zinc-500 transition-colors group-hover:text-zinc-300" aria-hidden="true" />
      </Link>
    </li>
  );
}
