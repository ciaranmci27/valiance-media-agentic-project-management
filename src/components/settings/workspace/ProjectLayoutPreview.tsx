'use client';

import { useState } from 'react';
import { Monitor, Smartphone } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { Select } from '@/components/ui/inputs/Select';
import { SubNav } from '@/components/ui/Tabs';
import type { WorkspaceDefaults } from '@/lib/project-experience';

const sample = [
  { title: 'Review copy', section: 'Content', status: 'In progress', date: 'May 6', owner: 'You', tag: 'Editorial', priority: 'High', updated: '5 min ago' },
  { title: 'Choose cover', section: 'Design', status: 'To do', date: 'May 8', owner: 'Ari', tag: 'Artwork', priority: 'Medium', updated: '1 hour ago' },
  { title: 'Book printer', section: 'No section', status: 'To do', date: 'No date', owner: 'Unassigned', tag: 'Print', priority: 'Low', updated: 'Yesterday' },
  { title: 'Approve brief', section: 'Content', status: 'Done', date: 'Apr 5', owner: 'You', tag: 'Editorial', priority: 'High', updated: 'Apr 5' },
];

export function ProjectLayoutPreview({ defaults }: { defaults: WorkspaceDefaults }) {
  const [device, setDevice] = useState<'desktop' | 'phone'>('desktop');
  const [viewer, setViewer] = useState('member');
  const phone = device === 'phone';
  return (
    <div className="min-w-0 space-y-3 rounded-xl bg-white/[0.03] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-zinc-100">Sample project</p>
        <SubNav label="Preview device" active={device} onChange={setDevice} items={[
          { key: 'desktop', label: 'Desktop' }, { key: 'phone', label: 'Phone' },
        ]} />
      </div>
      <Select size="sm" ariaLabel="Sample access" value={viewer} onChange={setViewer} options={[
        { value: 'member', label: 'Team member' },
        { value: 'restricted', label: 'Restricted to assigned tasks' },
        { value: 'empty', label: 'No matching tasks' },
      ]} />
      <div className={phone ? 'mx-auto max-w-xs' : ''}>
        <SampleTasks defaults={defaults} viewer={viewer} phone={phone} />
      </div>
      <p className="text-xs text-zinc-400">
        {defaults.assignMe ? 'New tasks suggest you where allowed.' : 'No automatic assignment.'}
        {' '}{defaults.pins ? 'Personal pins can change where a project opens.' : 'Personal pins are ignored.'}
      </p>
    </div>
  );
}

/** All examples are fictional. Previewing access never loads another member's work. */
export function SampleTasks({ defaults, viewer, phone }: { defaults: WorkspaceDefaults; viewer: string; phone: boolean }) {
  const { layout, group, scope, landing, foldDone } = defaults;
  const board = layout === 'board';
  const calendar = layout === 'calendar';
  const tasks = sample.filter(task => viewer !== 'empty' && (task.owner === 'You' || (viewer === 'member' && scope === 'everyone')));
  const by = layout === 'timeline' ? 'section' : calendar ? 'date' : board ? 'status' : group;
  const groups = [...new Set(tasks.map(task => task[by]))];
  const Device = phone ? Smartphone : Monitor;
  return (
    <div className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-3 text-xs">
      <div className="flex items-center gap-2 font-medium text-zinc-100">
        <Device size={14} aria-hidden="true" /> Spring catalog
      </div>
      <p className="mt-1 text-zinc-400">
        {landing === 'overview' ? 'Overview first · ' : ''}Tasks · {layout === 'timeline' ? 'Timeline' : board ? 'Board' : calendar ? 'Calendar' : 'List'} · {scope === 'mine' ? 'Mine' : 'Everyone'}
      </p>
      {!tasks.length ? (
        <EmptyState variant="filtered" compact title="No matching tasks" description="Try another sample member." />
      ) : (
        <div className={`mt-3 grid gap-2 ${board && !phone ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {groups.map(label => {
            const rows = tasks.filter(task => task[by] === label);
            const folded = rows.filter(task => layout !== 'timeline' && !calendar && foldDone && task.status === 'Done');
            return (
              <div key={label} className="min-w-0 space-y-1.5">
                <p className="font-medium text-zinc-300">{label}</p>
                {rows.filter(task => !folded.includes(task)).map(task => (
                  <div key={task.title} className="rounded-lg bg-white/[0.05] px-2.5 py-2">
                    <p className="font-medium text-zinc-100">{task.title}</p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-400">
                      {[task.owner, !calendar && task.date, by !== 'status' && task.status, board && defaults.showSection && task.section,
                        board && defaults.showTags && task.tag, layout === 'list' && defaults.priority && task.priority,
                        layout === 'list' && defaults.updated && task.updated].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                ))}
                {folded.length > 0 && <p className="text-zinc-400">{folded.length} completed task folded</p>}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
