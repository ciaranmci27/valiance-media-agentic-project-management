import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ServerHealth } from '@/components/ai/ServerHealth';
import { ConnectStep } from '@/components/setup/ai/ConnectStep';
import { OverviewScreen } from '@/components/setup/ai/EndScreens';
import { keyWasRemoved, landingPlace } from '@/components/setup/ai/setup-memory';
import {
  HEARTBEAT_STALE_SECONDS, liveChecks, mainServerKey, RUNTIME_PROVIDERS, runtimeCommands, runtimeComposeFile, runtimeEnvFile, runtimeInstallCommand,
  runtimeReplaceKeyCommand, runtimeSwitchCommands, serverStage, serverUpdateStatus, type AiServerCapacity, type AiServerHeartbeat,
} from '@/lib/ai-server';

const heartbeat: AiServerHeartbeat = {
  version: null, provider: null, provider_ready: true, feed_connected: true,
  agents_hosted: 15, chat_workers: 10, errors: [], reported_at: new Date().toISOString(),
};
const capacity: AiServerCapacity = {
  running: 0, target: 4, limit: 6, queued: 0, oldest_wait_seconds: 0,
  skipped_late: 0, interrupted: 0, pressure: 'none',
};
function render(changes: Partial<AiServerCapacity>, beat: Partial<AiServerHeartbeat> = {}) {
  return renderToStaticMarkup(createElement(ServerHealth, {
    heartbeat: { ...heartbeat, capacity: { ...capacity, ...changes }, ...beat },
  })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}

assert.match(render({}), /Idle/);
assert.doesNotMatch(render({}), /Longest wait/);
assert.match(render({ queued: 1, oldest_wait_seconds: 14 }), /Longest wait is 14 sec/);
assert.match(render({ running: 4 }), /Working/);
assert.match(render({ running: 6, target: 6 }), /At capacity/);
assert.match(render({}), /No jobs skipped or interrupted since startup/);
assert.match(render({ running: 3, target: 1 }), /Running jobs can finish/);
const busy = render({ running: 5, target: 2, queued: 3, oldest_wait_seconds: 181, skipped_late: 1, interrupted: 2 });
for (const text of ['5 running', '3 waiting', '3 min', '2 jobs', 'maximum of 6', '1 job was skipped', '2 were interrupted']) {
  assert.ok(busy.includes(text), busy);
}
assert.match(render({ target: 0, running: 1 }), /New jobs paused/);
assert.match(render({ pressure: 'memory' }), /Low memory/);
assert.match(render({ pressure: 'cpu' }), /High CPU use/);
assert.match(render({ pressure: 'provider' }), /Provider rate limit/);
for (const unavailable of [
  { capacity: null }, { capacity: undefined }, { down_since: heartbeat.reported_at }, { reported_at: new Date(0).toISOString() },
]) {
  const unavailableLine = render({ running: 1 }, unavailable);
  assert.match(unavailableLine, 'capacity' in unavailable ? /did not report job counts/ : /Waiting for a fresh report/);
  assert.doesNotMatch(unavailableLine, /1 running|Idle/);
}
assert.equal(renderToStaticMarkup(createElement(ServerHealth, { heartbeat: null })), '');
const checks = liveChecks({
  heartbeat: { ...heartbeat, capacity: { ...capacity, target: 0, pressure: 'provider' } },
  agents: { total: 0, assistants: 0, company: 0, needs_key: 0 }, keys: [], collected: 0,
  app_version: 'test', assistants_on: true, backup: { state: 'unknown', last_at: null, size_bytes: null, kept: 0 },
}, 'codex');
assert.doesNotMatch(checks.find(row => row.key === 'listening')!.line, /workers? ready/);
const update = (version: string | null, state?: AiServerHeartbeat['update_state'], extra?: Partial<AiServerHeartbeat>) =>
  serverUpdateStatus({ heartbeat: { ...heartbeat, version, update_state: state, ...extra }, paused_at: null }, '2.1.10');
assert.equal(update('2.1.9', 'linked').label, 'Update pending');
assert.equal(update('2.1.10', 'linked').label, 'Linked');
assert.equal(update('2.1.11', 'linked').label, 'Ahead of PM');
assert.equal(update('2.1.11', 'linked').guide, 'manage');
assert.equal(update('2.1.11').guide, 'link', 'A manual server has no link to manage, even when ahead of PM');
assert.equal(update('2.1.9').label, 'Update available');
assert.equal(update('2.1.10').label, 'Manual');
assert.equal(update('2.1.9', 'updating').label, 'Updating');
assert.equal(update('2.1.9', 'waiting').label, 'Waiting');
assert.equal(update('2.1.9', 'failed').label, 'Update failed');
for (const old of ['0.2.0', 'development', null]) assert.equal(update(old).label, 'Version unknown');
for (const extra of [{ down_since: heartbeat.reported_at }, { reported_at: new Date(0).toISOString() }]) {
  assert.equal(update('2.1.10', 'linked', extra).label, 'Offline');
}
assert.equal(serverUpdateStatus({ heartbeat, paused_at: heartbeat.reported_at }, '2.1.10').label, 'Paused');
assert.equal(serverUpdateStatus({ heartbeat: null, paused_at: null }, '2.1.10').label, 'Awaiting connection');
console.log('AI server health passed');

// ── The guided setup's stage comes from the server's own reports ─────────
const now = new Date();
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000).toISOString();
const stage = (beat: Partial<AiServerHeartbeat> | null, paused_at: string | null = null) =>
  serverStage({ paused_at, heartbeat: beat && { ...heartbeat, reported_at: ago(5), ...beat } }, now);
