'use client';

import { isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { billsClient } from '@/lib/project-billing';
import type { Project } from '@/lib/types';

export type WorkType = 'client' | 'internal';

/** Whether time on a project can be either: only while clients are invoiced and this project is billed to one. */
export const hasWorkTypes = (access: AccessContext | null | undefined, project: Project | undefined) => isModuleEnabled(access, 'billing') && billsClient(project);

const OPTIONS: Array<{ value: WorkType; label: string }> = [{ value: 'client', label: 'Client' }, { value: 'internal', label: 'Internal' }];

/** Client or Internal, in one tap. */
export function WorkTypeSwitch({ value, onChange, disabled, className = '' }: { value: WorkType; onChange: (value: WorkType) => void; disabled?: boolean; className?: string }) {
  return (
    <div className={`seg-track ${className}`} role="group" aria-label="Kind of time">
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
}
