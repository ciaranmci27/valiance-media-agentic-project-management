'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { workspaceApi } from '@/lib/agent-workspace';
import type { AssistantPilotView } from '@/lib/api/assistant-pilot';
import type { AppChatMessageView } from '@/lib/chat/app-chat';
import { invalidateTables, setReadData, useRead, warmRead, type Read } from '@/lib/query-cache';
import { APP_CHAT_TABLES, appChatThreadRead } from '@/lib/reads';

const path = '/api/workspace/assistant/pilot';

export function assistantPilotRead(memberId: string): Read<AssistantPilotView> {
  return {
    key: `assistant-pilot:${memberId}`, ttlMs: 15_000,
    tables: [...APP_CHAT_TABLES, 'team_members', 'api_keys', 'assistant_preferences', 'assistant_key_support', 'business_settings'],
    load: () => workspaceApi<AssistantPilotView>(path),
  };
}

/** The states that move on by themselves: the assistant is starting, or the question is with it. */
const MOVING: readonly AssistantPilotView['state'][] = ['connecting', 'waiting', 'looked_up'];

/**
 * The Owner's real test: one question to their own assistant, and the answer
 * it really gave. The server decides what counts as proof (lib/api/assistant-pilot.ts);
 * the words come from the Owner's own private chat. Asking without an
 * assistant makes one first, then asks as soon as it is ready.
 */
export function useAssistantPilot(memberId: string | null) {
  const read = memberId ? assistantPilotRead(memberId) : null;
  const { data, failed, refreshFailed, reload } = useRead(read);
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const state = data?.state ?? null;
  const agentId = data?.agent_id ?? null;
  const messageId = data?.message_id ?? null;
  const threadRead = agentId && messageId ? appChatThreadRead(agentId) : null;
  const thread = useRead(threadRead);

  const send = useCallback(async () => {
    if (!memberId || !data || sending.current) return;
    sending.current = true;
    setAsked(true);
    setBusy(true);
    setError(null);
    const pilot = assistantPilotRead(memberId);
    try {
      if (data.state === 'missing') {
        await workspaceApi('/api/workspace/agents/personal', { method: 'POST', body: { person_id: memberId } });
        invalidateTables(['team_members']);
        await warmRead(pilot, { force: true });
      } else {
        const result = await workspaceApi<AssistantPilotView>(path, { method: 'POST', body: { agent_id: data.agent_id, after: data.message_id } });
        setReadData(pilot, () => result);
        invalidateTables(APP_CHAT_TABLES);
        setAsked(false);
      }
    } catch (cause) {
      setAsked(false);
      setError(cause instanceof Error ? cause.message : 'Could not send the question. Check your connection and try again.');
      void warmRead(pilot, { force: true });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }, [memberId, data]);

  // They asked while it was still starting: the question goes the moment it is ready.
  useEffect(() => {
    if (!asked || busy || state !== 'available') return;
    const timer = window.setTimeout(() => void send(), 0);
    return () => window.clearTimeout(timer);
  }, [asked, busy, state, send]);

  const answered = state === 'verified' || state === 'unverified' || state === 'failed';
  const message = thread.data?.messages.find((row) => row.id === messageId) ?? null;
  const reply: AppChatMessageView | null = thread.data?.messages.filter((row) => row.from === 'agent' && row.reply_to === messageId).at(-1) ?? null;
  const moving = !!state && MOVING.includes(state);
  const wantsReply = answered && !reply;
  useEffect(() => {
    if (!memberId || !(moving || wantsReply)) return;
    const look = () => {
      if (document.visibilityState !== 'visible') return;
      void warmRead({ ...assistantPilotRead(memberId), ttlMs: 0 });
      if (agentId && messageId) void warmRead({ ...appChatThreadRead(agentId), ttlMs: 0 });
    };
    const first = window.setTimeout(look, 0);
    const timer = window.setInterval(look, wantsReply ? 10_000 : 3000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [memberId, moving, wantsReply, agentId, messageId]);

  return { view: data ?? null, failed, refreshFailed, reload, asked, busy, error, send, message, reply, readingReply: wantsReply && !thread.data };
}
