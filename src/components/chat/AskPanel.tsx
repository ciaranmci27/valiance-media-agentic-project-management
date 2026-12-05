'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Maximize2, Search } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { isModuleEnabled } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { appChatsRead } from '@/lib/reads';
import type { AppChatContext } from '@/lib/chat/app-chat';
import { OPEN_ASK_EVENT, type OpenAskDetail } from '@/lib/chat/app-chat-client';
import { isAskShortcut } from '@/lib/chat/app-chat';
import { taskIdFromHref } from '@/lib/panels';
import { taskPath } from '@/lib/task-path';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { closeTopPanel } from '@/components/ui/panel-stack';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { IconButton } from '@/components/ui/IconButton';
import { EmptyState } from '@/components/ui/EmptyState';
import { ICONS } from '@/lib/icons';
import { AgentChooser, AgentSwitcher } from './AgentChooser';
import { ChatThread } from './ChatThread';
import type { ChatPrefill } from './Composer';

/** The agent last talked to, per browser (AI > Chats opens it on a wide screen). */
const LAST_AGENT_KEY = 'pm.ask.agent';
export const readLast = () => { try { return window.localStorage.getItem(LAST_AGENT_KEY); } catch { return null; } };
/** The conversation open in the panel this session: Ask reopens it; a new session starts on the chooser. */
const SESSION_AGENT_KEY = 'pm.ask.session';
const readSession = () => { try { return window.sessionStorage.getItem(SESSION_AGENT_KEY); } catch { return null; } };
const writeLast = (id: string) => {
  try { window.localStorage.setItem(LAST_AGENT_KEY, id); window.sessionStorage.setItem(SESSION_AGENT_KEY, id); } catch { /* private mode */ }
};

/** A Mac (Cmd+J) or not (Alt+J). */
export const isMacPlatform = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Whether the Ask panel is open, for the Ask button's unread dot. */
export const ASK_STATE_EVENT = 'pm:ask-state';

/**
 * The Ask panel: in-app chat over whatever page is open, the one side panel
 * (TaskPanelShell, full screen under 640px). Opened by the sidebar's Ask
 * button, Cmd+J (Alt+J off a Mac), or a task's Ask AI (openAsk). With no
 * conversation this session, and from Ask AI, it opens on the agent chooser;
 * otherwise on the conversation, whose title is the agent with Switch (back
 * to the chooser). Opened from a task or project it carries "About: <name>"
 * (removable) with the next message. "Open full chat" goes to AI > Chats.
 * Mounted once in the app shell. It is a 'chat' panel in the panel stack:
 * a record opened from it (or the task it was opened from) shows beside it
 * from 1024px, or over it with a back control narrower; opening something
 * never closes it. With it open, Cmd+J (Alt+J) moves focus to its message
 * box, and pressed again from there closes it.
 */
export function AskHost() {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { allTasks, getProject } = useApp();
  const enabled = !!access && access.role !== 'agent' && isModuleEnabled(access, 'agents') && !isDemoMode;
  const [open, setOpen] = useState(false);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [context, setContext] = useState<AppChatContext | null>(null);
  const [pageContext, setPageContext] = useState<AppChatContext | null>(null);
  // Words to put in the box (openAsk's text): used once, by the conversation that opens next.
  const [prefill, setPrefill] = useState<ChatPrefill | null>(null);

  /** What the page on screen is about: the open task, else the project. */
  const routeContext = useCallback((): AppChatContext | null => {
    // The task peek on any page (?task=), else a task's own page (/tasks/<id>).
    const taskId = searchParams.get('task') ?? taskIdFromHref(pathname);
    if (taskId) {
      const task = allTasks.find((t) => t.id === taskId);
      if (task) return { kind: 'task', id: task.id, name: task.title, path: taskPath(task.id) };
    }
    const projectId = pathname.match(/^\/projects\/([0-9a-f-]{36})/i)?.[1] ?? null;
    const project = projectId ? getProject(projectId) : null;
    return project ? { kind: 'project', id: project.id, name: project.name, path: `/projects/${project.id}` } : null;
  }, [pathname, searchParams, allTasks, getProject]);

  const show = useCallback((detail: OpenAskDetail = {}) => {
    if (!enabled) return;
    // Opened from a task or project (Ask AI): it is already added. Otherwise the page on screen is offered.
    const given = detail.context;
    const task = given?.kind === 'task' ? allTasks.find((t) => t.id === given.id) : null;
    setContext(given ? { ...given, path: given.kind === 'task' ? (task ? taskPath(task.id) : '') : `/projects/${given.id}` } : null);
    setPageContext(given === null ? null : routeContext());
    setPrefill(detail.text?.trim() ? { text: detail.text.trim(), n: Date.now() } : null);
    if (detail.choose) {
      if (detail.agentId) setAgentId(detail.agentId);
      setChoosing(true);
    } else if (detail.agentId) {
      setAgentId(detail.agentId);
      writeLast(detail.agentId);
      setChoosing(false);
    } else {
      const session = readSession();
      setAgentId(session);
      setChoosing(!session);
    }
    setOpen(true);
  }, [enabled, routeContext, allTasks]);

  useEffect(() => {
    const onOpen = (event: Event) => show((event as CustomEvent<OpenAskDetail>).detail ?? {});
    const onKey = (event: KeyboardEvent) => {
      if (!isAskShortcut(event, isMacPlatform())) return;
      if (!enabled || pathname.startsWith('/ai/chat')) return;
      event.preventDefault();
      if (!open) { show(); return; }
      // Open: focus the message box, unless focus is already in the chat.
      const slot = document.querySelector<HTMLElement>('[data-panel-slot="chat"]');
      if (!slot || slot.contains(document.activeElement)) { setOpen(false); return; }
      if (slot.closest('[inert]') || slot.hasAttribute('inert')) closeTopPanel();
      requestAnimationFrame(() => slot.querySelector<HTMLElement>('textarea, [contenteditable="true"]')?.focus());
    };
    window.addEventListener(OPEN_ASK_EVENT, onOpen);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener(OPEN_ASK_EVENT, onOpen); window.removeEventListener('keydown', onKey); };
  }, [show, enabled, open, pathname]);

  useEffect(() => { window.dispatchEvent(new CustomEvent(ASK_STATE_EVENT, { detail: { open } })); }, [open]);

  if (!open) return null;
  return (
    <AskPanel
      agentId={agentId}
      choosing={choosing}
      onChoose={() => setChoosing(true)}
      onAgent={(id) => { setAgentId(id); writeLast(id); setChoosing(false); }}
      context={context}
      pageContext={pageContext}
      onClearContext={() => setContext(null)}
      prefill={prefill}
      onPrefillUsed={() => setPrefill(null)}
      onClose={() => { setOpen(false); setPrefill(null); }}
    />
  );
}

