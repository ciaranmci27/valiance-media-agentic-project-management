import { NextResponse } from 'next/server';
import type { z } from 'zod';
import { isModuleEnabled } from '@/lib/access-control';
import { moduleOffResponse, requireSessionAccess } from '@/lib/api/access';
import { ApiError } from '@/lib/api/errors';
import { withMemberIdempotency } from '@/lib/api/idempotency';
import { accessMemoKey, withRequestMemo } from '@/lib/api/request-memo';
import { InboxError, type InboxContext } from './inbox-service';

/**
 * The session-route shell for the Inbox and its settings: a signed-in
 * member, the plain { data } / { error } shape, and InboxError mapped to its
 * status. Every route refuses while the Inbox module is switched off;
 * permissions are checked inside each service function.
 *
 * Every request runs with a request memo (lib/api/request-memo.ts), seeded
 * with the member's access, so checks asked again (a bulk action, the same
 * thread twice) read the database once. A write that passes `request` takes
 * an Idempotency-Key (lib/api/idempotency.ts): the same key from the same
 * member answers the first response again without running twice.
 */
export async function inboxRoute<T>(handler: (ctx: InboxContext) => Promise<T>, status = 200, options: { request?: Request } = {}): Promise<NextResponse> {
  const auth = await requireSessionAccess();
  if (auth.error) return auth.error;
  const { service, access, memberId } = auth.data;
  if (!isModuleEnabled(access, 'inbox')) return moduleOffResponse('inbox');
  const respond = async (): Promise<NextResponse> => {
    try {
      const data = await handler({ service, access, memberId });
      return NextResponse.json({ data }, { status });
    } catch (error) {
      return inboxErrorResponse(error);
    }
  };
  const seed = access.role === 'agent' ? {} : { [accessMemoKey(memberId)]: access };
  return withRequestMemo(async () => {
    if (!options.request) return respond();
    try {
      return await withMemberIdempotency(service, memberId, options.request, respond) as NextResponse;
    } catch (error) {
      return inboxErrorResponse(error);
    }
  }, seed);
}

function inboxErrorResponse(error: unknown): NextResponse {
  if (error instanceof InboxError) return NextResponse.json({ error: error.message }, { status: error.status });
  if (error instanceof ApiError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.statusCode });
  // The app's schema (pm) must be exposed to Supabase's API once.
  if ((error as { code?: string } | null)?.code === 'PGRST106') {
    return NextResponse.json({
      error: 'The Inbox is not set up in Supabase yet. In Supabase, open Project Settings, then Data API, and add pm and pm_custom to the exposed schemas.',
      code: 'SCHEMA_NOT_EXPOSED',
    }, { status: 503 });
  }
  console.error('[inbox] request failed:', error);
  return NextResponse.json({ error: 'Something went wrong. Try again.' }, { status: 500 });
}

/** The request body parsed with `schema`, or a 422 with the first problem. */
export async function readBody<S extends z.ZodType>(request: Request, schema: S): Promise<z.infer<S>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw new InboxError(400, 'The request body must be JSON');
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
    throw new InboxError(422, `${field}${issue?.message ?? 'Invalid request'}`);
  }
  return parsed.data;
}
