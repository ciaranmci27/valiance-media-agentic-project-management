/**
 * The whole app schema (supabase/schema.sql) on PGlite: real tables, real
 * policies, real functions and triggers, with small stand-ins only for what
 * Supabase provides around it (auth, storage, vault, pg_cron, pg_net).
 * Nothing touches a live database.
 *
 * `createFullSchemaDatabase()` loads the canonical schema. Pass `schemaSql`
 * to load another copy (for example the schema before a migration, from git),
 * then apply the migration on top and compare.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { EMPTY_DATA_DIR_FILE, emptyDatabase, fromSnapshot, snapshotOf, type Snapshot } from './lib/pglite';

export const SCHEMA_PATH = join(__dirname, '..', 'supabase', 'schema.sql');

/** What Supabase provides that schema.sql leans on, reduced to the shape it uses. */
const SUPABASE_STANDINS = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
  -- Supabase's default grants on public, which schema.sql then narrows with REVOKEs.
  GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;
  CREATE SCHEMA auth;
  GRANT USAGE ON SCHEMA auth TO authenticated, anon, service_role;
  CREATE TABLE auth.users (id uuid PRIMARY KEY, email text, raw_user_meta_data jsonb DEFAULT '{}'::jsonb,
    raw_app_meta_data jsonb DEFAULT '{}'::jsonb, email_confirmed_at timestamptz, encrypted_password text,
    last_sign_in_at timestamptz, created_at timestamptz DEFAULT now());
  CREATE TABLE auth.identities (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, provider text NOT NULL,
    identity_data jsonb DEFAULT '{}'::jsonb, created_at timestamptz DEFAULT now());
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
    AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE
    AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), current_user::text) $$;
  CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE
    AS $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  CREATE SCHEMA storage;
  CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit bigint,
    allowed_mime_types text[]);
  CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text, name text,
    owner uuid, metadata jsonb);
  CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql IMMUTABLE
    AS $$ SELECT string_to_array(name, '/') $$;
  ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
  CREATE SCHEMA vault;
  CREATE TABLE vault.decrypted_secrets (name text, decrypted_secret text);
  CREATE SCHEMA cron;
  CREATE TABLE cron.job (jobid bigserial PRIMARY KEY, jobname text UNIQUE, schedule text, command text);
  CREATE FUNCTION cron.schedule(p_name text, p_schedule text, p_command text) RETURNS bigint LANGUAGE sql
    AS $$ INSERT INTO cron.job (jobname, schedule, command) VALUES (p_name, p_schedule, p_command)
          ON CONFLICT (jobname) DO UPDATE SET schedule = excluded.schedule, command = excluded.command
          RETURNING jobid $$;
  CREATE FUNCTION cron.unschedule(p_name text) RETURNS boolean LANGUAGE sql
    AS $$ DELETE FROM cron.job WHERE jobname = p_name RETURNING true $$;
  CREATE FUNCTION cron.unschedule(p_jobid bigint) RETURNS boolean LANGUAGE sql
    AS $$ DELETE FROM cron.job WHERE jobid = p_jobid RETURNING true $$;
  CREATE SCHEMA net;
  CREATE FUNCTION net.http_post(url text, body jsonb DEFAULT '{}'::jsonb, params jsonb DEFAULT '{}'::jsonb,
    headers jsonb DEFAULT '{}'::jsonb, timeout_milliseconds int DEFAULT 5000) RETURNS bigint LANGUAGE sql
    AS $$ SELECT 1::bigint $$;
