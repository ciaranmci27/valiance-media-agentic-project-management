'use client';

import { useId } from 'react';
import { ChevronDown } from 'lucide-react';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import { fieldLabelClass } from '@/components/ui/inputs/_shared';
import { isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { billsClient } from '@/lib/project-billing';
import type { Project } from '@/lib/types';

export type WorkType = 'client' | 'internal';

/** Whether time on a project can be either: only while clients are invoiced and this project is billed to one. */
export const hasWorkTypes = (access: AccessContext | null | undefined, project: Project | undefined) => isModuleEnabled(access, 'billing') && billsClient(project);

const OPTIONS: Array<{ value: WorkType; label: string }> = [{ value: 'client', label: 'Billable' }, { value: 'internal', label: 'Non-billable' }];

/** The same choice as a quiet word that opens it, where the switch would crowd a phone. */
export function WorkTypeMenu({ value, onChange }: { value: WorkType; onChange: (value: WorkType) => void }) {
  const current = OPTIONS.find((option) => option.value === value)!.label;
  return (
    <RowActionsMenu
      label={`Kind of time: ${current}`}
      actions={OPTIONS.map((option) => ({ label: option.label, checked: value === option.value, oneOf: true, onClick: () => { if (value !== option.value) onChange(option.value); } }))}
      triggerClassName="inline-flex h-8 flex-shrink-0 items-center gap-1 whitespace-nowrap px-0! text-xs hover:bg-transparent!"
      icon={<>{current}<ChevronDown size={14} aria-hidden="true" /></>}
    />
  );
}

/** Billable or Non-billable, in one tap. With a label it is a field, the size of the ones beside it. */
export function WorkTypeSwitch({ value, onChange, disabled, label, description, className = '' }: {
  value: WorkType;
  onChange: (value: WorkType) => void;
  disabled?: boolean;
  label?: string;
  description?: string;
  className?: string;
}) {
  const id = useId();
  const choice = (
    <div
      className={`seg-track ${label ? 'w-full' : ''} ${className}`}
      role="group"
      aria-label={label ?? 'Kind of time'}
      aria-describedby={description ? id : undefined}
    >
      {OPTIONS.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          disabled={disabled}
          onClick={() => { if (value !== option.value) onChange(option.value); }}
          className={`seg-item flex-1 disabled:cursor-not-allowed disabled:opacity-50 ${value === option.value ? 'is-active' : ''}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
  if (!label) return choice;
  return (
    <div className="space-y-1.5">
      <span className={fieldLabelClass()}>{label}</span>
      {choice}
      {description && <p id={id} className="text-xs text-input-text-subtle">{description}</p>}
    </div>
  );
}
