'use client';

import { loadRead, peekRead, setReadData, type Read } from '@/lib/query-cache';
import { clientUuid } from '@/lib/client-uuid';
import { announceInboxChange } from '@/lib/communications/inbox-client';
import { demoPlanChange } from '@/lib/communications/inbox-demo';
import { DEMO_MY_ASSISTANT } from '@/lib/assistant-demo';
import { demoProjects, demoTasks, demoTeam } from '@/lib/demo-data';
import { taskPath } from '@/lib/task-path';
import type { AppChatAgent, AppChatMessageView, AppChatRefItem, AppChatSummary, AppChatThread } from './app-chat';
import type { ChatMeta } from './app-chat-client';
import { quotesAsShown } from './compose';

/**
 * Chat in demo mode: the demo workspace's agents, each with one conversation
 * kept in memory until the page reloads. The panel is the real one; only
 * where its messages go differs, and nothing here makes a request. About an
 * email, an agent works on the demo Inbox and its plan really changes.
 */

const agent = (id: string, name: string, more: Partial<AppChatAgent>): AppChatAgent => ({
  id, name, avatar: null, avatar_tone: null, kind: 'company', role: null, state: 'ready', state_words: null, ...more,
});
const mine = DEMO_MY_ASSISTANT.assistant!;
/** Everyone the demo's person may ask: their assistant, and the company agents at work (a paused one answers nobody). */
const AGENTS: readonly AppChatAgent[] = [
  agent(mine.id, mine.name, { kind: 'assistant', avatar_tone: mine.avatar_tone }),
  ...demoTeam.filter((member) => member.role === 'agent' && !member.agent_paused_at).map((member) => agent(member.id, member.name, { role: member.title ?? null })),
];

/** The demo's ids are its own, so one of its agents is never one of a real workspace's. */
export const isDemoAgent = (id: string | null) => AGENTS.some((one) => one.id === id);

// ── The conversations ────────────────────────────────────────────────────

const threads = new Map<string, AppChatThread>();

function threadOf(agentId: string): AppChatThread {
  let thread = threads.get(agentId);
  if (!thread) {
    thread = {
      agent: AGENTS.find((one) => one.id === agentId)!, messages: [], has_more: false, read_at: new Date().toISOString(), working_until: null, working_since: null,
      examples: ['What can you help me with?', 'What are you working on right now?'], ref_items: {},
    };
    threads.set(agentId, thread);
  }
  return thread;
}

export const demoThreadRead = (agentId: string): Read<AppChatThread> => ({
  key: `app-chat:${agentId}`,
  ttlMs: Infinity,
  // What the cache holds is newest: an Undo is written there.
  load: async () => peekRead(demoThreadRead(agentId)) ?? threadOf(agentId),
});

export const demoChatsRead: Read<AppChatSummary[]> = {
  key: 'app-chats:demo-chat',
  ttlMs: Infinity,
  load: async () => AGENTS.map((one) => {
    const last = peekRead(demoThreadRead(one.id))?.messages.at(-1);
    return {
      agent: one, unread: 0, read_at: null,
      last_message: last ? { text: last.text, from: last.from === 'me' ? 'me' as const : 'agent' as const, at: last.at, provider: last.provider, status: last.status } : null,
    };
  }),
};

function change(agentId: string, patch: (thread: AppChatThread) => Partial<AppChatThread>) {
  setReadData(demoThreadRead(agentId), (thread) => { const now = thread ?? threadOf(agentId); return { ...now, ...patch(now) }; });
  // The list shows the last message with each.
  void loadRead(demoChatsRead, { force: true });
}

const blank = { provider: 'app', hold: null, context: null, refs: [], quote_of: null, quotes: [], reply_to: null, client_id: null, attachments: [] };

// ── Asking ───────────────────────────────────────────────────────────────

/** Long enough to see that it works on it. */
const THINKING_MS = 900;

/** Your message at once, then the agent at work, then its answer. */
export function demoSend(item: ChatMeta): void {
  const sent: AppChatMessageView = {
    ...blank, id: clientUuid(), from: 'me', text: item.text, at: item.at, status: 'waiting', client_id: item.clientId,
    context: item.context, refs: item.refs, quotes: quotesAsShown(item.quotes ?? []),
  };
  change(item.agentId, (thread) => ({
    messages: [...thread.messages, sent], working_since: item.at, working_until: new Date(Date.now() + 60_000).toISOString(),
  }));
  setTimeout(async () => {
    const answer = await answerTo(item);
    change(item.agentId, (thread) => ({
      messages: [
        ...thread.messages.map((message) => (message.id === sent.id ? { ...message, status: 'answered' as const } : message)),
        { ...blank, id: clientUuid(), from: 'agent', at: new Date().toISOString(), status: null, reply_to: sent.id, ...answer },
      ],
      working_since: null, working_until: null,
    }));
    if (answer.plan_changes) announceInboxChange();
  }, THINKING_MS);
}

async function answerTo(item: ChatMeta): Promise<Pick<AppChatMessageView, 'text' | 'plan_changes'>> {
  const quotes = (item.quotes ?? []).filter((quote) => quote.source === 'inbox');
  const threadId = item.context?.kind === 'inbox' ? item.context.id : quotes[0]?.thread_id;
  if (!threadId) return { text: 'This is a demo, so I only know the sample Inbox. Open an email there and ask me to add a task, remind you or change the plan.' };
  try {
    const quote = quotes.filter((one) => one.thread_id === threadId).map((one) => one.excerpt).join('\n') || null;
    const { answer, receipt } = await demoPlanChange(threadId, { say: item.text, quote });
    return { text: answer, ...(receipt ? { plan_changes: [receipt] } : {}) };
  } catch {
    return { text: 'I can’t find that email any more. Open another one and ask again.' };
  }
}

// ── Things to point at ───────────────────────────────────────────────────

const RECENT = 4;

/** The demo's tasks, projects and people for the @ list, or the ones with these ids. */
export function demoRefs(find: { q: string } | { ids: readonly string[] }): AppChatRefItem[] {
  const projectName = (id: string | null) => demoProjects.find((project) => project.id === id)?.name ?? null;
  const item = (kind: AppChatRefItem['kind'], id: string, name: string, path: string, more: Partial<AppChatRefItem> = {}): AppChatRefItem =>
    ({ kind, id, name, path, meta: null, status: null, assignee: null, due_date: null, avatar: null, agent_can_open: true, ...more });
  const kinds = [
    demoTasks.map((task) => item('task', task.id, task.title, taskPath(task.id), { meta: projectName(task.project_id), status: task.status, due_date: task.due_date })),
    demoProjects.map((project) => item('project', project.id, project.name, `/projects/${project.id}`, { status: project.status })),
    demoTeam.filter((member) => member.role !== 'agent').map((member) => item('person', member.id, member.name, `/team/${member.id}`)),
  ];
  if ('ids' in find) return kinds.flat().filter((one) => find.ids.includes(one.id));
  const q = find.q.trim().toLowerCase();
  return kinds.flatMap((list) => list.filter((one) => one.name.toLowerCase().includes(q)).slice(0, RECENT));
}
