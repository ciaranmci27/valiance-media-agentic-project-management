'use client';

import { useCallback } from 'react';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useApp } from '@/lib/store';
import type { TeamMember } from '@/lib/types';

/**
 * What the email guides read about the viewer at render, so nothing is
 * written for one install: the domain they write from (their sign-in
 * address), and their assistant (the agent acting for them), by id or by
 * whom it works for.
 */
export function useEmailGuideViewer() {
  const { user, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const { team } = useApp();
  const domainFromEmail = user?.email?.split('@')[1] || undefined;

  const assistantFor = useCallback((handlerId: string | null): TeamMember | null => {
    if (handlerId) {
      const handler = team.find((member) => member.id === handlerId);
      if (handler && handler.role === 'agent') return handler;
    }
    return team.find((member) => member.role === 'agent' && !!teamMemberId && member.delegate_of === teamMemberId) ?? null;
  }, [team, teamMemberId]);

  return { isDemo: isDemoMode, domainFromEmail, assistantFor, team };
}
