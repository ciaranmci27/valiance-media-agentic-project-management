/**
 * Update this install to a newer release by merging its tag from the public
 * repo. Never pushes: review the merge, then push or open a pull request.
 *
 *   npm run upgrade                          merge the latest release above this version
 *   npm run upgrade -- --to v1.4.0           merge a specific release
 *   npm run upgrade -- --branch update/v1.4.0   merge on a new branch
 *   npm run upgrade -- --json summary.json   also write a JSON summary (for CI and the app)
 *   npm run upgrade -- --skip-checks         skip install, type-check, check:core and tests
 *   npm run upgrade -- --skip-tests          skip only test:core (core-update.yml: the update's
 *                                            pull request runs it in Core checks right after)
 *   npm run upgrade -- --upstream <url>      fetch releases from another URL (a mirror, or a test repo)
 *   npm run upgrade -- --fetch-only          only fetch the release tags and print the newest
 *
 * The release repo may be private. With PM_UPSTREAM_TOKEN in the environment
 * (the read-only token Valiance Media issues for it), the fetch sends it as an
 * http.<upstream url>.extraheader passed through git's GIT_CONFIG_* variables:
 * never in a URL, never in .git/config, never on the command line, and never
 * passed on to npm, tsc or the tests. Without it, git uses your own
 * credentials, exactly as for a public repo.
 *
 * How a merge resolves: package.json and vercel.json merge as JSON (the
 * install's dependencies, scripts and crons survive; the release wins a real
 * disagreement); package-lock.json takes the release's copy and is regenerated.
 * A conflict in any other file means an install edited a core file: the merge
 * is aborted, the repo is left exactly as it was, and the files are listed.
 *
 * Exit codes: 0 updated or already up to date, 1 error, 2 conflicts (merge
 * aborted), 3 no shared history with the public repo, 4 merged but a check failed.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isSourceMonorepo } from './lib/core-paths';
import { compareSemver, git, gitRun, lines, parseSemver, releaseTags } from './lib/git';
import { mergeJsonText, type MergeFile, type MergeNote } from './lib/json-merge';
import { byName } from './lib/migrations';
import { UPSTREAM_REPO, UPSTREAM_URL } from '../src/lib/updates/config';

export interface UpgradeOptions {
  root: string;
  to?: string;
  branch?: string;
  json?: string;
  skipChecks?: boolean;
  /** Run install, type-check and check:core, but leave test:core to the pull request's Core checks. */
  skipTests?: boolean;
  upstreamUrl?: string;
  /** PM_UPSTREAM_TOKEN: optional read-only token for a private release repo. */
  upstreamToken?: string | null;
  /** Only add the upstream remote and fetch the release tags; merge nothing. */
  fetchOnly?: boolean;
  log?: (line: string) => void;
}

export interface CheckResult {
  name: string;
  command: string;
  /** null when skipped. */
  ok: boolean | null;
  exitCode: number | null;
  durationMs: number;
  /** The last part of the command's output. */
  output: string;
}

export interface AutoResolved {
  file: string;
  how: 'json-merge' | 'release-copy-regenerated';
  /** Values where both sides disagreed, and which side the merge kept. */
  notes: MergeNote[];
}

export interface UpgradeSummary {
  from: string;
  to: string | null;
  merged: boolean;
  upToDate: boolean;
  branch: string | null;
  commit: string | null;
  /** Files that could not be merged automatically (the merge was aborted). */
  conflicts: string[];
  autoResolved: AutoResolved[];
  checks: CheckResult[];
  /** Core migration files the release adds (npm run db:migrate applies them). */
  migrationsInRelease: string[];
  message: string;
  exitCode: number;
}

const JSON_FILES: MergeFile[] = ['package.json', 'vercel.json'];
const LOCKFILE = 'package-lock.json';

class UpgradeStop extends Error {
  constructor(public exitCode: number, message: string) {
    super(message);
  }
}

/**
 * Git config for one fetch, as GIT_CONFIG_COUNT/KEY/VALUE environment
 * variables (git 2.31+): the token as a basic Authorization header scoped to
 * exactly the upstream URL, so it reaches no other remote. Entries already in
 * the environment are kept. Null without a token or for a non-http(s) URL
 * (ssh and local paths use their own access).
 */
