'use client';

import type { Read } from '@/lib/query-cache';
import { workspaceApi } from '@/lib/agent-workspace';
import { draftKey, writeDraft } from '@/lib/chat/compose';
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
export function assistantMemoryRead(isDemo: boolean): Read<AssistantMemoryView> {
  return {
    key: `my-assistant-memory${isDemo ? ':demo' : ''}`,
    tables: ['project_context', 'assistant_preferences'],
    ttlMs: 60_000,
    load: async () => (isDemo ? { remembering: false, total: 0, groups: [], forgotten: NO_FORGOTTEN } : workspaceApi<AssistantMemoryView>('/api/workspace/assistant/memory')),
  };
}

/**
 * Opens the Ask panel on an agent's conversation with `text` already in the
 * message box: it goes in as the conversation's saved draft, which the box
 * restores when it opens, so the person reads it and presses Send.
 */
export function askWithText(agentId: string, text: string, memberId: string | null | undefined) {
  if (memberId) {
    let store: Storage | null = null;
    try { store = window.localStorage; } catch { store = null; }
    writeDraft(store, draftKey(memberId, agentId), { text, refs: [] });
  }
  openAsk({ agentId, context: null });
}
