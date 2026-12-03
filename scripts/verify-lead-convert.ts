/**
 * Convert to project from the app. Members hold no INSERT on pm.projects
 * (project writes go through server routes) and pm.convert_lead runs as its
 * caller, so the browser can no longer convert a lead by calling the RPC
 * itself. The app converts through POST /api/workspace/leads/{id}/convert,
 * the same service and rights as POST /api/v1/leads/{id}/convert:
 * leads.manage, and a lead the member can open.
 *
 * Over the real route code, with a fake PostgREST over PGlite holding the
 * full schema and a fake signed-in session. No network or live database.
 *
 *   npm run -s test:lead-convert
 */
import { createRequire } from 'node:module';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PGlite } from '@electric-sql/pglite';
import { actAs, createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1200)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;

async function q<T = Loose>(db: PGlite, sql: string, params: unknown[] = []): Promise<T[]> {
  await db.exec('RESET ROLE');
  return (await db.query<T>(sql, params)).rows;
}

const LOGINS = {
  admin: { id: '00000000-0000-4000-8000-00000000e001', email: 'avery@example.com' },
  member: { id: '00000000-0000-4000-8000-00000000e002', email: 'sam@example.com' },
  seller: { id: '00000000-0000-4000-8000-00000000e003', email: 'lee@example.com' },
};
let signedIn: { id: string; email: string } = LOGINS.admin;

function authStandIn() {
  return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    if (url.pathname === '/auth/v1/user' && request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ id: signedIn.id, aud: 'authenticated', role: 'authenticated', email: signedIn.email, user_metadata: {}, app_metadata: {}, identities: [], created_at: '2026-12-01T00:00:00Z' }));
      return true;
    }
    return false;
  };
}

