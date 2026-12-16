/**
 * Runs core's test suites side by side: `npm run test:core`.
 *
 * The suites are the `npm run -s <name>` steps of the `test:core:suites`
 * script in package.json (which still runs them one after another on its
 * own). Each suite runs in its own process; its output prints as one block
 * when it finishes, so blocks never interleave. Every suite runs, even after
 * a failure, and the last line names every suite that failed (the update
 * workflow shows that line when the tests fail). The longest suites start
 * first, by the expected durations in scripts/core-durations.json.
 *
 * Workers: as many as the machine has cores, at most one per 1.5 GB of
 * memory (each suite holds an in-memory database), at least 1. In a
 * container, leave 20% of its limit free for the runner and other work. A private
 * repo's GitHub runner (2 cores, 7 GB) runs 2. PM_TEST_JOBS=<n> sets the
 * number (PM_TEST_JOBS=1 runs them one at a time).
 * Suites in SERIAL run alone, after the others.
 *
 * Shards: PM_TEST_SHARD=<i>/<n> (or --shard <i>/<n>) runs part i of n, so
 * several machines share the suites (core-checks.yml runs 4 parts). The parts
 * are balanced by expected duration; every suite is in exactly one part, the
 * same one on every machine. A suite missing from the durations table counts
 * as DEFAULT_SECONDS. --write-durations saves this run's times into the table.
 *
 *   npm run test:core
 *   PM_TEST_JOBS=3 npm run test:core
 *   npm run test:core -- test:updates test:upgrade   (only these)
 *   npm run test:core -- --shard 2/4
 *   npm run test:core -- --write-durations
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = join(__dirname, '..');
const LIST_SCRIPT = 'test:core:suites';
const GB = 1024 ** 3;

/** Expected seconds per suite, relative to each other: what shards and start order go by. */
export const DURATIONS_FILE = join('scripts', 'core-durations.json');
/** A suite the durations table does not know yet (about the median suite). */
export const DEFAULT_SECONDS = 25;
/** How many of the slowest suites the end of a run lists. */
const SLOWEST_SHOWN = 10;

/**
 * Suites that run alone, once every other suite has finished: they time real
 * work against a budget that a busy machine could miss. Keep it short; a suite
 * that shares files or ports should get its own temp folder or port 0 instead.
 */
export const SERIAL = new Set<string>([]);

/** The suite names, in order, from `npm run -s a && npm run -s b && ...`. */
export function suitesOf(script: string): string[] {
  return script.split('&&').map((part) => part.trim()).filter(Boolean).map((part) => {
    const match = /^npm run -s ([\w:.-]+)$/.exec(part);
    if (!match) throw new Error(`${LIST_SCRIPT}: every step must be "npm run -s <name>", got "${part}"`);
    return match[1];
  });
}

/** How many suites run at once: PM_TEST_JOBS, else cores capped by memory (1.5 GB each), at least 1. */
export function workerCount(env: Record<string, string | undefined> = process.env, cores = os.availableParallelism(), memory = os.totalmem(), limit = process.constrainedMemory()): number {
  const asked = Number(env.PM_TEST_JOBS);
  if (Number.isInteger(asked) && asked > 0) return asked;
  const budget = limit > 0 && limit < memory ? limit * 0.8 : memory;
  return Math.max(1, Math.min(cores, Math.floor(budget / (1.5 * GB))));
}

export interface Shard {
  /** 1-based part number. */
  index: number;
  count: number;
}

/** "2/4" as part 2 of 4; anything else is refused. */
export function parseShard(text: string): Shard {
  const match = /^\s*(\d{1,3})\s*\/\s*(\d{1,3})\s*$/.exec(text);
  const index = match ? Number(match[1]) : 0;
  const count = match ? Number(match[2]) : 0;
  if (!match || count < 1 || index < 1 || index > count) throw new Error(`A shard is <part>/<parts>, like 2/4, with the part from 1 to the number of parts; got "${text}"`);
  return { index, count };
}

export type Durations = Record<string, number>;

const expected = (durations: Durations, name: string) => {
  const value = durations[name];
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : DEFAULT_SECONDS;
};

