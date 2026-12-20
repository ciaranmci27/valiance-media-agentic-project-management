'use client';

import { useMemo } from 'react';
import { allowedPrefs, type AnalyticsPrefs, type AnalyticsScope } from '@/lib/agent-analytics-prefs';
import { DEFAULT_PRESET, PRESET_OPTIONS, resolveRange } from '@/lib/agent-range';
import { prefetchAnalyticsReads } from '@/lib/agent-analytics-reads';
import { toLocalDateKey } from '@/lib/date-utils';
import { prefetchAgentAnalytics } from '@/lib/use-agent-analytics-events';
import { readSaved, useRemembered } from '@/lib/use-remembered';

const NO_PREFS: AnalyticsPrefs = { preset: DEFAULT_PRESET, customStart: '', customEnd: '', projects: [], agents: [] };
const PRESETS = PRESET_OPTIONS.map((option) => option.value);
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isAnalyticsPrefs = (v: unknown): v is AnalyticsPrefs => {
  const p = v as AnalyticsPrefs | null;
  return !!p && typeof p === 'object' && PRESETS.includes(p.preset) && typeof p.customStart === 'string' && typeof p.customEnd === 'string'
    && isStrings(p.projects) && isStrings(p.agents);
};

export function useAnalyticsPrefs(scope: AnalyticsScope) {
  const [saved, setSaved] = useRemembered(scope.key, NO_PREFS, isAnalyticsPrefs);
  const prefs = useMemo(() => allowedPrefs(saved, scope), [saved, scope]);
  return [prefs, setSaved] as const;
}

/** Only the current, bounded window on intent. Recent activity depends on the feed. */
export function warmAnalytics(scope: AnalyticsScope, timezone?: string) {
  const saved = readSaved(scope.key, isAnalyticsPrefs);
  const { preset, projects } = saved.found ? allowedPrefs(saved.value, scope) : NO_PREFS;
  if (preset === 'all' || preset === 'custom') return;
  const today = toLocalDateKey(new Date().toISOString(), timezone);
  const range = resolveRange(preset, '', '', null, today);
  prefetchAnalyticsReads(range, timezone, [...new Set(projects)]);
  prefetchAgentAnalytics(range);
}
