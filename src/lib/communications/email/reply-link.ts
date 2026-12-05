/**
 * "Reply in Gmail" or "Reply in Outlook" on an email in the Inbox thread: the
 * Inbox is read only, so a reply goes from the person's own mail, and this is
 * the link that takes them there. Pure and client-safe, so
 * scripts/verify-reply-link.ts checks it alone.
 *
 *  - Gmail (an @gmail.com inbox, or a company domain whose mail is at Google):
 *    on your own inbox, opens that exact email, found by its Message-ID header
 *    with Gmail's documented rfc822msgid: search operator. A team inbox's copy
 *    may not be in the reader's own Gmail, and a forward's Message-ID is the
 *    forward's, so those open a Gmail reply addressed to the sender instead.
 *  - Outlook (Outlook.com or Microsoft 365): Outlook on the web has no link
 *    that finds an email by its Message-ID, so it opens a reply already
 *    addressed to the sender with "Re: <subject>".
 *  - Anything else, and an email whose Message-ID was missing: a mailto: link
 *    with the same To and Subject plus In-Reply-To (RFC 6068), so a mail app
 *    that honors it keeps the reply in the conversation.
 */
import { mailHostFromAddress, type MailHost } from '@/lib/email-home';

export interface ReplyLink {
  label: string;
  href: string;
  /** A web mail page opens in a new tab; a mailto: link hands off to the mail app. */
  newTab: boolean;
}

export interface ReplyLinkInput {
  /** The inbox's own address: where the email arrived. */
  inboxAddress: string;
  /** Where that address's mail lives, as the server found it (null: not known). */
  mailHost?: MailHost | null;
  /** The Message-ID header without angle brackets, as stored. */
  internetMessageId?: string | null;
  subject: string;
  /** Who the reply goes to: the email's sender as people read it. */
  replyTo?: string | null;
  /** The reader's own mailbox holds this exact email: their own inbox, and not a forward. */
  ownCopy?: boolean;
}

/** Ingestion's stand-in when an email came without a Message-ID (email/prepare.ts): no mailbox knows it. */
const SYNTHETIC_ID = /^missing-message-id\./;

/** "Re: <subject>", never "Re: Re: ...". */
export function replySubject(subject: string): string {
  const trimmed = subject.trim();
  if (/^re\s*:/i.test(trimmed)) return trimmed;
  return trimmed ? `Re: ${trimmed}` : 'Re:';
}

/** The stored Message-ID as a mailbox knows it; null for ingestion's stand-in. */
export function realMessageId(id: string | null | undefined): string | null {
  return bareId(id);
}

function bareId(id: string | null | undefined): string | null {
  const value = (id ?? '').trim().replace(/^<|>$/g, '').trim();
  return value && !SYNTHETIC_ID.test(value) ? value : null;
}

function query(params: Record<string, string>): string {
  // encodeURIComponent, never URLSearchParams: Outlook shows a "+" for a space.
  return Object.entries(params).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');
}

/** The link that opens this email, or a reply to it, in the person's own mail; null when there is nothing to open. */
export function replyLink(input: ReplyLinkInput): ReplyLink | null {
  const byAddress = mailHostFromAddress(input.inboxAddress);
  const host = byAddress ?? input.mailHost ?? null;
  const id = bareId(input.internetMessageId);
  const to = (input.replyTo ?? '').trim();
  const subject = replySubject(input.subject);

  const google = host === 'gmail' || host === 'google-workspace';
  if (google && id && input.ownCopy) {
    return {
      label: 'Reply in Gmail',
      href: `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(`rfc822msgid:${id}`)}`,
      newTab: true,
    };
  }
  if (!to) return null;
  if (google) {
    return { label: 'Reply in Gmail', href: `https://mail.google.com/mail/?${query({ view: 'cm', fs: '1', to, su: subject })}`, newTab: true };
  }
  if (host === 'microsoft') {
    // Outlook.com addresses use the consumer site; a company domain on Microsoft 365 the work one.
    const base = byAddress === 'microsoft' ? 'https://outlook.live.com/mail/0/deeplink/compose' : 'https://outlook.office.com/mail/deeplink/compose';
    return { label: 'Reply in Outlook', href: `${base}?${query({ to, subject })}`, newTab: true };
  }
  const headers: Record<string, string> = { subject };
  if (id) headers['In-Reply-To'] = `<${id}>`;
  return { label: 'Reply in your mail', href: `mailto:${encodeURIComponent(to).replace(/%40/g, '@')}?${query(headers)}`, newTab: false };
}
