'use client';

import { SwitchRow } from './BrandSection';
import { Select } from '@/components/ui/inputs/Select';
import type { WorkspaceDefaults } from '@/lib/project-experience';

export function ProjectDefaultOptions({ defaults, blocked, change }: {
  defaults: WorkspaceDefaults;
  blocked: boolean;
  change: (patch: Partial<WorkspaceDefaults>) => void;
}) {
  return (
    <div className="space-y-4">
      <div className={`grid gap-4 @sm:grid-cols-2 ${defaults.layout === 'list' ? '@4xl:grid-cols-4' : '@2xl:grid-cols-3'}`}>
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
      <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06] pt-4">
        {defaults.layout === 'list' && <>
          <SwitchRow label="Priority column" description="Show how urgent each task is." checked={defaults.priority} disabled={blocked} onChange={priority => change({ priority })} />
          <SwitchRow label="Updated column" description="Show when each task last changed." checked={defaults.updated} disabled={blocked} onChange={updated => change({ updated })} />
        </>}
        {defaults.layout === 'board' && <>
          <SwitchRow label="Tags on cards" description="Show task tags on the board." checked={defaults.showTags} disabled={blocked} onChange={showTags => change({ showTags })} />
          <SwitchRow label="Section on cards" description="Show which section each task belongs to." checked={defaults.showSection} disabled={blocked} onChange={showSection => change({ showSection })} />
        </>}
        {(defaults.layout === 'board' || defaults.layout === 'list') && (
          <SwitchRow label={defaults.layout === 'board' ? 'Fold older done tasks' : 'Fold completed tasks'}
            description="Start with these tasks collapsed. People can expand them at any time."
            checked={defaults.foldDone} disabled={blocked} onChange={foldDone => change({ foldDone })} />
        )}
        <SwitchRow label="Allow personal pins" description="Let people choose their own starting view for each project."
          checked={defaults.pins} disabled={blocked} onChange={pins => change({ pins })} />
        <SwitchRow label="Suggest the creator as assignee" description="Preselect the creator when they can be assigned to the task."
          checked={defaults.assignMe} disabled={blocked} onChange={assignMe => change({ assignMe })} />
      </ul>
    </div>
  );
}
