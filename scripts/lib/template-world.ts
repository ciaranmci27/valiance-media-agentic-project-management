/**
 * A small invented studio for the template suites: the full schema over
 * PGlite behind the fake PostgREST, a signed-in person who can be switched,
 * and callers for the session routes, the v1 routes and the MCP tools. Every
 * name, product and date in it is made up.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { createFullSchemaDatabase } from '../full-schema-db';
import { startFakePostgrest } from '../fake-postgrest';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
export type Loose = any;
export type Answer = { status: number; body: Loose; headers: Headers };

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
export const LOGINS = {
  owner: { id: id(3101), email: 'olivia@studio.example' },
  morgan: { id: id(3102), email: 'morgan@studio.example' },
  nina: { id: id(3103), email: 'nina@studio.example' },
  gus: { id: id(3104), email: 'gus@client.example' },
};
export type Login = (typeof LOGINS)[keyof typeof LOGINS];

/** Counts checks and prints the failures at the end; the process fails with them. */
export function checker(suite: string) {
  let passed = 0;
  const failures: string[] = [];
  return {
    check(label: string, ok: boolean, detail?: unknown) {
      if (ok) passed++;
      else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1200)}`);
    },
    finish() {
      if (failures.length) {
        console.error(`${suite}: ${passed} passed, ${failures.length} failed\n- ${failures.join('\n- ')}`);
        process.exit(1);
      }
      console.log(`${suite}: ${passed} checks passed`);
      process.exit(0);
    },
  };
}

export const day = (value: unknown) => (value instanceof Date ? value.toISOString() : String(value ?? '')).slice(0, 10) || null;
export const reasonOf = (answer: Answer) => answer.body?.error?.details?.reason;

/** schemaSql: a database from before some update, to prove new code works on it. */
export async function templateWorld(options: { schemaSql?: string } = {}) {
  let signedIn: Login = LOGINS.owner;
  /** Every database call the app makes, in order (POST /rpc/save_task). */
  const calls: string[] = [];
  /** Runs before a request is served; answering true means it served it. */
  let intercept: ((request: IncomingMessage, url: URL, response: ServerResponse) => boolean | Promise<boolean>) | null = null;

  const db: PGlite = await createFullSchemaDatabase(options);
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => {
    await db.exec('RESET ROLE');
    return (await db.query<T>(sql, params)).rows;
  };
  await db.exec('DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users');
  await q("INSERT INTO pm.business_settings (business_name) SELECT 'Studio' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
  await db.exec(`DROP FUNCTION pm.consume_api_rate_limit(uuid, integer, integer);
    CREATE FUNCTION pm.consume_api_rate_limit(p_api_key_id uuid, p_limit integer, p_window_seconds integer)
    RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('allowed', true, 'remaining', p_limit - 1,
      'reset_at', now() + make_interval(secs => p_window_seconds)) $$;`);

  const server = await startFakePostgrest(db, {
    ...(options.schemaSql ? { strictColumns: true } : {}),
    handle: async (request, response, url) => {
      if (url.pathname === '/auth/v1/user' && request.method === 'GET') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ id: signedIn.id, aud: 'authenticated', role: 'authenticated', email: signedIn.email, user_metadata: {}, app_metadata: {}, created_at: '2026-11-26T00:00:00Z' }));
        return true;
      }
      calls.push(`${request.method} ${url.pathname.replace('/rest/v1', '')}`);
      return intercept ? await intercept(request, url, response) : false;
    },
  });
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key',
    NEXT_PUBLIC_APP_URL: 'https://pm.example.com',
  });
  const cookieName = `sb-${new URL(server.url).hostname.split('.')[0]}-auth-token`;
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const store = {
    getAll: () => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const user = { id: signedIn.id, email: signedIn.email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-11-26T00:00:00Z' };
      const session = {
        access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: signedIn.id, email: signedIn.email, role: 'authenticated', aud: 'authenticated', exp })}.sig`,
        refresh_token: 'fake-refresh', token_type: 'bearer', expires_in: 3600, expires_at: exp, user,
      };
      return [{ name: cookieName, value: `base64-${Buffer.from(JSON.stringify(session)).toString('base64url')}` }];
    },
    get: (key: string) => store.getAll().find((cookie) => cookie.name === key),
    set: () => undefined,
  };
  (createRequire(__filename)('next/headers') as { cookies: () => Promise<typeof store> }).cookies = async () => store;

  const member = async (name: string, role: string, login?: Login) => {
    const memberId = (await q<{ id: string }>('INSERT INTO pm.team_members (name, email, role) VALUES ($1, $2, $3) RETURNING id', [name, login?.email ?? `${name.toLowerCase()}@studio.example`, role]))[0].id;
    if (login) {
      await q('INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())', [login.id, login.email]);
      await q('UPDATE pm.team_members SET auth_user_id = $1 WHERE id = $2', [login.id, memberId]);
    }
    return memberId;
  };
  const people = {
    owner: await member('Olivia', 'owner', LOGINS.owner),
    morgan: await member('Morgan', 'member', LOGINS.morgan),
    nina: await member('Nina', 'member', LOGINS.nina),
    gus: await member('Gus', 'guest', LOGINS.gus),
    rex: await member('Rex', 'agent'),
  };
  const grant = (memberId: string, keys: string[], channel = 'app') => q(
    `INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
     SELECT $1, key, $3, 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [memberId, keys, channel]);
  const project = async (name: string, members: string[] = []) => {
    const projectId = (await q<{ id: string }>('INSERT INTO pm.projects (name) VALUES ($1) RETURNING id', [name]))[0].id;
    for (const m of members) await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [projectId, m]);
    return projectId;
  };
  const everyone = [people.morgan, people.nina, people.gus, people.rex];
  const launches = await project('Launches', everyone);
  const other = await project('Seasonal', everyone);
  const secret = await project('Private');
  const template = async (value: Record<string, unknown>, projectId: string | null = null) => (await q<{ id: string }>(
    `INSERT INTO pm.task_templates (name, description, created_by, project_id, fields, key_dates, roles, items)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`, [
      value.name ?? 'Plan', value.description ?? '', people.owner, projectId, JSON.stringify(value.fields ?? []),
      JSON.stringify(value.key_dates ?? [{ key: 'start', label: 'Start date' }]), JSON.stringify(value.roles ?? []), JSON.stringify(value.items ?? []),
    ]))[0].id;
  const key = async (memberId: string, scopes: string[]) => {
    const value = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, created_by, scopes, permissions)
      VALUES ('Key', 'pk_live', $1, $2, $2, $3, 'scoped')`, [createHash('sha256').update(value).digest('hex'), memberId, scopes]);
    return value;
  };

  const read = async (response: Response): Promise<Answer> => {
    const text = await response.text();
    let body: Loose = null;
    try { body = JSON.parse(text); } catch { body = null; }
    return { status: response.status, body, headers: response.headers };
  };
  type Handler = (request: never, context: never) => Promise<Response>;
  const session = async (handler: Handler, method: string, path: string, params: Record<string, string> = {}, body?: unknown, headers: Record<string, string> = {}) =>
    read(await handler(new Request(`http://localhost${path}`, {
      method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }) as never, { params: Promise.resolve(params) } as never));
  const v1 = async (handler: Handler, method: string, path: string, params: Record<string, string>, apiKey: string, body?: unknown, headers: Record<string, string> = {}) =>
    read(await handler(new NextRequest(`http://localhost${path}`, {
      method, headers: { 'x-api-key': apiKey, 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }) as never, { params: Promise.resolve(params) } as never));
  const tool = async (apiKey: string, memberId: string, name: string, args: Record<string, unknown>) => {
    const { PM_TOOLS } = await import('../../src/lib/mcp/tools');
    const { outcomeResult, routeCaller } = await import('../../src/lib/mcp/server');
    const t = PM_TOOLS.find((entry) => entry.name === name)!;
    return outcomeResult(await t.run(t.input.parse(args) as Record<string, unknown>, routeCaller({ key: apiKey, origin: 'http://localhost' }), { memberId }), t.write).structuredContent as Loose;
  };
  /** A query as a signed-in person's browser makes it: their own row level security. */
  const asBrowser = async <T = Loose>(login: Login, sql: string, params: unknown[] = []): Promise<T[]> => {
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false), set_config('request.jwt.claim.role', 'authenticated', false)", [login.id]);
    await db.exec('SET ROLE authenticated');
    try {
      return (await db.query<T>(sql, params)).rows;
    } finally {
      await db.exec('RESET ROLE');
      await db.query("SELECT set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', '', false)");
    }
  };
  const count = async (sql: string, params: unknown[] = []) => Number((await q<{ n: number }>(sql, params))[0].n);
  /** A run's tasks by the template step each came from. */
  const stepsOf = async (runId: string): Promise<Record<string, Loose>> => Object.fromEntries((await q<Loose>(
    `SELECT l.item_key, l.planned_due_date, t.* FROM pm.task_template_run_tasks l JOIN pm.tasks t ON t.id = l.task_id WHERE l.run_id = $1`, [runId]))
    .map((row) => [row.item_key, { ...row, due_date: day(row.due_date), start_date: day(row.start_date), planned_due_date: day(row.planned_due_date) }]));

  return {
    db, q, calls, people, grant, project, launches, other, secret, template, key, session, v1, tool, asBrowser, count, stepsOf,
    as: (login: Login) => { signedIn = login; },
    intercept: (fn: typeof intercept) => { intercept = fn; },
    close: async () => { await server.close(); await db.close(); },
  };
}
