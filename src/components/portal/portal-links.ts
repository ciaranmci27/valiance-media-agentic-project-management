import type { PortalData } from '@/lib/types';
import type { PortalFileLinks } from '@/lib/portal-file-links';

/** Ask for fresh links once the ones on the page are this old (they last an hour). */
export const PORTAL_LINK_REFRESH_MS = 45 * 60 * 1000;

/** The portal payload with the fresh links put in place of the old ones (anything not in `links` keeps its link). */
export function withFreshLinks(data: PortalData, links: PortalFileLinks): PortalData {
  return {
    ...data,
    invoices: data.invoices.map((invoice) => (links.invoices[invoice.id] ? { ...invoice, file_url: links.invoices[invoice.id] } : invoice)),
    updates: (data.updates || []).map((update) => ({
      ...update,
      attachments: update.attachments.map((attachment) => (links.attachments[attachment.id]
        ? { ...attachment, file_url: links.attachments[attachment.id] } : attachment)),
    })),
  };
}

/** Project files with fresh links (files added on this page keep theirs until the next refresh signs them too). */
export function filesWithFreshLinks(files: PortalData['files'], links: PortalFileLinks): PortalData['files'] {
  return files.map((file) => (links.files[file.id] ? { ...file, file_url: links.files[file.id] } : file));
}

/** Tracking can throttle events independently of PIN lockout. */
export async function portalRefusal(res: Response) {
  if (res.status === 401) return { kind: 'pin', lock: null } as const;
  if (res.status === 403 || res.status === 404) {
    // These routes also refuse individual actions. Preserve the original body
    // for the form's error handling and fail closed on unknown denials.
    const body = await res.clone().json().catch(() => null);
    if (res.status === 404 && body?.error === 'Credential not found') return null;
    if (res.status === 403 && [
      'Credential submission is not enabled',
      'Cannot edit admin-created credentials',
      'File uploads are not enabled',
    ].includes(body?.error)) return null;
    return { kind: 'unavailable' } as const;
  }
  if (res.status === 429) {
    const body = await res.clone().json().catch(() => null);
    if (body?.pin_required) return { kind: 'pin', lock: body.error || 'Try again later.' } as const;
  }
  return null;
}

/** One successful portal load owns the PIN and any signed link requests. */
export function createPortalAccess(pin?: string) {
  const controller = new AbortController();
  const { signal } = controller;
  let request: Promise<PortalFileLinks | undefined> | undefined;
  let pending = false;
  let retryAt = 0;
  return {
    signal,
    get pin() { return pin; },
    abort() {
      pin = undefined;
      request = undefined;
      controller.abort();
    },
    async refresh(load: () => Promise<PortalFileLinks | undefined>) {
      if (signal.aborted) return;
      // One batch signs every file. Share it with concurrent downloads and
      // late expiry responses throughout the existing throttle window.
      if (!pending && Date.now() >= retryAt) {
        pending = true;
        request = load().finally(() => {
          pending = false;
          retryAt = Date.now() + 30_000;
        });
      }
      const links = await request;
      if (!signal.aborted) return links;
    },
  };
}
