/** "<a@b> <c@d>" (In-Reply-To, References) into ["a@b", "c@d"], last 100 kept. */
export function parseMessageIdList(value: string | null | undefined): string[] {
  if (!value) return [];
  const bracketed = value.match(/<[^<>\s]+>/g);
  const ids = bracketed ? bracketed.map((id) => id.slice(1, -1)) : value.split(/[\s,]+/);
  return ids.map((id) => id.trim()).filter((id) => id.length > 0 && id.length <= 998).slice(-100);
}

/** Ingestion's stand-in when an email came without a Message-ID (email/prepare.ts): no mailbox knows it. */
const SYNTHETIC_ID = /^missing-message-id\./;

/** The stored Message-ID as a mailbox knows it, without brackets; null for ingestion's stand-in. */
export function realMessageId(id: string | null | undefined): string | null {
  const value = (id ?? '').trim().replace(/^<|>$/g, '').trim();
  return value && !SYNTHETIC_ID.test(value) ? value : null;
}