assert.equal(serverStage(null, now), 'none');
assert.equal(stage(null), 'waiting');
assert.equal(stage({}, ago(60)), 'paused');
assert.equal(stage({ reported_at: ago(HEARTBEAT_STALE_SECONDS + 1) }), 'offline');
assert.equal(stage({ down_since: ago(900) }), 'offline');
assert.equal(stage({ provider_ready: false, feed_connected: false }), 'provider', 'The sign-in is the first thing to fix');
assert.equal(stage({ feed_connected: false }), 'feed');
assert.equal(stage({}), 'ready');

const keyRow = (id: string, beat: AiServerHeartbeat | null) => ({ id, name: id, prefix: id, created_at: ago(1), last_used_at: null, expires_at: null, paused_at: null, heartbeat: beat });
const older = { ...heartbeat, reported_at: ago(30) };
assert.equal(mainServerKey({ keys: [keyRow('new', null), keyRow('heard', older)], heartbeat: older })?.id, 'heard', 'The server heard from leads');
assert.equal(mainServerKey({ keys: [keyRow('new', null)], heartbeat: null })?.id, 'new');
assert.equal(mainServerKey({ keys: [], heartbeat: null }), null);

// ── The commands people paste, run for real in a throwaway home ──────────
const home = mkdtempSync(join(tmpdir(), 'ai-server-'));
try {
  const bin = join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'docker'), '#!/bin/sh\necho "$@" >> "$HOME/docker.log"\n', { mode: 0o755 });
  const folder = join(home, 'ai-server');
  const shell = (command: string, input = '', cwd = folder) => spawnSync('bash', ['-c', command], {
    cwd, input, encoding: 'utf8', env: { HOME: home, PATH: `${bin}:${process.env.PATH}`, NODE_ENV: 'test' } });
  const envFile = () => readFileSync(join(folder, '.env'), 'utf8');
  const line = (name: string) => envFile().split('\n').filter((row) => row.startsWith(`${name}=`));
  const key = 'pk_live_' + 'a'.repeat(48);
  const files = (provider: 'codex' | 'anthropic', passphrase: string) => ({
    compose: runtimeComposeFile({ image: 'example/runtime', version: '1.0.0' }),
    env: runtimeEnvFile({ pmUrl: 'https://pm.example.com', key, provider, keyOnServer: true, backupPassphrase: passphrase,
      model: RUNTIME_PROVIDERS[provider].models[0]?.value }),
  });

  const first = files('anthropic', 'first-passphrase-1234');
  assert.equal(shell(runtimeInstallCommand(first), '', home).status, 0);
  assert.equal(readFileSync(join(folder, 'compose.yml'), 'utf8').trim(), first.compose.trim());
  assert.equal(envFile().trim(), first.env.trim());
  assert.equal(statSync(join(folder, '.env')).mode & 0o077, 0, 'Nobody else on the computer can read the key');

  // Pasting it again keeps the passphrase that opens the older backups.
  assert.equal(shell(runtimeInstallCommand(files('anthropic', 'second-passphrase-1234')), '', home).status, 0);
  const kept = readdirSync(folder).filter((name) => name.startsWith('.env.old'));
  assert.equal(kept.length, 1);
  assert.match(readFileSync(join(folder, kept[0]), 'utf8'), /first-passphrase-1234/);

  const [ask] = runtimeCommands('anthropic', true);
  assert.equal(ask.split('\n').length, 1, 'One line to paste');
  assert.notEqual(shell(ask, '\n').status, 0, 'An empty key starts nothing');
  assert.equal(existsSync(join(home, 'docker.log')), false);
  const asked = shell(ask, '  sk-synthetic-only \n');
  assert.equal(asked.status, 0, asked.stderr);
  assert.ok(!asked.stdout.includes('sk-synthetic-only'), 'The key never shows');
  assert.deepEqual(line('ANTHROPIC_API_KEY'), ['ANTHROPIC_API_KEY=sk-synthetic-only']);
  assert.equal(readFileSync(join(home, 'docker.log'), 'utf8'), 'compose up -d\n');

  // Another provider: only its own lines change.
  assert.equal(shell(runtimeSwitchCommands('openai')[0], 'sk-other\n').status, 0);
  assert.deepEqual([line('MODEL_PROVIDER'), line('MODEL'), line('OPENAI_API_KEY'), line('AI_SERVER_KEY')],
    [['MODEL_PROVIDER=openai'], [`MODEL=${RUNTIME_PROVIDERS.openai.models[0].value}`], ['OPENAI_API_KEY=sk-other'], [`AI_SERVER_KEY=${key}`]]);
  const [toLogin, login] = runtimeSwitchCommands('codex');
  assert.equal(shell(toLogin).status, 0);
  assert.deepEqual([line('MODEL_PROVIDER'), line('MODEL')], [['MODEL_PROVIDER=codex'], ['MODEL=auto']]);
  assert.match(login, /runtime login/);
  assert.throws(() => runtimeSwitchCommands('openai', 'not-a-model'), /model/i);

  // A new key: the passphrase and the provider stay.
  const next = 'pk_live_' + 'b'.repeat(48);
  assert.equal(shell(runtimeReplaceKeyCommand(next)).status, 0);
  assert.deepEqual([line('AI_SERVER_KEY'), line('BACKUP_PASSPHRASE')], [[`AI_SERVER_KEY=${next}`], ['BACKUP_PASSPHRASE=second-passphrase-1234']]);
  assert.throws(() => runtimeReplaceKeyCommand("pk_live_'; rm -rf ~"), /key/i);
} finally {
  rmSync(home, { recursive: true, force: true });
}
console.log('AI server setup stages and commands passed.');

