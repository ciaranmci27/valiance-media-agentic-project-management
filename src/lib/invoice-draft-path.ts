const route = /^\/api\/v1\/projects\/([^/]+)\/invoice-drafts(?:\/([^/]+))?\/?$/;

/** A personal assistant's request to make an invoice draft (invoice null), or to correct one it made. */
export function invoiceDraftTarget(path: unknown): { project: string; invoice: string | null } | null {
  const match = typeof path === 'string' ? route.exec(path) : null;
  return match && { project: match[1].toLowerCase(), invoice: match[2]?.toLowerCase() ?? null };
}
