'use client';

import type { ReactNode } from 'react';
import { AlertTriangle, CalendarClock, Layers, MessageSquarePlus, Plus, X } from 'lucide-react';
import type { AppChatContext, AppChatRef, AppChatRefItem, AppChatRefKind } from '@/lib/chat/app-chat';
import { PROJECT_SECTION_LABEL } from '@/lib/project-sections';
import type { SlashAction } from '@/lib/chat/compose';
import { ICONS } from '@/lib/icons';
import { Avatar } from '@/components/ui/Avatar';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { Tooltip } from '@/components/ui/Tooltip';

/**
 * The composer's pickers and chips: what a message points at.
 * - RefPicker: the @ list (Tasks, Projects, Sections, People), recent ones
 *   before typing; driven from the textarea (combobox: the focus stays in the
 *   box, Up and Down move, Enter picks, Escape closes).
 * - SlashList: the / quick actions, in the same surface.
 * - RefChip: one thing the next message is about, in the box, with x (the
 *   open email or meeting too, by its subject); a suggestion (the page on screen) is dashed with "Add".
 */

const KIND_WORDS: Record<AppChatRefKind, { group: string; one: string }> = {
  task: { group: 'Tasks', one: 'Task' },
  project: { group: 'Projects', one: 'Project' },
  initiative: { group: PROJECT_SECTION_LABEL.plural, one: PROJECT_SECTION_LABEL.singular },
  person: { group: 'People', one: 'Person' },
};

export const refKindWord = (kind: AppChatRefKind) => KIND_WORDS[kind].one;

/** The icon for a kind of record, the same one the app uses for it everywhere. */
export function RefIcon({ kind, meeting = false, size = 12, className = '' }: { kind: AppChatRefKind | AppChatContext['kind']; meeting?: boolean; size?: number; className?: string }) {
  const Icon = kind === 'inbox' ? (meeting ? ICONS.meeting : ICONS.email) : kind === 'task' ? ICONS.task : kind === 'project' ? ICONS.project : kind === 'initiative' ? Layers : ICONS.contact;
  return <Icon size={size} aria-hidden="true" className={`flex-shrink-0 ${className}`} />;
}

const CHIP = 'inline-flex max-w-full items-center gap-1.5 rounded-md py-0.5 pl-1.5 text-xs font-medium ring-1 ring-inset';

