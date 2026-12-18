import { SWITCH_WORDS, type AssistantSwitch } from '@/lib/assistant';
import type { FeatureMode } from '@/lib/assistant-management';

const ORDER: Record<FeatureMode, number> = { off: 0, ask: 1, allow: 2 };

export function opensAccess(before: FeatureMode, after: FeatureMode) {
  return ORDER[after] > ORDER[before];
}

export function accessImpact(setting: AssistantSwitch, includes: AssistantSwitch[] = []) {
  return [...new Set([setting, ...includes])].map((key) => {
    const words = SWITCH_WORDS[key];
    return `“${words.label}” ${words.help}`;
  }).join(' ');
}
