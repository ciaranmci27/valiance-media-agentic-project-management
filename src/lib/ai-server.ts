import { compareVersions, parseVersion } from '@/lib/updates/types';
import { troubleFix, troubleLine, type AgentTrouble } from '@/lib/agent-trouble';
import { ASSISTANTS_DOCS_URL } from '@/lib/assistant';
import { formatAgo, formatDateTime, formatDay, formatElapsed, formatTime } from '@/lib/time-format';

/**
 * The AI server (the agent runtime): what it is, the key it runs on, the two
 * files the setup wizard writes for the standard runtime, and the live
 * check that says it works. Client-safe; the server side is
 * lib/api/ai-server.ts and the contract is docs/agents/runtime.md.
 */

/** The standard runtime's image, without a tag: the release repo's GitHub Container Registry. */
export const AGENT_RUNTIME_IMAGE_DEFAULT = 'ghcr.io/ciaranmci27/agent-runtime';

/** The image the wizard writes: NEXT_PUBLIC_AGENT_RUNTIME_IMAGE when an install sets one, else the default. */
export function agentRuntimeImage(configured: string | undefined = process.env.NEXT_PUBLIC_AGENT_RUNTIME_IMAGE): string {
  const image = configured?.trim();
  return image ? image : AGENT_RUNTIME_IMAGE_DEFAULT;
}

/** The runtime contract, published with each release. */
export const AI_SERVER_DOCS_URL = ASSISTANTS_DOCS_URL.replace(/assistants\.md$/, 'runtime.md');

/**
 * The only routes an AI server key passes (withApi): the ones these open.
 * agents.host: the host feed and leases for the agents it runs, and its
 * heartbeat. assistants.provision: listing the agents it runs and collecting
 * each one's key. Everything else answers 403 host_key_only.
 */
export const AI_SERVER_ROUTE_PERMISSIONS = ['agents.host', 'assistants.provision'] as const;

/**
 * Admin powers an AI server key never carries, even when an agent template
 * asks for them: the keys it collects for agents never get them from it.
 * agents.act_for may ride on it for company chat agents' keys: the AI
 * server key itself never acts for anyone (withApi refuses X-Act-For on a
 * host key, and a pass is bound to the agent it was minted for).
 */
export const AI_SERVER_KEY_NEVER = ['api_keys.manage_all', 'access.manage', 'team.manage', 'settings.manage'] as const;

/** What the AI server key can do, in plain words, for the card. */
export const AI_SERVER_KEY_CAN: readonly string[] = [
  'Hear new work for the agents and assistants it runs, and hold that work while one of them is on it.',
  'Collect each of those agents\' own key once, and replace it later. Every reply and change is made with the agent\'s own key.',
  'Report whether the server is healthy.',
];
export const AI_SERVER_KEY_CANNOT: readonly string[] = [
  'It never replies, reads messages or changes tasks itself, and never acts as you or anyone else. It reaches only the AI server\'s own routes and the event feed and leases for its agents.',
  'It never makes keys with admin powers, never provisions assistants or changes their setups, and is never rotated: you replace it here. Revoking or replacing it stops the server and revokes every key it collected.',
];

export type RuntimeProvider = 'codex' | 'openai' | 'anthropic';

