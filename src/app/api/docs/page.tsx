import {
  BookOpen,
  Lock,
  FileJson,
  Users,
  UserCog,
  Activity,
  FolderKanban,
  UserPlus,
  Globe,
  CheckSquare,
  ListChecks,
  MessageSquare,
  Target,
  MessageCircle,
  FileText,
  ListFilter,
  Hash,
  Bot,
  } from 'lucide-react';
import { ICONS } from '@/lib/icons';
import { headers } from 'next/headers';
import { ACT_FOR_DOC, AWAITING_APPROVAL_DOC, CONNECT_AI_DOC, endpoints, getEndpointScopes, groupModule, groups, IDEMPOTENCY_DOC, METHOD_COLORS, REOFFER_DOC } from './docs-data';
import { MODULES, moduleOfPermission } from '@/lib/modules/registry';
import { DocsTocNav, type TocSection } from './DocsTocNav';
import { AGENT_PROFILES } from '@/lib/mcp/profiles';
import { PM_TOOLS } from '@/lib/mcp/tools';
import { API_VERSION, API_VERSION_HEADER } from '@/lib/api/version';

/* ── Helpers ───────────────────────────────────────────────── */

/** Reading the catalog and forwarding one call, through an agent key and a delegation pass. */
const REOFFER_EXAMPLE = (host: string) => [
  "# The tools a person may use, through your agent's key and their pass",
  `curl https://${host}/api/v1/mcp/tools -H "x-api-key: $AGENT_KEY" -H "X-Act-For: $DELEGATION_TOKEN"`,
  '',
  '# Forward one call as them',
  `curl https://${host}/api/mcp -H "x-api-key: $AGENT_KEY" -H "X-Act-For: $DELEGATION_TOKEN" \\`,
  '  -H "content-type: application/json" -H "accept: application/json, text/event-stream" \\',
  `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_tasks","arguments":{"search":"launch"}}}'`,
].join('\n');

function slugify(name: string) {
  return name.toLowerCase().replace(/\s+/g, '-');
}

/* ── Static group icon + color mapping (full Tailwind classes for purge safety) ── */

const GROUP_META: Record<string, { icon: typeof Users; bg: string; text: string }> = {
  Contacts:             { icon: Users,         bg: 'bg-brand-50',  text: 'text-brand-600'  },
  'Team Members':       { icon: UserCog,       bg: 'bg-violet-50',  text: 'text-violet-600'  },
  Activities:           { icon: Activity,       bg: 'bg-sky-50',     text: 'text-sky-600'     },
  Projects:             { icon: FolderKanban,   bg: 'bg-blue-50',    text: 'text-blue-600'    },
  'Project Contacts':   { icon: UserPlus,       bg: 'bg-blue-50',    text: 'text-blue-600'    },
  Portal:               { icon: Globe,          bg: 'bg-teal-50',    text: 'text-teal-600'    },
  Tasks:                { icon: CheckSquare,    bg: 'bg-emerald-50', text: 'text-emerald-600' },
  Subtasks:             { icon: ListChecks,     bg: 'bg-emerald-50', text: 'text-emerald-600' },
  Comments:             { icon: MessageSquare,  bg: 'bg-cyan-50',    text: 'text-cyan-600'    },
  Leads:                { icon: Target,         bg: 'bg-amber-50',   text: 'text-amber-600'   },
  'Lead Contacts':      { icon: UserPlus,       bg: 'bg-amber-50',   text: 'text-amber-600'   },
  'Lead Interactions':  { icon: MessageCircle,  bg: 'bg-orange-50',  text: 'text-orange-600'  },
  'Lead Proposals':     { icon: FileText,       bg: 'bg-orange-50',  text: 'text-orange-600'  },
  'Lead Fields':        { icon: ListFilter,     bg: 'bg-amber-50',   text: 'text-amber-600'   },
};

