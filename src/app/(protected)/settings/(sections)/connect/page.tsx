'use client';

import { ConnectAiSection } from '@/components/settings/ConnectAiSection';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';

/** Settings > Connect: your own Claude, ChatGPT or other AI tool, connected to your work over MCP. */
export default function ConnectSettingsPage() {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const canMakeKeys = !!teamMemberId && access?.status === 'active' && access.role !== 'guest' && !isDemoMode;
  return <ConnectAiSection canMakeKeys={canMakeKeys} />;
}
