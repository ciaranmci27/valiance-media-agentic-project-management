import { apiScopesFor, type AccessContext, type PermissionKey } from '@/lib/access-control';
import type { AiSetupSessionView } from '@/lib/ai-setup';

/**
 * Connect AI: a person connects an AI tool (Claude, ChatGPT, Cursor, Claude
 * Code, Codex) to their own work by pasting one address and signing in. The
 * MCP server is an OAuth 2.1 resource server and this app its authorization
 * server (dynamic client registration, authorization code with PKCE S256,
 * rotating refresh tokens). Rules on their own: the connect scopes, what they
 * allow in plain words, the per-tool steps, and redirect address checks.
 * Pure and client-safe: no server code here.
 */

/** The one OAuth scope a tool asks for. What it allows is CONNECT_SCOPES, within the person's own access. */
export const CONNECT_OAUTH_SCOPE = 'connect';

/**
 * What a connection may do, as API scopes: the everyday work of the whole
 * app. A connection holds the ones its person holds when they allow it, so it
 * does what they may do, and every call is checked against their access
 * again. What it never does is CONNECT_NEVER_SCOPES; every API permission is
 * in one of the two (scripts/verify-connect-ai.ts).
 */
export const CONNECT_SCOPES: readonly PermissionKey[] = [
  'projects.read', 'projects.read_all', 'projects.manage',
  'tasks.read', 'tasks.create', 'tasks.manage_assigned', 'tasks.manage_all',
  'initiatives.read', 'initiatives.manage', 'goals.read', 'goals.manage',
  'project_context.read', 'project_context.manage',
  'templates.manage', 'delays.view', 'questions.ask', 'suggestions.create', 'suggestions.manage',
  'time.manage_own', 'time.read_all', 'time.manage_all',
  'reminders.manage_own', 'notifications.manage_own',
  'files.read', 'files.upload', 'files.manage',
  'contacts.read', 'contacts.read_all', 'contacts.manage', 'leads.read', 'leads.read_all', 'leads.manage',
  'portal.read', 'portal.manage', 'communications.read', 'communications.manage',
  'inbound_email.personal', 'inbound_email.read', 'inbound_email.triage',
  'invoices.read', 'invoices.draft', 'invoices.manage', 'invoices.record_payments', 'billing.manage',
  'team.read',
];

/**
 * Never a connection's, whoever's it is: running the workspace (people,
 * agents, settings, keys), saved passwords, pay, deciding what waits for a
 * person's yes, and what only an agent or a machine does.
 */
export const CONNECT_NEVER_SCOPES: readonly PermissionKey[] = [
  'team.manage', 'project_members.manage', 'groups.manage', 'identities.link', 'identities.read',
  'agents.manage', 'agents.hire', 'agents.budgets', 'agents.autonomy', 'agents.host', 'agents.act_for', 'assistants.provision',
  'settings.manage', 'api_keys.manage_all', 'webhooks.manage', 'data.import', 'audit.read', 'audit.export',
  'inbound_email.manage', 'inbound_email.setup',
  'credentials.reveal_shared', 'credentials.manage', 'compensation.manage', 'payouts.manage',
  'approvals.decide', 'time.approve',
  'notifications.send', 'chat.notify', 'agent_activity.write', 'agent_events.export', 'fleet_alerts.write', 'meetings.write', 'inbound_email.signal',
];

/**
 * team.read also opens changing an agent (its owner's own page, and an
 * Owner's), so on a connection it opens looking only.
 */
export function connectOpens(permission: string, write: boolean): boolean {
  return !write || (permission !== 'team.read' && permission !== 'team.manage');
}

/**
 * Changes to an agent that a work permission opens (its billing, with
 * billing.manage): never a connection's, whatever it holds. The profile
 * routes stay: they open the person's own assistant only. Takes a route's
 * pattern or a request's path.
 */
export function connectRefusesRoute(method: string, path: string): boolean {
  return method !== 'GET' && method !== 'HEAD' && /^\/api\/v1\/agents(\/|$)/.test(path) && !/^\/api\/v1\/agents\/[^/]+\/profile(\/|$)/.test(path);
}

/**
 * Asked for on the consent screen as an extra, never given by default: a
 * person's own memory (what their assistant remembers about them).
 */
export const CONNECT_MEMORY_SCOPE: PermissionKey = 'context.memory';
export const CONNECT_MEMORY_WORDS = 'Also let it read and add to what your assistant remembers about you';

/**
 * The connect scopes this person holds on the API channel: what a connection
 * of theirs gets. withMemory adds context.memory when they hold it and
 * ticked the extra on the consent screen.
 */
