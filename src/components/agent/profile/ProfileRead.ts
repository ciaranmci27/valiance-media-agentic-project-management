'use client';

import { createContext, useContext } from 'react';
import type { ReadState } from '@/lib/query-cache';
import type { AgentDetail } from '@/lib/agent-workspace';

/** The layout owns the read so a background permission check can suspend every editor together. */
export type ProfileAnswer = ReadState<AgentDetail | null>;
export const ProfileRead = createContext<(ProfileAnswer & { onDirtyChange: (dirty: boolean) => void }) | null>(null);

export function useProfileRead() {
  const detail = useContext(ProfileRead);
  if (!detail) throw new Error('Agent profiles need their access gate');
  return detail;
}
