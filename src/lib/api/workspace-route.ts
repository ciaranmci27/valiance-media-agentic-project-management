import { NextResponse } from 'next/server';
import { ZodError, type z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import { appUrlFor } from '@/lib/team/invite';
import { requireSessionAccess } from './access';
import type { AgentCaller } from './agent-owners';
import type { Granter } from './agent-setup';
import { sessionCaller } from './agent-workspace';
import { ApiError } from './errors';
import { parseJsonBody, JSON_BODY_LIMIT, readBodyText } from './body-limit';
import { withMemberIdempotency } from './idempotency';
import { accessMemoKey, withRequestMemo } from './request-memo';

/**
 * The shell of the agent workspace session routes (/api/workspace/agents,
 * /agent-templates, /projects/{id}/agents, /brief, /projects/setup): a
 * signed-in member, writes named as them, { data } on success, and the
 * service's ApiErrors as { success: false, error: { code, message, details } }
 * with their status, so a screen can show the server's own words and mark
 * the fields it names (details.fields). Who may do what is decided in the
 * service, by the same rules as the API.
 */

export interface WorkspaceContext {
  service: SupabaseClient;
  access: AccessContext;
  memberId: string;
  /** The signed-in login (auth.users id), and a client acting as it with the session's own token. */
  authUserId: string;
  sessionClient: SupabaseClient;
  caller: AgentCaller;
  granter: Granter;
  request: Request;
  /** The app's address for links and connect snippets: NEXT_PUBLIC_APP_URL, else this request's origin. */
  appUrl: string;
}

export function workspaceError(error: unknown): NextResponse {
  if (error instanceof ApiError) {
    return NextResponse.json({ success: false, error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } }, { status: error.statusCode });
  }
  console.error('[workspace] request failed:', error);
  return NextResponse.json({ success: false, error: { code: 'INTERNAL_ERROR', message: 'Something went wrong. Try again.' } }, { status: 500 });
}

export async function workspaceRoute(
  request: Request,
  handler: (ctx: WorkspaceContext) => Promise<unknown>,
  options: {
    status?: number;
    noStore?: boolean;
    /**
     * Takes an Idempotency-Key (lib/api/idempotency.ts): the same member and
     * key answer the first response again, without running twice. The
     * request also runs with a request memo (lib/api/request-memo.ts).
     */
    idempotent?: boolean;
  } = {},
): Promise<NextResponse> {
  const auth = await requireSessionAccess();
  if (auth.error) return auth.error;
  const { access, memberId, service, user, client } = auth.data;
  const { caller, granter } = sessionCaller(memberId, access);
  const respond = async (): Promise<NextResponse> => {
    try {
      const data = await handler({ service, access, memberId, authUserId: user.id, sessionClient: client, caller, granter, request, appUrl: appUrlFor(new URL(request.url).origin) });
      if (data instanceof Response) return data as NextResponse;
      return NextResponse.json({ data }, {
        status: options.status ?? 200,
        ...(options.noStore ? { headers: { 'Cache-Control': 'no-store' } } : {}),
      });
    } catch (error) {
      const response = workspaceError(error);
      if (options.noStore) response.headers.set('Cache-Control', 'no-store');
      return response;
    }
  };
  // The session already answered who this is. A page's read never asks again;
  // a write reads access fresh each time, since it may have just changed it.
  const known = access.role === 'agent' ? {} : { [accessMemoKey(memberId)]: access };
  if (!options.idempotent) return request.method === 'GET' ? withRequestMemo(respond, known) : respond();
  return withRequestMemo(async () => {
    try {
      return await withMemberIdempotency(service, memberId, request, respond) as NextResponse;
    } catch (error) {
      return workspaceError(error);
    }
  }, known);
}

/** The JSON body parsed with `schema` (an empty body reads as {}), or a 422 naming each problem. */
export async function readWorkspaceBody<S extends z.ZodType>(request: Request, schema: S, limit: number = JSON_BODY_LIMIT): Promise<z.infer<S>> {
  // Never more than `limit` bytes read (413 PAYLOAD_TOO_LARGE): see body-limit.ts.
  const text = await readBodyText(request, limit);
  let body: unknown = {};
  if (text.trim()) {
    try {
      body = parseJsonBody(text);
    } catch {
      throw new ApiError(400, 'BAD_REQUEST', 'The request body must be JSON', { reason: 'invalid_json' });
    }
  }
  try {
    return schema.parse(body);
  } catch (error) {
    if (!(error instanceof ZodError)) throw error;
    const issues = error.issues.map((issue) => ({ path: issue.path.map(String), message: issue.message }));
    const fields: Record<string, string> = {};
    for (const issue of issues) {
      const key = issue.path.join('.') || '_';
      if (!(key in fields)) fields[key] = issue.message;
    }
    const first = issues[0];
    throw new ApiError(422, 'VALIDATION_ERROR', `${first?.path.length ? `${first.path.join('.')}: ` : ''}${first?.message ?? 'Invalid request'}`, {
      reason: 'invalid_body', issues, fields,
    });
  }
}

/** page and limit from a query (limit 1 to max, default 25). */
export function pageFrom(searchParams: URLSearchParams, max = 100, fallback = 25) {
  const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
  const limit = Math.min(max, Math.max(1, parseInt(searchParams.get('limit') || String(fallback), 10) || fallback));
  return { page, limit, offset: (page - 1) * limit };
}

export const pageMeta = (page: number, limit: number, total: number) => ({ page, limit, total, total_pages: limit > 0 ? Math.ceil(total / limit) : 0 });
