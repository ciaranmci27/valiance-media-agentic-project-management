'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Maximize2 } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { isModuleEnabled } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { appChatsRead } from '@/lib/reads';
import type { AppChatContext } from '@/lib/chat/app-chat';
import { OPEN_ASK_EVENT, type OpenAskDetail } from '@/lib/chat/app-chat-client';
import { isAskShortcut } from '@/lib/chat/app-chat';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { IconButton } from '@/components/ui/IconButton';
import { EmptyState } from '@/components/ui/EmptyState';
import { ICONS } from '@/lib/icons';
import { AgentPicker } from './AgentPicker';
import { ChatThread } from './ChatThread';

/** The agent last talked to in the panel, per browser (a convenience: never required). */
const LAST_AGENT_KEY = 'pm.ask.agent';
export const readLast = () => { try { return window.localStorage.getItem(LAST_AGENT_KEY); } catch { return null; } };
const writeLast = (id: string) => { try { window.localStorage.setItem(LAST_AGENT_KEY, id); } catch { /* private mode */ } };

/** A Mac (Cmd+J) or not (Alt+J). */
export const isMacPlatform = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Whether the Ask panel is open, for the Ask button's unread dot. */
export const ASK_STATE_EVENT = 'pm:ask-state';

/**
 * The Ask panel: in-app chat over whatever page is open, the one side panel
 * (TaskPanelShell, full screen under 640px). Opened by the sidebar's Ask
 * button, Cmd+J (Alt+J off a Mac), or "Ask about this task" (openAsk). The title is
 * the agent picker; opened from a task or project it carries "About: <name>"
 * (removable) with the next message. "Open full chat" goes to AI > Chats.
 * Mounted once in the app shell.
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
  const [context, setContext] = useState<AppChatContext | null>(null);

  /** What the page on screen is about: the open task, else the project. */
  const routeContext = useCallback((): AppChatContext | null => {
    const taskId = searchParams.get('task') ?? pathname.match(/^\/projects\/[^/]+\/tasks\/([0-9a-f-]{36})/i)?.[1] ?? null;
    if (taskId) {
      const task = allTasks.find((t) => t.id === taskId);
      if (task) return { kind: 'task', id: task.id, name: task.title, path: `/projects/${task.project_id}/tasks/${task.id}` };
    }
    const projectId = pathname.match(/^\/projects\/([0-9a-f-]{36})/i)?.[1] ?? null;
    const project = projectId ? getProject(projectId) : null;
    return project ? { kind: 'project', id: project.id, name: project.name, path: `/projects/${project.id}` } : null;
  }, [pathname, searchParams, allTasks, getProject]);

  const show = useCallback((detail: OpenAskDetail = {}) => {
    if (!enabled) return;
    const given = detail.context;
    setContext(given === null ? null : given
      ? { ...given, path: given.kind === 'task' ? '' : `/projects/${given.id}` }
      : routeContext());
    if (detail.agentId) { setAgentId(detail.agentId); writeLast(detail.agentId); }
    setOpen(true);
  }, [enabled, routeContext]);

  useEffect(() => {
    const onOpen = (event: Event) => show((event as CustomEvent<OpenAskDetail>).detail ?? {});
    const onKey = (event: KeyboardEvent) => {
      if (!isAskShortcut(event, isMacPlatform())) return;
      if (!enabled || pathname.startsWith('/ai/chat')) return;
      event.preventDefault();
      if (open) setOpen(false);
      else show();
    };
    window.addEventListener(OPEN_ASK_EVENT, onOpen);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener(OPEN_ASK_EVENT, onOpen); window.removeEventListener('keydown', onKey); };
  }, [show, enabled, open, pathname]);

  useEffect(() => { window.dispatchEvent(new CustomEvent(ASK_STATE_EVENT, { detail: { open } })); }, [open]);

  if (!open) return null;
  return <AskPanel agentId={agentId} onAgent={(id) => { setAgentId(id); writeLast(id); }} context={context} onClearContext={() => setContext(null)} onClose={() => setOpen(false)} />;
}

function AskPanel({ agentId, onAgent, context, onClearContext, onClose }: {
  agentId: string | null;
  onAgent: (id: string) => void;
  context: AppChatContext | null;
  onClearContext: () => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const { data: chats, loading, failed, reload } = useRead(appChatsRead(false));
  const list = useMemo(() => chats ?? [], [chats]);
  // The agent asked for, else the last one talked to here, else the first (your assistant).
  // Before the list arrives, the asked-for or last one opens at once (its thread reads on its own).
  const chosen = useMemo(() => {
    const last = readLast();
    if (!chats) return agentId ?? last;
    const ids = list.map((chat) => chat.agent.id);
    if (agentId && ids.includes(agentId)) return agentId;
    if (last && ids.includes(last)) return last;
    return ids[0] ?? null;
  }, [agentId, list, chats]);
  const hint = list.find((chat) => chat.agent.id === chosen)?.agent ?? null;
  const headingId = 'ask-panel-title';

  return (
    <TaskPanelShell
      labelledBy={headingId}
      onClose={onClose}
      header={(
        <div className="border-b border-white/[0.06]">
          <PanelHeader
            title={<AgentPicker chats={list} agentId={chosen} onPick={onAgent} headingId={headingId} />}
            actions={chosen ? (
              <IconButton
                icon={<Maximize2 />}
                label="Open full chat"
                tooltipPosition="bottom"
                onClick={() => { onClose(); router.push(`/ai/chat?agent=${chosen}`); }}
              />
            ) : null}
            onClose={onClose}
          />
        </div>
      )}
    >
      {chosen ? (
        <ChatThread key={chosen} agentId={chosen} agentHint={hint} context={context} onClearContext={onClearContext} autoFocus />
      ) : loading ? (
        <div className="space-y-3 p-5" aria-hidden="true">
          <div className="h-10 w-2/3 animate-pulse rounded-2xl bg-white/[0.05]" />
          <div className="ml-auto h-8 w-1/2 animate-pulse rounded-2xl bg-white/[0.05]" />
        </div>
      ) : failed ? (
        <EmptyState variant="error" title="Your chats did not load" description="Check your connection and try again." onRetry={reload} className="m-5" />
      ) : (
        <EmptyState
          icon={<ICONS.agent />}
          title="No AI to ask yet"
          description="Once you have an assistant, or a company agent is shared with you, you can ask it here."
          className="m-5"
        />
      )}
    </TaskPanelShell>
  );
}
