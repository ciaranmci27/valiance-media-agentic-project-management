import { managementView } from '@/lib/agent-sections';
import type { AssistantView } from '@/lib/ai-home';
import type { AssistantState } from '@/lib/assistant';
import type { MyConnectionsView } from '@/lib/connect-ai';

type AssistantAccess = {
  access: { assistantContent: boolean; companyAgents?: boolean };
  assistant: { assistant: { id: string } | null; capabilities?: { configurable: readonly string[] } } | null;
};

/** Resolve a bookmark once, before drawing either the page header or the assistant panels. */
export function availableAssistantView(requested: AssistantView, hub: AssistantAccess, guest: boolean,
  { pending, billing, demo }: { pending?: boolean; billing?: boolean; demo?: boolean } = {}): AssistantView {
  if (guest && requested === 'profile') return 'overview';
  if (pending && !hub.assistant) return requested;
  const view = hub.access.assistantContent ? hub.assistant : null;
  if (!view?.assistant) return !guest && requested === 'connections' ? 'connections' : 'overview';
  if (managementView(requested) && (demo || guest || !hub.access.companyAgents || (requested === 'billing' && !billing))) return 'overview';
  if (requested === 'memory' && !view.capabilities?.configurable.includes('remember')) return 'overview';
  return requested;
}

/** Guests can only open the guide when there is a tool they can connect. */
export function connectionBlock(view: Pick<MyConnectionsView, 'ready' | 'enabled' | 'api_enabled' | 'scopes'>) {
  return !view.ready ? 'not_ready'
    : !view.enabled ? 'off'
      : !view.api_enabled ? 'api_off'
        : view.scopes.length === 0 ? 'no_access' : null;
}

export function finalSetupStep(state: AssistantState, guest = false) {
  if (state !== 'working') return {
    title: 'Finish setting up',
    description: 'Your choices are saved. You can finish now. When your assistant is working, choose Chat on the Overview tab to try a request.',
  };
  return {
    title: 'Ask in PM',
    description: guest
      ? 'Your choices are saved. You can change them in Settings.'
      : 'Your choices are saved. Change them in Settings or choose a name and tone in Profile.',
  };
}
