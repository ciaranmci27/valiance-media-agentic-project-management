/**
 * The test:core runner (scripts/run-core.ts):
 * - The suite list must be plain `npm run -s <name>` steps; anything else is refused.
 * - Workers: PM_TEST_JOBS wins, else cores capped at one per 1.5 GB, at least 1.
 * - Shards: every suite lands in exactly one part, the same one every time,
 *   and the real suites split into parts of about equal expected time.
 * - A real run over fake suites in a temp folder: a failing suite and one
 *   killed by a signal do not stop the others, the exit code is 1, and the
 *   last line names both. A shard runs only its part; the parts together run
 *   every suite once. --write-durations saves the times.
 *
 *   npm run -s test:run-core
 */
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DEFAULT_SECONDS, DURATIONS_FILE, longestFirst, mergeDurations, parseArgs, parseShard, readDurations, runCore, shardSuites, suitesOf, workerCount } from './run-core';

const APP = join(__dirname, '..');

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}

const throws = (fn: () => unknown) => {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
};

const GB = 1024 ** 3;

async function main() {
  // The list.
  check('list: plain npm run steps, in order', JSON.stringify(suitesOf('npm run -s test:a && npm run -s test:b.c')) === JSON.stringify(['test:a', 'test:b.c']));
  check('list: a step that is not "npm run -s <name>" is refused', throws(() => suitesOf('npm run -s test:a && tsx scripts/x.ts')));
  check('list: a name with shell characters is refused', throws(() => suitesOf('npm run -s test:a;rm')));
  check('list: an empty step is skipped', JSON.stringify(suitesOf('npm run -s test:a && ')) === JSON.stringify(['test:a']));

  // Workers.
  check('workers: PM_TEST_JOBS wins', workerCount({ PM_TEST_JOBS: '3' }, 16, 64 * GB, 0) === 3);
  check('workers: a PM_TEST_JOBS that is not a positive whole number is ignored', workerCount({ PM_TEST_JOBS: '0' }, 4, 64 * GB, 0) === 4 && workerCount({ PM_TEST_JOBS: 'x' }, 4, 64 * GB, 0) === 4);
  check('workers: cores when memory allows', workerCount({}, 4, 64 * GB, 0) === 4);
  check('workers: one per 1.5 GB of memory', workerCount({}, 8, 7 * GB, 0) === 4, workerCount({}, 8, 7 * GB, 0));
  check('workers: at least 1', workerCount({}, 8, 1 * GB, 0) === 1);
  // GitHub's standard runners: private repos 2 cores and 7 GB, public 4 cores and 16 GB.
  check('workers: a private repo runner (2 cores, 7 GB) runs 2, never more than its cores', workerCount({}, 2, 7 * GB, 0) === 2, workerCount({}, 2, 7 * GB, 0));
  check('workers: a public repo runner (4 cores, 16 GB) runs 4', workerCount({}, 4, 16 * GB, 0) === 4, workerCount({}, 4, 16 * GB, 0));

  check('workers: reserve 20% inside a 10 GB limit on a larger host', workerCount({}, 8, 24 * GB, 10 * GB) === 5);
  check('workers: small limits still allow one suite', workerCount({}, 8, 24 * GB, GB) === 1);
  check('workers: unlimited memory never increases the host budget', workerCount({}, 8, 7 * GB, Number.MAX_SAFE_INTEGER) === 4);
  check('workers: an explicit override wins in a container', workerCount({ PM_TEST_JOBS: '7' }, 8, 24 * GB, 10 * GB) === 7);

  // Shards.
  check('shard: "2/4" is part 2 of 4', JSON.stringify(parseShard('2/4')) === JSON.stringify({ index: 2, count: 4 }));
  check('shard: part 0, a part past the count, 0 parts and words are refused', ['0/4', '5/4', '1/0', 'two/4', '2', ''].every((text) => throws(() => parseShard(text))));
  const names = Array.from({ length: 23 }, (_, i) => `test:s${i}`);
  const table = Object.fromEntries(names.slice(0, 20).map((name, i) => [name, (i * 37) % 50 + 1]));
  for (const count of [1, 2, 3, 4, 7, 30]) {
    const parts = shardSuites(names, count, table);
    const all = parts.flat();
    check(`shard: ${count} parts hold every suite exactly once`, parts.length === count && all.length === names.length && new Set(all).size === names.length && names.every((name) => all.includes(name)), parts);
    check(`shard: ${count} parts come out the same every time, whatever the list order`, JSON.stringify(shardSuites([...names].reverse(), count, table)) === JSON.stringify(parts));
  }
  const unknownOnly = shardSuites(['test:x', 'test:y', 'test:z', 'test:w'], 2, {});
  check('shard: suites missing from the table count as the default and still spread out', unknownOnly.every((part) => part.length === 2), unknownOnly);
  check('order: longest expected first, a missing suite as the default, ties by name',
    JSON.stringify(longestFirst(['test:b', 'test:new', 'test:a', 'test:long'], { 'test:a': 1, 'test:b': 1, 'test:long': DEFAULT_SECONDS + 1 })) === JSON.stringify(['test:long', 'test:new', 'test:a', 'test:b']));

  // The real suites and the checked-in table.
  const pkg = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  const real = suitesOf(pkg.scripts['test:core:suites']);
  const durations = readDurations(APP);
  const seconds = (name: string) => durations[name] ?? DEFAULT_SECONDS;
  check(`table: ${DURATIONS_FILE} reads and knows most suites`, real.filter((name) => name in durations).length >= real.length * 0.9, real.filter((name) => !(name in durations)));
  // core-checks.yml runs 4 parts on 2-core runners: each should be close to a quarter.
  const parts = shardSuites(real, 4, durations);
  const totals = parts.map((part) => part.reduce((sum, name) => sum + seconds(name), 0));
  const mean = totals.reduce((a, b) => a + b, 0) / totals.length;
  check('table: 4 parts of the real suites hold each suite once', parts.flat().length === real.length && new Set(parts.flat()).size === real.length);
  check('table: 4 parts of the real suites are balanced (the longest part within 10% of the mean)', Math.max(...totals) <= mean * 1.1, totals.map(Math.round));

  // The command line.
  check('args: suite names', JSON.stringify(parseArgs(['test:a', 'test:b'], {}).only) === JSON.stringify(['test:a', 'test:b']));
  check('args: PM_TEST_SHARD sets the part', parseArgs([], { PM_TEST_SHARD: '3/4' }).shard?.index === 3);
  check('args: --shard wins over PM_TEST_SHARD, with or without =', parseArgs(['--shard', '1/2'], { PM_TEST_SHARD: '3/4' }).shard?.count === 2 && parseArgs(['--shard=2/3'], {}).shard?.index === 2);
  check('args: no shard runs everything', parseArgs([], {}).shard === null && parseArgs([], { PM_TEST_SHARD: ' ' }).shard === null);
  check('args: a bad shard and an unknown option are refused', throws(() => parseArgs([], { PM_TEST_SHARD: '5/4' })) && throws(() => parseArgs(['--shard'], {})) && throws(() => parseArgs(['--fast'], {})));
  check('args: --write-durations', parseArgs(['--write-durations'], {}).writeDurations === true && parseArgs([], {}).writeDurations === false);
  check('durations: measured times replace old ones, rounded; unlisted suites are dropped; others kept',
    JSON.stringify(mergeDurations({ 'test:a': 5, 'test:b': 7, 'test:gone': 9 }, { 'test:a': 1.234 }, ['test:b', 'test:a', 'test:new'])) === JSON.stringify({ 'test:a': 1.2, 'test:b': 7 }));

  // A real run.
  const root = mkdtempSync(join(tmpdir(), 'pm-run-core-'));
  try {
    const node = (code: string) => `node -e "${code}"`;
    writeFileSync(join(root, 'package.json'), JSON.stringify({
      name: 'run-core-fixture',
      private: true,
      scripts: {
        'test:core:suites': 'npm run -s test:ok && npm run -s test:bad && npm run -s test:killed && npm run -s test:late',
        'test:ok': node("console.log('ok ran')"),
        'test:bad': node("console.log('bad said why'); process.exit(3)"),
        'test:killed': node("process.kill(process.pid, 'SIGKILL')"),
        'test:late': node("setTimeout(() => console.log('late ran'), 300)"),
      },
    }));
    let output = '';
    const code = await runCore({ root, workers: 2, write: (text) => { output += text; } });
    const last = output.trimEnd().split('\n').pop() ?? '';
    check('run: exit code 1 when a suite fails', code === 1, code);
    check('run: the last line names every failed suite', /^test:core: 2 of 4 suites failed in .*: (test:bad, test:killed|test:killed, test:bad)$/.test(last), last);
    check('run: the suites after a failure still ran', output.includes('ok ran') && output.includes('late ran'), output);
    check('run: a failed suite\'s output is shown in its block', /=== test:bad: FAILED \(exit 3\)[^\n]*\nbad said why/.test(output), output);
    check('run: only the named suites run when asked', await runCore({ root, only: ['test:ok'], workers: 2, write: () => {} }) === 0);
    check('run: an unknown suite name is refused', await runCore({ root, only: ['test:nope'], write: () => {} }).then(() => false, () => true));
    check('run: the end lists the slowest suites', /\nSlowest: test:\S+ [\d.]+s, /.test(output), output);

    // Shards over the fixture: each part runs only its suites, together every suite once.
    const ran: string[] = [];
    for (const index of [1, 2, 3]) {
      let partOutput = '';
      await runCore({ root, shard: { index, count: 3 }, workers: 2, write: (text) => { partOutput += text; } });
      ran.push(...[...partOutput.matchAll(/^=== (test:[\w:.-]+):/gm)].map((match) => match[1]));
      check(`run: part ${index}/3 says which part it is`, partOutput.startsWith(`test:core part ${index}/3: `), partOutput.split('\n')[0]);
    }
    check('run: three parts together run every suite exactly once', ran.length === 4 && new Set(ran).size === 4, ran);
    let emptyOutput = '';
    check('run: a part with no suites passes and says so', await runCore({ root, shard: { index: 6, count: 6 }, write: (text) => { emptyOutput += text; } }) === 0 && /no suites in this part/.test(emptyOutput), emptyOutput);

    // --write-durations: the passed suites' times, the rest of the table kept.
    const tableFile = join(root, DURATIONS_FILE);
    mkdirSync(dirname(tableFile), { recursive: true });
    writeFileSync(tableFile, JSON.stringify({ 'test:bad': 42, 'test:gone': 1 }));
    await runCore({ root, only: ['test:ok', 'test:bad'], workers: 2, writeDurations: true, write: () => {} });
    const saved = JSON.parse(readFileSync(tableFile, 'utf8')) as Record<string, number>;
    check('run: --write-durations saves passed suites, keeps a failed one\'s old time, drops unlisted ones', typeof saved['test:ok'] === 'number' && saved['test:bad'] === 42 && !('test:gone' in saved), saved);

    // Exercise the CLI in its own fixture. npm starts a shell which starts the probe.
    const cli = join(root, 'scripts', 'run-core.ts');
    copyFileSync(join(__dirname, 'run-core.ts'), cli);
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: {
      'test:core:suites': 'npm run -s test:probe && npm run -s test:stuck',
      'test:probe': 'node probe.cjs',
      'test:stuck': 'node stuck.cjs',
    } }));
    writeFileSync(join(root, 'probe.cjs'), `
      const { writeFileSync } = require('node:fs');
      const signal = process.env.PROBE_SIGNAL;
      if (signal && signal !== 'failure') {
        process.on(signal, () => { writeFileSync(signal + '.done', ''); process.exit(0); });
        setTimeout(() => process.exit(1), 60000);
      }
      const temp = require('node:os').tmpdir();
      writeFileSync(temp + '/probe-' + signal, 'owned');
      writeFileSync(signal + '.ready', temp);
      if (process.env.PM_TEST_RUN_DIR !== temp || signal === 'failure') process.exit(1);
    `);
    writeFileSync(join(root, 'stuck.cjs'), `
      const { renameSync, writeFileSync } = require('node:fs');
      process.on('SIGHUP', () => {});
      setTimeout(() => { writeFileSync('stuck.timeout', ''); process.exit(1); }, 61000);
      writeFileSync('stuck.pid', String(process.pid));
      renameSync('stuck.pid', 'stuck.ready');
    `);
    const previous = new Set<string>();
    for (const signal of process.platform === 'win32' ? ['', 'failure'] : ['', 'failure', 'SIGINT', 'SIGTERM', 'SIGHUP']) {
      const cancel = signal === 'SIGINT' || signal === 'SIGTERM' || signal === 'SIGHUP';
      const stuck = signal === 'SIGHUP' ? join(root, 'stuck.ready') : null;
      const child = spawn(process.execPath, [...process.execArgv, cli, 'test:probe', ...(stuck ? ['test:stuck'] : [])], {
        cwd: APP, stdio: ['ignore', 'pipe', 'ignore'], timeout: 120000,
        env: { ...process.env, PM_TEST_JOBS: '2', PM_TEST_SHARD: '', PROBE_SIGNAL: signal, TMPDIR: root, TMP: root, TEMP: root },
      });
      child.stdout.resume();
      const closed = new Promise((resolve) => child.on('close', resolve));
      const ready = join(root, signal + '.ready');
      while ((!existsSync(ready) || (stuck && !existsSync(stuck))) && child.exitCode === null && !child.signalCode) await delay(25);
      // Lose the output reader before the first suite exits, while the other ignores SIGHUP.
      if (stuck) child.stdout.destroy();
      if (cancel) child.kill(signal);
      const code = await closed;
      if (stuck) {
        const pid = Number(readFileSync(stuck, 'utf8'));
        if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error('Invalid stuck suite PID');
        // Only check liveness. Even on a regression the probe exits on its own backstop.
        const gone = () => throws(() => process.kill(pid, 0));
        for (let i = 0; i < 2480 && !gone(); i++) await delay(25);
        check('cli: a lost terminal still stops a suite ignoring SIGHUP', gone() && !existsSync(join(root, 'stuck.timeout')));
      }
      const temp = readFileSync(ready, 'utf8');
      check(`cli: ${signal || 'success'} removes its own unique temp folder`, dirname(temp) === root && !previous.has(temp) && !existsSync(temp) && existsSync(root), temp);
      previous.add(temp);
      check(`cli: ${signal || 'success'} exit code`, code === (cancel ? 130 : signal ? 1 : 0), code);
      if (cancel) {
        const done = join(root, signal + '.done');
        for (let i = 0; i < 2480 && !existsSync(done); i++) await delay(25);
        check(`cli: ${signal} reaches npm's descendants`, existsSync(done));
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }

  if (failures.length) {
    console.error(`run-core: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  x ${failure}`);
    process.exit(1);
  }
  console.log(`run-core: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