function installSession(supabaseUrl: string) {
  const name = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const store = {
    getAll: () => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const user = { id: signedIn.id, email: signedIn.email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-12-01T00:00:00Z' };
      const session = {
        access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: signedIn.id, email: signedIn.email, role: 'authenticated', aud: 'authenticated', exp, session_id: 'session-1' })}.sig`,
        refresh_token: 'fake-refresh', token_type: 'bearer', expires_in: 3600, expires_at: exp, user,
      };
      return [{ name, value: `base64-${Buffer.from(JSON.stringify(session)).toString('base64url')}` }];
    },
    get: (key: string) => store.getAll().find((cookie) => cookie.name === key),
    set: () => undefined,
  };
  const nextHeaders = createRequire(__filename)('next/headers') as { cookies: () => Promise<typeof store> };
  nextHeaders.cookies = async () => store;
}

async function main() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { handle: authStandIn() });
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key',
    NEXT_PUBLIC_APP_URL: 'https://pm.example.com', APP_ENCRYPTION_KEY: 'a'.repeat(64), SMTP_ENCRYPTION_KEY: 'b'.repeat(64),
  });
  installSession(server.url);
  try {
    await db.exec('DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users');
    const person = async (name: string, role: string, login: { id: string; email: string }) => {
      await q(db, 'INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now()) ON CONFLICT (id) DO NOTHING', [login.id, login.email]);
      return (await q<{ id: string }>(db, 'INSERT INTO pm.team_members (name, email, role, auth_user_id) VALUES ($1, $2, $3, $4) RETURNING id', [name, login.email, role, login.id]))[0].id;
    };
    const admin = await person('Avery Admin', 'admin', LOGINS.admin);
    const member = await person('Sam Member', 'member', LOGINS.member);
    // Manages leads but reads only the ones they are on.
    const seller = await person('Lee Seller', 'member', LOGINS.seller);
    for (const key of ['leads.read', 'leads.manage']) {
      await q(db, "INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, $2, 'app', 'allow')", [seller, key]);
    }
    await q(db, "INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'leads.read_all', 'app', 'deny') ON CONFLICT DO NOTHING", [seller]);

    const contact = (await q<{ id: string }>(db, "INSERT INTO pm.contacts (name, email) VALUES ('Dana Ortiz', 'dana@orchard.example') RETURNING id"))[0].id;
    const lead = async (name: string, members: string[] = []) => {
      const id = (await q<{ id: string }>(db, "INSERT INTO pm.leads (name, company, email, contact_id) VALUES ($1, 'Orchard Dental', 'dana@orchard.example', $2) RETURNING id", [name, contact]))[0].id;
      for (const m of members) await q(db, 'INSERT INTO pm.lead_members (lead_id, member_id) VALUES ($1, $2)', [id, m]);
      return id;
    };
    const orchard = await lead('Orchard Dental site', [member]);

    // The bug: a signed-in member calling pm.convert_lead (what the browser did) is refused.
    await actAs(db, LOGINS.admin.id);
    const direct = await db.query("SELECT pm.convert_lead($1, 'Orchard Build', '#3B82F6', '', NULL)", [orchard]).then(() => 'ok', (error: { message?: string }) => error.message ?? 'error');
    check('the browser path: a signed-in admin calling pm.convert_lead is refused by the table grants', /permission denied for table projects/.test(direct), direct);
    await db.exec('RESET ROLE');

    const route = await import('../src/app/api/workspace/leads/[id]/convert/route');
    const convert = async (leadId: string, body: unknown) => {
      const response = await route.POST(
        new Request(`http://localhost/api/workspace/leads/${leadId}/convert`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        { params: Promise.resolve({ id: leadId }) },
      );
      return { status: response.status, body: await response.json().catch(() => null) as Loose };
    };

    // A member without leads.manage is refused, and nothing changes.
    signedIn = LOGINS.member;
    const refused = await convert(orchard, { project_name: 'Orchard Build' });
    check('a member without leads.manage is refused (403)', refused.status === 403, refused);
    const untouched = await q<{ status: string }>(db, 'SELECT status FROM pm.leads WHERE id = $1', [orchard]);
    const noProject = await q(db, "SELECT id FROM pm.projects WHERE name = 'Orchard Build'");
    check('... and the lead and projects are untouched', untouched[0].status !== 'won' && noProject.length === 0, { untouched, noProject });

    // Someone with leads.manage but not this lead in reach is refused too.
    signedIn = LOGINS.seller;
    const outOfReach = await convert(orchard, { project_name: 'Orchard Build' });
    check('leads.manage on a lead they cannot open is refused (403 lead_scope)', outOfReach.status === 403 && outOfReach.body?.error?.details?.reason === 'lead_scope', outOfReach);
    const theirs = await lead('Seller lead', [seller]);
    const sellerConverted = await convert(theirs, { project_name: 'Seller Build' });
    check('leads.manage on a lead they are on converts it', sellerConverted.status === 200 && sellerConverted.body?.data?.lead?.status === 'won', sellerConverted);

    // An admin converts: project, primary client, members and the lead marked won, named as them.
    signedIn = LOGINS.admin;
    const empty = await convert(orchard, { project_name: '' });
    check('a blank project name is refused before anything is written (422)', empty.status === 422, empty);
    const ok = await convert(orchard, { project_name: 'Orchard Build', project_color: '#3B82F6', project_description: 'New site' });
    const data = ok.body?.data;
    check('an admin converts the lead through the session route (200)', ok.status === 200 && !!data?.project?.id, ok);
    const project = (await q<{ id: string; name: string; created_by: string | null; description: string }>(db, 'SELECT id, name, created_by, description FROM pm.projects WHERE id = $1', [data?.project?.id]))[0];
    check('... the project exists, stamped as the member who converted it', project?.name === 'Orchard Build' && project.description === 'New site' && project.created_by === admin, project);
    const leadRow = (await q<{ status: string; contact_id: string }>(db, 'SELECT status, contact_id FROM pm.leads WHERE id = $1', [orchard]))[0];
    check('... the lead is won and keeps its contact', leadRow.status === 'won' && leadRow.contact_id === contact, leadRow);
    const primary = await q(db, 'SELECT contact_id FROM pm.project_contacts WHERE project_id = $1 AND is_primary_client', [project?.id]);
    check('... the contact is the primary client, and the answer carries it', primary.length === 1 && primary[0].contact_id === contact && data?.projectContact?.contact_id === contact && data?.contact?.id === contact, { primary, pc: data?.projectContact });
    const members = await q(db, 'SELECT member_id FROM pm.project_members WHERE project_id = $1', [project?.id]);
    check('... the lead\'s members are on the project', members.length === 1 && members[0].member_id === member, members);

    const again = await convert(orchard, { project_name: 'Orchard Build Again' });
    check('converting twice is 409', again.status === 409, again);
  } finally {
    await server.close();
    await db.close();
  }
  if (failures.length) {
    console.error(`lead convert: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`lead convert: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
