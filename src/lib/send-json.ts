/** JSON writes from a screen to the app's own routes (/api/workspace/...). */

/** A refused write, with its HTTP status. */
export class ActionError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

/** POSTs (or PUTs, PATCHes, DELETEs) JSON to a workspace route and answers its data, or throws ActionError with the server's words. */
export async function sendJson<T>(path: string, body: unknown, method: 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'POST'): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null) as { data?: T; error?: string | { message?: string } } | null;
  if (!response.ok || !payload || payload.data === undefined) {
    const message = typeof payload?.error === 'string' ? payload.error : payload?.error?.message;
    throw new ActionError(message || 'Something went wrong. Try again.', response.status);
  }
  return payload.data;
}