`;

/** Extensions PGlite does not ship are provided by the stand-ins above. */
function withoutHostedExtensions(sql: string): string {
  return sql.replace(/CREATE EXTENSION IF NOT EXISTS (pg_cron|pg_net)( WITH SCHEMA \w+)?;/gi, '-- (stand-in) extension $1');
}

const NEWLINE = '\n';

/** DO blocks in schema.sql that check production data, which a fresh database does not have. */
const DATA_ASSERTIONS = ['At least one active Owner is required'];

/**
 * Top-level statements of a SQL file, split on semicolons outside quotes,
 * dollar-quoted bodies and comments.
 */
export function splitSqlStatements(sql: string): string[] {
  const out: string[] = [];
  const stripComments = (text: string) => text.replace(/--[^\n]*/g, '').trim();
  let start = 0;
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === '-' && sql[i + 1] === '-') {
      const end = sql.indexOf(NEWLINE, i);
      i = end < 0 ? sql.length : end + 1;
    } else if (ch === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end < 0 ? sql.length : end + 2;
    } else if (ch === "'") {
      // A quoted literal; '' inside it is an escaped quote.
      i++;
      while (i < sql.length) {
        if (sql[i] === "'" && sql[i + 1] === "'") i += 2;
        else if (sql[i] === "'") break;
        else i++;
      }
      i++;
    } else if (ch === '$') {
      const tag = sql.slice(i).match(/^\$[A-Za-z_]*\$/)?.[0];
      if (tag) {
        const end = sql.indexOf(tag, i + tag.length);
        i = end < 0 ? sql.length : end + tag.length;
      } else i++;
    } else if (ch === ';') {
      const statement = sql.slice(start, i + 1).trim();
      if (stripComments(statement) !== ';') out.push(statement);
      start = i + 1;
      i++;
    } else i++;
  }
  if (stripComments(sql.slice(start))) out.push(sql.slice(start).trim());
  return out;
}

/**
 * schema.sql is replayed statement by statement.
 *
 * strict (the current schema.sql): every statement
 * must succeed, as on a real Supabase, where the SQL editor runs the file as
 * one script and stops at the first error. Only the Realtime publication is
 * excused, since PGlite has no logical replication.
 *
 * lenient (older copies, read back from git for migration tests): those may
 * carry GRANT/REVOKE lines for signatures a later section replaced, and data
 * checks a fresh database cannot pass, so such failures are reported instead.
 */
export async function applySchema(db: PGlite, sql: string, options: { strict?: boolean } = {}): Promise<{ skipped: string[] }> {
  const skipped: string[] = [];
  // Working copies may carry CRLF (git autocrlf); function bodies must compare equal either way.
  for (const statement of splitSqlStatements(withoutHostedExtensions(sql.replace(/\r\n/g, NEWLINE)))) {
    const body = statement.replace(/^(\s*--[^\n]*\n)+/, '').trimStart();
    // Sections wrapped in BEGIN/COMMIT run statement by statement here, so a
    // tolerated failure cannot abort the rest of the block.
    if (/^(BEGIN|COMMIT|START TRANSACTION)\s*;$/i.test(body)) continue;
    try {
      await db.exec(statement);
    } catch (error) {
      const message = (error as Error).message;
      const dataAssertion = /^DO\s/i.test(body) && DATA_ASSERTIONS.some((text) => message.includes(text));
      // Supabase Realtime is hosted infrastructure; its publication is not part of what tests read.
      const realtime = body.includes('supabase_realtime');
      if (realtime || (!options.strict && (/^(GRANT|REVOKE)\s/i.test(body) || dataAssertion))) {
        skipped.push(`${body.split(NEWLINE)[0]} (${message})`);
        continue;
      }
      throw new Error(`${(error as Error).message}${NEWLINE}--- in statement:${NEWLINE}${body.slice(0, 600)}`);
    }
  }
  return { skipped };
}

// Only test:core provides this private directory. Suites in a run share the
// pristine install, never a writable database. The runner removes it on exit.
function templateFile(sql: string) {
  const dir = process.env.PM_TEST_RUN_DIR;
  if (!dir || process.env.PM_TEST_PGLITE_CACHE) return;
  const key = createHash('sha256').update(sql).update(EMPTY_DATA_DIR_FILE)
    .update(readFileSync(__filename)).update(readFileSync(require.resolve('./lib/pglite'))).digest('hex');
  return join(dir, `schema-${key}.gz`);
}

function readTemplate(file: string): Snapshot | null {
  try {
    const bytes = gunzipSync(readFileSync(file), { maxOutputLength: 128 * 1024 * 1024 });
    const end = bytes.indexOf(10);
    const settings = JSON.parse(bytes.toString('utf8', 0, end));
    return { settings, dataDir: new Blob([bytes.subarray(end + 1)]) };
  } catch {
    // Missing, incomplete or damaged: install from SQL as usual.
    return null;
  }
}

async function saveTemplate(file: string, snapshot: Snapshot) {
  if (existsSync(file)) return;
  try {
    const header = Buffer.from(JSON.stringify(snapshot.settings) + NEWLINE);
    const data = Buffer.from(await snapshot.dataDir.arrayBuffer());
    const bytes = gzipSync(Buffer.concat([header, data]), { level: 1 });
    // First writer wins. A concurrent reader only accepts a complete gzip.
    writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
  } catch {
    // Another suite won or the filesystem is full. The in-memory copy still works.
  }
}

/** The current schema.sql's database, once built in this process. */
let currentSnapshot: Promise<Snapshot> | null = null;

/**
 * A database built from schema.sql. Older copies read back from git may
 * come as two files (the agent tables were supabase/schema_ai_agent.sql until
 * 1.2.0): pass that one as agentSchemaSql to apply it after.
 */
export async function createFullSchemaDatabase(options: { schemaSql?: string; agentSchemaSql?: string } = {}): Promise<PGlite> {
  // The current schema.sql is built once per process; later calls copy it
  // (about 10 seconds less each, in suites that make several databases).
  const current = options.schemaSql === undefined && !options.agentSchemaSql;
  const saved = current && currentSnapshot ? await currentSnapshot.catch(() => null) : null;
  if (saved) return fromSnapshot(saved);
  const sql = options.schemaSql ?? readFileSync(SCHEMA_PATH, 'utf8');
  const file = current && templateFile(sql);
  const template = file && readTemplate(file);
  if (template) {
    const copy = await fromSnapshot(template);
    currentSnapshot = Promise.resolve(template);
    return copy;
  }
  const db = await emptyDatabase();
  await db.exec(SUPABASE_STANDINS);
  // The file as it ships installs on a fresh database with no error; an older copy may not.
  await applySchema(db, sql, { strict: options.schemaSql === undefined });
  if (options.agentSchemaSql) await applySchema(db, options.agentSchemaSql);
  // The guard on pm.api_keys reads this table (safe_key_replace), which a copy
  // cut off before that migration's section does not have yet.
  if (options.schemaSql !== undefined && sql.includes('FROM pm.api_key_secrets s')) {
    await db.exec(/CREATE TABLE IF NOT EXISTS pm\.api_key_secrets \([\s\S]*?\n\);/.exec(readFileSync(SCHEMA_PATH, 'utf8'))![0]);
  }
  // Seeding: tests insert a login and get a member, as installs before 2.0
  // did. Installs have no trigger on auth.users since 2.0 (the server adds
  // members); test:pm-schema checks a real install without it.
  if (options.schemaSql === undefined) {
    await db.exec('CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION pm.handle_new_user()');
  }
  if (options.schemaSql !== undefined || options.agentSchemaSql) {
    // Older agent files re-added the role check without 'owner'; production has it.
    // Only for a 1.x copy (2.0 has no public.team_members).
    await db.exec(`DO $fix$ BEGIN IF to_regclass('public.team_members') IS NOT NULL THEN
      ALTER TABLE public.team_members DROP CONSTRAINT IF EXISTS team_members_role_check,
        ADD CONSTRAINT team_members_role_check CHECK (role IN ('owner', 'admin', 'member', 'guest', 'agent'));
    END IF; END $fix$`);
  }
  if (current && !currentSnapshot) {
    // Copied before the caller changes anything. A failed copy only loses the speed-up.
    currentSnapshot = snapshotOf(db);
    const snapshot = await currentSnapshot.catch(() => null);
    if (!snapshot) currentSnapshot = null;
    else if (file) await saveTemplate(file, snapshot);
  }
  return db;
}

/** schema.sql as it was just before a migration was committed (its parent commit's copy). */
/**
 * The database schema as a git ref had it, as one SQL text. Until 1.2.0 the
 * agent tables were a second file run after schema.sql: the two are joined in
 * that order, as a fresh install of that commit ran them.
 */
export function schemaAt(ref: string): string {
  const show = (path: string) => execFileSync('git', ['show', `${ref}:./supabase/${path}`], {
    cwd: join(__dirname, '..'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
  });
  const schema = show('schema.sql');
  let agentSchema = '';
  try {
    agentSchema = show('schema_ai_agent.sql');
  } catch {
    // Not there: that commit's schema.sql already holds the agent tables.
  }
  return agentSchema ? [schema, agentSchema].join(NEWLINE) : schema;
}

export function schemaBeforeMigration(migration: string): string {
  const git = (args: string[]) => execFileSync('git', args, { cwd: join(__dirname, '..'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const added = git(['log', '--diff-filter=A', '--format=%H', '--', `supabase/migrations/${migration}`]).trim().split(NEWLINE).pop();
  if (!added) throw new Error(`${migration} is not committed`);
  return schemaAt(`${added}^`);
}

/**
 * Every migration from `first` on, in order, each applied twice in a row (they
 * re-run safely): a database from schemaBeforeMigration(first) then reaches
 * today's schema, comparable with schema.sql.
 */
export async function applyMigrationsFrom(db: PGlite, first: string): Promise<void> {
  const dir = join(__dirname, '..', 'supabase', 'migrations');
  for (const name of readdirSync(dir).filter((file) => file.endsWith('.sql') && file >= first).sort()) {
    const sql = readFileSync(join(dir, name), 'utf8');
    await db.exec(sql);
    await db.exec(sql);
  }
}

/** Run as a signed-in member (RLS applies), or as the service role with `null`. */
export async function actAs(db: PGlite, authUserId: string | null): Promise<void> {
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [authUserId ?? '']);
  // What auth.role() reads, as PostgREST sets it from the JWT.
  await db.query("SELECT set_config('request.jwt.claim.role', $1, false)", [authUserId ? 'authenticated' : 'service_role']);
  await db.exec(authUserId ? 'SET ROLE authenticated' : 'SET ROLE service_role');
}
