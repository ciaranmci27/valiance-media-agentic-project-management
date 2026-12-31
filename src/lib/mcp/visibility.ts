import { isModuleEnabled, type AccessContext, type PermissionKey } from '@/lib/access-control';
import { assistantProfileSeesTool, assistantRoutesAllow } from './assistant-support';
import { accessAllows } from '@/lib/api/access';
import { permissionAlternatives } from '@/lib/api/middleware';
import { checkAgentProfileTools, type AgentProfileDefinition } from '@/lib/extensions/agent-profiles';
import type { PmTool } from './core';
import { AGENT_PROFILES, profileSeesTool, type AgentProfile } from './profiles';
import { GUIDE_TOOL, PM_TOOLS } from './tools';
import { AI_SETUP_TOOLS } from '@/lib/ai-setup';
import { connectOpens, connectRefusesRoute } from '@/lib/connect-ai';

// A profile that names a tool that does not exist stops here, on first load.
checkAgentProfileTools(AGENT_PROFILES, PM_TOOLS.map((tool) => tool.name));

/** What a company agent may use on the one email the person it acts for asked about in chat. */
const ASKED_MAIL_TOOLS: ReadonlySet<string> = new Set(['get_inbox_thread', 'get_email', 'get_email_triage_context', 'change_inbox_plan']);

/**
 * Which tools a key sees, apart from the server so the context pack
 * (lib/api/agent-context.ts) lists the same tools the MCP server would,
 * without importing the route handlers.
 */
export interface ToolViewer {
  assistantActions?: string[];
  access: AccessContext;
  scopes: string[];
  readOnly: boolean;
  profile: AgentProfile;
  /**
   * The profile as the server resolved it (an Owner's row, or null when no
   * registry knows the value). Left out, only code's profiles are asked.
   */
  profileDefinition?: AgentProfileDefinition | null;
  /**
   * A live AI setup session (lib/ai-setup.ts): the setup tools are judged
   * with its powers added; with only (a setup key) no other tool is seen.
   */
  aiSetup?: { scopes: readonly string[]; only: boolean } | null;
  /** A person's connected AI tool: what it may only look at opens no changing tool (connectOpens). */
  connection?: boolean;
}

/**
 * Whether a key sees a tool: its profile, its read-only flag, its module, and
 * the permission (and any it also requires) on key AND member. A permission
 * of a switched-off module is held by nobody, so a module's tools go with it.
 */
export function toolVisible(tool: PmTool, caller: ToolViewer): boolean {
  if (caller.aiSetup) {
    const { aiSetup, ...rest } = caller;
    if (AI_SETUP_TOOLS.includes(tool.name)) {
      return toolVisible(tool, { ...rest, connection: false, scopes: [...new Set([...caller.scopes, ...aiSetup.scopes])] }) || (!aiSetup.only && toolVisible(tool, rest));
    }
    return !aiSetup.only && toolVisible(tool, rest);
  }
  if (tool.profiles && !tool.profiles.includes(caller.profile)) return false;
  // A temporary X-Act-For delegation also has principal_id, but only a
  // standing personal assistant has an action policy on this connection.
  const personal = !!caller.assistantActions && caller.access.role === 'agent' && !!caller.access.principal_id;
  const sees = personal ? assistantProfileSeesTool : profileSeesTool;
  if (tool.name !== GUIDE_TOOL && !sees(caller.profile, tool.name, caller.profileDefinition)) return false;
  if (tool.agentsOnly && caller.access.role !== 'agent') return false;
  if (tool.personalOnly && !personal) return false;
  if (tool.peopleOnly && caller.access.role === 'agent') return false;
  if (tool.module && !isModuleEnabled(caller.access, tool.module)) return false;
  if (tool.write && caller.readOnly) return false;
  if (caller.connection && tool.routes.some((route) => connectRefusesRoute(route.method, route.path))) return false;
  if (tool.name === GUIDE_TOOL) return true;
  if (caller.assistantActions && !assistantRoutesAllow(tool, caller.assistantActions)) return false;
  // The email a person asked this agent about: their access together rarely holds the Inbox, the agent's own does. Each call is checked (lib/api/act-for-inbox.ts).
  const asked = ASKED_MAIL_TOOLS.has(tool.name) ? caller.access.asked_mail ?? [] : [];
  const held = (permission: PermissionKey) => (!caller.connection || connectOpens(permission, tool.write)) && caller.scopes.includes(permission) && (accessAllows(caller.access, permission, 'api') || asked.includes(permission));
  if (tool.chatAgentsOnly && !(caller.access.role === 'agent' && (caller.access.principal_id || held('agents.act_for')))) return false;
  const wanted = (Array.isArray(tool.permission) ? tool.permission : [tool.permission])
    .flatMap((permission: PermissionKey) => permissionAlternatives(permission));
  return wanted.some(held) && (tool.requires ?? []).every((permission) => permissionAlternatives(permission).some(held));
}

/**
 * The tools a key is offered: tools/list, the catalog (GET /api/v1/mcp/tools),
 * pm_guide and the context pack. A deprecated tool is never offered, so new
 * callers do not build on it.
 */
export function toolsFor(caller: ToolViewer): PmTool[] {
  return PM_TOOLS.filter((tool) => !tool.deprecated && toolVisible(tool, caller));
}

/**
 * The tools a key may call by name: everything it is offered, plus the
 * deprecated tools it could use, which keep working until they are removed.
 */
export function callableToolsFor(caller: ToolViewer): PmTool[] {
  return PM_TOOLS.filter((tool) => toolVisible(tool, caller));
}
