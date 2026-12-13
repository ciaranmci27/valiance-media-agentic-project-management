import type { LiveStep } from './live-stream';

/**
 * A step's words, as the person reads them under a live answer and in
 * "Worked for 14 s · 3 steps". The runtime stores the tool's name and, when
 * the tool's MCP definition has one, its progress_label: that label wins.
 * Without one, a fixed map of known tools, then the tool name's own verb
 * (list, get, create...). Anything else reads "Using <tool in words>", and a
 * tool from another MCP server "Using <server>". Arguments are never shown;
 * a name of the thing read (object) only when the tool returned one the
 * person may see (personal chats; the server leaves it out in channels).
 */

/** Tools outside the app's own MCP server that agents use often. */
const KNOWN: Record<string, string> = {
  web_search: 'Searching the web',
  web_extract: 'Reading a web page',
  web_fetch: 'Reading a web page',
  browser_navigate: 'Using the browser',
  terminal: 'Running a command',
  execute_code: 'Running code',
  read_file: 'Reading a file',
  write_file: 'Writing a file',
  patch: 'Editing a file',
  search_files: 'Searching files',
  memory: 'Checking its notes',
  session_search: 'Searching past chats',
  skill_view: 'Reading its instructions',
  skills_list: 'Reading its instructions',
  vision_analyze: 'Looking at an image',
  todo: 'Planning the steps',
  next_task: 'Picking the next task',
  ask_human: 'Asking a person',
  answer_question: 'Answering a question',
  heartbeat: 'Checking in',
};

/** The verb a tool name starts with, as the -ing words; `article` puts "a" or "an" before a single thing. */
const VERBS: Record<string, { words: string; article: boolean }> = {
  list: { words: 'Looking through', article: false },
  search: { words: 'Searching', article: false },
  get: { words: 'Reading', article: true },
  create: { words: 'Creating', article: true },
  add: { words: 'Adding', article: true },
  update: { words: 'Updating', article: true },
  delete: { words: 'Removing', article: true },
  move: { words: 'Moving', article: true },
  draft: { words: 'Drafting', article: true },
  log: { words: 'Logging', article: true },
  start: { words: 'Starting', article: true },
  stop: { words: 'Stopping', article: true },
  complete: { words: 'Completing', article: true },
  assign: { words: 'Assigning', article: true },
  post: { words: 'Posting', article: true },
  send: { words: 'Sending', article: true },
};

/** Words the tool names shorten. */
const WORD: Record<string, string> = { ai: 'AI', api: 'API', mcp: 'MCP', mx: 'MX', url: 'URL', id: 'ID', ids: 'IDs', pr: 'PR', app: 'app' };

const words = (name: string) => name.split(/[_\-\s]+/).filter(Boolean).map((part) => WORD[part.toLowerCase()] ?? part.toLowerCase()).join(' ');
const sentence = (text: string) => (text ? text[0].toUpperCase() + text.slice(1) : text);
const withArticle = (noun: string) => `${/^[aeiou]/i.test(noun) && !/^(user|uni|one)/i.test(noun) ? 'an' : 'a'} ${noun}`;

/** The tool's own name and the MCP server it came from: mcp__pm__get_task, pm__get_task, pm.get_task or get_task. */
export function splitToolName(tool: string): { server: string | null; name: string } {
  const mcp = /^mcp__([^_].*?)__(.+)$/.exec(tool);
  if (mcp) return { server: mcp[1], name: mcp[2] };
  const dotted = /^([a-z0-9-]+)[.:](.+)$/i.exec(tool);
  if (dotted) return { server: dotted[1], name: dotted[2] };
  return { server: null, name: tool };
}

/** The app's own server key: its tools read in their own words, others as the server's name. */
const OWN_SERVERS = new Set(['pm', 'app']);

/** What a step is doing (or did), in plain words, without its object. */
export function stepWords(step: Pick<LiveStep, 'tool' | 'label'>): string {
  const label = step.label?.trim();
  if (label) return sentence(label);
  const { server, name } = splitToolName(step.tool.trim());
  if (server && !OWN_SERVERS.has(server.toLowerCase())) return `Using ${words(server)}`;
  // Keep saved tool identifiers readable in the app's current vocabulary.
  const key = name.toLowerCase().replace(/(^|_)initiative(s?)(?=_|$)/g, '$1section$2');
  if (KNOWN[key]) return KNOWN[key];
  const [verb, ...rest] = key.split('_');
  const known = VERBS[verb];
  if (known && rest.length) {
    // "my" in a tool's name is the key's owner: the words name the thing.
    const noun = words(rest.join('_')).replace(/^my\s+/, '');
    const plural = /s$/.test(noun) && !/(ss|us)$/.test(noun);
    return `${known.words} ${known.article && !plural ? withArticle(noun) : noun}`;
  }
  return `Using ${words(name) || 'a tool'}`;
}

/** The step's line: its words, and the thing it read or changed when the person may see its name. */
export function stepLine(step: Pick<LiveStep, 'tool' | 'label' | 'object'>): { words: string; object: string | null } {
  const object = step.object?.trim() || null;
  return { words: stepWords(step), object };
}

/** How long an answer took: "14 s", "2 min 5 s", "1 h 3 min". */
export function formatWorked(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes} min ${seconds % 60} s` : `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
}

/** The folded line on a saved reply with steps: "Worked for 14 s · 3 steps" (without a time when none was stored). */
export function workedSummary(steps: readonly unknown[], workedMs: number | null | undefined): string {
  const count = `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`;
  return workedMs && workedMs > 0 ? `Worked for ${formatWorked(workedMs)} · ${count}` : `Worked through ${count}`;
}
