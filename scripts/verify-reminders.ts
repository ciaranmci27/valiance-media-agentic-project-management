/**
 * Reminders: who sees and changes them (row level security), a task moved to
 * done closing its reminders (and reopening them when it moves back), and the
 * due bells. Runs the real migration, twice, on PGlite (real Postgres) over
 * minimal tables; nothing touches a live database.
 *
 *   npm run -s test:reminders
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareReminders, reminderGroup, reminderOwnerChoices, whenLabel } from '../src/lib/reminders';
import { setAppTimeZone } from '../src/lib/time-zone';
import type { Reminder } from '../src/lib/types';
import { emptyDatabase } from './lib/pglite';
import { actAs, createFullSchemaDatabase } from './full-schema-db';

const MIGRATION = join(__dirname, '..', 'supabase', 'migrations', '20261021215512_create_reminders.sql');
const TASK_LINKS = join(__dirname, '..', 'supabase', 'migrations', '20261206600000_task_links.sql');
const OWNER_ZONES = join(__dirname, '..', 'supabase', 'migrations', '20261224200000_agent_ux.sql');
const OWNER_GUARD = join(__dirname, '..', 'supabase', 'migrations', '20261212200000_reminder_owner_guard.sql');

const OWNER_USER = '00000000-0000-0000-0000-0000000000a1';
const MATE_USER = '00000000-0000-0000-0000-0000000000a2';
const STRANGER_USER = '00000000-0000-0000-0000-0000000000a3';
const OWNER = '00000000-0000-0000-0000-0000000000b1';
const MATE = '00000000-0000-0000-0000-0000000000b2';
const STRANGER = '00000000-0000-0000-0000-0000000000b3';
const P1 = '00000000-0000-0000-0000-0000000000c1';
const P2 = '00000000-0000-0000-0000-0000000000c2';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}

/** Who the "For" picker offers: the API's rule (agents and task managers name someone else), on a task or project only. */
function ownerChoiceChecks() {
  const team = [
    { id: 'me', name: 'Morgan', role: 'owner' },
    { id: 'zed', name: 'Zed', role: 'member', project_access: 'all' as const },
    { id: 'amy', name: 'Amy', role: 'member', project_access: 'member' as const },
    { id: 'out', name: 'Bea', role: 'member', project_access: 'member' as const },
    { id: 'gone', name: 'Cal', role: 'member', status: 'suspended' },
    { id: 'bot', name: 'Atlas', role: 'agent', project_access: 'member' as const },
  ];
  const project = { member_ids: ['me', 'amy', 'bot'] };
  const choices = reminderOwnerChoices({ meId: 'me', canGiveOthers: true, project, team });
  check('for: me first, then people who can open the project by name, then agents',
    JSON.stringify(choices?.map((c) => c.id)) === JSON.stringify(['me', 'amy', 'zed', 'bot']), choices);
  check('for: me is marked, an agent is marked', choices?.[0].isMe === true && choices?.[3].isAgent === true && choices?.[1].isAgent === false, choices);
  check('for: a standalone reminder has nothing to pick', reminderOwnerChoices({ meId: 'me', canGiveOthers: true, project: null, team }) === null);
  check('for: someone who may only write their own gets no picker', reminderOwnerChoices({ meId: 'me', canGiveOthers: false, project, team }) === null);
  const kept = reminderOwnerChoices({ meId: 'me', canGiveOthers: true, project, team, currentOwnerId: 'out' });
  check('for: the owner it has stays listed even when they no longer qualify', kept?.some((c) => c.id === 'out') === true, kept);
}

/**
 * Who a reminder is for, written straight to the table by a signed-in member
 * (20261212200000_reminder_owner_guard.sql on the full schema): row security
 * lets anyone who can see a shared reminder update it, and the guard keeps an
 * owner change to the API's rule (an agent or tasks.manage_all). The service
 * role is untouched.
 */
