/**
 * The test databases (scripts/lib/pglite.ts, createFullSchemaDatabase):
 * - emptyDatabase() starts from the saved empty data directory, works like a
 *   new PGlite, and saves that directory when it is missing;
 * - a damaged saved directory is replaced, never used;
 * - createFullSchemaDatabase() copies after the first build keep the session's
 *   search_path and are separate databases: a write in one is not in another.
 *
 *   npm run -s test:test-databases
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFullSchemaDatabase } from './full-schema-db';
import { PGlite } from '@electric-sql/pglite';
import { EMPTY_DATA_DIR_FILE, emptyDatabase, fromSnapshot, snapshotOf } from './lib/pglite';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}

async function main() {
  // Empty databases.
  const first = await emptyDatabase();
  check('empty: the saved data directory exists after the first database', existsSync(EMPTY_DATA_DIR_FILE) && statSync(EMPTY_DATA_DIR_FILE).size > 1_000_000, EMPTY_DATA_DIR_FILE);
  const second = await emptyDatabase();
  const tables = async (db: Awaited<ReturnType<typeof emptyDatabase>>) => Number((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')")).rows[0].n);
  check('empty: a database from the saved directory has no tables of its own', await tables(second) === 0);
  await first.exec('CREATE TABLE only_here (id int); INSERT INTO only_here VALUES (1);');
  check('empty: databases are separate', await tables(second) === 0 && await tables(first) === 1);
  // The one new PGlite here: what a database from the saved directory must match.
  const reference = new PGlite();
  const plain = await reference.query<{ s: string; e: string }>("SELECT current_setting('search_path') AS s, current_setting('server_encoding') AS e");
  const loaded = await second.query<{ s: string; e: string }>("SELECT current_setting('search_path') AS s, current_setting('server_encoding') AS e");
  check('empty: the same defaults as a new PGlite (search_path, encoding)', JSON.stringify(loaded.rows) === JSON.stringify(plain.rows), [loaded.rows, plain.rows]);
  await Promise.all([first.close(), second.close(), reference.close()]);

  // A damaged saved directory: replaced, and the database still works. In a
  // child process with its own file, so suites running beside this one never read it.
  const dir = mkdtempSync(join(tmpdir(), 'pm-pglite-cache-'));
  try {
    const damaged = join(dir, 'empty.tar');
    writeFileSync(damaged, Buffer.from('not a tar file'));
    const child = await runChild('--damaged-child', { PM_TEST_PGLITE_CACHE: damaged });
    check('empty: a damaged saved directory still gives a working database', child.code === 0 && child.out.includes('child ok'), child);
    check('empty: and the damaged file is replaced with a good one', statSync(damaged).size > 1_000_000, statSync(damaged).size);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // A loaded database must not keep its process alive: Postgres starts it as
  // after a crash, with a startup progress timer that re-arms every 10 s.
  const started = Date.now();
  const exiting = await runChild('--exit-child', {});
  check('loaded databases: a script that ends without process.exit still ends', exiting.code === 0 && exiting.out.includes('child ok') && Date.now() - started < 60_000, { ...exiting, ms: Date.now() - started });

  // A private run directory also tests a cold install inside the parallel suite.
  const runDir = mkdtempSync(join(tmpdir(), 'pm-template-'));
  process.env.PM_TEST_RUN_DIR = runDir;
  try {
    await checkCopies(runDir);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }

  if (failures.length) {
    console.error(`test databases: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  x ${failure}`);
    process.exit(1);
  }
  console.log(`test databases: all ${passed} checks passed`);
}

async function checkCopies(runDir: string) {
  const built = await createFullSchemaDatabase();
  const copy = await createFullSchemaDatabase();
  const path = async (db: typeof built) => (await db.query<{ s: string }>("SELECT current_setting('search_path') AS s")).rows[0].s;
  check('full schema: a copy keeps the search_path schema.sql sets', await path(copy) === await path(built) && /\bpm\b/.test(await path(copy)), [await path(built), await path(copy)]);
  // schema.sql seeds rows of its own: compare with what a fresh build holds.
  const count = async (db: typeof built) => Number((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM pm.projects WHERE name = 'Only in the first'")).rows[0].n);
  await built.query("INSERT INTO pm.projects (name) VALUES ('Only in the first')");
  check('full schema: a copy is a separate database', await count(built) === 1 && await count(copy) === 0, [await count(built), await count(copy)]);
  const third = await createFullSchemaDatabase();
  check('full schema: a later copy starts clean, not from a changed database', await count(third) === 0);
  const seeded = (db: typeof built) => db.query<{ n: number }>("SELECT (SELECT count(*) FROM pm.role_permissions)::int + (SELECT count(*) FROM pm.workspace_modules)::int AS n");
  check('full schema: a copy holds the rows schema.sql seeds', (await seeded(third)).rows[0].n > 0 && (await seeded(third)).rows[0].n === (await seeded(copy)).rows[0].n);
  check('full schema: unqualified names reach the app tables in a copy', Number((await third.query<{ n: number }>("SELECT count(*)::int AS n FROM projects WHERE name = 'Only in the first'")).rows[0].n) === 0);
  await Promise.all([built.close(), copy.close(), third.close()]);

  const files = readdirSync(runDir);
  check('full schema: one pristine template per run', files.length === 1, files);
  if (files.length !== 1) return;
  for (const mode of ['warm', 'damaged']) {
    if (mode === 'damaged') writeFileSync(join(runDir, files[0]), 'incomplete');
    const probe = await runChild('--schema-child', { EXPECT_BUILD: mode });
    check(`full schema: isolated child (${mode})`, probe.code === 0 && probe.out.includes('child ok'), probe);
  }
}

async function schemaChild() {
  // Count the actual schema installs without relying on a timing threshold.
  const exec = PGlite.prototype.exec;
  let calls = 0;
  PGlite.prototype.exec = function (...args) { calls++; return exec.apply(this, args); };
  const db = await createFullSchemaDatabase();
  if ((calls > 0) !== (process.env.EXPECT_BUILD === 'damaged')) throw new Error(`unexpected replay: ${calls} calls`);
  const rows = await db.query("SELECT 1 FROM projects WHERE name = 'Only in the first'");
  if (rows.rows.length) throw new Error('test writes leaked into the template');
  await db.close();
  console.log('child ok');
}

/** This file again in a child process, stopped after 10 minutes (it hangs then; a busy machine takes more than one); its exit code and the end of its output. */
function runChild(flag: string, env: Record<string, string>): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const run = spawn(process.execPath, [...process.execArgv, __filename, flag], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => run.kill('SIGKILL'), 600_000);
    let out = '';
    run.stdout.on('data', (chunk: Buffer) => { out += chunk; });
    run.stderr.on('data', (chunk: Buffer) => { out += chunk; });
    run.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out: out.slice(-2000) });
    });
  });
}

/** Both children end on their own, with no process.exit: an open handle would keep them running. */
async function damagedChild() {
  const db = await emptyDatabase();
  await db.query('SELECT 1');
  console.log('child ok');
}

async function exitChild() {
  const empty = await emptyDatabase();
  await empty.exec('SET search_path = pg_catalog, public;');
  const copy = await fromSnapshot(await snapshotOf(empty));
  await copy.query('SELECT 1');
  console.log('child ok');
}

const child = process.argv.includes('--schema-child') ? schemaChild : process.argv.includes('--damaged-child') ? damagedChild : process.argv.includes('--exit-child') ? exitChild : null;
(child ? child() : main()).catch((error) => {
  console.error(error);
  process.exit(1);
});