export const RUNTIME_PROVIDERS: Record<RuntimeProvider, { title: string; line: string; logo: string; envKey: string | null; models: { value: string; label: string }[] }> = {
  codex: { title: 'ChatGPT login', line: 'Sign in once on the server with a ChatGPT account. No API key.', logo: 'chatgpt', envKey: null, models: [] },
  openai: { title: 'OpenAI API key', line: 'Pay per use with an OpenAI API key.', logo: 'openai', envKey: 'OPENAI_API_KEY', models: [
    { value: 'gpt-5.4-mini', label: 'GPT-5.4 mini (recommended)' },
    { value: 'gpt-5.4', label: 'GPT-5.4' },
  ] },
  anthropic: { title: 'Anthropic API key', line: 'Pay per use with an Anthropic API key for Claude.', logo: 'anthropic', envKey: 'ANTHROPIC_API_KEY', models: [
    { value: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6 (recommended)' },
    { value: 'claude-opus-4-6', label: 'Claude Opus 4.6' },
  ] },
};

/** The app's base URL as the runtime reaches it: an origin, no trailing slash. */
export function pmUrlFrom(origin: string): string {
  return origin.replace(/\/+$/, '');
}

/** compose.yml for the standard runtime (deploy contract v1). */
export function runtimeComposeFile(input: { image: string; version: string }): string {
  return [
    'services:',
    '  runtime:',
    `    image: ${input.image}:${input.version}`,
    '    env_file: .env',
    '    volumes:',
    '      - runtime-data:/data',
    '    restart: unless-stopped',
    '    init: true',
    '    stop_grace_period: 45s',
    '    cap_drop: [ALL]',
    '    security_opt: ["no-new-privileges:true"]',
    '    mem_limit: 3g',
    '    memswap_limit: 3g',
    '    cpu_period: 100000',
    '    cpu_quota: 200000',
    '    pids_limit: 256',
    '    logging:',
    '      driver: json-file',
    '      options: { max-size: "10m", max-file: "3" }',
    '    healthcheck:',
    '      test: ["CMD", "runtime", "health"]',
    '      interval: 30s',
    '      timeout: 10s',
    '      retries: 3',
    '    # Optional: GET /healthz from the host only.',
    '    # ports: ["127.0.0.1:8080:8080"]',
    '',
    'volumes:',
    '  runtime-data:',
    '',
  ].join('\n');
}

// Same shape as generateApiKey in lib/api/crypto.ts. The server still verifies the full key.
export const AI_SERVER_SECRET_PATTERN = /^pk_live_[a-f0-9]{48}$/;

export interface RuntimeEnvInput {
  pmUrl: string;
  key: string;
  provider: RuntimeProvider;
  model?: string;
  providerKey?: string;
  /** Explicit manual template. Never insert a fake key the runtime would accept. */
  keyOnServer?: boolean;
  timeZone?: string;
  backupPassphrase?: string;
}

/** Validate before download. Only emit literal values safe in unquoted Compose .env lines. */
export function runtimeEnvFile(input: RuntimeEnvInput): string {
  const provider = RUNTIME_PROVIDERS[input.provider];
  if (!Object.hasOwn(RUNTIME_PROVIDERS, input.provider)) throw new Error('Choose an AI provider.');
  if (!URL.canParse(input.pmUrl) || !/^https?:\/\//.test(input.pmUrl) || new URL(input.pmUrl).origin !== input.pmUrl || /[$#]/.test(input.pmUrl)) {
    throw new Error('Open setup from the PM address your server can reach.');
  }
  if (!AI_SERVER_SECRET_PATTERN.test(input.key)) throw new Error('Use the complete AI server key.');
  if (input.timeZone && !/^[A-Za-z0-9_+./-]+$/.test(input.timeZone)) throw new Error('Check your device time zone.');
  if (input.backupPassphrase && !/^[A-Za-z0-9_-]{16,}$/.test(input.backupPassphrase)) throw new Error('Use the generated backup passphrase.');
  const model = input.provider === 'codex' ? 'auto' : input.model;
  if (provider.envKey && !provider.models.some((choice) => choice.value === model)) {
    throw new Error('Choose a model listed for this provider.');
  }
  const lines = [
    '# The app this runtime works for.',
    `PM_URL=${input.pmUrl}`,
    '# The AI server key. Keep this file private.',
    `AI_SERVER_KEY=${input.key}`,
    '# codex (ChatGPT login), openai or anthropic.',
    `MODEL_PROVIDER=${input.provider}`,
  ];
  if (provider.envKey) {
    const value = input.keyOnServer ? '' : input.providerKey ?? '';
    if (!input.keyOnServer && (!/^[A-Za-z0-9._-]+$/.test(value) || value.startsWith('paste-your-') || value.startsWith('pk_live_'))) {
      throw new Error(`Enter the ${provider.title} without spaces or choose to add it on the server.`);
    }
    lines.push(`# Required before starting. Keep the ${provider.title} private.`, `${provider.envKey}=${value}`);
  }
  lines.push(
    '# Opens the server\'s encrypted daily backups. Keep a copy in your password manager. Empty: backups are off.',
    `BACKUP_PASSPHRASE=${input.backupPassphrase?.trim() ?? ''}`,
    '# Required. Only ChatGPT login supports automatic model selection.',
    `MODEL=${model}`,
    'REASONING_EFFORT=medium',
    'CHAT_WORKERS=3',
    'CONTEXT_REFRESH_MINUTES=15',
    `TZ=${input.timeZone || 'UTC'}`,
    'LOG_LEVEL=info',
    '',
  );
  return lines.join('\n');
}

/** What the setup wizard says beside the .env file about the backup passphrase. */
export const BACKUP_PASSPHRASE_NOTE = 'Keep a copy of BACKUP_PASSPHRASE in your password manager. Without it a backup cannot be opened.';

/**
 * A backup passphrase, made in the browser (24 random bytes, base64url: 32
 * characters). It goes into the .env file the wizard writes and is never
 * sent to the app: the app stores backups it cannot open.
 */
export function makeBackupPassphrase(random: (bytes: Uint8Array) => Uint8Array = (bytes) => globalThis.crypto.getRandomValues(bytes)): string {
  const bytes = random(new Uint8Array(24));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const MARKER = 'END_OF_FILE';

/**
 * One paste that makes the AI server's folder and both files in it, for
 * someone at the server's terminal. It moves on from an .env already there
 * by keeping a dated copy: that file holds the passphrase of older backups.
 */
export function runtimeInstallCommand(files: { compose: string; env: string }): string {
  const write = (name: string, text: string) => [`cat > ${name} <<'${MARKER}'`, text.replace(/\n+$/, ''), MARKER];
  return [
    'mkdir -p ~/ai-server && cd ~/ai-server && (',
    'umask 077',
    '[ ! -f .env ] || cp -p .env ".env.old-$(date +%s)"',
    ...write('compose.yml', files.compose),
    ...write('.env', files.env),
    ')',
  ].join('\n');
}

/** Puts a new connection key into the .env a server already has, and restarts it. Everything else in the file stays. */
export function runtimeReplaceKeyCommand(key: string): string {
  if (!AI_SERVER_SECRET_PATTERN.test(key)) throw new Error('Use the complete AI server key.');
  return `sed -i.old 's/^AI_SERVER_KEY=.*/AI_SERVER_KEY=${key}/' .env && docker compose up -d`;
}

const setProvider = (provider: RuntimeProvider, model?: string) => {
  const { envKey, models } = RUNTIME_PROVIDERS[provider];
  const chosen = envKey ? model ?? models[0].value : 'auto';
  if (envKey && !models.some((choice) => choice.value === chosen)) throw new Error('Choose a model listed for this provider.');
  return `-e "s/^MODEL_PROVIDER=.*/MODEL_PROVIDER=${provider}/" -e "s/^MODEL=.*/MODEL=${chosen}/"`;
};

/**
 * Asks for the provider's API key at the server's own prompt, puts it in
 * .env and starts the server. PM, this browser and the shell's history
 * never see the key.
 */
export function runtimeApiKeyCommand(provider: RuntimeProvider, model?: string): string {
  const { envKey, title } = RUNTIME_PROVIDERS[provider];
  if (!envKey) throw new Error('This provider signs in on the server.');
  return `bash -c 'read -rsp "Paste your ${title}, then press Enter: " k; echo; k=$(printf %s "$k" | tr -d "[:space:]"); `
    + `[ -n "$k" ] || { echo "No key entered. Run this again."; exit 1; }; `
    + `sed -i.old -e "/^${envKey}=/d" ${setProvider(provider, model)} .env && printf "\\n${envKey}=%s\\n" "$k" >> .env && docker compose up -d'`;
}

const LOGIN_COMMAND = 'docker compose exec runtime runtime login';

/** The commands to run on the server, in order. */
export function runtimeCommands(provider: RuntimeProvider, keyOnServer = false, model?: string): string[] {
  if (keyOnServer && RUNTIME_PROVIDERS[provider].envKey) return [runtimeApiKeyCommand(provider, model)];
  return provider === 'codex' ? ['docker compose up -d', LOGIN_COMMAND] : ['docker compose up -d'];
}

/** The commands that move a running server to another AI provider. Its key, agents and memory stay. */
export function runtimeSwitchCommands(provider: RuntimeProvider, model?: string): string[] {
  return RUNTIME_PROVIDERS[provider].envKey
    ? [runtimeApiKeyCommand(provider, model)]
    : [`sed -i.old ${setProvider(provider)} .env && docker compose up -d`, LOGIN_COMMAND];
}

export interface AiServerCapacity {
  limit: number;
  target: number;
  running: number;
  queued: number;
  oldest_wait_seconds: number;
  skipped_late: number;
  interrupted: number;
  pressure: 'none' | 'memory' | 'cpu' | 'provider';
}

/** The last heartbeat an AI server key sent (POST /api/v1/ai-server/heartbeat). */
export interface AiServerHeartbeat {
  /** Aggregate workload from this heartbeat, available to Owners only. */
  capacity?: AiServerCapacity | null;
  /** Only a recent check by the host can confirm linked updates. */
  update_state?: 'linked' | 'waiting' | 'updating' | 'failed' | null;
  version: string | null;
  provider: string | null;
  provider_ready: boolean;
  feed_connected: boolean;
  agents_hosted: number;
  chat_workers: number;
  errors: string[];
  reported_at: string;
  /** The runtime accepted on this key (one live runtime per key). */
  instance_id?: string | null;
  /** Another runtime refused on this key in the last few minutes: the card offers Move to this server. */
  rival?: { instance_id: string; seen_at: string } | null;
  /**
   * Since when the AI server stopped responding (its last beat), while the
   * down alert holds (pm.ai_server_watch: more than 10 minutes without a
   * beat); null otherwise.
   */
  down_since?: string | null;
  /** Why no agent on it can answer although it is connected: its AI account cannot be used. Null while it works. */
  account?: AgentTrouble | null;
  /** Whether the runtime says its backups are on (BACKUP_PASSPHRASE set); null when it does not say. */
  backups_enabled?: boolean | null;
  /** The model the runtime runs now; null when it does not say. */
  model?: string | null;
  /** The newer model it holds back from and why; null when nothing is held. */
  model_hold?: AiServerModelHold | null;
}

/** Why the AI server holds back from a newer model (docs/agents/runtime.md, Model following). */
export const MODEL_HOLD_REASONS = ['price', 'smoke', 'catalog', 'unavailable'] as const;
export type ModelHoldReason = (typeof MODEL_HOLD_REASONS)[number];

export interface AiServerModelHold {
  model: string;
  reason: ModelHoldReason;
  detail: string | null;
}

/** A hold's reason in plain words, for the card and the Owners' notice. */
export const MODEL_HOLD_WORDS: Record<ModelHoldReason, string> = {
  price: 'above the price ceiling',
  smoke: "failed its test on the runtime's login",
  catalog: "the provider's model list is unreadable",
  unavailable: 'not offered to this login',
};

/** The AI server card's hold line: the newer model it is not moving to yet, and why; null when nothing is held. An unreadable model list names no newer model. */
export function modelHoldLine(hold: AiServerModelHold | null | undefined): string | null {
  if (!hold) return null;
  return hold.reason === 'catalog' ? `Cannot check for a newer model: ${MODEL_HOLD_WORDS.catalog}.` : `Not moving to ${hold.model} yet: ${MODEL_HOLD_WORDS[hold.reason]}.`;
}

/** A model id as team_members.runtime_model allows it (its CHECK). */
export const RUNTIME_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;

/** The AI server's backups as the card reads them (backupState). */
export interface AiServerBackup {
  /** ok: a backup in the last 36 hours; late: none for longer; none: none yet; off: no passphrase on the server; unknown: the runtime does not say. */
  state: BackupState;
  /** When the newest ready backup finished; null when there is none. */
  last_at: string | null;
  size_bytes: number | null;
  /** How many backups are kept (at most 7 daily and 4 weekly). */
  kept: number;
}

/** GET /api/workspace/ai-server and GET /api/v1/ai-server/status. */
export interface AiServerView {
  /** The app's version: the standard runtime image's tag. */
  app_version: string;
  /** Whether assistants are on: while off, the AI server runs no assistant and the counts leave them out. */
  assistants_on: boolean;
  keys: {
    id: string;
    name: string;
    prefix: string;
    created_at: string;
    last_used_at: string | null;
    expires_at: string | null;
    paused_at: string | null;
    heartbeat: AiServerHeartbeat | null;
  }[];
  /** The newest heartbeat from any of them. */
  heartbeat: AiServerHeartbeat | null;
  agents: { total: number; assistants: number; company: number; needs_key: number };
  /** Agents holding a live key an AI server key collected. */
  collected: number;
  /** The newest encrypted backup of the AI server's state, and how many are kept. */
  backup: AiServerBackup;
}

// ── Backups ──────────────────────────────────────────────────────────────

/** A backup is late when the newest one is older than this. */
export const BACKUP_LATE_HOURS = 36;

export type BackupState = 'ok' | 'late' | 'none' | 'off' | 'unknown';

/**
 * The backup state from the newest ready backup (lastAt) and whether the
 * runtime says backups are on (enabled; null when it does not say). With no
 * backup yet, it is late only once backups have been on (onSince, the AI
 * server key's start) for more than BACKUP_LATE_HOURS.
 */
export function backupState(lastAt: string | null, enabled: boolean | null | undefined, now: Date = new Date(), onSince: string | null = null): BackupState {
  if (enabled === false) return 'off';
  const late = (since: string) => now.getTime() - new Date(since).getTime() > BACKUP_LATE_HOURS * 3600_000;
  if (lastAt) return late(lastAt) ? 'late' : 'ok';
  if (enabled !== true) return 'unknown';
  return onSince && late(onSince) ? 'late' : 'none';
}

/** The second sentence of the AI server card's Runtime line, or null. */
export function backupLine(backup: AiServerBackup | null | undefined, now: Date = new Date()): string | null {
  if (!backup) return null;
  if (backup.state === 'ok' && backup.last_at) return `Last backup ${formatAgo(backup.last_at, { now, midSentence: true })}.`;
  if (backup.state === 'off') return 'Backups are off. Add BACKUP_PASSPHRASE to your server\'s .env to turn them on.';
  if (backup.state === 'none') return 'The first backup runs within the hour.';
  return null;
}

/** The AI server card's warning when backups are late: "No backup for 2 days. Check the server's logs: docker compose logs runtime." */
export function backupAlert(backup: AiServerBackup | null | undefined, now: Date = new Date()): string | null {
  if (backup?.state !== 'late') return null;
  const lead = backup.last_at ? `No backup for ${formatElapsed(now.getTime() - new Date(backup.last_at).getTime())}.` : 'No backup yet.';
  return `${lead} Check the server's logs: docker compose logs runtime.`;
}

/** A heartbeat older than this reads as the runtime not reaching the app. */
export const HEARTBEAT_STALE_SECONDS = 180;

/** Seconds without a heartbeat before the AI server counts as down and people are told (pm.ai_server_watch). */
export const AI_SERVER_DOWN_SECONDS = 600;

/**
 * Which key's outage counts, and since when (pm.ai_server_watch's rules, read
 * at once): only the key heard from most recently among the watched ones
 * (not paused), only while the watch's mark holds, and only while its last
 * beat is older than HEARTBEAT_STALE_SECONDS, so a server that is back reads
 * as back before the next watch clears the mark. Answers each key's
 * down_since (null for every other key).
 */
export function aiServerDownByKey(
  beats: readonly { api_key_id: string; reported_at: string; watched: boolean }[],
  marks: ReadonlyMap<string, string>,
  now: Date = new Date(),
): Map<string, string | null> {
  const newest = beats.filter((beat) => beat.watched)
    .sort((a, b) => new Date(b.reported_at).getTime() - new Date(a.reported_at).getTime())[0] ?? null;
  return new Map(beats.map((beat) => [beat.api_key_id,
    beat === newest && marks.has(beat.api_key_id) && now.getTime() - new Date(beat.reported_at).getTime() > HEARTBEAT_STALE_SECONDS * 1000
      ? marks.get(beat.api_key_id)! : null]));
}

/** Since when the AI server stopped responding, while the down alert holds: the newest heartbeat's down_since. */
export function aiServerDownSince(view: Pick<AiServerView, 'heartbeat'> | null | undefined): string | null {
  return view?.heartbeat?.down_since ?? null;
}

/** The AI server card's line while it is down: "Stopped responding 14 min ago. Assistants and agents are not answering." */
export function aiServerDownLine(downSince: string, now: Date = new Date()): string {
  return `Stopped responding ${formatAgo(downSince, { now, midSentence: true })}. Assistants and agents are not answering.`;
}

/** The Needs you row's meta: "Since 2:05 PM" today, "Since Nov 26, 2:05 PM" before. */
export function aiServerDownSinceWords(downSince: string, now: Date = new Date()): string {
  return `Since ${formatDay(downSince, now) === formatDay(now, now) ? formatTime(downSince) : formatDateTime(downSince, now)}`;
}

export function heartbeatFresh(heartbeat: AiServerHeartbeat | null, now: Date = new Date()): boolean {
  return !!heartbeat && now.getTime() - new Date(heartbeat.reported_at).getTime() <= HEARTBEAT_STALE_SECONDS * 1000;
}

/** Early images reported an internal package version, unrelated to their PM release. */
export function serverRelease(version: string | null) {
  const release = parseVersion(version);
  return release === '0.2.0' ? null : release;
}

export type ServerUpdate = {
  label: string;
  tone: 'neutral' | 'good' | 'waiting' | 'problem' | 'info';
  line: string;
  guide: 'link' | 'manage' | 'recover' | 'existing' | 'connection';
};

/** Per connection. Only the host can confirm that it checks for installed PM releases. */
export function serverUpdateStatus(key: Pick<AiServerView['keys'][number], 'heartbeat' | 'paused_at'>,
  appVersion: string, now = new Date()): ServerUpdate {
  const beat = key.heartbeat;
  if (key.paused_at) return { label: 'Paused', tone: 'neutral', line: 'Resume this connection to check for updates.', guide: 'connection' };
  if (!beat) return { label: 'Awaiting connection', tone: 'neutral', line: 'Finish connecting this server to check its version.', guide: 'connection' };
  if (beat.down_since || !heartbeatFresh(beat, now)) {
    return { label: 'Offline', tone: 'waiting', line: 'Waiting for a new report from this server.', guide: 'connection' };
  }
  const version = serverRelease(beat.version);
  const installed = parseVersion(appVersion);
  if (!version || !installed) {
    return { label: 'Version unknown', tone: 'neutral', line: 'Check the installed image before linking an older or custom server.', guide: 'existing' };
  }
  const state = beat.update_state;
  const comparison = compareVersions(version, installed);
  const versions = comparison ? `AI server ${version}, PM ${installed}.` : `AI server and PM are on ${version}.`;
  if (state === 'failed') return { label: 'Update failed', tone: 'problem', line: `${versions} Check the server before retrying.`, guide: 'recover' };
  if (comparison > 0) return { label: 'Ahead of PM', tone: 'neutral', line: `${versions} The AI server keeps its newer version.`, guide: state ? 'manage' : 'link' };
  if (state === 'updating') return { label: 'Updating', tone: 'info', line: `${versions} The server is checking the new release.`, guide: 'manage' };
  if (state === 'waiting') return { label: 'Waiting', tone: 'waiting', line: `${versions} The server needs a healthy connection and a break between jobs.`, guide: 'manage' };
  if (state === 'linked') return comparison < 0
    ? { label: 'Update pending', tone: 'info', line: `${versions} The server will update when idle.`, guide: 'manage' }
    : { label: 'Linked', tone: 'good', line: `${versions} Future updates follow PM.`, guide: 'manage' };
  return { label: comparison < 0 ? 'Update available' : 'Manual', tone: comparison < 0 ? 'waiting' : 'neutral',
    line: `${versions} No recent check from the updater.`, guide: 'link' };
}

export type LiveCheckState = 'done' | 'waiting' | 'problem';

export interface LiveCheck {
  key: 'reached' | 'provider' | 'listening' | 'keys' | 'typing';
  title: string;
  state: LiveCheckState;
  /** What it means now, or the fix in plain words. */
  line: string;
  optional?: boolean;
}

/**
 * The wizard's live check, from the heartbeat and the agents' keys. Waiting
 * is the next step, never a problem; a problem says what to fix.
 */
export function liveChecks(view: AiServerView | null, provider: RuntimeProvider | null, now: Date = new Date()): LiveCheck[] {
  const beat = view?.heartbeat ?? null;
  const fresh = heartbeatFresh(beat, now);
  const reached: LiveCheck = !beat
    ? { key: 'reached', title: 'AI server reached PM', state: 'waiting', line: 'Start the server with docker compose up -d. If it stays offline, run docker compose logs runtime and check that MODEL is set in .env.' }
    : fresh
      ? { key: 'reached', title: 'AI server reached PM', state: 'done', line: `${serverRelease(beat.version) ? 'Version ' + serverRelease(beat.version) + ', ' : ''}${beat.agents_hosted} ${beat.agents_hosted === 1 ? 'agent' : 'agents'} running.` }
      : { key: 'reached', title: 'AI server reached PM', state: 'problem', line: 'It stopped reporting. Check the server is on and run docker compose logs runtime.' };
  const loginFix = (provider ?? beat?.provider) === 'codex'
    ? 'Run docker compose exec runtime runtime login and finish the sign-in.'
    : 'Check the API key in .env, then run docker compose up -d again.';
  const providerCheck: LiveCheck = !fresh || !beat
    ? { key: 'provider', title: 'AI provider ready', state: 'waiting', line: 'Checked once the runtime reaches the app.' }
    : beat.account
      ? { key: 'provider', title: 'AI provider ready', state: 'problem', line: `${troubleLine(beat.account, now)} ${beat.account.kind === 'signed_out' ? loginFix : troubleFix(beat.account, true)}` }
    : beat.provider_ready
      ? { key: 'provider', title: 'AI provider ready', state: 'done', line: `Ready with ${RUNTIME_PROVIDERS[beat.provider as RuntimeProvider]?.title ?? beat.provider ?? 'the provider'}.` }
      : { key: 'provider', title: 'AI provider ready', state: 'problem', line: loginFix };
  const listening: LiveCheck = !fresh || !beat
    ? { key: 'listening', title: 'Listening for messages', state: 'waiting', line: 'Checked once the runtime reaches the app.' }
    : beat.feed_connected
      ? { key: 'listening', title: 'Listening for messages', state: 'done', line: 'The server is listening for new messages.' }
      : { key: 'listening', title: 'Listening for messages', state: 'problem', line: 'It cannot hear new work. Check PM_URL in .env points at this app.' };
  const agents = view?.agents;
  const keys: LiveCheck = !agents || agents.total === 0
    ? { key: 'keys', title: 'Collected agent keys', state: fresh ? 'done' : 'waiting', line: 'No agents to run yet. New assistants and agents set to run on the AI server are picked up on their own.' }
    : agents.needs_key === 0
      ? { key: 'keys', title: 'Collected agent keys', state: 'done', line: `All ${agents.total} ${agents.total === 1 ? 'agent has its' : 'agents have their'} key.` }
      : { key: 'keys', title: 'Collected agent keys', state: fresh ? 'problem' : 'waiting', line: fresh
        ? `${agents.needs_key} of ${agents.total} still without a key. They are collected within a minute; if not, check docker compose logs runtime.`
        : `${agents.needs_key} of ${agents.total} waiting for their key.` };
  // A heartbeat cannot prove typing or a reply. That needs a real conversation.
  return [reached, providerCheck, listening, keys];
}

/** Whether the AI server is fully working: every required check done. */
export function aiServerWorking(checks: readonly LiveCheck[]): boolean {
  return checks.every((check) => check.optional || check.state === 'done');
}

/** The key setup talks about: the one heard from most recently, else the newest. */
export function mainServerKey(view: Pick<AiServerView, 'keys' | 'heartbeat'> | null | undefined): AiServerView['keys'][number] | null {
  const keys = view?.keys ?? [];
  return keys.find((key) => key.heartbeat && key.heartbeat.reported_at === view?.heartbeat?.reported_at) ?? keys[0] ?? null;
}

/** Where one connection really stands, from the server's own reports: the guided setup resumes from it. */
export type ServerStage =
  /** No key: nothing can connect. */
  | 'none'
  /** A key nothing has reported with yet. */
  | 'waiting'
  | 'paused'
  /** It reported before, not lately. */
  | 'offline'
  /** It reaches PM, but has no working AI sign-in. */
  | 'provider'
  /** It reaches PM, but cannot hear new messages. */
  | 'feed'
  | 'ready';

export function serverStage(key: Pick<AiServerView['keys'][number], 'heartbeat' | 'paused_at'> | null | undefined, now: Date = new Date()): ServerStage {
  if (!key) return 'none';
  if (key.paused_at) return 'paused';
  const beat = key.heartbeat;
  if (!beat) return 'waiting';
  if (beat.down_since || !heartbeatFresh(beat, now)) return 'offline';
  if (!beat.provider_ready || beat.account?.kind === 'signed_out') return 'provider';
  return beat.feed_connected ? 'ready' : 'feed';
}

/** The AI server's one health line, once set up: connected, waiting or a problem, and why. */
export function aiServerHealth(view: AiServerView | null): { status: 'connected' | 'waiting' | 'problem'; line: string } {
  // Down (the alert people were told about): said plainly, before any check.
  const downSince = aiServerDownSince(view);
  if (downSince) return { status: 'problem', line: `${aiServerDownLine(downSince)} Make sure the server is on.` };
  const checks = liveChecks(view, null);
  if (aiServerWorking(checks)) {
    const hosted = view?.heartbeat?.agents_hosted ?? 0;
    return { status: 'connected', line: `Ready to answer. Running ${hosted} ${hosted === 1 ? 'agent' : 'agents'}.` };
  }
  const problem = checks.find((check) => check.state === 'problem');
  if (problem) {
    return { status: 'problem', line: {
      reached: 'The server stopped reporting. Make sure it is still running.',
      provider: view?.heartbeat?.account ? `${troubleLine(view.heartbeat.account)} ${troubleFix(view.heartbeat.account, true)}` : 'Your AI provider needs a working sign-in or API key.',
      listening: 'The server cannot receive new messages.',
      keys: 'Some agents are missing keys. Allow a minute for the server to collect them.',
      typing: problem.line,
    }[problem.key] };
  }
  if (!view?.heartbeat) return { status: 'waiting', line: 'The key is made. Waiting for the server to report for the first time.' };
  return { status: 'waiting', line: checks.find((check) => check.state === 'waiting' && !check.optional)?.line ?? 'Waiting for your AI server.' };
}