async function ownerGuardChecks() {
  const db = await createFullSchemaDatabase();
  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  const attempt = async (sql: string, params: unknown[] = []) => {
    try { await db.query(sql, params); return null; } catch (error) { return (error as Error).message; }
  };
  try {
    // The migration itself, on a schema without it, run twice (it re-runs safely).
    await q('DROP TRIGGER IF EXISTS reminders_guard_owner_change ON pm.reminders');
    await q('DROP FUNCTION IF EXISTS pm.guard_reminder_owner_change()');
    await db.exec(readFileSync(OWNER_GUARD, 'utf8'));
    await db.exec(readFileSync(OWNER_GUARD, 'utf8'));
    // Members are seeded by hand, not by sign-up.
    await db.exec('DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users');
    const person = async (name: string, role: string, user: string) => {
      await q('INSERT INTO auth.users (id, email) VALUES ($1, $2)', [user, `${name.toLowerCase()}@guard.example`]);
      const id = (await q<{ id: string }>('INSERT INTO pm.team_members (name, email, role, auth_user_id) VALUES ($1, $2, $3, $4) RETURNING id',
        [name, `${name.toLowerCase()}@guard.example`, role, user]))[0].id;
      return id;
    };
    const users = { mate: '00000000-0000-0000-0000-0000000000d1', manager: '00000000-0000-0000-0000-0000000000d2', bot: '00000000-0000-0000-0000-0000000000d3' };
    const mate = await person('Mate', 'member', users.mate);
    const manager = await person('Manager', 'member', users.manager);
    const bot = await person('Atlas', 'agent', users.bot);
    const other = (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role) VALUES ('Other', 'other@guard.example', 'member') RETURNING id"))[0].id;
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES
      ($1, 'tasks.manage_all', 'app', 'deny'), ($2, 'tasks.manage_all', 'app', 'allow'), ($3, 'tasks.manage_all', 'app', 'deny')`, [mate, manager, bot]);
    const project = (await q<{ id: string }>("INSERT INTO pm.projects (name) VALUES ('Guarded') RETURNING id"))[0].id;
    await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2), ($1, $3), ($1, $4), ($1, $5)', [project, mate, manager, bot, other]);
    const reminder = (await q<{ id: string }>("INSERT INTO pm.reminders (title, owner_id, project_id, created_by) VALUES ('Call the printer', $1, $2, $1) RETURNING id",
      [other, project]))[0].id;
    const ownerOf = async () => { await actAs(db, null); return (await q<{ owner_id: string }>('SELECT owner_id FROM pm.reminders WHERE id = $1', [reminder]))[0].owner_id; };

    await actAs(db, users.mate);
    const take = await attempt('UPDATE pm.reminders SET owner_id = $1 WHERE id = $2', [mate, reminder]);
    check('owner guard: a member who can see a shared reminder cannot take it by a direct write', !!take && (await ownerOf()) === other, take);
    await actAs(db, users.mate);
    const give = await attempt('UPDATE pm.reminders SET owner_id = $1 WHERE id = $2', [manager, reminder]);
    check('owner guard: ...nor give it to someone else', !!give && (await ownerOf()) === other, give);
    await actAs(db, users.mate);
    const tick = await attempt("UPDATE pm.reminders SET status = 'done', owner_id = owner_id WHERE id = $1", [reminder]);
    check('owner guard: they still tick it off (owner unchanged, nothing refused)', !tick, tick);
    await actAs(db, users.manager);
    const managerGives = await attempt('UPDATE pm.reminders SET owner_id = $1 WHERE id = $2', [mate, reminder]);
    check('owner guard: a task manager changes who it is for', !managerGives && (await ownerOf()) === mate, managerGives);
    await actAs(db, users.bot);
    const botGives = await attempt('UPDATE pm.reminders SET owner_id = $1 WHERE id = $2', [other, reminder]);
    check('owner guard: so does an agent', !botGives && (await ownerOf()) === other, botGives);
    await actAs(db, null);
    const service = await attempt('UPDATE pm.reminders SET owner_id = $1 WHERE id = $2', [mate, reminder]);
    check('owner guard: the service role (the API, which checks its own rule) is untouched', !service && (await ownerOf()) === mate, service);
  } finally {
    await db.close();
  }
}

/**
 * A reminder is due by its owner's clock. The bell (20261224200000_agent_ux)
 * and the screen agree: the owner's zone once they set one, else the
 * workspace's (the first Owner's) for the bell.
 */
async function ownerZoneChecks() {
  const at = (iso: string) => new Date(iso);
  const reminder = (remind_on: string, remind_at: string | null) => ({ remind_on, remind_at, status: 'open', created_at: '' }) as Reminder;
  const nine = reminder('2026-12-24', '09:00:00');
  check('screen: 9 am has not passed at 8:59 in the owner\'s zone', reminderGroup(nine, at('2026-12-24T15:59:00Z'), 'America/Phoenix') === 'today');
  check('screen: 9 am has passed at 9:01 there', reminderGroup(nine, at('2026-12-24T16:01:00Z'), 'America/Phoenix') === 'overdue');
  check('screen: today is the owner\'s day', whenLabel(nine, at('2026-12-25T05:00:00Z'), 'America/Phoenix') === 'Today 9 am'
    && whenLabel(nine, at('2026-12-23T16:00:00Z'), 'Asia/Tokyo') === 'Today 9 am', whenLabel(nine, at('2026-12-25T05:00:00Z'), 'America/Phoenix'));
  setAppTimeZone('Asia/Tokyo');
  check('screen: with no zone given it is the viewer\'s profile zone, not the browser\'s', reminderGroup(nine, at('2026-12-24T00:30:00Z')) === 'overdue'
    && reminderGroup(nine, at('2026-12-23T23:30:00Z')) === 'today');
  setAppTimeZone(null);
  check('screen: one with no time sorts at 8 am', [reminder('2026-12-24', '08:30:00'), reminder('2026-12-24', null), reminder('2026-12-24', '07:00:00')]
    .sort(compareReminders).map((r) => r.remind_at).join() === '07:00:00,,08:30:00');

  const db = await createFullSchemaDatabase();
  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  try {
    const security = async () => (await q(`SELECT prosecdef, proconfig::text, proacl::text, provolatile FROM pg_proc WHERE oid = 'pm.send_due_reminders(timestamptz)'::regprocedure`))[0];
    const source = async () => (await q<{ d: string }>("SELECT pg_get_functiondef('pm.send_due_reminders(timestamptz)'::regprocedure) d"))[0].d;
    const [shipped, shippedSource] = [await security(), await source()];
    await db.exec(readFileSync(TASK_LINKS, 'utf8'));
    const before = await security();
    await db.exec(readFileSync(OWNER_ZONES, 'utf8'));
    await db.exec(readFileSync(OWNER_ZONES, 'utf8'));
    check('migration: the bell keeps its grants, security mode and search_path', JSON.stringify(await security()) === JSON.stringify(before)
      && JSON.stringify(shipped) === JSON.stringify(before), { before, shipped });
    check('migration: schema.sql carries the same function', await source() === shippedSource);
    await db.exec('DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users');
    const person = async (name: string, role: string, zone: string | null) => {
      const id = (await q<{ id: string }>('INSERT INTO pm.team_members (name, email, role) VALUES ($1, $2, $3) RETURNING id', [name, `${name.toLowerCase()}@zones.example`, role]))[0].id;
      if (zone) await q('UPDATE pm.team_members SET timezone = $1 WHERE id = $2', [zone, id]);
      return id;
    };
    const boss = await person('Boss', 'owner', 'America/New_York');
    const people = { west: await person('West', 'member', 'America/Los_Angeles'), east: await person('East', 'member', 'Asia/Tokyo'),
      unset: await person('Unset', 'member', null), odd: await person('Odd', 'member', 'No/Where') };
    for (const id of [boss, ...Object.values(people)]) await q("INSERT INTO pm.reminders (title, owner_id, remind_on, remind_at) VALUES ('Call', $1, '2026-12-24', '09:00')", [id]);
    const rung = async (iso: string) => {
      const n = (await q<{ n: number }>('SELECT pm.send_due_reminders($1::timestamptz) n', [iso]))[0].n;
      const names = (await q<{ name: string }>('SELECT m.name FROM pm.reminders r JOIN pm.team_members m ON m.id = r.owner_id WHERE r.notified_at = $1::timestamptz ORDER BY m.name', [iso])).map((row) => row.name).join();
      return `${n}:${names}`;
    };
    check('bell: nobody is rung before their own 9 am', await rung('2026-12-23T23:59:00Z') === '0:');
    check('bell: Tokyo rings at 9 am in Tokyo, a day ahead of the workspace', await rung('2026-12-24T00:00:00Z') === '1:East');
    check('bell: the workspace zone rings its Owner, someone with no zone and one with an unknown zone', await rung('2026-12-24T14:00:00Z') === '3:Boss,Odd,Unset');
    check('bell: Los Angeles waits for its own 9 am', await rung('2026-12-24T16:59:00Z') === '0:' && await rung('2026-12-24T17:00:00Z') === '1:West');
    check('bell: nobody is rung twice', await rung('2026-12-25T17:00:00Z') === '0:');
  } finally {
    await db.close();
  }
}

async function main() {
  ownerChoiceChecks();
  await ownerGuardChecks();
  await ownerZoneChecks();
  const db = await emptyDatabase();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    GRANT USAGE ON SCHEMA auth TO authenticated;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
      AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    CREATE TABLE public.team_members (id uuid PRIMARY KEY, auth_user_id uuid, name text NOT NULL DEFAULT 'x');
    CREATE TABLE public.projects (id uuid PRIMARY KEY, name text NOT NULL);
    CREATE TABLE public.tasks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), project_id uuid NOT NULL REFERENCES public.projects(id),
      title text NOT NULL DEFAULT 'A task', status text NOT NULL DEFAULT 'todo');
    -- Who may open which project, and who holds tasks.manage_all.
    CREATE TABLE public.project_access (member_id uuid, project_id uuid);
    CREATE TABLE public.member_permissions (member_id uuid, permission_key text);
    CREATE TABLE public.team_member_notifications (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL, title text NOT NULL, message text, link text,
      is_read boolean NOT NULL DEFAULT false, entity_type text, entity_id text, created_at timestamptz NOT NULL DEFAULT now(),
      CONSTRAINT team_member_notifications_entity_type_check CHECK (entity_type IN ('task')));

    CREATE FUNCTION public.current_team_member_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER
      AS $$ SELECT id FROM public.team_members WHERE auth_user_id = auth.uid() LIMIT 1 $$;
    CREATE FUNCTION public.can_access_project(p uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
      AS $$ SELECT EXISTS (SELECT 1 FROM public.project_access WHERE project_id = p AND member_id = public.current_team_member_id()) $$;
    CREATE FUNCTION public.can_access_task(t uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
      AS $$ SELECT EXISTS (SELECT 1 FROM public.tasks WHERE id = t AND public.can_access_project(project_id)) $$;
    CREATE FUNCTION public.has_permission(k text, c text DEFAULT 'app') RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
      AS $$ SELECT EXISTS (SELECT 1 FROM public.member_permissions WHERE permission_key = k AND member_id = public.current_team_member_id()) $$;
    CREATE FUNCTION public.workspace_timezone() RETURNS text LANGUAGE sql STABLE AS $$ SELECT 'America/Phoenix' $$;
    CREATE FUNCTION public.upsert_notification(p_user uuid, p_title text, p_message text, p_link text, p_type text, p_id text)
      RETURNS void LANGUAGE sql SECURITY DEFINER
      AS $$ INSERT INTO public.team_member_notifications (user_id, title, message, link, entity_type, entity_id)
            VALUES (p_user, p_title, p_message, p_link, p_type, p_id) $$;

    INSERT INTO public.team_members (id, auth_user_id) VALUES
      ('${OWNER}', '${OWNER_USER}'), ('${MATE}', '${MATE_USER}'), ('${STRANGER}', '${STRANGER_USER}');
    INSERT INTO public.projects VALUES ('${P1}', 'Globex'), ('${P2}', 'Acme');
    INSERT INTO public.project_access VALUES ('${OWNER}', '${P1}'), ('${OWNER}', '${P2}'), ('${MATE}', '${P1}');
    INSERT INTO public.member_permissions VALUES ('${OWNER}', 'tasks.manage_all');
    GRANT SELECT ON public.tasks, public.projects, public.team_members TO authenticated;
  `);
  await db.exec(readFileSync(MIGRATION, 'utf8'));
  await db.exec(readFileSync(MIGRATION, 'utf8'));
  check('the migration runs twice', true);

  // Act as a signed-in member (RLS applies) or as the service role (it does not).
  const as = async (user: string | null) => {
    await db.exec('RESET ROLE');
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [user ?? '']);
    if (user) await db.exec('SET ROLE authenticated');
  };
  const tryQuery = async <T,>(sql: string, params: unknown[] = []) => {
    try {
      return { rows: (await db.query<T>(sql, params)).rows, error: null as string | null };
    } catch (error) {
      return { rows: [] as T[], error: (error as Error).message };
    }
  };
  const visible = async (user: string) => {
    await as(user);
    const { rows } = await db.query<{ title: string }>('SELECT title FROM public.reminders ORDER BY title');
    return rows.map((r) => r.title);
  };
  const task = async (project: string, title: string) => {
    await as(null);
    return (await db.query<{ id: string }>('INSERT INTO public.tasks (project_id, title) VALUES ($1, $2) RETURNING id', [project, title])).rows[0].id;
  };
  type Row = { id: string; status: string; project_id: string | null; completed_at: string | null; completed_by: string | null;
    closed_by_task: boolean; notified_at: string | null; created_by: string | null; source: string };
  const row = async (id: string) => {
    await as(null);
    return (await db.query<Row>('SELECT * FROM public.reminders WHERE id = $1', [id])).rows[0];
  };

  // --- Writing and seeing -------------------------------------------------
  const delivery = await task(P1, 'Update local delivery wording');
  await as(OWNER_USER);
  const mine = (await db.query<{ id: string }>(
    "INSERT INTO public.reminders (title, owner_id) VALUES ('  Renew the domain  ', $1) RETURNING id", [OWNER])).rows[0].id;
  const ask = (await db.query<{ id: string; project_id: string; created_by: string }>(
    "INSERT INTO public.reminders (title, owner_id, task_id) VALUES ('Ask Stephanie the 3 delivery questions', $1, $2) RETURNING id, project_id, created_by",
    [OWNER, delivery])).rows[0];
  check('a task reminder takes its task\'s project', ask.project_id === P1, ask);
  check('the creator is stamped from the signed-in member', ask.created_by === OWNER, ask);
  await db.query("INSERT INTO public.reminders (title, owner_id, project_id) VALUES ('Check the November ad budget', $1, $2)", [OWNER, P2]);

  check('the owner sees all three, title trimmed',
    JSON.stringify(await visible(OWNER_USER)) === JSON.stringify(['Ask Stephanie the 3 delivery questions', 'Check the November ad budget', 'Renew the domain']),
    await visible(OWNER_USER));
  check('a teammate on the project sees the task reminder only: never a private one, never a project they cannot open',
    JSON.stringify(await visible(MATE_USER)) === JSON.stringify(['Ask Stephanie the 3 delivery questions']), await visible(MATE_USER));
  check('someone with no access sees nothing', (await visible(STRANGER_USER)).length === 0);

  await as(MATE_USER);
  const forOther = await tryQuery("INSERT INTO public.reminders (title, owner_id) VALUES ('Private for someone else', $1)", [OWNER]);
  check('a standalone reminder cannot be made for someone else', !!forOther.error, forOther);
  const forOtherShared = await tryQuery(
    "INSERT INTO public.reminders (title, owner_id, task_id) VALUES ('Remind the owner', $1, $2) RETURNING id", [OWNER, delivery]);
  check('a shared one can (on a task the writer can open)', !forOtherShared.error, forOtherShared);
  await as(STRANGER_USER);
  const noAccess = await tryQuery("INSERT INTO public.reminders (title, owner_id, task_id) VALUES ('Sneak', $1, $2)", [STRANGER, delivery]);
  check('no reminder on a task the writer cannot open', !!noAccess.error, noAccess);
  await as(OWNER_USER);
  const timeOnly = await tryQuery("INSERT INTO public.reminders (title, owner_id, remind_at) VALUES ('Time but no day', $1, '09:00')", [OWNER]);
  check('a time needs a date', !!timeOnly.error, timeOnly);

  await as(MATE_USER);
  const touchPrivate = await db.query("UPDATE public.reminders SET title = 'hijacked' WHERE id = $1", [mine]);
  check('a teammate cannot change someone\'s private reminder', touchPrivate.affectedRows === 0);
  await db.query("UPDATE public.reminders SET status = 'done' WHERE id = $1", [ask.id]);
  let r = await row(ask.id);
  check('a teammate can tick off a shared reminder; who and when are stamped',
    r.status === 'done' && r.completed_by === MATE && !!r.completed_at && !r.closed_by_task, r);
  await as(MATE_USER);
  await db.query("UPDATE public.reminders SET status = 'open', created_by = $2, source = 'email' WHERE id = $1", [ask.id, MATE]);
  r = await row(ask.id);
  check('reopening clears the stamps; creator and source never change',
    r.status === 'open' && r.completed_at === null && r.completed_by === null && r.created_by === OWNER && r.source === 'manual', r);

  await as(MATE_USER);
  const mateDelete = await db.query('DELETE FROM public.reminders WHERE id = $1', [ask.id]);
  check('a teammate who neither owns nor wrote it cannot delete it', mateDelete.affectedRows === 0);

  // --- A task moved to done ---------------------------------------------
  await as(OWNER_USER);
  const tickedByHand = (await db.query<{ id: string }>(
    "INSERT INTO public.reminders (title, owner_id, task_id, status) VALUES ('Send the draft wording', $1, $2, 'done') RETURNING id",
    [OWNER, delivery])).rows[0].id;
  await as(null);
  await db.query("UPDATE public.tasks SET status = 'done' WHERE id = $1", [delivery]);
  const afterDone = (await db.query<Row & { title: string }>(
    'SELECT title, status, closed_by_task FROM public.reminders WHERE task_id = $1 ORDER BY title', [delivery])).rows;
  check('moving the task to done closes its open reminders',
    afterDone.every((x) => x.status === 'done')
      && afterDone.filter((x) => x.closed_by_task).map((x) => x.title).sort().join('|') === 'Ask Stephanie the 3 delivery questions|Remind the owner',
    afterDone);
  await db.query("UPDATE public.tasks SET status = 'in_progress' WHERE id = $1", [delivery]);
  const afterBack = Object.fromEntries((await db.query<{ title: string; status: string }>(
    'SELECT title, status FROM public.reminders WHERE task_id = $1', [delivery])).rows.map((x) => [x.title, x.status]));
  check('moving it back reopens the ones the move closed; one ticked by hand stays done',
    afterBack['Ask Stephanie the 3 delivery questions'] === 'open' && afterBack['Remind the owner'] === 'open'
      && afterBack['Send the draft wording'] === 'done', afterBack);
  check('the hand-ticked one keeps its own stamps', !(await row(tickedByHand)).closed_by_task);

  await db.query('UPDATE public.tasks SET project_id = $1 WHERE id = $2', [P2, delivery]);
  check('a task moved to another project takes its reminders along', (await row(ask.id)).project_id === P2);
  check('...so the teammate, who cannot open that project, no longer sees them', (await visible(MATE_USER)).length === 0, await visible(MATE_USER));
  await as(null);
  await db.query('UPDATE public.tasks SET project_id = $1 WHERE id = $2', [P1, delivery]);

  // --- Due bells ----------------------------------------------------------
  await as(null);
  await db.exec('DELETE FROM public.reminders');
  const dated = async (title: string, on: string | null, at: string | null, extra = '') =>
    (await db.query<{ id: string }>(
      `INSERT INTO public.reminders (title, owner_id, remind_on, remind_at${extra ? ', task_id' : ''})
       VALUES ($1, $2, $3, $4${extra ? ', $5' : ''}) RETURNING id`,
      extra ? [title, OWNER, on, at, extra] : [title, OWNER, on, at])).rows[0].id;
  const morning = await dated('Call the printer', '2026-11-02', null);
  const afternoon = await dated('Follow up with Stephanie', '2026-11-02', '14:30', delivery);
  await dated('Someday', null, null);
  const finished = await dated('Already handled', '2026-11-01', null);
  await db.query("UPDATE public.reminders SET status = 'done' WHERE id = $1", [finished]);

  const run = async (iso: string) => (await db.query<{ n: number }>('SELECT public.send_due_reminders($1::timestamptz) n', [iso])).rows[0].n;
  const bells = async () => (await db.query<{ message: string; link: string; entity_type: string }>(
    'SELECT message, link, entity_type FROM public.team_member_notifications ORDER BY created_at, message')).rows;

  check('7:59 am Phoenix: nothing is due yet', await run('2026-11-02T14:59:00Z') === 0);
  check('8:00 am Phoenix: a dated reminder with no time rings', await run('2026-11-02T15:00:00Z') === 1);
  check('the next run does not ring it again', await run('2026-11-02T15:05:00Z') === 0);
  check('2:30 pm: the timed one rings', await run('2026-11-02T21:30:00Z') === 1);
  const sent = await bells();
  check('bells name the task and link to it; a standalone one links to the reminders page',
    sent.length === 2 && sent[0].message === 'Call the printer' && sent[0].link === '/reminders'
      && sent[1].message === 'Follow up with Stephanie (Update local delivery wording)'
      && sent[1].link === `/projects/${P1}?task=${delivery}` && sent.every((b) => b.entity_type === 'reminder'), sent);
  check('undated and finished reminders never ring', await run('2027-01-01T00:00:00Z') === 0);

  await db.query("UPDATE public.reminders SET remind_on = '2026-11-03' WHERE id = $1", [morning]);
  check('moving the date resets it, and it rings again on the new day',
    (await row(morning)).notified_at === null && await run('2026-11-03T15:00:00Z') === 1);
  await db.query("UPDATE public.reminders SET title = 'Call the printer today' WHERE id = $1", [afternoon]);
  check('editing the text alone does not re-ring', (await row(afternoon)).notified_at !== null);

  const invoiceBell = await tryQuery(
    "INSERT INTO public.team_member_notifications (user_id, title, entity_type, entity_id) VALUES ($1, 'x', 'invoice', 'y')", [OWNER]);
  check('the bell accepts invoice notifications too', !invoiceBell.error, invoiceBell);

  await db.close();
  if (failures.length) {
    console.error(`reminders: ${passed} passed, ${failures.length} failed`);
    for (const f of failures) console.error(`FAIL ${f}`);
    process.exit(1);
  }
  console.log(`reminders: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
