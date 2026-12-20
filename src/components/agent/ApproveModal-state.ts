import type { TaskSuggestion } from '@/lib/types';

export function approvalDefaults({ metadata, assigned_to }: Pick<TaskSuggestion, 'metadata' | 'assigned_to'>, developerId?: string) {
  const criteria = metadata?.acceptance_criteria;
  const criteriaCount = Array.isArray(criteria) ? criteria.length : 0;
  const recommended = metadata?.ai_readiness_recommendation;
  const initialMode: 'ai_ready' | 'human_only' | 'needs_spec' =
    recommended === 'ai_ready' && criteriaCount > 0
      ? 'ai_ready'
      : recommended === 'human_only' ? 'human_only' : 'needs_spec';
  return {
    criteriaCount,
    initialMode,
    initialAssignee: assigned_to || (initialMode === 'ai_ready' ? (developerId ?? '') : ''),
  };
}
