'use client';

import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { Select } from '@/components/ui/inputs/Select';
import type { WorkspaceDefaults } from '@/lib/project-experience';
import { optionChanges } from './project-defaults';

export function ProjectDefaultOptions({ defaults, saved, blocked, change }: {
  defaults: WorkspaceDefaults;
  saved: WorkspaceDefaults;
  blocked: boolean;
  change: (patch: Partial<WorkspaceDefaults>) => void;
}) {
  const changes = optionChanges(saved, defaults);
  return (
    <details>
      <summary className="cursor-pointer rounded-lg py-2 text-sm font-medium text-zinc-200 focus-visible:ring-2 focus-visible:ring-brand-500">
        Customize layout and task defaults
        {changes.length > 0 && (
          <span className="mt-1 block text-xs font-normal leading-relaxed text-zinc-400">
            Unsaved · {changes.join(' · ')}
          </span>
        )}
      </summary>
      <div className="space-y-4 pb-3 pt-2">
        <div className="grid grid-cols-1 gap-3 @sm:grid-cols-2">
          <Select size="sm" label="Open on" value={defaults.landing} disabled={blocked}
            options={[{ value: 'overview', label: 'Overview' }, { value: 'tasks', label: 'Tasks' }]}
            onChange={landing => change({ landing: landing as WorkspaceDefaults['landing'] })} />
          <Select size="sm" label="Task layout" value={defaults.layout} disabled={blocked}
            options={[{ value: 'board', label: 'Board' }, { value: 'list', label: 'List' }, { value: 'calendar', label: 'Calendar' }, { value: 'timeline', label: 'Timeline' }]}
            onChange={layout => change({ layout: layout as WorkspaceDefaults['layout'] })} />
          <Select size="sm" label="Starting task filter" value={defaults.scope} disabled={blocked}
            options={[{ value: 'everyone', label: 'Everyone' }, { value: 'mine', label: 'My tasks' }]}
            helperText={defaults.scope === 'mine' ? 'Each person sees their own assigned tasks first.' : 'Includes unassigned tasks where access allows.'}
            onChange={scope => change({ scope: scope as WorkspaceDefaults['scope'] })} />
          {defaults.layout === 'list' && (
            <Select size="sm" label="Group list by" value={defaults.group} disabled={blocked}
              options={[{ value: 'section', label: 'Section' }, { value: 'status', label: 'Status' }]}
              onChange={group => change({ group: group as WorkspaceDefaults['group'] })} />
          )}
        </div>
        <div className="grid grid-cols-1 gap-3 @sm:grid-cols-2">
          {defaults.layout === 'list' && <>
            <Checkbox size="sm" label="Priority column" checked={defaults.priority} disabled={blocked} onChange={priority => change({ priority })} />
            <Checkbox size="sm" label="Updated column" checked={defaults.updated} disabled={blocked} onChange={updated => change({ updated })} />
          </>}
          {defaults.layout === 'board' && <>
            <Checkbox size="sm" label="Tags on cards" checked={defaults.showTags} disabled={blocked} onChange={showTags => change({ showTags })} />
            <Checkbox size="sm" label="Section on cards" checked={defaults.showSection} disabled={blocked} onChange={showSection => change({ showSection })} />
          </>}
          {defaults.layout !== 'calendar' && defaults.layout !== 'timeline' && (
            <Checkbox size="sm" label={defaults.layout === 'board' ? 'Fold older done tasks' : 'Fold completed tasks'} checked={defaults.foldDone} disabled={blocked} onChange={foldDone => change({ foldDone })} />
          )}
          <Checkbox size="sm" label="Allow personal pins" description="People can choose their own starting view." checked={defaults.pins} disabled={blocked} onChange={pins => change({ pins })} />
          <Checkbox size="sm" label="Suggest the creator as assignee" checked={defaults.assignMe} disabled={blocked} onChange={assignMe => change({ assignMe })} />
        </div>
      </div>
    </details>
  );
}