/** A route or tool on its way out (docs-data `deprecated`, a tool's `deprecated`). */
function DeprecatedBadge() {
  return (
    <span className="px-2 py-0.5 text-xs font-medium bg-amber-50 text-amber-700 rounded-full">
      Deprecated
    </span>
  );
}

/* ── Semantic parameter table ────────────────────────────── */

function ParamTable({
  title,
  params,
  showRequired = false,
}: {
  title: string;
  params: { name: string; type: string; required?: boolean; description: string }[];
  showRequired?: boolean;
}) {
  if (!params || params.length === 0) return null;
  return (
    <div className="mt-3">
      <p className="text-xs font-semibold text-zinc-600 mb-2">{title}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm border border-zinc-100 rounded-lg overflow-hidden">
          <thead>
            <tr className="bg-zinc-50 border-b border-zinc-200">
              <th className="text-left py-2 px-3 text-xs font-medium text-zinc-600">Name</th>
              <th className="text-left py-2 px-3 text-xs font-medium text-zinc-600">Type</th>
              {showRequired && (
                <th className="text-left py-2 px-3 text-xs font-medium text-zinc-600">Required</th>
              )}
              <th className="text-left py-2 px-3 text-xs font-medium text-zinc-600">Description</th>
            </tr>
          </thead>
          <tbody>
            {params.map((p) => (
              <tr key={p.name} className="border-b border-zinc-50 last:border-0">
                <td className="py-2 px-3">
                  <code className="text-brand-600 font-mono text-xs">{p.name}</code>
                </td>
                <td className="py-2 px-3">
                  <code className="text-zinc-600 font-mono text-xs">{p.type}</code>
                </td>
                {showRequired && (
                  <td className="py-2 px-3">
                    {p.required ? (
                      <span className="text-red-500 text-xs font-medium">Yes</span>
                    ) : (
                      <span className="text-zinc-300 text-xs">No</span>
                    )}
                  </td>
                )}
                <td className="py-2 px-3 text-zinc-600 text-xs">{p.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ── Page ─────────────────────────────────────────────────── */

export default async function ApiDocsPage() {
  const host = (await headers()).get('host') ?? 'localhost:3000';
  const grouped = groups.map((g) => ({
    name: g,
    slug: slugify(g),
    endpoints: endpoints.filter((e) => e.group === g),
    module: groupModule(g),
    meta: GROUP_META[g] ?? { icon: Hash, bg: 'bg-zinc-50', text: 'text-zinc-600' },
  }));

  const tocSections: TocSection[] = [
    {
      id: 'authentication',
      label: 'Authentication',
      mobileLabel: 'Auth',
      mobilePill: 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100',
    },
    {
      id: 'response-format',
      label: 'Response Format',
      mobileLabel: 'Response',
      mobilePill: 'bg-blue-50 text-blue-700 hover:bg-blue-100',
    },
    {
      id: 'mcp',
      label: 'Connect an Agent (MCP)',
      mobileLabel: 'MCP',
      mobilePill: 'bg-violet-50 text-violet-700 hover:bg-violet-100',
    },
    {
      id: 'connect-ai',
      label: 'Connect AI (OAuth)',
      mobileLabel: 'OAuth',
      mobilePill: 'bg-sky-50 text-sky-700 hover:bg-sky-100',
    },
    ...grouped.map((g) => ({
      id: g.slug,
      label: g.name,
      count: g.endpoints.length,
    })),
  ];

  return (
    <div>
      {/* ── Page header ── */}
      <header className="bg-white border-b border-zinc-200">
        <div className="max-w-7xl mx-auto px-4 lg:px-6 py-6">
          <div className="flex items-center gap-3.5">
            <div className="p-2.5 bg-brand-50 rounded-xl">
              <BookOpen className="text-brand-600" size={24} />
            </div>
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <h1 className="text-2xl font-bold text-zinc-900">API Reference</h1>
                <span className="px-2 py-0.5 text-xs font-semibold bg-brand-50 text-brand-600 rounded-full">
                  v1
                </span>
                <span className="px-2 py-0.5 text-xs font-medium bg-zinc-100 text-zinc-600 rounded-full">
                  {endpoints.length} endpoints
                </span>
                <span className="px-2 py-0.5 text-xs font-medium bg-zinc-100 text-zinc-600 rounded-full">
                  {API_VERSION_HEADER}: {API_VERSION}
                </span>
              </div>
              <p className="text-sm text-zinc-600 mt-1">
                REST API for managing projects, tasks, leads, contacts, and more.
              </p>
              <p className="text-xs text-zinc-600 mt-1">
                A section tagged with a feature answers only while that feature is switched on for the workspace.
              </p>
            </div>
          </div>
        </div>
      </header>

      {/* ── TOC navigation (client component) + grid layout ── */}
      <DocsTocNav sections={tocSections} infoCutoff={4}>
        <main className="space-y-6 min-w-0">
          {/* ── Authentication ── */}
          <section id="authentication" className="scroll-mt-16 lg:scroll-mt-6">
            <div className="bg-white rounded-xl border border-zinc-200 p-5 lg:p-6">
              <div className="flex items-center gap-3 mb-5">
                <div className="p-2 bg-emerald-50 rounded-lg">
                  <Lock className="text-emerald-600" size={20} />
                </div>
                <div>
                  <h2 className="font-semibold text-zinc-900">Authentication</h2>
                  <p className="text-sm text-zinc-600">Include your API key in every request</p>
                </div>
              </div>

              <p className="text-sm text-zinc-600 mb-4">
                Include your API key in the{' '}
                <code className="px-1.5 py-0.5 bg-zinc-100 rounded text-xs font-mono">x-api-key</code>{' '}
                header of every request. Make your own keys in{' '}
                <a
                  href="/settings/developers#my-keys"
                  className="text-brand-600 hover:text-brand-700 underline underline-offset-2"
                >
                  Settings &gt; Developers
                </a>
                , where a key&apos;s name and scopes can also be edited. The key itself stays the same, and the
                new scopes apply from its next request.
              </p>

              <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                A request is allowed only when the key includes the endpoint scope, the linked team member is
                allowed that API permission, and the member can access the target project or record. Selecting a
                scope on a key never bypasses the member&apos;s role defaults or individual overrides.
              </div>

              <div className="bg-zinc-900 rounded-lg p-4 mb-4">
                <pre className="text-sm text-emerald-400 font-mono overflow-x-auto whitespace-pre">{`curl -H "x-api-key: pk_live_abc123..." \\
  https://${host}/api/v1/contacts`}</pre>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3 bg-zinc-50 rounded-lg border border-zinc-100">
                  <p className="text-sm font-medium text-zinc-700">Rate Limit</p>
                  <p className="text-xs text-zinc-600 mt-0.5">120 requests/minute per key. Bodies up to 1 MB (5 MB for a file sent inline), else 413 body_too_large</p>
                </div>
                <div className="p-3 bg-zinc-50 rounded-lg border border-zinc-100">
                  <p className="text-sm font-medium text-zinc-700">Pagination</p>
                  <p className="text-xs text-zinc-600 mt-0.5">?page=1&limit=25 (max 100). A page past the end is empty, with meta.total.</p>
                </div>
                <div className="p-3 bg-zinc-50 rounded-lg border border-zinc-100">
                  <p className="text-sm font-medium text-zinc-700">Read-only Keys</p>
                  <p className="text-xs text-zinc-600 mt-0.5">Block POST/PUT/PATCH/DELETE</p>
                </div>
              </div>

              <div id="idempotency" className="mt-4 p-3 bg-zinc-50 rounded-lg border border-zinc-100">
                <p className="text-sm font-medium text-zinc-700">
                  Safe retries:{' '}
                  <code className="px-1.5 py-0.5 bg-zinc-100 rounded text-xs font-mono">{IDEMPOTENCY_DOC.header}</code>
                </p>
                <p className="text-xs text-zinc-600 mt-1">{IDEMPOTENCY_DOC.summary}</p>
                <ul className="mt-2 space-y-1 list-disc pl-4 text-xs text-zinc-600">
                  {IDEMPOTENCY_DOC.rules.map((rule) => (
                    <li key={rule}>{rule}</li>
                  ))}
                </ul>
              </div>

              <div id="act-for" className="mt-4 p-3 bg-zinc-50 rounded-lg border border-zinc-100">
                <p className="text-sm font-medium text-zinc-700">
                  Acting for someone:{' '}
                  <code className="px-1.5 py-0.5 bg-zinc-100 rounded text-xs font-mono">{ACT_FOR_DOC.header}</code>
                </p>
                <p className="text-xs text-zinc-600 mt-1">{ACT_FOR_DOC.summary}</p>
                <ul className="mt-2 space-y-1 list-disc pl-4 text-xs text-zinc-600">
                  {ACT_FOR_DOC.rules.map((rule) => (
                    <li key={rule}>{rule}</li>
                  ))}
                </ul>
              </div>
            </div>
          </section>

          {/* ── Response Format ── */}
          <section id="response-format" className="scroll-mt-16 lg:scroll-mt-6">
            <div className="bg-white rounded-xl border border-zinc-200 p-5 lg:p-6">
              <div className="flex items-center gap-3 mb-5">
                <div className="p-2 bg-blue-50 rounded-lg">
                  <FileJson className="text-blue-600" size={20} />
                </div>
                <div>
                  <h2 className="font-semibold text-zinc-900">Response Format</h2>
                  <p className="text-sm text-zinc-600">
                    All responses follow a consistent JSON structure
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <p className="text-xs font-medium text-emerald-600 mb-2">
                    Success
                  </p>
                  <pre className="bg-zinc-900 rounded-lg p-4 text-xs text-zinc-300 font-mono overflow-x-auto">{`{
  "success": true,
  "data": { ... },
  "meta": {
    "page": 1,
    "limit": 25,
    "total": 150,
    "total_pages": 6
  }
}`}</pre>
                </div>
                <div>
                  <p className="text-xs font-medium text-red-600 mb-2">
                    Error
                  </p>
                  <pre className="bg-zinc-900 rounded-lg p-4 text-xs text-zinc-300 font-mono overflow-x-auto">{`{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "...",
    "details": [...]
  }
}`}</pre>
                </div>
              </div>

              {/* Status and error code reference */}
              <div className="mt-6">
                <p className="text-xs font-medium text-zinc-600 mb-2">Status and error codes</p>
                <div className="overflow-x-auto rounded-lg border border-zinc-200">
                  <table className="w-full text-sm">
                    <thead className="bg-zinc-50">
                      <tr>
                        <th className="text-left py-2 px-3 text-xs font-medium text-zinc-600">HTTP</th>
                        <th className="text-left py-2 px-3 text-xs font-medium text-zinc-600">error.code</th>
                        <th className="text-left py-2 px-3 text-xs font-medium text-zinc-600">Meaning</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100">
                      {[
                        [AWAITING_APPROVAL_DOC.status, AWAITING_APPROVAL_DOC.code, AWAITING_APPROVAL_DOC.meaning],
                        ['401', 'UNAUTHORIZED', 'Missing, invalid, disabled, or expired API key. See error.details.reason.'],
                        ['403', 'FORBIDDEN', 'Authenticated but not allowed. error.details says what to grant and where.'],
                        ['400', 'BAD_REQUEST', 'Malformed request, e.g. the body is not valid JSON.'],
                        ['422', 'VALIDATION_ERROR', 'Body failed validation. error.details lists the offending fields (dates are real days, YYYY-MM-DD or an ISO 8601 date-time read as its date, years 1900 to 2200; titles are trimmed, never blank; text is capped; NUL and half surrogate pairs are refused with details.field).'],
                        ['404', 'NOT_FOUND', 'The requested record does not exist.'],
                        ['409', 'CONFLICT', 'The request conflicts with the current state.'],
                        ['409', 'IDEMPOTENCY_IN_FLIGHT', 'A request with the same Idempotency-Key is still running. Retry shortly with the same key.'],
                        ['422', 'IDEMPOTENCY_KEY_REUSED', 'The Idempotency-Key was already used for a different request.'],
                        ['429', 'RATE_LIMIT_EXCEEDED', 'Too many requests. Retry-After says how many seconds to wait (X-RateLimit-Reset is the same moment).'],
                        ['500', 'INTERNAL_ERROR', 'Unexpected server error. error.details.request_id identifies the server log.'],
                      ].map(([status, code, meaning]) => (
                        <tr key={code}>
                          <td className="py-2 px-3 font-mono text-xs text-zinc-700 align-top">{status}</td>
                          <td className="py-2 px-3 font-mono text-xs text-zinc-700 align-top whitespace-nowrap">{code}</td>
                          <td className="py-2 px-3 text-xs text-zinc-600">{meaning}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Access-denied detail example */}
              <div className="mt-6">
                <p className="text-xs font-medium text-red-600 mb-2">Access denied (403) with guidance</p>
                <p className="text-sm text-zinc-600 mb-2">
                  Authorization is two-factor: a permission must be on both the API key&apos;s scopes and the linked
                  member&apos;s role. A 403 reports which side is missing, so a client knows exactly what to grant and where.
                </p>
                <pre className="bg-zinc-900 rounded-lg p-4 text-xs text-zinc-300 font-mono overflow-x-auto whitespace-pre">{`{
  "success": false,
  "error": {
    "code": "FORBIDDEN",
    "message": "API scope required: tasks.manage_assigned or tasks.manage_all",
    "details": {
      "reason": "missing_key_scope",
      "grant_on": "api_key",
      "hint": "Add one of [tasks.manage_assigned] to this API key's scopes.",
      "required": ["tasks.manage_assigned", "tasks.manage_all"],
      "missing_key_scopes": ["tasks.manage_assigned", "tasks.manage_all"],
      "missing_member_permissions": []
    }
  }
}`}</pre>
                <p className="text-xs text-zinc-600 mt-2">
                  <span className="font-medium text-zinc-600">reason</span> values include{' '}
                  <code className="rounded bg-zinc-100 px-1 py-0.5 text-[11px]">missing_key_scope</code>,{' '}
                  <code className="rounded bg-zinc-100 px-1 py-0.5 text-[11px]">missing_member_permission</code>,{' '}
                  <code className="rounded bg-zinc-100 px-1 py-0.5 text-[11px]">missing_key_scope_and_member_permission</code>,{' '}
                  <code className="rounded bg-zinc-100 px-1 py-0.5 text-[11px]">project_scope</code>,{' '}
                  <code className="rounded bg-zinc-100 px-1 py-0.5 text-[11px]">lead_scope</code>,{' '}
                  <code className="rounded bg-zinc-100 px-1 py-0.5 text-[11px]">contact_scope</code>,{' '}
                  <code className="rounded bg-zinc-100 px-1 py-0.5 text-[11px]">assigned_only</code>,{' '}
                  <code className="rounded bg-zinc-100 px-1 py-0.5 text-[11px]">read_only_key</code>,{' '}
                  <code className="rounded bg-zinc-100 px-1 py-0.5 text-[11px]">api_disabled</code>, and{' '}
                  <code className="rounded bg-zinc-100 px-1 py-0.5 text-[11px]">member_suspended</code>. The{' '}
                  <span className="font-medium text-zinc-600">grant_on</span> field points to where to make the change:{' '}
                  <code className="rounded bg-zinc-100 px-1 py-0.5 text-[11px]">api_key</code>,{' '}
                  <code className="rounded bg-zinc-100 px-1 py-0.5 text-[11px]">member_role</code>,{' '}
                  <code className="rounded bg-zinc-100 px-1 py-0.5 text-[11px]">project_membership</code>, or{' '}
                  <code className="rounded bg-zinc-100 px-1 py-0.5 text-[11px]">lead_assignment</code>.
                </p>
              </div>
            </div>
          </section>

          {/* ── MCP ── */}
          <section id="mcp" className="scroll-mt-16 lg:scroll-mt-6">
            <div className="bg-white rounded-xl border border-zinc-200 p-5 lg:p-6">
              <div className="flex items-center gap-3 mb-5">
                <div className="p-2 bg-violet-50 rounded-lg">
                  <Bot className="text-violet-600" size={20} aria-hidden="true" />
                </div>
                <div>
                  <h2 className="font-semibold text-zinc-900">Connect an Agent (MCP)</h2>
                  <p className="text-sm text-zinc-600">The same API as tools, for Claude Code, Codex, Hermes and any other MCP client</p>
                </div>
              </div>

              <p className="text-sm text-zinc-600 mb-4">
                The MCP server at{' '}
                <code className="px-1.5 py-0.5 bg-zinc-100 rounded text-xs font-mono break-all">{`https://${host}/api/mcp`}</code>{' '}
                (Streamable HTTP, stateless) takes the same key in the same{' '}
                <code className="px-1.5 py-0.5 bg-zinc-100 rounded text-xs font-mono">x-api-key</code> header. Every
                tool call runs the v1 endpoints below as that key, so scopes, member permissions, project access and the
                rate limit are the same, writes are audited (marked MCP), and revoking the key closes both. A key sees
                only the tools its scopes and member allow; read-only keys see no write tools.
              </p>

              <div className="bg-zinc-900 rounded-lg p-4 mb-3">
                <pre className="text-sm text-emerald-400 font-mono overflow-x-auto whitespace-pre">{`// Claude Code and most MCP clients: .mcp.json (the key in your environment as PM_API_KEY)
{
  "mcpServers": {
    "pm": {
      "type": "http",
      "url": "https://${host}/api/mcp",
      "headers": { "x-api-key": "\${PM_API_KEY}" }
    }
  }
}`}</pre>
              </div>

              <div className="bg-zinc-900 rounded-lg p-4 mb-4">
                <pre className="text-sm text-emerald-400 font-mono overflow-x-auto whitespace-pre">{`# Hermes: config.yaml (the key lives in the profile's .env as PM_API_KEY)
mcp_servers:
  pm:
    url: "https://${host}/api/mcp"
    headers: { x-api-key: "\${PM_API_KEY}" }
    timeout: 55
    connect_timeout: 20
    tools: { resources: false, prompts: false }`}</pre>
              </div>

              <p className="text-sm text-zinc-600 mb-4">
                Agents should call <code className="px-1.5 py-0.5 bg-zinc-100 rounded text-xs font-mono">pm_guide</code>{' '}
                first. Refusals an agent can fix (a bad argument, a task outside its reach) come back as{' '}
                <code className="px-1.5 py-0.5 bg-zinc-100 rounded text-xs font-mono">{'{ ok: false, error }'}</code>{' '}
                results; a bad key, the rate limit or an outage are errors.
              </p>

              <div className="mb-4 rounded-lg border border-violet-200 bg-violet-50 p-3 text-xs text-violet-900">
                With AI agents on, each agent member has a profile, set by the Owner in Team:{' '}
                {AGENT_PROFILES.map((profile) => profile.label).join(', ')}, or one of the workspace&apos;s own. The generic profile sees every tool the
                agent&apos;s keys allow. An install adds its own in src/custom/agent-profiles.ts and an Owner adds more as rows
                (POST /api/v1/agent-profiles), each listing the tools it sees.
              </div>

              <details className="group">
                <summary className="cursor-pointer text-sm font-medium text-zinc-700 rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-500">
                  All {PM_TOOLS.length} tools
                </summary>
                <div className="mt-3 overflow-x-auto rounded-lg border border-zinc-200">
                  <table className="w-full text-sm">
                    <caption className="sr-only">MCP tools with what each needs</caption>
                    <thead className="bg-zinc-50">
                      <tr>
                        <th scope="col" className="text-left py-2 px-3 text-xs font-medium text-zinc-600">Tool</th>
                        <th scope="col" className="text-left py-2 px-3 text-xs font-medium text-zinc-600">What it does</th>
                        <th scope="col" className="text-left py-2 px-3 text-xs font-medium text-zinc-600">Needs</th>
                      </tr>
                    </thead>
                    <tbody>
                      {PM_TOOLS.map((tool) => (
                        <tr key={tool.name} className="border-t border-zinc-100 align-top">
                          <td className="py-2 px-3 font-mono text-xs text-zinc-800 whitespace-nowrap">
                            {tool.name}
                            {tool.deprecated && <span className="ml-2 align-middle font-sans"><DeprecatedBadge /></span>}
                          </td>
                          <td className="py-2 px-3 text-xs text-zinc-600">
                            {tool.lead}
                            {tool.deprecated && (
                              <span className="block text-amber-800">
                                Not listed to agents; still callable by name. Use instead: {tool.deprecated.replacement}. Removed {tool.deprecated.removal}.
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 font-mono text-xs text-zinc-600">
                            {(Array.isArray(tool.permission) ? tool.permission : [tool.permission]).join(' or ') || 'any key'}
                            {tool.requires?.length ? ` and ${tool.requires.join(' and ')}` : ''}
                            {tool.agentsOnly ? ' (agents)' : ''}
                            {(() => {
                              const first = Array.isArray(tool.permission) ? tool.permission[0] : tool.permission;
                              const mod = first ? moduleOfPermission(first) : 'core';
                              return mod === 'core' ? null : (
                                <span className="block font-sans text-[11px] text-zinc-600">{MODULES[mod].label}</span>
                              );
                            })()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </div>
          </section>

          {/* ── Connect AI and re-offering tools ── */}
          <section id="connect-ai" className="scroll-mt-16 lg:scroll-mt-6">
            <div className="bg-white rounded-xl border border-zinc-200 p-5 lg:p-6">
              <div className="flex items-center gap-3 mb-5">
                <div className="p-2 bg-sky-50 rounded-lg">
                  <ICONS.ai className="text-sky-600" size={20} aria-hidden="true" />
                </div>
                <div>
                  <h2 className="font-semibold text-zinc-900">Connect AI (OAuth)</h2>
                  <p className="text-sm text-zinc-600">People sign their own AI tools in, with no key</p>
                </div>
              </div>
              <p className="text-sm text-zinc-600">{CONNECT_AI_DOC.summary}</p>
              <ul className="mt-3 space-y-1.5 list-disc pl-5">
                {CONNECT_AI_DOC.rules.map((rule) => (
                  <li key={rule} className="text-xs text-zinc-600">{rule}</li>
                ))}
              </ul>

              <h3 className="mt-6 text-sm font-semibold text-zinc-900">Re-offer these tools in another MCP server</h3>
              <p className="text-sm text-zinc-600 mt-1">{REOFFER_DOC.summary}</p>
              <ul className="mt-3 space-y-1.5 list-disc pl-5">
                {REOFFER_DOC.rules.map((rule) => (
                  <li key={rule} className="text-xs text-zinc-600">{rule}</li>
                ))}
              </ul>
              <div className="bg-zinc-900 rounded-lg p-4 mt-4">
                <pre className="text-sm text-emerald-400 font-mono overflow-x-auto whitespace-pre">{REOFFER_EXAMPLE(host)}</pre>
              </div>
            </div>
          </section>

          {/* ── Endpoint Group Sections ── */}
          {grouped.map((group) => {
            const Icon = group.meta.icon;
            return (
              <section key={group.slug} id={group.slug} className="scroll-mt-16 lg:scroll-mt-6">
                {/* Keep existing #initiatives links pointing to the Sections group. */}
                {group.slug === 'sections' && <span id="initiatives" className="block scroll-mt-16 lg:scroll-mt-6" aria-hidden="true" />}
                <div className="bg-white rounded-xl border border-zinc-200 p-5 lg:p-6">
                  {/* Group header */}
                  <div className="flex items-center gap-3 mb-5">
                    <div className={`p-2 ${group.meta.bg} rounded-lg`}>
                      <Icon className={group.meta.text} size={20} />
                    </div>
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <h2 className="font-semibold text-zinc-900">{group.name}</h2>
                        {group.module && (
                          <span className="px-2 py-0.5 text-xs font-medium bg-zinc-100 text-zinc-600 rounded-full">
                            {MODULES[group.module].label}
                          </span>
                        )}
                      </div>
                      <p className="text-sm text-zinc-600">
                        {group.endpoints.length} endpoint
                        {group.endpoints.length !== 1 ? 's' : ''}
                      </p>
                    </div>
                  </div>

                  {/* Endpoints within this group */}
                  <div className="divide-y divide-zinc-100">
                    {group.endpoints.map((ep) => (
                      <div
                        key={`${ep.method}-${ep.path}`}
                        className="py-4 first:pt-0 last:pb-0"
                      >
                        {/* Endpoint header row */}
                        <div className="flex items-start gap-3">
                          <span
                            className={`px-2 py-0.5 rounded text-xs font-bold flex-shrink-0 mt-0.5 ${
                              METHOD_COLORS[ep.method] || 'bg-zinc-100'
                            }`}
                          >
                            {ep.method}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <code className="text-sm text-zinc-800 font-mono break-all">
                                {ep.path}
                              </code>
                              {ep.deprecated && <DeprecatedBadge />}
                            </div>
                            <p className="text-sm text-zinc-600 mt-0.5">{ep.description}</p>
                            {ep.deprecated && (
                              <p className="text-xs text-amber-800 mt-1">
                                Use instead: {ep.deprecated.replacement}. Keeps working until it is removed {ep.deprecated.removal}.
                              </p>
                            )}
                            {ep.deprecatedFields && ep.deprecatedFields.length > 0 && (
                              <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                                <p className="font-medium">Deprecated here, each kept until it is removed {ep.deprecatedFields[0].removal}</p>
                                <ul className="mt-1 space-y-1 list-disc pl-4">
                                  {ep.deprecatedFields.map((field) => (
                                    <li key={field.name}>
                                      <code className="font-mono">{field.name}</code>: use {field.replacement}
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            <div className="mt-2 flex flex-wrap items-center gap-1.5">
                              <span className="text-[11px] font-medium text-zinc-600">Scope</span>
                              {getEndpointScopes(ep).map((scope, index, scopes) => (
                                <span key={scope} className="inline-flex items-center gap-1">
                                  <code className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-700">{scope}</code>
                                  {index < scopes.length - 1 && <span className="text-[11px] text-zinc-600">or</span>}
                                </span>
                              ))}
                            </div>
                          </div>
                        </div>

                        {/* Always-visible parameter tables */}
                        {ep.params && ep.params.length > 0 && (
                          <ParamTable title="Path Parameters" params={ep.params} showRequired />
                        )}
                        {ep.queryParams && ep.queryParams.length > 0 && (
                          <ParamTable title="Query Parameters" params={ep.queryParams} />
                        )}
                        {ep.body && ep.body.length > 0 && (
                          <ParamTable title="Request Body" params={ep.body} showRequired />
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            );
          })}
        </main>
      </DocsTocNav>
    </div>
  );
}
