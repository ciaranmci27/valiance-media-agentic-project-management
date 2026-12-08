/**
 * Approving a bundle of suggestions as one task, from the browser: the real
 * approveTaskSuggestionBundle with the real supabase-js client, signed in as
 * a reviewer (row level security applies), against the whole schema on
 * PGlite behind the PostgREST stand-in. Checks what it makes (one task, a
 * section per member, the criteria joined), the races it tolerates (a member
 * someone else reviewed is skipped), what it refuses (a project in Trash, a
 * bundle nobody can claim) and that a failed task leaves the members pending.
 *
 * It also counts the round trips the write takes and times it with a
 * simulated network delay per request (BUNDLE_LATENCY_MS, default 40 ms, a
 * typical browser to Supabase round trip), so the cost of each sequential
 * step shows: the write must not grow with the bundle's size.
 *
 *   npm run -s test:suggestion-bundle
 */
import type { PGlite } from '@electric-sql/pglite';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { createPmClient } from '../src/lib/supabase/pm-client';
import { approveTaskSuggestionBundle } from '../src/lib/supabase/queries';

type Loose = Record<string, unknown>;
const USER_HEADER = 'x-test-user';
const LOGIN = { id: '00000000-0000-4000-8000-00000000b501', email: 'olivia@example.com' };
const LATENCY_MS = Number(process.env.BUNDLE_LATENCY_MS ?? 40);

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1200)}`);
}

async function seed(db: PGlite) {
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => {
    await db.exec('RESET ROLE');
    return (await db.query<T>(sql, params)).rows;
  };
  await db.exec('DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users');
  await q("INSERT INTO pm.business_settings (business_name) SELECT 'Acme' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
  await q('UPDATE pm.workspace_modules SET enabled = true');
  const owner = (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role) VALUES ('Olivia', $1, 'owner') RETURNING id", [LOGIN.email]))[0].id;
  await q('INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())', [LOGIN.id, LOGIN.email]);
  await q('UPDATE pm.team_members SET auth_user_id = $1 WHERE id = $2', [LOGIN.id, owner]);
  const agent = (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role, title) VALUES ('Greg', 'greg@agents.example.com', 'agent', 'Auditor') RETURNING id"))[0].id;
  const project = (await q<{ id: string }>("INSERT INTO pm.projects (name) VALUES ('Shop') RETURNING id"))[0].id;
  for (const m of [owner, agent]) await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [project, m]);
  const goal = (await q<{ id: string }>("INSERT INTO pm.project_goals (project_id, title) VALUES ($1, 'Checkout') RETURNING id", [project]))[0].id;
  // The fake PostgREST reads whole rows and projects them, so members need every projects column here.
  await q('GRANT SELECT ON pm.projects TO authenticated');
  let n = 0;
  const bundle = async (size: number, projectId = project) => {
    const key = crypto.randomUUID();
    const ids: string[] = [];
    for (let i = 0; i < size; i++) {
      n++;
      const metadata = {
        acceptance_criteria: [`Criterion ${n}`, 'Checkout still works'],
        proposed_fix: `Fix ${n}`,
        bundle_reason: 'Checkout fixes',
      };
      ids.push((await q<{ id: string }>(
        `INSERT INTO pm.task_suggestions (project_id, goal_id, title, description, reasoning, priority, proposed_by, bundle_key, metadata, created_at)
         VALUES ($1, $2, $3, $4, 'Why', $5, $6, $7, $8, now() - make_interval(mins => $9)) RETURNING id`,
        [projectId, goal, `Member ${n}`, `Description ${n}`, i === 0 ? 'medium' : 'high', agent, key, JSON.stringify(metadata), n],
      ))[0].id);
    }
    return ids;
  };
  return { q, owner, agent, project, goal, bundle };
}

async function main() {
  const db = await createFullSchemaDatabase();
  const s = await seed(db);
  const server = await startFakePostgrest(db, { userHeader: USER_HEADER });

  // Every request the browser makes is counted, and waits LATENCY_MS before it goes, as a network would.
  // A round trip is a request that starts while none is on its way: requests sent together count once.
  let requests = 0;
  let roundTrips = 0;
  let inFlight = 0;
  let delay = 0;
  const countingFetch: typeof fetch = async (input, init) => {
    requests++;
    if (inFlight === 0) roundTrips++;
    inFlight++;
    try {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      return await fetch(input, init);
    } finally {
      inFlight--;
    }
  };
  const reset = () => { requests = 0; roundTrips = 0; };
  const browser = createPmClient(server.url, 'fake-anon-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { [USER_HEADER]: LOGIN.id }, fetch: countingFetch },
  });
  const statusOf = async (ids: string[]) => (await s.q<{ id: string; status: string; converted_task_id: string | null }>(
    'SELECT id, status, converted_task_id FROM pm.task_suggestions WHERE id = ANY($1::uuid[])', [ids]));

  try {
    // ── What it makes ──────────────────────────────────────────────────
    const three = await s.bundle(3);
    reset();
    const made = await approveTaskSuggestionBundle(browser, three, { title: 'Checkout fixes', priority: 'high' }, s.owner);
    const trips = roundTrips;
    const rows = await statusOf(three);
    const task = (await s.q<Loose>('SELECT * FROM pm.tasks WHERE id = $1', [made.task.id]))[0];
    const criteria = await s.q<{ criterion: string }>('SELECT criterion FROM pm.task_acceptance_criteria WHERE task_id = $1 ORDER BY sort_order', [made.task.id]);
    check('bundle: every member is approved and linked to the one task', rows.length === 3 && rows.every((r) => r.status === 'approved' && r.converted_task_id === made.task.id), rows);
    check('bundle: the answer carries every member, linked', made.suggestions.length === 3 && made.suggestions.every((m) => m.converted_task_id === made.task.id) && made.skipped.length === 0, made);
    check('bundle: the task takes the reviewer\'s title and priority', task?.title === 'Checkout fixes' && task?.priority === 'high', task);
    const description = String(task?.description ?? '');
    check('bundle: one section per member, verbatim, with its fix', ['Member 1', 'Member 2', 'Member 3'].every((t) => description.includes(`## ${t}`)) && description.includes('Proposed fix: Fix 2') && description.split('\n\n---\n\n').length === 3, description);
    check('bundle: the criteria are joined without repeats', criteria.map((c) => c.criterion).join('|') === 'Criterion 1|Checkout still works|Criterion 2|Criterion 3', criteria);
    check('bundle: the answer carries the criteria it saved', made.task.acceptance_criteria.length === 4, made.task.acceptance_criteria);
    check('bundle: the task starts from the first member (source, goal)', task?.source_task_suggestion_id === made.suggestions.find((m) => m.title === description.match(/## (Member \d)/)?.[1])?.id && task?.project_goal_id === s.goal, task);
    check(`bundle: the write takes at most 4 round trips for three members (took ${trips})`, trips <= 4, { trips, requests });

    // The default title, when the reviewer gives none.
    const two = await s.bundle(2);
    const plain = await approveTaskSuggestionBundle(browser, two, {}, s.owner);
    check('bundle: with no title it is the first member\'s, with the count', / \(\+1 bundled\)$/.test(plain.task.title), plain.task.title);

    // ── Races and refusals ──────────────────────────────────────────────
    const raced = await s.bundle(3);
    await s.q("UPDATE pm.task_suggestions SET status = 'rejected' WHERE id = $1", [raced[1]]);
    const partial = await approveTaskSuggestionBundle(browser, raced, {}, s.owner);
    const racedRows = await statusOf(raced);
    check('race: a member someone else reviewed is skipped, the rest still make the task',
      partial.skipped.length === 1 && partial.skipped[0] === raced[1] && partial.suggestions.length === 2
        && racedRows.find((r) => r.id === raced[1])?.status === 'rejected' && racedRows.filter((r) => r.converted_task_id === partial.task.id).length === 2, { partial, racedRows });

    const gone = await s.bundle(2);
    await s.q("UPDATE pm.task_suggestions SET status = 'declined' WHERE id = ANY($1::uuid[])", [gone]);
    let goneError = '';
    try { await approveTaskSuggestionBundle(browser, gone, {}, s.owner); } catch (error) { goneError = error instanceof Error ? error.message : String(error); }
    check('race: a bundle nobody can claim is refused', goneError === 'Suggestion has already been reviewed', goneError);

    const trashedProject = (await s.q<{ id: string }>("INSERT INTO pm.projects (name) VALUES ('Old') RETURNING id"))[0].id;
    await s.q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [trashedProject, s.owner]);
    const inTrash = await s.bundle(2, trashedProject);
    await s.q('UPDATE pm.projects SET deleted_at = now() WHERE id = $1', [trashedProject]);
    let trashError: unknown = null;
    try { await approveTaskSuggestionBundle(browser, inTrash, {}, s.owner); } catch (error) { trashError = error; }
    check('refused: a bundle in a project in Trash makes nothing', !!trashError && (await statusOf(inTrash)).every((r) => r.status === 'pending' && !r.converted_task_id), trashError);

    const mixed = [(await s.bundle(1))[0], (await s.bundle(1))[0]];
    const otherProject = (await s.q<{ id: string }>("INSERT INTO pm.projects (name) VALUES ('Other') RETURNING id"))[0].id;
    await s.q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [otherProject, s.owner]);
    await s.q('UPDATE pm.task_suggestions SET project_id = $1 WHERE id = $2', [otherProject, mixed[1]]);
    let mixedError = '';
    try { await approveTaskSuggestionBundle(browser, mixed, {}, s.owner); } catch (error) { mixedError = error instanceof Error ? error.message : String(error); }
    check('refused: members from two projects', mixedError === 'Bundle members must share one project' && (await statusOf(mixed)).every((r) => r.status === 'pending'), mixedError);

    let missingError = '';
    try { await approveTaskSuggestionBundle(browser, [three[0], crypto.randomUUID()], {}, s.owner); } catch (error) { missingError = error instanceof Error ? error.message : String(error); }
    check('refused: a member that no longer exists', missingError === 'Some bundle members no longer exist', missingError);

    // A task the database refuses (a priority it does not know) leaves every member pending again.
    const refused = await s.bundle(3);
    let refusedError: unknown = null;
    try { await approveTaskSuggestionBundle(browser, refused, { priority: 'whenever' }, s.owner); } catch (error) { refusedError = error; }
    const refusedRows = await statusOf(refused);
    check('rollback: a task that fails to save leaves every member pending, unreviewed', !!refusedError && refusedRows.every((r) => r.status === 'pending' && !r.converted_task_id), { refusedError, refusedRows });
    const reviewedStamps = await s.q<Loose>('SELECT reviewed_by, reviewed_at FROM pm.task_suggestions WHERE id = ANY($1::uuid[])', [refused]);
    check('rollback: the review stamps are cleared too', reviewedStamps.every((r) => r.reviewed_by === null && r.reviewed_at === null), reviewedStamps);

    // ── Timing ──────────────────────────────────────────────────────────
    // Wall time with a simulated network delay per request, for bundles of 2, 3 and 5.
    delay = LATENCY_MS;
    const timings: string[] = [];
    for (const size of [2, 3, 5]) {
      const runs: number[] = [];
      let trips = 0;
      let sent = 0;
      for (let i = 0; i < 5; i++) {
        const ids = await s.bundle(size);
        reset();
        const started = performance.now();
        await approveTaskSuggestionBundle(browser, ids, { title: 'Timed' }, s.owner);
        runs.push(performance.now() - started);
        trips = roundTrips;
        sent = requests;
      }
      runs.sort((a, b) => a - b);
      timings.push(`${size} members: ${trips} round trips (${sent} requests), median ${Math.round(runs[2])} ms of 5 runs (${LATENCY_MS} ms per request)`);
      if (size === 5) check(`timing: five members take no more round trips than three (took ${trips})`, trips <= 4, trips);
    }
    delay = 0;
    console.log(timings.map((line) => `  ${line}`).join('\n'));
  } finally {
    await server.close();
    await db.close();
  }

  if (failures.length) {
    console.error(`\nverify-suggestion-bundle: ${failures.length} failed, ${passed} passed`);
    failures.forEach((f) => console.error(`  FAIL ${f}`));
    process.exit(1);
  }
  console.log(`verify-suggestion-bundle: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
