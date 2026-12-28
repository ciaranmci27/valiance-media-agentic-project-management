'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { FileText, Layers, Plus } from 'lucide-react';
import { PROJECT_SECTION_LABEL } from '@/lib/project-sections';
import { Button } from '@/components/ui/Button';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { Popover } from '@/components/ui/Popover';
import { MENU, MENU_ITEM } from '@/components/tasks/TaskFields';
import { FromSectionDialog } from './FromSectionDialog';
import { STARTERS } from './starters';

/** New template: blank, from a starter, or from a section that already went well. */
export function NewTemplateMenu({ projectId, onPick, size = 'md' }: { projectId?: string | null; onPick?: () => void; size?: 'sm' | 'md' }) {
  const anchor = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [fromSection, setFromSection] = useState(false);
  const project = projectId ? `project=${encodeURIComponent(projectId)}` : '';
  const href = (extra = '') => `/templates/new${extra || project ? `?${[extra, project].filter(Boolean).join('&')}` : ''}`;
  const close = () => { setOpen(false); onPick?.(); };
  return (
    <div ref={anchor} className="inline-flex">
      <Button size={size} icon={<Plus size={size === 'md' ? 16 : 14} aria-hidden="true" />} onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-haspopup="menu" aria-label="New template">New</Button>
      <Popover anchorRef={anchor} open={open} onClose={() => setOpen(false)} align="end" width={300} className={MENU} role="menu">
        <Link role="menuitem" href={href()} onClick={close} className={`${MENU_ITEM} text-zinc-200`}>
          <FileText size={15} className="flex-shrink-0 text-zinc-400" aria-hidden="true" />Blank
        </Link>
        <button role="menuitem" type="button" onClick={() => { setOpen(false); setFromSection(true); }} className={`${MENU_ITEM} text-zinc-200`}>
          <Layers size={15} className="flex-shrink-0 text-zinc-400" aria-hidden="true" />From a {PROJECT_SECTION_LABEL.lower} you have
        </button>
        <GroupLabel className="px-3 pb-1 pt-2">Starters</GroupLabel>
        {STARTERS.map((starter) => (
          <Link key={starter.id} role="menuitem" href={href(`starter=${starter.id}`)} onClick={close} className={`${MENU_ITEM} text-zinc-200`}>
            <starter.icon size={15} className="flex-shrink-0 text-brand-300" aria-hidden="true" />
            <span className="min-w-0"><span className="block truncate">{starter.label}</span><span className="block truncate text-xs text-zinc-400">{starter.hint}</span></span>
          </Link>
        ))}
      </Popover>
      {fromSection && <FromSectionDialog projectId={projectId ?? null} onClose={() => setFromSection(false)} onDone={onPick} />}
    </div>
  );
}