/** The suites, longest expected first (ties by name), so the slowest never start last. */
export function longestFirst(suites: string[], durations: Durations): string[] {
  return [...suites].sort((a, b) => expected(durations, b) - expected(durations, a) || (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Splits the suites into `count` parts of about equal expected time: longest
 * first, each into the part with the least time so far (the lowest part on a
 * tie). Deterministic for the same list and table, every suite in exactly one part.
 */
export function shardSuites(suites: string[], count: number, durations: Durations): string[][] {
  const parts: string[][] = Array.from({ length: count }, () => []);
  const totals = new Array<number>(count).fill(0);
  for (const name of longestFirst([...new Set(suites)], durations)) {
    let target = 0;
    for (let i = 1; i < count; i++) if (totals[i] < totals[target]) target = i;
    parts[target].push(name);
    totals[target] += expected(durations, name);
  }
  return parts;
}

/** The durations table in `root`, or empty when it is missing or unreadable. */
export function readDurations(root: string): Durations {
  const file = join(root, DURATIONS_FILE);
  if (!existsSync(file)) return {};
  try {
    const data = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
    return Object.fromEntries(Object.entries(data as Record<string, unknown>).filter((entry): entry is [string, number] => typeof entry[1] === 'number'));
  } catch {
    return {};
  }
}

/** The table with this run's times (seconds, one decimal) in place; suites no longer listed are dropped. Sorted by name. */
export function mergeDurations(previous: Durations, measured: Durations, listed: string[]): Durations {
  const next: Durations = {};
  for (const name of [...listed].sort()) {
    if (name in measured) next[name] = Math.round(measured[name] * 10) / 10;
    else if (typeof previous[name] === 'number') next[name] = previous[name];
  }
  return next;
}

interface Outcome {
  name: string;
  ok: boolean;
  code: number | null;
  ms: number;
  output: string;
}

// Only the CLI owns signal handlers. An imported runner stays in its caller's group.
const ownGroups = require.main === module && process.platform !== 'win32';
let interrupted = false;
const children = new Set<ChildProcess>();

function runSuite(root: string, name: string): Promise<Outcome> {
  const started = Date.now();
  return new Promise((resolve) => {
    // On Windows npm is npm.cmd, which only a shell finds. Suite names are
    // limited to [\w:.-] by suitesOf, so the shell sees nothing to expand.
    const child = spawn('npm', ['run', '-s', name], { cwd: root, detached: ownGroups, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
    children.add(child);
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk));
    const done = (code: number | null, extra = '') => {
      children.delete(child);
      resolve({ name, ok: code === 0, code, ms: Date.now() - started, output: Buffer.concat(chunks).toString('utf8') + extra });
    };
    child.on('error', (error) => done(1, `\n${error.message}\n`));
    child.on('close', (code, signal) => done(code ?? 1, signal ? `\nStopped by ${signal}\n` : ''));
  });
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

function print(write: (text: string) => void, outcome: Outcome, finished: number, total: number) {
  const status = outcome.ok ? 'passed' : `FAILED (exit ${outcome.code})`;
  const body = outcome.output.trimEnd();
  write(`\n=== ${outcome.name}: ${status} in ${seconds(outcome.ms)} [${finished}/${total}]\n${body ? `${body}\n` : ''}`);
}

export interface RunOptions {
  /** The folder whose package.json lists the suites. */
  root: string;
  /** Run only these (each must be listed); empty runs them all. */
  only?: string[];
  /** Run only this part of the (selected) suites. */
  shard?: Shard | null;
  /** Save this run's times into the durations table. */
  writeDurations?: boolean;
  workers?: number;
  write?: (text: string) => void;
  serial?: Set<string>;
}

/** Runs the suites and answers the exit code: 0 when every suite passed, else 1. */
export async function runCore(options: RunOptions): Promise<number> {
  const write = options.write ?? ((text: string) => process.stdout.write(text));
  const serialSet = options.serial ?? SERIAL;
  const pkg = JSON.parse(readFileSync(join(options.root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
  const listed = suitesOf(pkg.scripts?.[LIST_SCRIPT] ?? '');
  if (!listed.length) throw new Error(`package.json has no ${LIST_SCRIPT} script`);
  const only = options.only ?? [];
  const unknown = only.filter((name) => !listed.includes(name));
  if (unknown.length) throw new Error(`Not in ${LIST_SCRIPT}: ${unknown.join(', ')}`);
  const durations = readDurations(options.root);
  const selected = only.length ? listed.filter((name) => only.includes(name)) : listed;
  const shard = options.shard ?? null;
  const suites = shard ? shardSuites(selected, shard.count, durations)[shard.index - 1] : selected;
  const label = shard ? `test:core part ${shard.index}/${shard.count}` : 'test:core';

  if (!suites.length) {
    write(`${label}: no suites in this part\n`);
    return 0;
  }
  const parallel = longestFirst(suites.filter((name) => !serialSet.has(name)), durations);
  const serial = suites.filter((name) => serialSet.has(name));
  const workers = Math.min(options.workers ?? workerCount(), Math.max(1, parallel.length));
  const expectedTotal = suites.reduce((sum, name) => sum + expected(durations, name), 0);

  write(`${label}: ${suites.length}${shard ? ` of ${selected.length}` : ''} suites, ${workers} at a time${serial.length ? `, then ${serial.length} alone` : ''}${shard ? ` (about ${Math.round(expectedTotal)}s of suite time)` : ''}\n`);
  const started = Date.now();
  const outcomes: Outcome[] = [];
  const record = (outcome: Outcome) => {
    outcomes.push(outcome);
    print(write, outcome, outcomes.length, suites.length);
  };

  const queue = [...parallel];
  await Promise.all(Array.from({ length: workers }, async () => {
    for (let name = queue.shift(); name && !interrupted; name = queue.shift()) record(await runSuite(options.root, name));
  }));
  for (const name of serial) {
    if (interrupted) break;
    record(await runSuite(options.root, name));
  }
  if (interrupted) return 130;

  const failed = outcomes.filter((outcome) => !outcome.ok).map((outcome) => outcome.name);
  const slowest = [...outcomes].sort((a, b) => b.ms - a.ms).slice(0, SLOWEST_SHOWN).map((outcome) => `${outcome.name} ${seconds(outcome.ms)}`);
  write(`\nSlowest: ${slowest.join(', ')}\n`);
  if (options.writeDurations) {
    const measured = Object.fromEntries(outcomes.filter((outcome) => outcome.ok).map((outcome) => [outcome.name, outcome.ms / 1000]));
    writeFileSync(join(options.root, DURATIONS_FILE), `${JSON.stringify(mergeDurations(durations, measured, listed), null, 2)}\n`);
    write(`Saved ${Object.keys(measured).length} suite times to ${DURATIONS_FILE}\n`);
  }
  if (failed.length) {
    write(`${label}: ${failed.length} of ${suites.length} suites failed in ${seconds(Date.now() - started)}: ${failed.join(', ')}\n`);
    return 1;
  }
  write(`${label}: all ${suites.length} suites passed in ${seconds(Date.now() - started)}\n`);
  return 0;
}

/** The command line: suite names, --shard <i>/<n> (or PM_TEST_SHARD), --write-durations. */
export function parseArgs(argv: string[], env: Record<string, string | undefined> = process.env): Pick<RunOptions, 'only' | 'shard' | 'writeDurations'> {
  const only: string[] = [];
  let shardText = env.PM_TEST_SHARD?.trim() || '';
  let writeDurations = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--shard') {
      shardText = argv[++i] ?? '';
      if (!shardText) throw new Error('--shard needs a value, like 2/4');
    } else if (arg.startsWith('--shard=')) shardText = arg.slice('--shard='.length);
    else if (arg === '--write-durations') writeDurations = true;
    else if (arg.startsWith('-')) throw new Error(`Unknown option ${arg}. Options: --shard <part>/<parts>, --write-durations, suite names`);
    else only.push(arg);
  }
  return { only, shard: shardText ? parseShard(shardText) : null, writeDurations };
}

if (require.main === module) {
  const runDir = mkdtempSync(resolve(os.tmpdir(), 'pm-core-'));
  process.once('exit', () => rmSync(runDir, { recursive: true, force: true, maxRetries: 3 }));
  Object.assign(process.env, { PM_TEST_RUN_DIR: runDir, TMPDIR: runDir, TEMP: runDir, TMP: runDir });

  function stopSuites(signal: NodeJS.Signals) {
    for (const child of children) {
      if (!ownGroups) child.kill(signal);
      else if (child.pid) {
        // npm starts a shell and the suite. Signal only this suite's group.
        try {
          process.kill(-child.pid, signal);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error;
        }
      }
    }
  }
  // A closing terminal sends SIGHUP to the runner, outside the detached groups.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
      if (interrupted) return;
      interrupted = true;
      // A closed terminal or pipe can reject the first suite's output before the others stop.
      process.stdout.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EIO' && error.code !== 'EPIPE') throw error;
      });
      stopSuites(signal);
      if (!ownGroups) process.exit(130);
      // Drain output and let suites close. A stuck process must not block cleanup.
      setTimeout(() => stopSuites('SIGKILL'), 3000).unref();
    });
  }
  Promise.resolve().then(() => runCore({ root: ROOT, ...parseArgs(process.argv.slice(2)) })).then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    console.error(`test:core: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
