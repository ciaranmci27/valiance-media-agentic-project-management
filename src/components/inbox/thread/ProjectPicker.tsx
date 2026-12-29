'use client';

import { Check, ChevronDown } from 'lucide-react';
import { IconButton } from '@/components/ui/IconButton';
import { Select } from '@/components/ui/inputs/Select';
import { OTHER_PROJECT } from '../inbox-badges';
import { isAgentChoice, type ThreadProject } from '@/lib/communications/inbox-types';

const Dot = ({ color }: { color?: string }) => <span className="h-2 w-2 flex-shrink-0 rounded-full bg-zinc-500" style={color ? { backgroundColor: color } : undefined} aria-hidden="true" />;

/**
 * The conversation's project, by its subject: the wrong one is the usual
 * mix-up, so it is fixed right there. One the agent picked waits on this
 * person until they keep it (the small check, or picking it again). A
 * conversation on more than one shows the first with how many more; the menu
 * manages them.
 */
export function ProjectPicker({ filed, projects, agentName, onPick, onKeep }: {
  filed: ThreadProject[];
  /** The projects this person can open. */
  projects: readonly { id: string; name: string; color?: string }[];
  agentName: string;
  /** Left out where this person only reads. */
  onPick?: (project: { id: string; name: string }) => void;
  onKeep?: (project: ThreadProject) => void;
}) {
  // A project this person cannot open comes without its name.
  const first = filed[0] ? { ...filed[0], name: filed[0].name || OTHER_PROJECT } : null;
  const color = projects.find((project) => project.id === first?.id)?.color;
  const words = first ? (
    <>
      <Dot color={color} />
      <span className="truncate">{first.name}</span>
      {filed.length > 1 && <span className="flex-shrink-0 text-zinc-400">+{filed.length - 1}<span className="sr-only"> more</span></span>}
    </>
  ) : null;
  if (!onPick) return words && <span className="flex min-w-0 max-w-full items-center gap-1.5 text-xs font-medium text-zinc-300">{words}</span>;
  // One that is archived, or closed to this person, is still what it is filed on, so the list shows it as picked.
  const choices = [...(first && !projects.some((project) => project.id === first.id) ? [{ id: first.id, name: first.name, color: undefined }] : []), ...projects];
  const toKeep = first && onKeep && isAgentChoice(first.source) ? first : null;
  return (
    <span className="-ml-1.5 flex min-w-0 max-w-full items-center">
      <Select
        ariaLabel={first ? `Project: ${first.name}` : 'Set project'}
        value={first?.id}
        onChange={(id) => {
          if (id === first?.id) { if (toKeep) onKeep?.(toKeep); return; }
          const project = choices.find((choice) => choice.id === id);
          if (project) onPick({ id: project.id, name: project.name });
        }}
        options={choices.map((project) => ({ value: project.id, label: project.name, icon: <Dot color={project.color} /> }))}
        showChevron={false}
        triggerClassName="h-7 px-1.5 hover:bg-white/[0.06]"
        className="min-w-0 max-w-full"
      >
        <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-zinc-300">
          {words ?? <span className="text-brand-300">Set project</span>}
          <ChevronDown size={12} className="flex-shrink-0 text-zinc-500" aria-hidden="true" />
        </span>
      </Select>
      {toKeep && <IconButton size="sm" icon={<Check />} label={`Keep ${toKeep.name}, ${agentName} picked it`} onClick={() => onKeep?.(toKeep)} />}
    </span>
  );
}
