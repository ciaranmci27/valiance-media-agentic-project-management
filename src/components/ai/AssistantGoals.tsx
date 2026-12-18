'use client';

import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { AI_GOALS, type AiGoal } from '@/lib/setup/assistant-onboarding';

const CHOICES = {
  mine: { label: 'My assistant', description: 'Ask about my work in PM.' },
  team: { label: 'Assistants for my team', description: 'Try mine first, then choose who gets one.' },
  company: { label: 'Company agents', description: 'Give a shared agent a job and an owner.' },
};

export function AssistantGoals({ value, onChange }: { value: AiGoal[]; onChange: (goals: AiGoal[]) => void }) {
  return (
    <fieldset className="grid gap-3 lg:grid-cols-3">
      <legend className="sr-only">What would you like to set up?</legend>
      {AI_GOALS.map((goal) => (
        <Checkbox key={goal} {...CHOICES[goal]} checked={value.includes(goal)}
          onChange={(on) => onChange(on ? [...value, goal] : value.filter((id) => id !== goal))} />
      ))}
    </fieldset>
  );
}
