import type { AccessContext, PermissionKey } from '@/lib/access-control';
import { toolDefinition, type McpToolDefinition, type PmTool } from './core';
import { GUIDE_TOOL } from './tools';
import { toolVisible, type ToolViewer } from './visibility';

/**
 * A connected AI tool (Claude, ChatGPT, Cursor) may do everything its person
 * may, which for an Owner is hundreds of tools: more than some of them take,
 * and all of it read before every answer. So a connection's tools/list has
 * the everyday ones, and three tools reach the rest: find_tools says what
 * there is and how to call it, use_read_tool and use_write_tool run one. Two
 * of them, so a tool that asks its person before a change still knows a look
 * from a change. Every call runs through the same checks either way, and any
 * tool it may use still answers to its own name. An API key's list is whole.
 */

/** What is listed: a tool these open, for the person who holds them. */
const EVERYDAY: readonly PermissionKey[] = [
  'projects.read', 'projects.read_all', 'tasks.read', 'tasks.create', 'tasks.manage_assigned',
  'initiatives.read', 'initiatives.manage', 'reminders.manage_own', 'inbound_email.personal', 'context.memory',
];

/** And a few of the wider ones people ask for daily. */
const ALSO_LISTED: ReadonlySet<string> = new Set([
  'list_team', 'timer', 'list_time_entries', 'update_time_entry', 'list_task_files', 'get_task_file_link', 'add_task_file', 'list_notifications',
]);

export const FIND_TOOLS = 'find_tools';
export const USE_READ_TOOL = 'use_read_tool';
export const USE_WRITE_TOOL = 'use_write_tool';

/** A connection's tools in two: listed, and the rest it finds. */
export function splitTools(tools: PmTool[], caller: ToolViewer & { access: AccessContext }): { listed: PmTool[]; more: PmTool[] } {
  const everyday = { ...caller, scopes: caller.scopes.filter((scope) => (EVERYDAY as readonly string[]).includes(scope)) };
  const listed: PmTool[] = [];
  const more: PmTool[] = [];
  for (const tool of tools) (tool.name === GUIDE_TOOL || ALSO_LISTED.has(tool.name) || toolVisible(tool, everyday) ? listed : more).push(tool);
  return { listed, more };
}

const runInput = {
  type: 'object' as const,
  properties: {
    tool: { type: 'string', description: 'A tool name find_tools gave.' },
    arguments: { type: 'object', description: 'Its arguments, as its inputSchema says.', additionalProperties: true },
  },
  required: ['tool'],
  additionalProperties: false,
};

/** The three tools, as tools/list describes them. */
export const MORE_TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: FIND_TOOLS,
    description: 'Find a tool that is not listed. Say what you want to do in a few words (invoices, contacts, everyone\'s time). Answers the closest tools with their inputSchema and which tool runs them; without a query, the name of every one.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', maxLength: 200, description: 'What you want to do, in a few words.' } }, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: USE_READ_TOOL,
    description: 'Run a tool find_tools gave that only reads. Refuses one that changes something.',
    inputSchema: runInput,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: USE_WRITE_TOOL,
    description: 'Run a tool find_tools gave that changes something. Some send to clients, change money or delete, so say what it will do before you run it.',
    inputSchema: runInput,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
];

const MAX_FOUND = 8;
const stem = (word: string) => word.replace(/(ies)$/, 'y').replace(/(?<=[a-z]{3})s$/, '');
const words = (text: string) => (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).map(stem);

/** The tools a few words name best: a word in the name counts most, then in its first sentence, then anywhere. */
export function findTools(tools: PmTool[], query: string): PmTool[] {
  const wanted = [...new Set(words(query))].filter((word) => word.length > 2);
  if (wanted.length === 0) return [];
  return tools
    .map((tool) => {
      const name = new Set(words(tool.name.replaceAll('_', ' ')));
      const lead = new Set(words(tool.lead));
      const detail = new Set(words(tool.detail));
      return { tool, score: wanted.reduce((sum, word) => sum + (name.has(word) ? 6 : lead.has(word) ? 3 : detail.has(word) ? 1 : 0), 0) };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name))
    .slice(0, MAX_FOUND)
    .map(({ tool }) => tool);
}

const runWith = (tool: PmTool) => (tool.write ? USE_WRITE_TOOL : USE_READ_TOOL);

/** What find_tools answers. */
export function foundTools(more: PmTool[], query: string): Record<string, unknown> {
  const found = findTools(more, query);
  if (found.length > 0) {
    return { ok: true, tools: found.map((tool) => {
      const { name, description, inputSchema } = toolDefinition(tool);
      return { name, description, inputSchema, run_with: runWith(tool) };
    }) };
  }
  return {
    ok: true, tools: [], names: more.map((tool) => tool.name),
    hint: query.trim() ? 'Nothing matched. Search again with a word from one of these names.' : 'Search with a word from one of these names to see how to call it.',
  };
}
