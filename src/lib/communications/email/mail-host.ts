/**
 * Where an inbox's own mail lives (Gmail, Google Workspace, Microsoft, ...),
 * for the thread's "Reply in Gmail / Outlook" link. A free address says so
 * itself; a company domain is read from its MX records, looked up at most
 * once per domain every few hours per server, and never holds a thread up
 * for long: a slow or failed lookup is simply "not known". Server only.
 */
import { promises as dns } from 'node:dns';
import { mailHostFromAddress, mailHostFromMx, type MailHost } from '@/lib/email-home';

const FOUND_MS = 6 * 60 * 60 * 1000;
const FAILED_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 1500;
/** Names that never resolve (RFC 2606, RFC 6761): demo and test data, no lookup. */
const RESERVED = /(^|\.)(test|example|invalid|localhost|local)$|(^|\.)example\.(com|net|org)$/;
const cache = new Map<string, { host: MailHost | null; until: number }>();

type ResolveMx = (domain: string) => Promise<{ exchange: string }[]>;

export async function inboxMailHost(address: string, resolve: ResolveMx = dns.resolveMx, now = Date.now()): Promise<MailHost | null> {
  const free = mailHostFromAddress(address);
  if (free) return free;
  const domain = address.trim().toLowerCase().split('@')[1]?.replace(/\.$/, '') ?? '';
  if (!domain || RESERVED.test(domain)) return null;
  const hit = cache.get(domain);
  if (hit && hit.until > now) return hit.host;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const records = await Promise.race([
      resolve(domain),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('DNS lookup timed out')), TIMEOUT_MS); }),
    ]);
    const host = mailHostFromMx(records) ?? 'other';
    cache.set(domain, { host, until: now + FOUND_MS });
    return host;
  } catch {
    cache.set(domain, { host: null, until: now + FAILED_MS });
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
