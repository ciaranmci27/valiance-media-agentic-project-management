import 'server-only';

/**
 * Asana's REST API, read only, for Import from Asana. One client per run,
 * with the token kept inside it: never logged, never put in an error.
 *
 * - ASANA_API_URL points it somewhere else (a stub server for tests and local
 *   runs); left unset it is Asana itself.
 * - A 429 waits out Retry-After when that is short and the run has the time;
 *   a longer wait throws AsanaRateLimited so the run can stop and come back.
 * - A 5xx or a dropped connection is tried again twice, with a growing pause.
 * - At most `concurrency` requests at once (Asana allows 50 reads at once
 *   per token; a few keep us well inside it and its per-minute limit).
 */

export const ASANA_API_URL = 'https://app.asana.com/api/1.0';

export function asanaBaseUrl(env: Record<string, string | undefined> = process.env): string {
  const raw = env.ASANA_API_URL?.trim();
  return (raw || ASANA_API_URL).replace(/\/+$/, '');
}

export class AsanaError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'AsanaError';
  }
}

/** Asana asked to wait longer than the run can: come back after `retryAfterSeconds`. */
export class AsanaRateLimited extends Error {
  constructor(public retryAfterSeconds: number) {
    super(`Asana asked to wait ${retryAfterSeconds} seconds`);
    this.name = 'AsanaRateLimited';
  }
}

export interface AsanaPage<T> {
  data: T[];
  next: string | null;
}

export interface AsanaClientOptions {
  token: string;
  baseUrl?: string;
  /** Requests in flight at once. */
  concurrency?: number;
  /** The longest Retry-After waited out in place, in seconds. */
  maxInlineWaitSeconds?: number;
  /** When the run must stop (ms since epoch); a wait past it throws AsanaRateLimited instead. */
  deadline?: number;
  /** No request outlives this (ms since epoch): each one's timeout is cut to it, so a call ends inside its function's time. */
  hardDeadline?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;

export class AsanaClient {
  private readonly token: string;
  private readonly baseUrl: string;
  private readonly concurrency: number;
  private readonly maxInlineWait: number;
  private readonly deadline: number;
  private readonly hardDeadline: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private active = 0;
  private readonly queue: Array<() => void> = [];
  /** How many requests this client made (the tests count them). */
  requests = 0;
  /** How many times Asana said 429. */
  rateLimited = 0;