export function upstreamAuthEnv(url: string, token: string | null | undefined, env: Partial<Record<string, string>> = process.env): Record<string, string> | null {
  const value = token?.trim();
  if (!value || !/^https?:\/\//i.test(url)) return null;
  const existing = Number.parseInt(env.GIT_CONFIG_COUNT ?? '', 10);
  const index = Number.isInteger(existing) && existing > 0 ? existing : 0;
  const basic = Buffer.from(`x-access-token:${value}`, 'utf8').toString('base64');
  return {
    GIT_CONFIG_COUNT: String(index + 1),
    [`GIT_CONFIG_KEY_${index}`]: `http.${url}.extraheader`,
    [`GIT_CONFIG_VALUE_${index}`]: `AUTHORIZATION: basic ${basic}`,
    // A refused token fails at once instead of asking for a password.
    GIT_TERMINAL_PROMPT: '0',
  };
}

/** git's words when the remote wants credentials it did not get, or refused the ones it got. core-checks.yml uses the same pattern. */
export const AUTH_FAILURE = /could not read (username|password)|authentication failed|terminal prompts disabled|repository not found|returned error: 40[134]|permission denied \(publickey\)|access denied|invalid username or password/i;

export function isAuthFailure(gitOutput: string): boolean {
  return AUTH_FAILURE.test(gitOutput);
}

/** The exit-1 message when GitHub refused the release fetch. */
export function upstreamAccessMessage(url: string, withToken: boolean, env: Partial<Record<string, string>> = process.env): string {
  const inActions = env.GITHUB_ACTIONS === 'true';
  if (withToken) {
    return [
      `GitHub refused PM_UPSTREAM_TOKEN when fetching releases from ${url}. It may have expired or lost access: get a new one from Valiance Media, then`,
      inActions ? 'update the PM_UPSTREAM_TOKEN Actions secret in this repository (Settings > Secrets and variables > Actions).' : 'set it again and run the upgrade again.',
    ].join(' ');
  }
  return [
    `Could not fetch releases from ${url}: GitHub asked for access, so the release repository is private.`,
    inActions
      ? 'Add the read-only token Valiance Media issues for it as an Actions secret named PM_UPSTREAM_TOKEN in this repository (Settings > Secrets and variables > Actions), then try again.'
      : 'Set PM_UPSTREAM_TOKEN (the read-only token Valiance Media issues for it) in your environment and run again, or use a GitHub account that has access to it.',
  ].join(' ');
}

/** Fetches release tags from the upstream remote, with PM_UPSTREAM_TOKEN when given. Throws an UpgradeStop on failure. */
function fetchUpstream(root: string, url: string, token: string | null | undefined): void {
  const auth = upstreamAuthEnv(url, token);
  const result = spawnSync('git', ['-c', 'core.quotepath=off', 'fetch', '--quiet', '--no-recurse-submodules', '--tags', 'upstream'], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    env: auth ? { ...process.env, ...auth } : process.env,
  });
  if (result.error) throw result.error;
  if (result.status === 0) return;
  const output = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim();
  if (isAuthFailure(output)) throw new UpgradeStop(1, upstreamAccessMessage(url, Boolean(auth)));
  throw new UpgradeStop(1, `git fetch upstream failed: ${output}`);
}

function readVersion(root: string): string {
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { version?: string };
  return pkg.version ?? '0.0.0';
}

/** github.com/owner/name for https and ssh forms; an absolute path for local folders. */
export function normalizeRemote(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '').replace(/\.git$/, '');
  const ssh = trimmed.match(/^(?:ssh:\/\/)?git@([^:/]+)[:/](.+)$/);
  if (ssh) return `${ssh[1]}/${ssh[2]}`.toLowerCase();
  const web = trimmed.match(/^(?:https?|git):\/\/(?:[^@/]+@)?([^/]+)\/(.+)$/);
  if (web) return `${web[1]}/${web[2]}`.toLowerCase();
  return resolve(trimmed).replace(/\\/g, '/').toLowerCase();
}

/**
 * The heap the type-check gets, in MB. tsc needs about 3 GB for this app; Node's default cap is near
 * 2 GB on a 7 GB machine (a private repo's GitHub runner), where tsc aborted with exit 134. Kept in
 * step with NODE_OPTIONS in .github/workflows/core-checks.yml and core-update.yml.
 */
export const TYPECHECK_HEAP_MB = 6144;