export function connectScopesFor(access: AccessContext | null | undefined, options: { withMemory?: boolean } = {}): PermissionKey[] {
  const held = new Set(apiScopesFor(access));
  const scopes = CONNECT_SCOPES.filter((scope) => held.has(scope));
  return options.withMemory && held.has(CONNECT_MEMORY_SCOPE) ? [...scopes, CONNECT_MEMORY_SCOPE] : scopes;
}

/** Who is offered Settings > Connect: a person whose AI tool could do something here. Never an agent's session. */
export function canConnectTools(access: AccessContext | null | undefined): boolean {
  return access?.role !== 'agent' && connectScopesFor(access).length > 0;
}

/** Whether the consent screen offers the memory extra: the person holds context.memory on the API. */
export function canOfferMemory(access: AccessContext | null | undefined): boolean {
  return new Set(apiScopesFor(access)).has(CONNECT_MEMORY_SCOPE);
}

const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** What a connection can do, in plain words, for the consent screen and the key fallback. */
export function connectAbilities(scopes: readonly string[]): string[] {
  const has = (...any: PermissionKey[]) => any.some((scope) => scopes.includes(scope));
  const lines: string[] = [];
  if (has('projects.manage')) lines.push('See and change the projects you can open here');
  else if (has('projects.read', 'projects.read_all')) lines.push('See the projects you can open here');
  if (has('tasks.read')) lines.push('Read tasks, comments and questions', 'Comment, and ask or answer questions');
  else if (has('questions.ask')) lines.push('Ask questions');
  if (has('tasks.create')) lines.push('Create tasks');
  if (has('tasks.manage_all')) lines.push('Update any task you can open');
  else if (has('tasks.manage_assigned')) lines.push('Update tasks assigned to you');
  if (has('initiatives.manage')) lines.push('Create and change sections and their logs');
  else if (has('initiatives.read')) lines.push('Read and write section logs');
  if (has('time.manage_all')) lines.push("Track time, and change everyone's");
  else if (has('time.read_all')) lines.push("Track your time, and see everyone's");
  else if (has('time.manage_own')) lines.push('Track your time');
  if (has('files.upload', 'files.manage')) lines.push('Open and add files');
  else if (has('files.read')) lines.push('Open files');
  if (has('reminders.manage_own')) lines.push('Add and change your reminders');
  if (has('notifications.manage_own')) lines.push('Read and clear your notifications');
  if (has('inbound_email.triage')) lines.push('Read and sort the inboxes you can open');
  else if (has('inbound_email.read')) lines.push('Read the inboxes you can open');
  else if (has('inbound_email.personal')) lines.push('Set up your own inbox');
  if (has('communications.manage')) lines.push('Send emails to clients');
  // The rest by area: what it may change in one line, what it may only see in the next.
  const areas: [string, PermissionKey[], PermissionKey[]][] = [
    ['contacts', ['contacts.manage'], ['contacts.read', 'contacts.read_all']],
    ['leads', ['leads.manage'], ['leads.read', 'leads.read_all']],
    ['client portals', ['portal.manage'], ['portal.read']],
    ['invoices and payments', ['invoices.manage', 'invoices.record_payments'], ['invoices.read']],
    ['invoice drafts', has('invoices.manage') ? [] : ['invoices.draft'], []],
    ['rates and retainers', ['billing.manage'], []],
    ['goals', ['goals.manage'], ['goals.read']],
    ['project notes', ['project_context.manage'], ['project_context.read']],
    ['task templates', ['templates.manage'], []],
    ['suggested tasks', ['suggestions.manage'], []],
    ['client emails', [], has('communications.manage') ? [] : ['communications.read']],
    ['delays', [], ['delays.view']],
    ['the team and its agents', [], ['team.read']],
  ];
  const change = areas.filter(([, manage]) => has(...manage)).map(([name]) => name);
  const see = areas.filter(([, manage, read]) => !has(...manage) && has(...read)).map(([name]) => name);
  if (change.length > 0) lines.push(`See and change ${listed(change)}`);
  if (see.length > 0) lines.push(`See ${listed(see)}`);
  if (has(CONNECT_MEMORY_SCOPE)) lines.push('Read and add to what your assistant remembers about you');
  return lines;
}

const AREA_WORDS: [prefix: string, name: string][] = [
  ['projects.', 'projects'], ['tasks.', 'tasks'], ['initiatives.', 'sections'], ['time.', 'time'], ['files.', 'files'], ['reminders.', 'reminders'],
  ['notifications.', 'notifications'], ['inbound_email.', 'email'], ['contacts.', 'contacts'], ['leads.', 'leads'], ['communications.', 'client emails'],
  ['portal.', 'client portals'], ['invoices.', 'invoices'], ['billing.', 'billing'], ['goals.', 'goals'], ['project_context.', 'project notes'], ['templates.', 'task templates'],
  ['questions.', 'questions'], ['suggestions.', 'suggested tasks'], ['delays.', 'delays'], ['team.', 'the team list'],
];

