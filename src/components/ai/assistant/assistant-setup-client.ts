'use client';

import { permissionTables } from '@/lib/agent-read-scope';
import { optimistic, type Read } from '@/lib/query-cache';
import { workspaceApi } from '@/lib/agent-workspace';
import { openAsk } from '@/lib/chat/app-chat-client';
import { NO_FORGOTTEN, type AssistantMemoryView, type AssistantRequestView } from '@/lib/assistant-setup';

/**
 * The browser side of setting up your assistant: the two reads (your ask for
 * one, what it remembers) and opening the in-app chat with words already
 * typed. Reads come through the app's one cache (lib/query-cache), so live
 * sync refreshes them when their tables change.
 */

/** Where the person's ask for an assistant stands. The demo has an assistant, so asking does not apply there. */
export function assistantRequestRead(isDemo: boolean): Read<AssistantRequestView> {
  return {
    key: `my-assistant-request${isDemo ? ':demo' : ''}`,
    tables: ['questions', 'team_members', 'business_settings'],
    ttlMs: 60_000,
    load: async () => (isDemo ? { state: 'unavailable', at: null, reason: 'has_assistant' } : workspaceApi<AssistantRequestView>('/api/workspace/assistant/request')),
  };
}

/** What the person's assistant remembers about them. The demo remembers nothing. */
export function assistantMemoryRead(isDemo: boolean, memberId: string): Read<AssistantMemoryView> {
  return {
    key: `my-assistant-memory:${isDemo ? 'demo' : memberId}`,
    discardOn: permissionTables,
    tables: ['project_context', 'assistant_preferences'],
    ttlMs: 60_000,
    load: async () => (isDemo ? { remembering: false, total: 0, groups: [], forgotten: NO_FORGOTTEN } : workspaceApi<AssistantMemoryView>('/api/workspace/assistant/memory')),
  };
}

export function changeAssistantMemory(
  read: Read<AssistantMemoryView>,
  update: (view: AssistantMemoryView) => AssistantMemoryView,
  write: () => Promise<unknown>,
) {
  // A failed write removes only its own change, even after a refresh or sign-out.
  return optimistic({
    applies: key => key === read.key,
    apply: data => update(data as AssistantMemoryView),
  }, write, { tables: ['project_context'] });
}

/** The composer appends the suggestion after restoring the person's draft. */
export function askWithText(agentId: string, text: string, memberId: string | null | undefined) {
  if (memberId) openAsk({ agentId, context: null, text });
}
