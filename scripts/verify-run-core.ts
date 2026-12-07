/**
 * The test:core runner (scripts/run-core.ts):
 * - The suite list must be plain `npm run -s <name>` steps; anything else is refused.
 * - Workers: PM_TEST_JOBS wins, else cores capped at one per 1.5 GB, at least 1.
 * - A real run over fake suites in a temp folder: a failing suite and one
 *   killed by a signal do not stop the others, the exit code is 1, and the
 *   last line names both.
 *
 *   npm run -s test:run-core
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCore, suitesOf, workerCount } from './run-core';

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
  check('workers: PM_TEST_JOBS wins', workerCount({ PM_TEST_JOBS: '3' }, 16, 64 * GB) === 3);
  check('workers: a PM_TEST_JOBS that is not a positive whole number is ignored', workerCount({ PM_TEST_JOBS: '0' }, 4, 64 * GB) === 4 && workerCount({ PM_TEST_JOBS: 'x' }, 4, 64 * GB) === 4);
  check('workers: cores when memory allows', workerCount({}, 4, 64 * GB) === 4);
  check('workers: one per 1.5 GB of memory', workerCount({}, 8, 7 * GB) === 4, workerCount({}, 8, 7 * GB));
  check('workers: at least 1', workerCount({}, 8, 1 * GB) === 1);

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