/** The same in one sentence, for Settings > Connect; the consent screen has the list. */
export function connectSummary(scopes: readonly string[]): string {
  const areas = AREA_WORDS.filter(([prefix]) => scopes.some((scope) => scope.startsWith(prefix))).map(([, name]) => name);
  return `It works with ${listed(areas)}, as far as your role allows. Never settings, people, agents, keys, saved passwords, pay or approvals.`;
}

/** What a connection never does, said once under the list. */
export const CONNECT_NEVER = 'It acts as you, so it never sees or does more than you can. It never changes settings, people or agents, makes keys, opens saved passwords, handles pay or answers approvals. An Owner can choose New in AI Agents to allow one hour of agent setup.';

/** A connection keeps what it was given when it was made: true when connecting again would give it more. */
export function connectionHasLess(connection: Pick<ConnectionView, 'scopes'>, now: readonly string[]): boolean {
  return now.some((scope) => !connection.scopes.includes(scope));
}

/** How long things last. */
export const CONNECT_ACCESS_TOKEN_SECONDS = 60 * 60;
export const CONNECT_REFRESH_TOKEN_SECONDS = 30 * 24 * 60 * 60;
export const CONNECT_CODE_SECONDS = 60;

/** Every value starts with its kind, so a leaked one is recognisable. Only hashes are stored. */
export const CONNECT_PREFIXES = {
  client: 'pmc_',
  clientSecret: 'pmcs_',
  code: 'pmac_',
  access: 'pmat_',
  refresh: 'pmrt_',
} as const;

export function isConnectAccessToken(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.startsWith(CONNECT_PREFIXES.access);
}

/** The MCP server's address: what a person pastes into their AI tool. */
export function connectMcpUrl(appUrl: string): string {
  return `${appUrl.replace(/\/+$/, '')}/api/mcp`;
}

// ── Redirect addresses ──────────────────────────────────────────────────

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Schemes a browser would run or read locally rather than hand to an app. */
const REFUSED_SCHEMES = new Set(['javascript', 'data', 'vbscript', 'file', 'about', 'blob', 'filesystem', 'ftp', 'ws', 'wss', 'mailto', 'tel', 'sms']);

/**
 * Why a redirect address cannot be registered, or null when it can:
 * - https anywhere;
 * - http only on this machine (localhost, 127.0.0.1, [::1]), for tools that
 *   run on the person's computer (Claude Code, Codex);
 * - an app's own scheme (cursor://, vscode://), for desktop apps;
 * - never javascript:, data: or the like, never a fragment, never a user or
 *   password in the address.
 */
export function redirectUriProblem(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return 'Each redirect address must be text';
  if (value.length > 2000) return 'A redirect address is at most 2000 characters';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return `${value} is not an absolute address`;
  }
  const scheme = url.protocol.replace(/:$/, '').toLowerCase();
  if (url.hash || value.includes('#')) return 'A redirect address cannot have a fragment (#)';
  if (url.username || url.password) return 'A redirect address cannot hold a user name or password';
  if (scheme === 'https') return url.hostname ? null : 'An https redirect address needs a host';
  if (scheme === 'http') {
    return LOOPBACK_HOSTS.has(url.hostname.toLowerCase())
      ? null
      : 'Plain http is only allowed for localhost, 127.0.0.1 or [::1]. Use https';
  }
  if (REFUSED_SCHEMES.has(scheme)) return `${scheme}: addresses are not allowed`;
  if (!/^[a-z][a-z0-9+.-]*$/.test(scheme)) return `${value} has an unusable scheme`;
  return null;
}

/** The host a person is sent back to, for the consent screen ("You go back to claude.ai"). */
export function redirectHost(uri: string): string {
  try {
    const url = new URL(uri);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return LOOPBACK_HOSTS.has(url.hostname.toLowerCase()) ? 'an app on this computer' : url.host;
    }
    return `the ${url.protocol.replace(/:$/, '')} app`;
  } catch {
    return 'the app';
  }
}

// ── The consent screen ──────────────────────────────────────────────────

/**
 * The consent screen's heading and warning. A tool names itself when it
 * registers (anyone can register as "Claude"), so where it sends the person
 * back is the one thing they can check: it sits in the heading, beside the
 * name, and the warning says so in plain words.
 */
export function consentWords(name: string, redirectUri: string): { title: string; subtitle: string; caution: string } {
  const host = redirectHost(redirectUri);
  return {
    title: `${name}, returning to ${host}`,
    subtitle: 'wants to work here as you',
    caution: `Any app can call itself ${name}. Only choose Allow if you started connecting it yourself and you recognise ${host} as where it returns.`,
  };
}

