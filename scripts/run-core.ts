/**
 * Runs core's test suites side by side: `npm run test:core`.
 *
 * The suites are the `npm run -s <name>` steps of the `test:core:suites`
 * script in package.json (which still runs them one after another on its
 * own). Each suite runs in its own process; its output prints as one block
 * when it finishes, so blocks never interleave. Every suite runs, even after
 * a failure, and the last line names every suite that failed (the update
 * workflow shows that line when the tests fail).
 *
 * Workers: as many as the machine has cores, at most one per 1.5 GB of
 * memory (each suite holds an in-memory database), at least 1.
 * PM_TEST_JOBS=<n> sets the number (PM_TEST_JOBS=1 runs them in order).
 * Suites in SERIAL run alone, after the others.
 *
 *   npm run test:core
 *   PM_TEST_JOBS=3 npm run test:core
 *   npm run test:core -- test:updates test:upgrade   (only these)
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const LIST_SCRIPT = 'test:core:suites';
const GB = 1024 ** 3;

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
export function workerCount(env: Record<string, string | undefined> = process.env, cores = os.availableParallelism(), memory = os.totalmem()): number {
  const asked = Number(env.PM_TEST_JOBS);
  if (Number.isInteger(asked) && asked > 0) return asked;
  return Math.max(1, Math.min(cores, Math.floor(memory / (1.5 * GB))));
}

interface Outcome {
  name: string;
  ok: boolean;
  code: number | null;
  ms: number;
  output: string;
}

const children = new Set<ChildProcess>();

function runSuite(root: string, name: string): Promise<Outcome> {
  const started = Date.now();
  return new Promise((resolve) => {
    // On Windows npm is npm.cmd, which only a shell finds. Suite names are
    // limited to [\w:.-] by suitesOf, so the shell sees nothing to expand.
    const child = spawn('npm', ['run', '-s', name], { cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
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
  const suites = only.length ? listed.filter((name) => only.includes(name)) : listed;
  const parallel = suites.filter((name) => !serialSet.has(name));
  const serial = suites.filter((name) => serialSet.has(name));
  const workers = Math.min(options.workers ?? workerCount(), Math.max(1, parallel.length));

  write(`test:core: ${suites.length} suites, ${workers} at a time${serial.length ? `, then ${serial.length} alone` : ''}\n`);
  const started = Date.now();
  const outcomes: Outcome[] = [];
  const record = (outcome: Outcome) => {
    outcomes.push(outcome);
    print(write, outcome, outcomes.length, suites.length);
  };

  const queue = [...parallel];
  await Promise.all(Array.from({ length: workers }, async () => {
    for (let name = queue.shift(); name; name = queue.shift()) record(await runSuite(options.root, name));
  }));
  for (const name of serial) record(await runSuite(options.root, name));

  const failed = outcomes.filter((outcome) => !outcome.ok).map((outcome) => outcome.name);
  const slowest = [...outcomes].sort((a, b) => b.ms - a.ms).slice(0, 5).map((outcome) => `${outcome.name} ${seconds(outcome.ms)}`);
  write(`\nSlowest: ${slowest.join(', ')}\n`);
  if (failed.length) {
    write(`test:core: ${failed.length} of ${suites.length} suites failed in ${seconds(Date.now() - started)}: ${failed.join(', ')}\n`);
    return 1;
  }
  write(`test:core: all ${suites.length} suites passed in ${seconds(Date.now() - started)}\n`);
  return 0;
}

if (require.main === module) {
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      for (const child of children) child.kill(signal);
      process.exit(130);
    });
  }
  runCore({ root: ROOT, only: process.argv.slice(2).filter((arg) => !arg.startsWith('-')) }).then((code) => {
    process.exitCode = code;
  }).catch((error) => {
    console.error(`test:core: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