function AskPanel({ agentId, choosing, onChoose, onAgent, context, pageContext, onClearContext, prefill, onPrefillUsed, onClose }: {
  agentId: string | null;
  choosing: boolean;
  onChoose: () => void;
  onAgent: (id: string) => void;
  context: AppChatContext | null;
  pageContext: AppChatContext | null;
  onClearContext: () => void;
  prefill: ChatPrefill | null;
  onPrefillUsed: () => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const { data: chats, loading, failed, reload } = useRead(appChatsRead(false));
  const list = useMemo(() => chats ?? [], [chats]);
  // The conversation open: the one asked for while it is still yours to write to (before the list arrives, at once).
  const chosen = useMemo(() => {
    if (!agentId) return null;
    if (!chats) return agentId;
    return list.some((chat) => chat.agent.id === agentId) ? agentId : null;
  }, [agentId, list, chats]);
  const hint = list.find((chat) => chat.agent.id === chosen)?.agent ?? null;
  const othersUnread = list.some((chat) => chat.agent.id !== chosen && chat.unread > 0);
  const headingId = 'ask-panel-title';
  const showChooser = choosing || !chosen;
  // Search belongs to one conversation: switching closes it.
  const [searchFor, setSearchFor] = useState<string | null>(null);
  const searching = !showChooser && !!chosen && searchFor === chosen;

  return (
    <TaskPanelShell
      labelledBy={headingId}
      onClose={onClose}
      kind="chat"
      name={showChooser ? 'Who do you want to ask?' : `Chat with ${hint?.name ?? 'AI'}`}
      sheet
      header={(
        <div className="border-b border-white/[0.06]">
          <PanelHeader
            id={headingId}
            title={showChooser ? 'Who do you want to ask?' : <AgentSwitcher agent={hint} headingId={headingId} onSwitch={onChoose} othersUnread={othersUnread} />}
            actions={(
              <>
                {showChooser && chosen && (
                  <IconButton icon={<ArrowLeft />} label={`Back to ${hint?.name ?? 'the conversation'}`} tooltipPosition="bottom" onClick={() => onAgent(chosen)} />
                )}
                {!showChooser && chosen && (
                  <IconButton icon={<Search />} label="Search this conversation" tooltipPosition="bottom" active={searching} onClick={() => setSearchFor(searching ? null : chosen)} />
                )}
                {!showChooser && chosen && (
                  <IconButton
                    icon={<Maximize2 />}
                    // On a phone the sheet already fills the screen.
                    className="max-sm:hidden"
                    label="Open full chat"
                    tooltipPosition="bottom"
                    onClick={() => { onClose(); router.push(`/ai/chat?agent=${chosen}`); }}
                  />
                )}
              </>
            )}
            onClose={onClose}
          />
        </div>
      )}
    >
      {!showChooser && chosen ? (
        <ChatThread
          key={chosen}
          agentId={chosen}
          agentHint={hint}
          context={context}
          pageContext={pageContext}
          onClearContext={onClearContext}
          prefill={prefill}
          onPrefillUsed={onPrefillUsed}
          searchOpen={searching}
          onSearchOpen={() => setSearchFor(chosen)}
          onSearchClose={() => setSearchFor(null)}
          autoFocus
        />
      ) : loading && !chats ? (
        <div className="space-y-1 p-3" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-3 px-2 py-2.5">
              <div className="h-10 w-10 animate-pulse rounded-full bg-white/[0.06]" />
              <div className="flex-1 space-y-1.5">
                <div className="h-3.5 w-28 animate-pulse rounded bg-white/[0.06]" />
                <div className="h-3 w-40 animate-pulse rounded bg-white/[0.05]" />
              </div>
            </div>
          ))}
        </div>
      ) : failed && !chats ? (
        <EmptyState variant="error" title="Your chats did not load" description="Check your connection and try again." onRetry={reload} className="m-5" />
      ) : list.length === 0 ? (
        <EmptyState
          icon={<ICONS.agent />}
          title="No AI to ask yet"
          description="Once you have an assistant, or a company agent is shared with you, you can ask it here."
          className="m-5"
        />
      ) : (
        <AgentChooser chats={list} selected={agentId} context={context} onClearContext={onClearContext} onPick={onAgent} />
      )}
    </TaskPanelShell>
  );
}
