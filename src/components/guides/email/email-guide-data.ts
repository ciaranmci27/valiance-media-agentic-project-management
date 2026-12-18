'use client';

import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useApp } from '@/lib/store';

// Use the viewer's own domain and team in the forwarding guides.
export function useEmailGuideViewer() {
  const { user } = useAuth();
  const { isDemoMode } = useDemo();
  const { team } = useApp();
  const domainFromEmail = user?.email?.split('@')[1] || undefined;

  return { isDemo: isDemoMode, domainFromEmail, team };
}