export function RefChip({ item, agentName, onRemove }: { item: AppChatRef | (AppChatContext & { agent_can_open: boolean }); agentName: string | null; onRemove?: () => void }) {
  const blocked = !item.agent_can_open;
  return (
    <span className={`${CHIP} bg-white/[0.04] text-zinc-300 ring-white/[0.07] ${onRemove ? 'pr-0.5' : 'pr-1.5'}`}>
      {blocked ? (
        <Tooltip content={`${agentName ?? 'This agent'} can't open this`}>
          <span className="inline-flex" tabIndex={0} aria-label={`${agentName ?? 'This agent'} can't open this`}>
            <AlertTriangle size={12} aria-hidden="true" className="flex-shrink-0 text-amber-300" />
          </span>
        </Tooltip>
      ) : (
        <RefIcon kind={item.kind} meeting={'meeting' in item && item.meeting} className="text-zinc-400" />
      )}
      <span className="max-w-[14rem] truncate">{item.name}</span>
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={`Remove ${item.name}`} className="relative rounded p-0.5 after:absolute after:-inset-2 pointer-coarse:after:-inset-y-3.5 pointer-coarse:after:-left-5 text-zinc-500 hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
          <X size={12} aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

/** The page on screen, offered: dashed, "Add". */
export function SuggestedChip({ item, onAdd }: { item: AppChatRef; onAdd: () => void }) {
  return (
    <button
      type="button"
      onClick={onAdd}
      aria-label={`Add ${item.name} to your message`}
      className={`${CHIP} border border-dashed border-white/[0.14] bg-transparent pr-1.5 text-zinc-400 ring-transparent transition-colors hover:border-white/[0.24] hover:text-zinc-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500`}
    >
      <RefIcon kind={item.kind} />
      <span className="max-w-[12rem] truncate">{item.name}</span>
      <span className="inline-flex items-center gap-0.5 text-brand-300"><Plus size={11} aria-hidden="true" />Add</span>
    </button>
  );
}

const OPTION = 'flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm';

/** The @ list. Options carry ids `${listId}-<index>`, for aria-activedescendant on the box. */
export function RefPicker({ listId, items, loading, query, active, full, agentName, onPick, onHover }: {
  listId: string;
  items: AppChatRefItem[];
  loading: boolean;
  query: string;
  active: number;
  /** Five already: nothing more can be added. */
  full: boolean;
  agentName: string | null;
  onPick: (item: AppChatRefItem) => void;
  onHover: (index: number) => void;
}) {
  if (full) return <p className="px-3 py-2.5 text-xs text-zinc-400">Up to 5 per message. Remove one to add another.</p>;
  if (!items.length) {
    return loading
      ? <div className="space-y-2 p-3" aria-hidden="true">{[0, 1, 2].map((i) => <div key={i} className="h-6 animate-pulse rounded bg-white/[0.05]" />)}</div>
      : <p className="px-3 py-2.5 text-xs text-zinc-400">{query ? `Nothing called "${query}" that you can open` : `Type to find a task, project, ${PROJECT_SECTION_LABEL.lower} or person`}</p>;
  }
  const groups: { kind: AppChatRefKind; rows: { item: AppChatRefItem; index: number }[] }[] = [];
  items.forEach((item, index) => {
    const group = groups.find((g) => g.kind === item.kind) ?? groups[groups.push({ kind: item.kind, rows: [] }) - 1];
    group.rows.push({ item, index });
  });
  return (
    <div id={listId} role="listbox" aria-label="Things to mention" className="p-1.5">
      {!query && <GroupLabel className="px-2 pb-1 pt-1">Recent</GroupLabel>}
      {groups.map((group) => (
        <div key={group.kind} role="group" aria-label={KIND_WORDS[group.kind].group} className="pb-1">
          {query && <GroupLabel className="px-2 pb-1 pt-1.5">{KIND_WORDS[group.kind].group}</GroupLabel>}
          {group.rows.map(({ item, index }) => (
            <div
              key={`${item.kind}:${item.id}`}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              onMouseDown={(event) => { event.preventDefault(); onPick(item); }}
              onMouseMove={() => onHover(index)}
              className={`${OPTION} ${index === active ? 'bg-white/[0.07] text-white' : 'text-zinc-200'}`}
            >
              {item.kind === 'person'
                ? <Avatar name={item.name} src={item.avatar ?? undefined} id={item.id} size="xs" />
                : <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded bg-white/[0.05] text-zinc-400"><RefIcon kind={item.kind} /></span>}
              <span className="min-w-0 flex-1">
                <span className="block truncate">{item.name}</span>
                {item.meta && <span className="block truncate text-[11px] text-zinc-500">{item.meta}</span>}
              </span>
              {item.agent_can_open === false && (
                <span className="inline-flex flex-shrink-0 items-center gap-1 text-[11px] text-amber-300">
                  <AlertTriangle size={11} aria-hidden="true" />
                  <span>{agentName ? `${agentName} can't open` : "Can't open"}</span>
                </span>
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

const SLASH_ICONS: Record<SlashAction['id'], ReactNode> = {
  summarize: <ICONS.ai size={13} aria-hidden="true" />,
  create_task: <ICONS.task size={13} aria-hidden="true" />,
  reminder: <CalendarClock size={13} aria-hidden="true" />,
  next: <ICONS.needsYou size={13} aria-hidden="true" />,
  new_topic: <MessageSquarePlus size={13} aria-hidden="true" />,
};

export function SlashList({ listId, actions, active, onPick, onHover }: {
  listId: string;
  actions: SlashAction[];
  active: number;
  onPick: (action: SlashAction) => void;
  onHover: (index: number) => void;
}) {
  if (!actions.length) return <p className="px-3 py-2.5 text-xs text-zinc-400">No quick action by that name</p>;
  return (
    <div id={listId} role="listbox" aria-label="Quick actions" className="p-1.5">
      <GroupLabel className="px-2 pb-1 pt-1">Quick actions</GroupLabel>
      {actions.map((action, index) => (
        <div
          key={action.id}
          id={`${listId}-${index}`}
          role="option"
          aria-selected={index === active}
          onMouseDown={(event) => { event.preventDefault(); onPick(action); }}
          onMouseMove={() => onHover(index)}
          className={`${OPTION} ${index === active ? 'bg-white/[0.07] text-white' : 'text-zinc-200'}`}
        >
          <span className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded bg-white/[0.05] text-zinc-400">{SLASH_ICONS[action.id]}</span>
          <span className="min-w-0 flex-1 truncate">{action.label}</span>
        </div>
      ))}
    </div>
  );
}
