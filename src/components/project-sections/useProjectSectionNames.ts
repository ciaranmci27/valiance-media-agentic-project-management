'use client';

import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { projectSectionNamesRead } from '@/lib/reads';

const NONE: ReadonlyMap<string, string> = new Map();

/** Section names by id across every project, for a task row outside its project (lib/project-sections taskPlace). */
export function useProjectSectionNames(): ReadonlyMap<string, string> {
  const { isDemoMode } = useDemo();
  return useRead(projectSectionNamesRead(isDemoMode)).data ?? NONE;
}
