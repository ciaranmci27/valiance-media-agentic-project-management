'use client';

import { CalendarDays, ChartNoAxesGantt, Columns3, List, PanelsTopLeft } from 'lucide-react';
import { changeLayout, sameDefaults } from './project-defaults';
import { RadioGroup } from '@/components/ui/inputs/RadioGroup';
import { compatibility, presets, type WorkspaceDefaults } from '@/lib/project-experience';

export const layoutChoices = {
  current: { label: 'Keep current behavior', icon: PanelsTopLeft, defaults: compatibility },
  board: { label: 'Board by status', icon: Columns3, defaults: presets.board },
  list: { label: 'List by section', icon: List, defaults: presets.list },
  timeline: { label: 'Timeline by section', icon: ChartNoAxesGantt, defaults: presets.timeline },
  calendar: { label: 'Calendar first', icon: CalendarDays, defaults: presets.calendar },
};

export type LayoutChoice = keyof typeof layoutChoices;

export function ProjectLayoutChoices({ value, onChange, disabled, setup = false }: {
  value: WorkspaceDefaults;
  onChange: (choice: LayoutChoice) => void;
  disabled: boolean;
  setup?: boolean;
}) {
  const choices = (Object.keys(layoutChoices) as LayoutChoice[]).filter(key => setup || key !== 'current');
  return (
    <RadioGroup
      label={setup ? 'How should projects open?' : 'Layout presets'}
      description={setup
        ? 'A layout opens Tasks with everyone’s visible work. Keep current behavior to open Overview first.'
        : 'Each preset opens Tasks and shows everyone’s work. Adjust individual settings below.'}
      orientation="horizontal"
      value={choices.find(key => sameDefaults(value, setup ? layoutChoices[key].defaults : changeLayout(value, layoutChoices[key].defaults))) ?? ''}
      onChange={choice => { if (choice) onChange(choice); }}
      options={choices.map(key => {
        const { icon: Icon, label } = layoutChoices[key];
        return { value: key, label: <span className="inline-flex items-center gap-1.5"><Icon size={15} aria-hidden="true" />{label}</span> };
      })}
      disabled={disabled}
    />
  );
}
