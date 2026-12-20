import type { TaskSuggestion } from '@/lib/types';

/** Undefined means untouched. An empty string is an intentional removal. */
export function suggestionMetadata(meta: TaskSuggestion['metadata'], proposedFix?: string, criteriaText?: string, readiness?: string) {
  const metadata = { ...meta };
  if (proposedFix !== undefined) metadata.proposed_fix = proposedFix;
  if (criteriaText !== undefined) metadata.acceptance_criteria = criteriaText.split('\n').map(line => line.trim()).filter(Boolean);
  if (readiness) metadata.ai_readiness_recommendation = readiness;
  else if (readiness === '') delete metadata.ai_readiness_recommendation;
  return metadata;
}
