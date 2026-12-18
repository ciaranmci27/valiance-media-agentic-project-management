'use client';

import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { canAccessProject, hasPermission, isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { appChatUnreadRead, myAssistantRead } from '@/lib/reads';
import { openAsk, type OpenAskDetail } from '@/lib/chat/app-chat-client';
import { ICONS } from '@/lib/icons';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { Tooltip } from '@/components/ui/Tooltip';
import { PanelRight } from 'lucide-react';

type Project = { id: string; name: string };

export function canAskOnProject(access: AccessContext | null | undefined, projectId: string, invoice: boolean) {
  return !!access && access.role !== 'agent' && isModuleEnabled(access, 'agents') && canAccessProject(access, projectId)
    && (!invoice || (isModuleEnabled(access, 'time') && hasPermission(access, 'invoices.read')));
}

export function projectQuestion(agentId: string, project: Project, actions: string[], number?: string): OpenAskDetail | null {
  if (!actions.includes('projects.read')) return null;
  // Keep the question editable. No PDF, customer details or amounts are attached.
  if (number !== undefined && (!actions.includes('invoices.read') || !/^[\p{L}\p{N}._/#-]{1,80}$/u.test(number))) return null;
  return {
    agentId, context: { kind: 'project', id: project.id, name: project.name },
    text: number ? `What is the status of invoice ${number}?` : 'Summarize this project for me.',
  };
}

/** One shared assistant read per panel, never a read per invoice. */
export function useAskAboutProject(project: Project | null | undefined, invoice = false) {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const allowed = !isDemoMode && !!teamMemberId && !!project && canAskOnProject(access, project.id, invoice);
  const { data, failed } = useRead(allowed ? myAssistantRead(false) : null);
  const assistant = allowed && !failed && data?.enabled && data.agents_on && data.assistant?.state === 'working' ? data.assistant : null;
  return (number?: string): RowAction[] => {
    if (!assistant || !project || (invoice && !number)) return [];
    const question = projectQuestion(assistant.id, project, data?.capabilities?.actions ?? [], number);
    if (!question) return [];
    const Icon = ICONS.ai;
    return [{ label: 'Ask my assistant', icon: <Icon size={14} />, onClick: () => openAsk(question) }];
  };
}

/**
 * "Ask AI" on a task's menu (board cards, list rows, the task panel): opens
 * the Ask panel on the agent chooser with the task as the chip, so the
 * person picks who to ask and they talk about it. Only for someone with an
 * agent to message (the Ask button's own read, shared from the cache).
 */
export function useAskAiAction(task: { id: string; title: string }): RowAction[] {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const allowed = !!teamMemberId && !!access && access.role !== 'agent' && isModuleEnabled(access, 'agents') && !isDemoMode;
  const { data } = useRead(allowed ? appChatUnreadRead(false) : null);
  if (!allowed || !data?.available) return [];
  const Icon = ICONS.ai;
  return [{
    label: 'Ask AI',
    icon: <Icon size={14} />,
    onClick: () => openAsk({ choose: true, context: { kind: 'task', id: task.id, name: task.title } }),
  }];
}

/**
 * The row menu for a task row that has none of its own (My Tasks, its
 * subtask trays): Open and Ask AI. Nothing when there is no agent to ask.
 * Shown on hover from sm up (always on phones), like the board card's.
 */
export function AskAiRowMenu({ task, onOpen, className = '' }: { task: { id: string; title: string }; onOpen?: () => void; className?: string }) {
  const askAi = useAskAiAction(task);
  if (askAi.length === 0) return null;
  return (
    <RowActionsMenu
      label={`Actions for ${task.title}`}
      actions={[...(onOpen ? [{ label: 'Open', icon: <PanelRight size={14} />, onClick: onOpen }] : []), ...askAi]}
      triggerClassName={`sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100 aria-expanded:opacity-100 ${className}`}
    />
  );
}

/** Ask AI as a quiet icon among a row's hover actions (the task panel's subtask rows). */
export function AskAiIconButton({ task, className }: { task: { id: string; title: string }; className: string }) {
  const [action] = useAskAiAction(task);
  if (!action) return null;
  const Icon = ICONS.ai;
  return (
    <Tooltip content="Ask AI">
      <button type="button" onClick={action.onClick} aria-label={`Ask AI about "${task.title}"`} className={`${className} hover:text-brand-300`}>
        <Icon size={13} aria-hidden="true" />
      </button>
    </Tooltip>
  );
}
