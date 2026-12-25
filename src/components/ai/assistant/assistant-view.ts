import { managementView } from '@/lib/agent-sections';
import type { AssistantView } from '@/lib/ai-home';
import type { MyConnectionsView } from '@/lib/connect-ai';

type AssistantAccess = {
  access: { assistantContent: boolean; companyAgents?: boolean };
  assistant: { assistant: { id: string } | null; capabilities?: { configurable: readonly string[] } } | null;
};

/** Resolve a bookmark once, before drawing either the page header or the assistant panels. */
export function availableAssistantView(wanted: AssistantView, hub: AssistantAccess, guest: boolean,
  { pending, demo }: { pending?: boolean; demo?: boolean } = {}): AssistantView {
  // A guest's Profile holds only what it remembers.
  const requested = guest && wanted === 'profile' ? 'memory' : wanted;
  if (pending && !hub.assistant) return guest && wanted === 'profile' ? 'overview' : requested;
  const view = hub.access.assistantContent ? hub.assistant : null;
  if (!view?.assistant) return !guest && requested === 'connections' ? 'connections' : 'overview';
  if (managementView(requested) && (demo || guest || !hub.access.companyAgents)) return requested === 'projects' ? 'connections' : 'overview';
  if (requested === 'memory' && !view.capabilities?.configurable.includes('remember')) return guest ? 'overview' : 'profile';
  return requested;
}

/** Guests can only open the guide when there is a tool they can connect. */
export function connectionBlock(view: Pick<MyConnectionsView, 'ready' | 'enabled' | 'api_enabled' | 'scopes'>) {
  return !view.ready ? 'not_ready'
    : !view.enabled ? 'off'
      : !view.api_enabled ? 'api_off'
        : view.scopes.length === 0 ? 'no_access' : null;
}
