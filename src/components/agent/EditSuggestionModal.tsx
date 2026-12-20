'use client';

import { useState } from 'react';
import { TaskSuggestion, TASK_TYPES, TaskType } from '@/lib/types';
import Modal, { ModalAdvanced } from '@/components/ui/Modal';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { suggestionMetadata } from './EditSuggestionModal-state';
import { Select } from '@/components/ui/inputs/Select';
import { Textarea } from '@/components/ui/inputs/Textarea';

interface EditSuggestionModalProps {
  suggestion: TaskSuggestion;
  onClose: () => void;
  onSave: (updates: Partial<TaskSuggestion>) => Promise<boolean>;
}

export function EditSuggestionModal({ suggestion, onClose, onSave }: EditSuggestionModalProps) {
  // The store publishes an optimistic row before it knows whether the write succeeded.
  // Keep the opening values stable until the reviewer closes this editor.
  const [initial] = useState(() => {
    const meta = suggestion.metadata ?? {};
    return {
      title: suggestion.title,
      description: suggestion.description,
      reasoning: suggestion.reasoning,
      priority: suggestion.priority,
      effortEstimate: suggestion.effort_estimate,
      taskType: suggestion.task_type ?? null,
      proposedFix: typeof meta.proposed_fix === 'string' ? meta.proposed_fix : '',
      criteriaText: Array.isArray(meta.acceptance_criteria) ? meta.acceptance_criteria.join('\n') : '',
      readiness: typeof meta.ai_readiness_recommendation === 'string' ? meta.ai_readiness_recommendation : '',
    };
  });
  const [draft, setDraft] = useState(initial);
  const { title, description, reasoning, priority, effortEstimate, taskType, proposedFix, criteriaText, readiness } = draft;
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const dirty = (Object.keys(initial) as (keyof typeof initial)[]).some(key => draft[key] !== initial[key]);
  const guard = useDiscardGuard(dirty, onClose);

  function change<K extends keyof typeof draft>(key: K, value: typeof draft[K]) {
    setDraft(current => ({ ...current, [key]: value }));
    setFailed(false);
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !dirty || !title.trim()) return;
    setSaving(true);
    setFailed(false);
    try {
      // Leave live changes to fields the reviewer did not touch in place.
      const patch: Partial<TaskSuggestion> = {};
      if (title !== initial.title) patch.title = title;
      if (description !== initial.description) patch.description = description;
      if (reasoning !== initial.reasoning) patch.reasoning = reasoning;
      if (priority !== initial.priority) patch.priority = priority;
      if (effortEstimate !== initial.effortEstimate) patch.effort_estimate = effortEstimate;
      if (taskType !== initial.taskType) patch.task_type = taskType;
      if (proposedFix !== initial.proposedFix || criteriaText !== initial.criteriaText || readiness !== initial.readiness) {
        patch.metadata = suggestionMetadata(suggestion.metadata,
          proposedFix !== initial.proposedFix ? proposedFix : undefined,
          criteriaText !== initial.criteriaText ? criteriaText : undefined,
          readiness !== initial.readiness ? readiness : undefined);
      }
      const saved = await onSave(patch);
      if (saved) onClose();
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Modal isOpen onClose={() => { if (!saving) guard.requestClose(); }} title="Edit suggestion" size="md"
        primaryAction={{ label: saving ? 'Saving' : 'Save changes', form: 'edit-suggestion-form', busy: saving, disabled: !dirty || !title.trim() }}>
        <form id="edit-suggestion-form" onSubmit={handleSubmit}>
          <fieldset disabled={saving} className="min-w-0 space-y-4">
            <TextInput label="Title" value={title} onChange={v => change('title', v)} required
              error={!title.trim() ? 'Enter a title.' : undefined} />

            <Textarea label="Description" value={description} onChange={v => change('description', v)} rows={4} />

            <Select
              label="Priority"
              value={priority}
              onChange={v => change('priority', v as TaskSuggestion['priority'])}
              options={[
                { value: 'low', label: 'Low' },
                { value: 'medium', label: 'Medium' },
                { value: 'high', label: 'High' },
                { value: 'urgent', label: 'Urgent' },
              ]}
            />

            <ModalAdvanced defaultOpen={Boolean(reasoning || proposedFix || criteriaText || readiness || effortEstimate || taskType)}>
              <Textarea label="Reasoning" value={reasoning} onChange={v => change('reasoning', v)} rows={3} />

              <Textarea
                label="Proposed fix"
                value={proposedFix}
                onChange={v => change('proposedFix', v)}
                rows={3}
                placeholder="The one specific change to make. Appended to the task description on approval"
              />

              <Textarea
                label="Acceptance criteria (one per line)"
                value={criteriaText}
                onChange={v => change('criteriaText', v)}
                rows={4}
                placeholder={
                  'Observable behavior, one per line. These become the task criteria'
                }
              />

              <Select
                label="AI readiness recommendation"
                value={readiness}
                onChange={v => change('readiness', v)}
                options={[
                  { value: '', label: 'Unclassified' },
                  { value: 'ai_ready', label: 'AI ready' },
                  { value: 'human_only', label: 'Human' },
                  { value: 'hybrid', label: 'Hybrid (needs decomposition)' },
                ]}
              />

              <Select
                label="Effort estimate"
                value={effortEstimate ?? ''}
                onChange={v => change('effortEstimate', (v || null) as TaskSuggestion['effort_estimate'])}
                options={[
                  { value: '', label: 'None' },
                  { value: 'small', label: 'Small' },
                  { value: 'medium', label: 'Medium' },
                  { value: 'large', label: 'Large' },
                ]}
              />

              <Select
                label="Task type"
                value={taskType ?? ''}
                onChange={v => change('taskType', (v || null) as TaskType | null)}
                options={[
                  { value: '', label: 'None' },
                  ...TASK_TYPES.map((t) => ({ value: t, label: t.charAt(0).toUpperCase() + t.slice(1) })),
                ]}
              />
            </ModalAdvanced>
          </fieldset>
          {failed && (
            <p role="alert" className="sticky bottom-0 bg-surface-raised py-2 text-sm text-input-error">
              Could not save. Your edits are still here. Try again.
            </p>
          )}
        </form>
      </Modal>
      {guard.dialog}
    </>
  );
}