// The guided setup opens on the server's real state first, then on what this browser remembers.
{
  assert.equal(landingPlace('none', {}), 'pick');
  assert.equal(landingPlace('none', { choice: 'codex' }), 'connect', 'A chosen provider without a key goes to the key');
  for (const stage of ['waiting', 'paused', 'offline', 'provider', 'feed'] as const) {
    assert.equal(landingPlace(stage, {}), 'connect', `${stage} needs its own screen first`);
    assert.equal(landingPlace(stage, { choice: 'codex', active: true }), 'connect');
  }
  assert.equal(landingPlace('ready', { choice: 'codex', active: true }), 'try', 'A setup under way goes on to the test');
  assert.equal(landingPlace('ready', {}), 'overview', 'A server set up before shows what is connected');
  assert.equal(keyWasRemoved({ keys: [] }, { keyId: 'gone' }), true);
  assert.equal(keyWasRemoved({ keys: [] }, {}), false, 'No key was ever made here');
  console.log('AI setup resumes at the right step.');
}

// A server that is on but whose AI account cannot be used is never shown as a success.
{
  const none = () => undefined;
  const screens = (account: AiServerHeartbeat['account']) => {
    const beat = { ...heartbeat, provider: 'codex', model: 'gpt-test', account };
    const serverKey = { id: 'key', name: 'AI server', heartbeat: beat, paused_at: null, last_used_at: heartbeat.reported_at };
    const view = { heartbeat: beat, keys: [serverKey], app_version: '2.1.10', agents: { total: 1, assistants: 1, company: 0, needs_key: 0 } };
    const shared = { view, serverKey, onNext: none, onTry: none, onChangeAi: none, onReplaceKey: none, onClose: none };
    return [
      createElement(OverviewScreen, shared as never),
      createElement(ConnectStep, { ...shared, stage: 'ready', choice: 'codex', switching: null } as never),
      createElement(ConnectStep, { ...shared, stage: 'ready', choice: 'codex', switching: 'codex' } as never),
    ].map((screen) => renderToStaticMarkup(screen).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
  };
  const success = /Your AI is running|Your AI is changed|signed in and listening|Using ChatGPT|Listening for messages/;
  for (const text of screens(null)) assert.match(text, success);
  for (const kind of ['usage_limit', 'no_credit'] as const) {
    for (const text of screens({ kind, since: heartbeat.reported_at, resets_at: null, detail: null })) {
      assert.doesNotMatch(text, success);
      assert.match(text, /can’t answer/);
      assert.match(text, kind === 'usage_limit' ? /out of usage/ : /out of credit/);
    }
  }
  console.log('AI setup never claims success while the AI account cannot be used.');
}