/** The environment a check step runs with: the type-check gets the larger heap, every other step the environment as it is. */
export function checkStepEnv(name: string, env: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  if (name !== 'type-check') return env;
  const heap = `--max-old-space-size=${TYPECHECK_HEAP_MB}`;
  const current = (env.NODE_OPTIONS ?? '').replace(/--max-old-space-size=\d+/g, '').trim();
  return { ...env, NODE_OPTIONS: current ? `${current} ${heap}` : heap };
}

/** Shell commands are fixed strings (no user input); a shell finds npm and npx on Windows. */
function runCommand(root: string, command: string, env: Record<string, string | undefined> = process.env): { code: number; output: string; durationMs: number } {
  const started = Date.now();
  const result = spawnSync(command, { cwd: root, shell: true, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: env as NodeJS.ProcessEnv });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  return { code: result.status ?? 1, output, durationMs: Date.now() - started };
}

const tail = (text: string) => (text.length > 4000 ? `...${text.slice(-4000)}` : text);

function hasScript(root: string, name: string): boolean {
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
  return Boolean(pkg.scripts?.[name]);
}

function showStage(root: string, stage: 1 | 2 | 3, path: string): string | null {
  const result = gitRun(root, ['show', `:${stage}:${path}`]);
  return result.code === 0 ? result.stdout : null;
}

function showAt(root: string, ref: string, path: string): string | null {
  const result = gitRun(root, ['show', `${ref}:${path}`]);
  return result.code === 0 ? result.stdout : null;
}

function isValidJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

