#!/usr/bin/env node
/**
 * The PM app's dev server on the local test stack, never production:
 * `npm run local:dev` (or the launch.json entry app-local), port 3010.
 *
 * Next reads .env.local by itself, and in this folder that file holds the
 * production keys. So the server starts with:
 * - every setting from scripts/local/.env.test.local, and every other setting
 *   the app reads set to empty, passed as real environment variables (they
 *   win over any file);
 * - __NEXT_PROCESSED_ENV set, so Next skips its own .env loading;
 * - guard-env.cjs preloaded into every Node process: .env* files read as
 *   missing (also when one changes while it runs), the process stops unless
 *   Supabase and the database are on this machine, and fetch refuses hosted
 *   Supabase.
 *
 * `npm run local:dev -- --public-host <host>` serves a preview to another
 * device (a phone over Tailscale): the browser gets the app and Supabase on
 * that host instead of 127.0.0.1. The app reads one Supabase URL on both
 * sides, so the server uses the same address, which reaches this machine's
 * stack (it listens on every interface). Only a private or Tailscale address
 * (10/8, 172.16/12, 192.168/16, 100.64/10) or a *.ts.net name is accepted.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(HERE, '..', '..');
const ENV_FILE = join(HERE, '.env.test.local');
const GUARD = join(HERE, 'guard-env.cjs');
const PORT = process.env.PORT || '3010';

/** --public-host <host> or --public-host=<host>. */
function publicHostArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--public-host') return argv[i + 1] ?? '';
    if (argv[i].startsWith('--public-host=')) return argv[i].slice('--public-host='.length);
  }
  return null;
}
const require = createRequire(join(APP_DIR, 'package.json'));
const { isPreviewHost } = require('./scripts/local/preview-host.cjs');
const PUBLIC_HOST = publicHostArg(process.argv.slice(2));
if (PUBLIC_HOST !== null && !isPreviewHost(PUBLIC_HOST)) {
  console.error(`--public-host must be a private or Tailscale address (10/8, 172.16/12, 192.168/16, 100.64/10) or a *.ts.net name, not "${PUBLIC_HOST}". Refusing to start.`);
  process.exit(1);
}

if (!existsSync(ENV_FILE)) {
  console.error('No scripts/local/.env.test.local yet. Run npm run local:up first.');
  process.exit(1);
}

/** KEY=VALUE lines; # comments. */
function parseEnv(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (match) out[match[1]] = match[2].replace(/^"(.*)"$/, '$1');
  }
  return out;
}

const local = parseEnv(readFileSync(ENV_FILE, 'utf8'));
// Seeded logins stay out of the server's environment.
for (const key of Object.keys(local)) if (key.startsWith('LOCAL_')) delete local[key];
// A second server on another port (the end-to-end suite starts its own) links to itself.
if (PORT !== '3010') local.NEXT_PUBLIC_APP_URL = `http://localhost:${PORT}`;

const isLocal = (value) => {
  try {
    return ['127.0.0.1', 'localhost'].includes(new URL(value).hostname);
  } catch {
    return false;
  }
};
if (!isLocal(local.NEXT_PUBLIC_SUPABASE_URL)) {
  console.error('scripts/local/.env.test.local must point NEXT_PUBLIC_SUPABASE_URL at 127.0.0.1. Refusing to start.');
  process.exit(1);
}
// Checked against 127.0.0.1 above, then moved to the preview host.
if (PUBLIC_HOST) {
  const supabaseUrl = new URL(local.NEXT_PUBLIC_SUPABASE_URL);
  supabaseUrl.hostname = PUBLIC_HOST;
  local.NEXT_PUBLIC_SUPABASE_URL = supabaseUrl.href.replace(/\/$/, '');
  local.NEXT_PUBLIC_APP_URL = `http://${PUBLIC_HOST}:${PORT}`;
}

// Every variable the app or its docs name, empty unless the local file sets
// it: nothing can come from anywhere else.
const KNOWN = [
  'NEXT_PUBLIC_APP_URL', 'NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY',
  'APP_ENCRYPTION_KEY', 'SUPABASE_DB_URL', 'DATABASE_URL', 'CRON_SECRET', 'PM_SETUP_CODE', 'MIGRATE_ON_DEPLOY',
  'NEXT_PUBLIC_DEMO_MODE', 'DEMO_MODE', 'INBOUND_EMAIL_TRUSTED_AUTHSERV_IDS', 'WEBHOOKS_ALLOW_PRIVATE_TARGETS',
  'SMTP_ENCRYPTION_KEY', 'PROJECT_CREDENTIALS_ENCRYPTION_KEY', 'RESEND_API_KEY', 'RESEND_INBOUND_WEBHOOK_SECRET',
  'PM_GITHUB_TOKEN', 'PM_GITHUB_REPO', 'PM_INSTALL_ROLE', 'WEBHOOK_SCHEDULER_ENABLED', 'WEBHOOK_SCHEDULER_SECRET',
  'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'VERCEL_URL', 'VERCEL_ENV',
];
const blanks = Object.fromEntries(KNOWN.map((key) => [key, '']));

const guardFlag = `--require "${GUARD.replace(/\\/g, '/')}"`;
const env = {
  ...process.env,
  ...blanks,
  ...local,
  PM_LOCAL_STACK: '1',
  PM_LOCAL_PUBLIC_HOST: PUBLIC_HOST ?? '',
  __NEXT_PROCESSED_ENV: 'true',
  NODE_OPTIONS: [process.env.NODE_OPTIONS, guardFlag].filter(Boolean).join(' '),
};

const nextBin = require.resolve('next/dist/bin/next');

console.log(`[local] PM app on ${PUBLIC_HOST ? local.NEXT_PUBLIC_APP_URL : `http://localhost:${PORT}`} using Supabase ${local.NEXT_PUBLIC_SUPABASE_URL} (no .env file is read)`);
const child = spawn(process.execPath, [nextBin, 'dev', '-p', PORT], { cwd: APP_DIR, env, stdio: 'inherit' });
const stop = () => child.kill('SIGINT');
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
