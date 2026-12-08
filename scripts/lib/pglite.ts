/**
 * PGlite databases for the tests, without running initdb for each one.
 *
 * A new PGlite runs initdb in WebAssembly before its first query: about 5
 * seconds of CPU, and test:core makes hundreds of databases. emptyDatabase()
 * starts from a copy of that freshly initialised data directory instead,
 * which loads in about a second. The copy is made once per machine and
 * PGlite version, in node_modules/.cache/pm-pglite (removed with
 * node_modules), and once per process in memory.
 *
 * snapshotOf() and fromSnapshot() copy a built database, with the session
 * settings its SQL left (search_path), for a helper that builds the same
 * database several times in one process.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

/** The package folder, from its entry point (dist/index.cjs; its exports hide package.json). */
const PACKAGE_DIR = join(dirname(require.resolve('@electric-sql/pglite')), '..');
const VERSION = (JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8')) as { version: string }).version;
/** node_modules/.cache/pm-pglite/empty-<version>.tar, beside the package (PM_TEST_PGLITE_CACHE for a test of this file). */
export const EMPTY_DATA_DIR_FILE = process.env.PM_TEST_PGLITE_CACHE || join(dirname(dirname(PACKAGE_DIR)), '.cache', 'pm-pglite', `empty-${VERSION}.tar`);

let emptyInProcess: Promise<Blob | null> | null = null;

/**
 * A database from a saved data directory. Postgres starts it as after a
 * crash, and its startup progress timer (every 10 s) would keep the process
 * alive after the last query: a script that ends without process.exit would
 * never end. Turned off here.
 */
const loaded = (dataDir: Blob) => new PGlite({
  loadDataDir: dataDir,
  startParams: [...PGlite.defaultStartParams, '-c', 'log_startup_progress_interval=0'],
});

async function readyOrNull(db: PGlite): Promise<PGlite | null> {
  try {
    await db.waitReady;
    await db.query('SELECT 1');
    return db;
  } catch {
    await db.close().catch(() => undefined);
    return null;
  }
}

/** A database booted the slow way, its data directory saved for the next ones (best effort). */
async function bootAndSave(): Promise<PGlite> {
  const db = new PGlite();
  await db.waitReady;
  const dump = await db.dumpDataDir('none');
  emptyInProcess = Promise.resolve(dump);
  try {
    mkdirSync(dirname(EMPTY_DATA_DIR_FILE), { recursive: true });
    // Written beside it, then renamed: a parallel suite never reads half a file.
    const temp = `${EMPTY_DATA_DIR_FILE}.${process.pid}.tmp`;
    writeFileSync(temp, Buffer.from(await dump.arrayBuffer()));
    renameSync(temp, EMPTY_DATA_DIR_FILE);
  } catch {
    // A read-only node_modules only loses the speed-up.
  }
  return db;
}

function emptyDataDir(): Promise<Blob | null> {
  emptyInProcess ??= (async () => {
    try {
      return new Blob([readFileSync(EMPTY_DATA_DIR_FILE)]);
    } catch {
      return null;
    }
  })();
  return emptyInProcess;
}

/** A new, empty database, the same as `new PGlite()` once it is ready. */
export async function emptyDatabase(): Promise<PGlite> {
  const saved = await emptyDataDir();
  if (saved) {
    const db = await readyOrNull(loaded(saved));
    if (db) return db;
    // The saved copy did not load (another PGlite build, a damaged file): start over.
    emptyInProcess = null;
    rmSync(EMPTY_DATA_DIR_FILE, { force: true });
  }
  return bootAndSave();
}

export interface Snapshot {
  dataDir: Blob;
  /** Settings the building SQL set for its session (search_path), which a data directory does not keep. */
  settings: Array<{ name: string; setting: string }>;
}

/** A copy of the database as it is now. No transaction may be open. */
export async function snapshotOf(db: PGlite): Promise<Snapshot> {
  const settings = (await db.query<{ name: string; setting: string }>("SELECT name, setting FROM pg_settings WHERE source = 'session' ORDER BY name")).rows;
  return { dataDir: await db.dumpDataDir('none'), settings };
}

/** A new database holding what the snapshot held, with the same session settings. */
export async function fromSnapshot(snapshot: Snapshot): Promise<PGlite> {
  const db = loaded(snapshot.dataDir);
  await db.waitReady;
  for (const { name, setting } of snapshot.settings) await db.query('SELECT set_config($1, $2, false)', [name, setting]);
  return db;
}