  constructor(options: AsanaClientOptions) {
    this.token = options.token;
    this.baseUrl = (options.baseUrl ?? asanaBaseUrl()).replace(/\/+$/, '');
    this.concurrency = Math.max(1, options.concurrency ?? 4);
    this.maxInlineWait = options.maxInlineWaitSeconds ?? 10;
    this.deadline = options.deadline ?? Number.POSITIVE_INFINITY;
    this.hardDeadline = options.hardDeadline ?? Number.POSITIVE_INFINITY;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  private async slot<T>(work: () => Promise<T>): Promise<T> {
    if (this.active >= this.concurrency) await new Promise<void>((resolve) => this.queue.push(resolve));
    this.active++;
    try {
      return await work();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }

  /** A request's time limit: `ms`, cut to what is left before the hard deadline (at least a second). */
  private timeout(ms: number): AbortSignal {
    return AbortSignal.timeout(Math.max(1000, Math.min(ms, this.hardDeadline - Date.now())));
  }

  /** Time left before the hard deadline, in ms. */
  remaining(): number {
    return this.hardDeadline - Date.now();
  }

  /** One GET of a path under the API (with its query), answering the parsed body. */
  async get<T = unknown>(path: string, query: Record<string, string | number | undefined> = {}): Promise<T> {
    const url = new URL(`${this.baseUrl}${path}`);
    for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
    return this.slot(() => this.send<T>(url.toString()));
  }

  private async send<T>(url: string, attempt = 0): Promise<T> {
    let response: Response;
    try {
      this.requests++;
      response = await this.fetchImpl(url, {
        headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' },
        cache: 'no-store',
        signal: this.timeout(30_000),
      });
    } catch {
      if (attempt < 2) {
        await this.sleep(500 * 2 ** attempt);
        return this.send<T>(url, attempt + 1);
      }
      throw new AsanaError(0, 'Could not reach Asana');
    }
    if (response.status === 429) {
      this.rateLimited++;
      const wait = retryAfterSeconds(response.headers.get('retry-after'));
      await response.body?.cancel().catch(() => undefined);
      if (wait <= this.maxInlineWait && Date.now() + wait * 1000 < this.deadline) {
        await this.sleep(wait * 1000);
        return this.send<T>(url, attempt);
      }
      throw new AsanaRateLimited(wait);
    }
    if (response.status >= 500 && attempt < 2) {
      await response.body?.cancel().catch(() => undefined);
      await this.sleep(1000 * 2 ** attempt);
      return this.send<T>(url, attempt + 1);
    }
    const text = await response.text();
    if (!response.ok) throw new AsanaError(response.status, asanaMessage(response.status, text));
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new AsanaError(response.status, 'Asana sent an answer that is not JSON');
    }
  }

  /** One page of a list (Asana pages by offset; at most 100 a page). */
  async page<T>(path: string, query: Record<string, string | number | undefined>, offset: string | null, limit = 100): Promise<AsanaPage<T>> {
    const body = await this.get<{ data?: T[]; next_page?: { offset?: string } | null }>(path, { ...query, limit, offset: offset ?? undefined });
    return { data: body.data ?? [], next: body.next_page?.offset ?? null };
  }

  /** Every page of a list, up to `max` rows. */
  async all<T>(path: string, query: Record<string, string | number | undefined>, max = 10_000): Promise<T[]> {
    const rows: T[] = [];
    let offset: string | null = null;
    do {
      const page: AsanaPage<T> = await this.page<T>(path, query, offset);
      rows.push(...page.data);
      offset = page.next;
    } while (offset && rows.length < max);
    return rows.slice(0, max);
  }

  /**
   * An attachment's bytes from the link Asana gave for it (a short-lived
   * signed address on Asana's file host). The token is never sent there.
   * Answers 'too_large' past the size cap (it stays a link, by design),
   * and null when it could not be fetched (a later run tries again).
   */
  async download(url: string): Promise<{ bytes: Buffer; contentType: string | null } | 'too_large' | null> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return null;
    }
    const base = new URL(this.baseUrl);
    // Only https, or the same host as a stub API (tests and local runs).
    if (parsed.protocol !== 'https:' && parsed.host !== base.host) return null;
    return this.slot(async () => {
      try {
        this.requests++;
        const response = await this.fetchImpl(parsed.toString(), { cache: 'no-store', redirect: 'follow', signal: this.timeout(60_000) });
        if (!response.ok || !response.body) {
          await response.body?.cancel().catch(() => undefined);
          return null;
        }
        if (Number(response.headers.get('content-length') ?? 0) > MAX_DOWNLOAD_BYTES) {
          await response.body.cancel().catch(() => undefined);
          return 'too_large';
        }
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > MAX_DOWNLOAD_BYTES) {
            await reader.cancel().catch(() => undefined);
            return 'too_large';
          }
          chunks.push(value);
        }
        return { bytes: Buffer.concat(chunks), contentType: response.headers.get('content-type') };
      } catch {
        return null;
      }
    });
  }
}

/** Retry-After in whole seconds (Asana sends seconds); a minute when it is missing or odd. */
export function retryAfterSeconds(header: string | null): number {
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(Math.ceil(seconds), 3600);
  const at = header ? Date.parse(header) : NaN;
  if (Number.isFinite(at)) return Math.min(Math.max(1, Math.ceil((at - Date.now()) / 1000)), 3600);
  return 60;
}

/** Asana's own words for a failure, kept short; never the request (it carries nothing secret, but stays out anyway). */
function asanaMessage(status: number, text: string): string {
  if (status === 401) return 'Asana did not accept the token';
  if (status === 403) return 'The token cannot see this in Asana';
  if (status === 404) return 'Asana could not find it';
  if (status === 402) return 'This needs a paid Asana plan';
  try {
    const body = JSON.parse(text) as { errors?: { message?: string }[] };
    const message = body.errors?.[0]?.message;
    if (message) return `Asana: ${message.slice(0, 200)}`;
  } catch {
    // Not JSON.
  }
  return `Asana answered ${status}`;
}
