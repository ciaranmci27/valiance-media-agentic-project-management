import { firstHeader, headerValues, type HeaderLine } from './headers';

/**
 * Why a message is machine mail (out-of-office, newsletter, bounce, report),
 * or null for a person's mail. RFC 3834 Auto-Submitted, Precedence, list
 * headers, the common autoresponder headers, delivery-system senders and
 * multipart/report. Without such a header, an unsubscribe footer in the
 * last lines of the message's own new text (never quoted history, a forward
 * or a reply) marks a newsletter.
 */
export function detectAutoMail(input: { headers: readonly HeaderLine[]; fromAddress: string | null; newText?: readonly string[]; reply?: boolean }): string | null {
  const { headers, fromAddress } = input;
  const local = (fromAddress ?? '').split('@')[0]?.toLowerCase() ?? '';
  if (local === 'mailer-daemon' || local === 'postmaster') return `bounce: ${local} sender`;

  const contentType = (firstHeader(headers, 'content-type') ?? '').toLowerCase();
  if (/^\s*multipart\/report\b/.test(contentType)) return 'report: multipart/report';

  for (const value of headerValues(headers, 'auto-submitted')) {
    const keyword = value.split(';')[0].trim().toLowerCase();
    if (keyword && keyword !== 'no') return `auto-submitted: ${keyword.slice(0, 60)}`;
  }
  for (const value of headerValues(headers, 'precedence')) {
    const keyword = value.trim().toLowerCase();
    if (keyword === 'bulk' || keyword === 'list' || keyword === 'junk') return `precedence: ${keyword}`;
  }
  if (headerValues(headers, 'list-unsubscribe').length > 0) return 'list: list-unsubscribe';
  if (headerValues(headers, 'list-id').length > 0) return 'list: list-id';
  if (headerValues(headers, 'x-autoreply').length > 0) return 'autoreply: x-autoreply';
  if (headerValues(headers, 'x-autorespond').length > 0) return 'autoreply: x-autorespond';
  // A reply is a person answering, whatever footer their mail tool adds.
  if (!input.reply && (input.newText ?? []).some(hasUnsubscribeFooter)) return UNSUBSCRIBE_FOOTER_REASON;
  return null;
}

/** The reason a footer alone gives: weaker than a header, so a known contact's mail stays theirs (sorting.ts). */
export const UNSUBSCRIBE_FOOTER_REASON = 'Unsubscribe link (newsletter)';

// A footer line holds nothing but footer links ("Unsubscribe", "Manage
// preferences | Unsubscribe", "Unsubscribe from Vercel marketing emails: <url>"),
// or starts with a footer's own sentence. A person's sentence that mentions an
// unsubscribe page, link or footer copy is neither.
const FOOTER_LABEL = String.raw`(unsubscribe( from [^|•·]{0,60}?(list|emails?|mailings?|newsletters?|updates))?|opt[- ]out|(manage|update) (your )?(email |subscription |notification )?preferences|(email|subscription|notification) preferences|view (it |this email )?in (your |a )?browser|privacy policy|terms)`;
const FOOTER_LINE = new RegExp(String.raw`^[^a-z0-9]*${FOOTER_LABEL}([^a-z0-9]+${FOOTER_LABEL})*[^a-z0-9]*$`, 'i');
const FOOTER_SENTENCE = /^[^a-z0-9]*(you(?:'re| are) receiving this|you received this (email|message)|if you no longer wish to receive|if you(?:'d| would) (rather not|prefer not to) receive|to (unsubscribe|stop receiving)|click here to unsubscribe|don'?t want (to receive )?these emails)/i;
const MAIL_SETTINGS = /unsubscribe|opt[- ]out|preferences/i;
const LINKS = /\(?<?https?:\/\/[^\s)>]+>?\)?/gi;

/** An unsubscribe footer in the last lines of the text. */
function hasUnsubscribeFooter(text: string): boolean {
  const tail = text.split('\n').map((line) => line.trim()).filter(Boolean).slice(-12);
  return tail.some((line) => {
    const bare = line.replace(LINKS, ' ').replace(/\s+/g, ' ').trim();
    return (bare && FOOTER_LINE.test(bare) && MAIL_SETTINGS.test(bare)) || FOOTER_SENTENCE.test(line);
  });
}