export function upgrade(options: UpgradeOptions): UpgradeSummary {
  const root = resolve(options.root);
  const log = options.log ?? (() => {});
  const summary: UpgradeSummary = {
    from: '', to: null, merged: false, upToDate: false, branch: null, commit: null,
    conflicts: [], autoResolved: [], checks: [], migrationsInRelease: [], message: '', exitCode: 0,
  };

  let createdBranch: string | null = null;
  let originalRef: string | null = null;
  // Only a merge this run started is ever aborted: a merge the user already had open is theirs.
  let mergeStarted = false;
  const undoBranch = () => {
    if (!createdBranch || !originalRef) return;
    gitRun(root, ['checkout', '--quiet', originalRef]);
    gitRun(root, ['branch', '-D', createdBranch]);
    createdBranch = null;
    summary.branch = null;
  };
  const abortMerge = () => {
    if (mergeStarted && gitRun(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).code === 0) gitRun(root, ['merge', '--abort']);
    undoBranch();
  };

  try {
    if (!existsSync(resolve(root, 'package.json'))) throw new UpgradeStop(1, 'Run the upgrade from the app folder (package.json not found).');
    summary.from = readVersion(root);
    if (isSourceMonorepo(root)) {
      summary.message = 'This is the source install (the monorepo releases are cut from); it does not take upgrades. Nothing to do.';
      return summary;
    }
    if (gitRun(root, ['rev-parse', '--show-prefix']).stdout.trim() !== '') {
      throw new UpgradeStop(1, 'The app must be the top level of its git repository to take release merges.');
    }
    if (!options.fetchOnly && gitRun(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).code === 0) {
      throw new UpgradeStop(1, 'A merge is already in progress. Finish it or run git merge --abort, then try again.');
    }
    const dirty = options.fetchOnly ? [] : lines(git(root, ['status', '--porcelain', '--untracked-files=normal']));
    if (dirty.length) {
      throw new UpgradeStop(1, `The working tree has uncommitted changes (${dirty.length} file(s)). Commit or stash them first.`);
    }

    // The upstream remote.
    const url = options.upstreamUrl ?? UPSTREAM_URL;
    const existing = gitRun(root, ['remote', 'get-url', 'upstream']);
    if (existing.code !== 0) {
      git(root, ['remote', 'add', 'upstream', url]);
      log(`Added remote upstream: ${url}`);
    } else if (normalizeRemote(existing.stdout) !== normalizeRemote(url)) {
      if (options.upstreamUrl) {
        git(root, ['remote', 'set-url', 'upstream', url]);
        log(`Pointed remote upstream at ${url}`);
      } else {
        throw new UpgradeStop(1, `Remote upstream points at ${existing.stdout.trim()}, not ${url}. Fix it with: git remote set-url upstream ${url} (or pass --upstream <url>).`);
      }
    }
    // The remote as configured, so the token's header is scoped to exactly the URL git fetches.
    const fetchUrl = git(root, ['remote', 'get-url', 'upstream']);
    log(upstreamAuthEnv(fetchUrl, options.upstreamToken) ? 'Fetching release tags with PM_UPSTREAM_TOKEN...' : 'Fetching release tags...');
    fetchUpstream(root, fetchUrl, options.upstreamToken);

    // The target release.
    const tags = releaseTags(root);
    if (options.fetchOnly) {
      summary.to = tags[0] ? tags[0].slice(1) : null;
      summary.message = tags[0] ? `Fetched the release tags. Newest release: ${tags[0]} (this install runs v${summary.from}).` : 'Fetched the release tags. No release yet.';
      return summary;
    }
    const current = parseSemver(summary.from);
    let target: string | undefined;
    if (options.to) {
      target = options.to.startsWith('v') ? options.to : `v${options.to}`;
      if (!parseSemver(target)) throw new UpgradeStop(1, `--to ${options.to} is not a release version (vX.Y.Z).`);
      if (!tags.includes(target)) throw new UpgradeStop(1, `Release ${target} was not found upstream. Latest: ${tags[0] ?? 'none'}.`);
      if (current && compareSemver(parseSemver(target)!, current) < 0) {
        throw new UpgradeStop(1, `${target} is older than this install (v${summary.from}); upgrades only move forward.`);
      }
    } else {
      target = tags.find(tag => !current || compareSemver(parseSemver(tag)!, current) > 0);
    }
    if (!target || gitRun(root, ['merge-base', '--is-ancestor', target, 'HEAD']).code === 0) {
      summary.upToDate = true;
      summary.to = target ? target.slice(1) : null;
      summary.message = `Already up to date at v${summary.from}.`;
      return summary;
    }
    summary.to = target.slice(1);

    const mergeBase = gitRun(root, ['merge-base', 'HEAD', target]);
    if (mergeBase.code !== 0) {
      throw new UpgradeStop(3, [
        `${target} shares no history with this repository, so it cannot be merged.`,
        'An install must be a copy of the public repo with its full history. To fix it:',
        `  1. git clone https://github.com/${UPSTREAM_REPO}.git <new-folder> (while the release repository is private, with a GitHub account that has access to it)`,
        `  2. In it: git checkout -B main ${target}, then copy in your client-owned files (src/custom, supabase/migrations/custom, public/custom, your own .claude skills, agents, commands and settings.local.json, .github/workflows/custom-*.yml) and re-apply your package.json and vercel.json changes.`,
        '  3. git remote rename origin upstream, git remote add origin <your repo URL>, then commit and push.',
      ].join('\n'));
    }

    // Core migrations the release adds, from the release this install runs (or the shared ancestor).
    const fromTag = `v${summary.from}`;
    const fromRef = tags.includes(fromTag) && gitRun(root, ['merge-base', '--is-ancestor', fromTag, 'HEAD']).code === 0 ? fromTag : mergeBase.stdout.trim();
    summary.migrationsInRelease = lines(git(root, ['diff', '--name-only', '--no-renames', '--diff-filter=A', fromRef, target, '--', 'supabase/migrations']))
      .filter(path => /^supabase\/migrations\/[^/]+\.sql$/.test(path))
      .map(path => path.slice('supabase/migrations/'.length))
      .sort(byName);

    if (options.branch) {
      if (gitRun(root, ['rev-parse', '-q', '--verify', `refs/heads/${options.branch}`]).code === 0) {
        throw new UpgradeStop(1, `Branch ${options.branch} already exists. Pick another name or delete it first.`);
      }
      originalRef = gitRun(root, ['symbolic-ref', '-q', '--short', 'HEAD']).stdout.trim() || git(root, ['rev-parse', 'HEAD']);
      git(root, ['checkout', '--quiet', '-b', options.branch]);
      createdBranch = options.branch;
      summary.branch = options.branch;
    } else {
      summary.branch = gitRun(root, ['symbolic-ref', '-q', '--short', 'HEAD']).stdout.trim() || null;
    }

    log(`Merging ${target} into ${summary.branch ?? 'HEAD'}...`);
    // --no-commit: resolve and validate first, then make one merge commit.
    mergeStarted = true;
    const merge = gitRun(root, ['merge', '--no-ff', '--no-commit', target]);
    if (gitRun(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']).code !== 0) {
      undoBranch();
      throw new UpgradeStop(1, `git merge ${target} failed: ${(merge.stderr || merge.stdout).trim()}`);
    }

    const unmerged = lines(git(root, ['diff', '--name-only', '--diff-filter=U']));
    const stagesPresent = (path: string) => showStage(root, 2, path) !== null && showStage(root, 3, path) !== null;
    const blocking = unmerged.filter(path =>
      !((JSON_FILES as string[]).includes(path) || path === LOCKFILE) || !stagesPresent(path));
    if (blocking.length) {
      abortMerge();
      summary.conflicts = blocking;
      throw new UpgradeStop(2, [
        `${target} conflicts with changes this install made to core files, so the merge was aborted and nothing changed:`,
        ...blocking.map(path => `  ${path}`),
        'Move those changes into src/custom (or propose them upstream), then run the upgrade again.',
      ].join('\n'));
    }

    // package.json and vercel.json: a JSON merge when git conflicted, or when its text merge is not valid JSON.
    for (const file of JSON_FILES) {
      let merged: { text: string; notes: MergeNote[] } | null = null;
      if (unmerged.includes(file)) {
        merged = mergeJsonText(file, showStage(root, 1, file), showStage(root, 2, file)!, showStage(root, 3, file)!);
      } else if (existsSync(resolve(root, file)) && !isValidJson(readFileSync(resolve(root, file), 'utf8'))) {
        const ours = showAt(root, 'HEAD', file);
        const theirs = showAt(root, target, file);
        if (ours === null || theirs === null) throw new Error(`${file} is not valid JSON after the merge`);
        merged = mergeJsonText(file, showAt(root, mergeBase.stdout.trim(), file), ours, theirs);
      }
      if (!merged) continue;
      writeFileSync(resolve(root, file), merged.text);
      git(root, ['add', '--', file]);
      summary.autoResolved.push({ file, how: 'json-merge', notes: merged.notes });
      for (const note of merged.notes) log(`  ${file} ${note.path}: ${note.reason}`);
    }

    if (unmerged.includes(LOCKFILE)) {
      git(root, ['checkout', '--theirs', '--', LOCKFILE]);
      log('Regenerating package-lock.json from the merged package.json...');
      const npm = runCommand(root, 'npm install --package-lock-only --ignore-scripts --no-audit --no-fund');
      if (npm.code !== 0) {
        abortMerge();
        throw new UpgradeStop(1, `Could not regenerate package-lock.json, so the merge was aborted:\n${tail(npm.output)}`);
      }
      git(root, ['add', '--', LOCKFILE]);
      summary.autoResolved.push({ file: LOCKFILE, how: 'release-copy-regenerated', notes: [] });
    }

    const commit = gitRun(root, ['commit', '--quiet', '-m', `Update to ${target}`]);
    if (commit.code !== 0) {
      abortMerge();
      throw new UpgradeStop(1, `The merge commit failed, so the merge was aborted:\n${(commit.stderr || commit.stdout).trim()}`);
    }
    summary.merged = true;
    summary.commit = git(root, ['rev-parse', 'HEAD']);
    log(`Merged ${target} (${summary.commit.slice(0, 12)}).`);

    if (!options.skipChecks) {
      summary.checks = runChecks(root, log, options.skipTests);
      if (lines(git(root, ['status', '--porcelain', '--', LOCKFILE])).length) {
        git(root, ['commit', '--quiet', '-m', `Update lockfile for ${target}`, '--', LOCKFILE]);
        summary.commit = git(root, ['rev-parse', 'HEAD']);
      }
    }
    const failed = summary.checks.filter(check => check.ok === false);
    summary.exitCode = failed.length ? 4 : 0;
    summary.message = failed.length
      ? `Merged ${target}, but ${failed.map(check => check.name).join(', ')} failed. Fix it on this branch before shipping.`
      : `Updated to ${target}.${summary.migrationsInRelease.length ? ` Run npm run db:migrate for ${summary.migrationsInRelease.length} new migration(s).` : ''} Review, then push.`;
    return summary;
  } catch (err) {
    // Until the merge commit exists, any failure leaves the repo exactly as it was:
    // this run's merge aborted, back on the original branch, the new branch removed.
    if (!summary.merged) abortMerge();
    if (err instanceof UpgradeStop) {
      summary.exitCode = err.exitCode;
      summary.message = err.message;
    } else {
      summary.exitCode = 1;
      summary.message = err instanceof Error ? err.message : String(err);
    }
    return summary;
  } finally {
    if (options.json) writeFileSync(resolve(options.json), `${JSON.stringify(summary, null, 2)}\n`);
  }
}

/** Removes Next.js's generated route types (.next/types, .next/dev/types). Nothing else in .next is touched. */
export function clearGeneratedTypes(root: string): void {
  for (const dir of ['.next/types', '.next/dev/types']) {
    rmSync(resolve(root, dir), { recursive: true, force: true });
  }
}

/** Why --skip-tests leaves the tests out, as the summary records it. */
export const TESTS_SKIPPED = "skipped: --skip-tests (the update's pull request runs test:core in Core checks)";

/** The checks after a merge, in order; `skip` says why one does not run. */
export function checkSteps(skipTests = false): { name: string; command: string; script?: string; skip?: string }[] {
  return [
    { name: 'install', command: 'npm install --no-audit --no-fund' },
    { name: 'type-check', command: 'npx tsc --noEmit' },
    { name: 'check:core', command: 'npm run -s check:core', script: 'check:core' },
    { name: 'tests', command: 'npm run -s test:core', script: 'test:core', ...(skipTests ? { skip: TESTS_SKIPPED } : {}) },
  ];
}

function runChecks(root: string, log: (line: string) => void, skipTests = false): CheckResult[] {
  const results: CheckResult[] = [];
  let installFailed = false;
  for (const step of checkSteps(skipTests)) {
    if (installFailed || step.skip || (step.script && !hasScript(root, step.script))) {
      const why = installFailed ? 'skipped: npm install failed' : step.skip ?? `skipped: no ${step.script} script`;
      results.push({ name: step.name, command: step.command, ok: null, exitCode: null, durationMs: 0, output: why });
      log(`  ${step.name}: ${why}`);
      continue;
    }
    log(`  ${step.name}: ${step.command}`);
    // Next.js writes route types into .next for whatever the last build or dev
    // server saw. After a merge they can name routes the release removed, so
    // they are cleared before type-checking (Next.js writes them again).
    if (step.name === 'type-check') clearGeneratedTypes(root);
    const run = runCommand(root, step.command, checkStepEnv(step.name));
    const ok = run.code === 0;
    results.push({ name: step.name, command: step.command, ok, exitCode: run.code, durationMs: run.durationMs, output: tail(run.output) });
    log(`  ${step.name}: ${ok ? 'passed' : `FAILED (exit ${run.code})`}`);
    if (!ok && step.name === 'install') installFailed = true;
  }
  return results;
}

export function parseArgs(argv: string[]): Omit<UpgradeOptions, 'root' | 'log'> {
  const options: Omit<UpgradeOptions, 'root' | 'log'> = {};
  const value = (i: number, flag: string) => {
    const v = argv[i + 1];
    if (!v || v.startsWith('--')) throw new Error(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--to') options.to = value(i++, arg);
    else if (arg === '--branch') options.branch = value(i++, arg);
    else if (arg === '--json') options.json = value(i++, arg);
    else if (arg === '--upstream') options.upstreamUrl = value(i++, arg);
    else if (arg === '--skip-checks') options.skipChecks = true;
    else if (arg === '--skip-tests') options.skipTests = true;
    else if (arg === '--fetch-only') options.fetchOnly = true;
    else throw new Error(`Unknown option ${arg}. Options: --to vX.Y.Z --branch <name> --json <file> --skip-checks --skip-tests --upstream <url> --fetch-only`);
  }
  return options;
}

if (require.main === module) {
  let code = 1;
  // Read once, then dropped from the environment: npm install, tsc and the
  // tests this script runs never see the token.
  const upstreamToken = process.env.PM_UPSTREAM_TOKEN?.trim() || null;
  delete process.env.PM_UPSTREAM_TOKEN;
  try {
    const summary = upgrade({ root: process.cwd(), ...parseArgs(process.argv.slice(2)), upstreamToken, log: line => console.log(line) });
    (summary.exitCode === 0 ? console.log : console.error)(summary.message);
    code = summary.exitCode;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
  }
  process.exit(code);
}