// ── Per-tool steps ──────────────────────────────────────────────────────

export interface ConnectToolGuide {
  id: 'claude' | 'chatgpt' | 'cursor' | 'claude-code' | 'codex' | 'other';
  label: string;
  steps: string[];
  /** Text to copy under one of the steps (`step`, from 0): a command or a config file. */
  snippet?: { label: string; text: string; step: number };
}

/** The MCP server's name in tools that ask for one. */
const SERVER_NAME = 'pm';

/** Copy-paste steps per tool, two or three each, in plain words. One without a snippet asks for the address itself. */
export function connectToolGuides(mcpUrl: string, workspaceName: string): ConnectToolGuide[] {
  const name = workspaceName.trim() || 'Projects';
  return [
    {
      id: 'claude',
      label: 'Claude',
      steps: [
        'In Claude (the website or the desktop app), open Settings, then Connectors, and choose Add custom connector.',
        `Name it ${name}, paste the address above and choose Add.`,
        'Choose Connect, sign in here if asked, and select Allow.',
      ],
    },
    {
      id: 'chatgpt',
      label: 'ChatGPT',
      steps: [
        'In ChatGPT, open Settings, then Apps and Connectors. Under Advanced settings, turn on Developer mode.',
        `Choose Create, name it ${name}, paste the address above and pick OAuth to sign in.`,
        'Sign in here when ChatGPT opens this app, and select Allow.',
      ],
    },
    {
      id: 'cursor',
      label: 'Cursor',
      steps: [
        'In Cursor, open Settings, then Tools and MCP, and choose New MCP server.',
        'Paste this into the file that opens and save it.',
        'Choose Connect next to it, sign in here and select Allow.',
      ],
      snippet: { label: 'Cursor settings', text: JSON.stringify({ mcpServers: { [SERVER_NAME]: { url: mcpUrl } } }, null, 2), step: 1 },
    },
    {
      id: 'claude-code',
      label: 'Claude Code',
      steps: [
        'Run this in a terminal.',
        'In Claude Code, type /mcp, pick pm and choose Authenticate.',
        'Sign in here in the browser that opens and select Allow.',
      ],
      snippet: { label: 'Command', text: `claude mcp add --transport http ${SERVER_NAME} ${mcpUrl}`, step: 0 },
    },
    {
      id: 'codex',
      label: 'Codex',
      steps: [
        'Run this in a terminal (update Codex first if it says login is unknown).',
        'Sign in here in the browser that opens and select Allow.',
      ],
      snippet: { label: 'Commands', text: `codex mcp add ${SERVER_NAME} --url ${mcpUrl}\ncodex mcp login ${SERVER_NAME}`, step: 0 },
    },
    {
      id: 'other',
      label: 'Other',
      steps: [
        'In your tool, add an MCP server. Some tools call it a connector.',
        'Paste the address above.',
        'Sign in here when the tool asks, and select Allow.',
      ],
    },
  ];
}

/** The name and scopes the "Use a personal key instead" fallback starts the New key dialog with. */
export function connectKeyPreset(access: AccessContext | null | undefined): { name: string; scopes: string[] } {
  // A key has no look-only half, so it starts without what a connection only looks at.
  return { name: 'AI tool', scopes: connectScopesFor(access).filter((scope) => connectOpens(scope, true)) };
}

// ── Connected apps ──────────────────────────────────────────────────────

/** A connected app, as Settings > Connect lists it. Never a token. */
export interface ConnectionView {
  id: string;
  client_name: string;
  /** Where sign-in sent the person back to (claude.ai, an app on this computer). */
  redirect_host: string;
  connected_at: string;
  last_used_at: string | null;
  scopes: string[];
}

export interface MyConnectionsView {
  /** The database has Connect AI (its migration has run). */
  ready: boolean;
  /** The workspace switch: Let people connect AI tools. */
  enabled: boolean;
  /** The API is on for the workspace (a connection is an API caller). */
  api_enabled: boolean;
  mcp_url: string;
  workspace_name: string;
  /** What a new connection of theirs would get. */
  scopes: string[];
  connections: ConnectionView[];
  /** Live AI setup sessions (New agent > Set it up with AI), each with End now here too. */
  setup_sessions?: AiSetupSessionView[];
}

/** Why this person cannot connect a tool now, or null when they can. */
export function connectionBlock(view: Pick<MyConnectionsView, 'ready' | 'enabled' | 'api_enabled' | 'scopes'>) {
  return !view.ready ? 'not_ready'
    : !view.enabled ? 'off'
      : !view.api_enabled ? 'api_off'
        : view.scopes.length === 0 ? 'no_access' : null;
}
