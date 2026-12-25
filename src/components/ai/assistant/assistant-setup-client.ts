'use client';

import { useState } from 'react';
import { permissionTables } from '@/lib/agent-read-scope';
import { invalidateTables, optimistic, setReadData, useRead, type Read } from '@/lib/query-cache';
import { myAssistantRead } from '@/lib/reads';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import type { MyAssistantView } from '@/lib/assistant';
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

/**
 * Getting an assistant, wherever it is asked for (the setup wizard, the
 * agent page): an Owner makes their own, anyone else asks the Owners.
 * `make` and `ask` answer with the problem in plain words, or null once done.
 */
export function useAssistantRequest() {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const isOwner = access?.role === 'owner';
  const request = useRead(isOwner ? null : assistantRequestRead(isDemoMode));
  const [busy, setBusy] = useState(false);

  const run = async (work: () => Promise<void>, failed: string): Promise<string | null> => {
    if (busy) return null;
    setBusy(true);
    try {
      await work();
      return null;
    } catch (error) {
      return error instanceof Error && error.message ? error.message : failed;
    } finally {
      setBusy(false);
    }
  };
  const make = () => run(async () => {
    await workspaceApi('/api/workspace/agents/personal', { method: 'POST', body: { person_id: teamMemberId } });
    const view = await workspaceApi<MyAssistantView>('/api/workspace/assistant');
    setReadData(myAssistantRead(isDemoMode), () => view);
    invalidateTables(['team_members']);
  }, 'Could not make it. Try again.');
  const ask = () => run(async () => {
    const view = await workspaceApi<AssistantRequestView>('/api/workspace/assistant/request', { method: 'POST' });
    setReadData(assistantRequestRead(isDemoMode), () => view);
  }, 'Could not ask. Try again.');

  return { isOwner, isDemo: isDemoMode, request, busy, make, ask };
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
