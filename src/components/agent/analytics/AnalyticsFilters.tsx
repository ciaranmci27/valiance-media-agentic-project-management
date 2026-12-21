'use client';

import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { FilterButton, FilterOption, FilterSection } from '@/components/ui/FilterButton';
import { Select } from '@/components/ui/Select';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { matchingOptions, reportFilterGroups, sectionSelected, toggleSection, type ReportFilterAgent } from '@/lib/agent-report-filters';
import { PRESET_OPTIONS, type RangePreset } from '@/lib/agent-range';

/**
 * The Analytics report's filters, for its card header (DESIGN.md Rules 3 and
 * 17): one FilterButton for agents and projects, counting what is on, and a
 * small date range Select (with two dates when Custom is picked). Every
 * figure in the report follows them. Pure presentation over the view's state.
 */

interface Option { id: string; name: string }

/** Past this many options a section gets a search box. */
const SEARCH_FROM = 10;

function OptionSection({ label, noun, options, selected, onChange, grouped }: {
  grouped?: boolean;
  label: string;
  noun: string;
  options: Option[];
  selected: Set<string>;
  onChange: (next: Set<string>) => void;
}) {
  const [q, setQ] = useState('');
  const searchable = options.length > SEARCH_FROM;
  const visible = useMemo(() => matchingOptions(options, searchable ? q : ''), [options, q, searchable]);
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    onChange(next);
  };
  return (
    <FilterSection label={label}>
      {grouped && options.length > 1 && (
        <FilterOption selected={sectionSelected(options, selected)} onToggle={() => onChange(toggleSection(options, selected))}>
          Only {noun} ({options.length})
        </FilterOption>
      )}
      {searchable && (
        <TextInput type="search" size="sm" aria-label={`Search ${noun}`} placeholder={`Search ${noun}`} value={q} onChange={setQ}
          leftIcon={Search} clearable className="w-full" />
      )}
      {visible.length === 0 ? (
        <p className="text-xs text-zinc-500">{options.length === 0 ? `No ${noun} yet` : 'Nothing matches'}</p>
      ) : (
        <div className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto">
          {visible.map((o) => (
            <FilterOption key={o.id} selected={selected.has(o.id)} onToggle={() => toggle(o.id)}>
              <span>{o.name}</span>
            </FilterOption>
          ))}
        </div>
      )}
    </FilterSection>
  );
}

export function AnalyticsFilters({
  preset, onPreset, customStart, customEnd, onCustomStart, onCustomEnd, todayKey,
  projects, selectedProjectIds, onProjects, agents, selectedAgentIds, onAgents,
}: {
  preset: RangePreset;
  onPreset: (preset: RangePreset) => void;
  customStart: string;
  customEnd: string;
  onCustomStart: (v: string) => void;
  onCustomEnd: (v: string) => void;
  todayKey: string;
  projects: Option[];
  selectedProjectIds: Set<string>;
  onProjects: (next: Set<string>) => void;
  agents: ReportFilterAgent[];
  selectedAgentIds: Set<string>;
  onAgents: (next: Set<string>) => void;
}) {
  const groups = useMemo(() => reportFilterGroups(agents), [agents]);
  const unavailable = selectedAgentIds.size > agents.filter(agent => selectedAgentIds.has(agent.id)).length;
  const active = selectedAgentIds.size + selectedProjectIds.size;
  return (
    <>
      <div className="flex max-w-full flex-wrap items-center gap-2">
        <FilterButton size="sm" focusPanel activeCount={active} onClear={() => { onAgents(new Set()); onProjects(new Set()); }} title="Show only">
          {unavailable && (
            <p className="text-xs text-zinc-400">Some selected agents are unavailable. Clear all or choose a new group.</p>
          )}
          {groups.map(group => (
            <OptionSection key={group.label} {...group} grouped={groups.length > 1}
              selected={selectedAgentIds} onChange={onAgents} />
          ))}
          <OptionSection label="Projects" noun="projects" options={projects} selected={selectedProjectIds} onChange={onProjects} />
        </FilterButton>
        <Select size="sm" ariaLabel="Date range" className="min-w-32" value={preset} onChange={(v) => onPreset(v as RangePreset)}
          options={PRESET_OPTIONS.map((o) => ({ value: o.value, label: o.label }))} />
      </div>
      {preset === 'custom' && (
        <div className="grid w-full min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2 sm:w-74">
          <DateInput ariaLabel="Start date" placeholder="Start date" value={customStart} onChange={onCustomStart} size="sm" className="min-w-0"
            maxDate={customEnd && customEnd < todayKey ? customEnd : todayKey} clearable />
          <DateInput ariaLabel="End date" placeholder="End date" value={customEnd} onChange={onCustomEnd} size="sm" className="min-w-0"
            minDate={customStart || undefined} maxDate={todayKey} clearable />
        </div>
      )}
    </>
  );
}
