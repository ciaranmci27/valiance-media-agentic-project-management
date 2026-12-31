'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import { toast } from '@/components/ui/Toast';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { CHAT_SWITCH_HELP, CHAT_SWITCH_LABEL, type AgentChatState } from '@/lib/agent-chat';
import { workspaceApi, type AgentDetail } from '@/lib/agent-workspace';
import { instantSave } from '@/lib/instant-save';
import { peekReadBase } from '@/lib/query-cache';
import { agentDetailRead } from '@/lib/reads';
import { DEMO_NOTICE } from './LimitsPanel';
import { chatBlockedWords } from './profile-state';

/** Saves the switch at once from wherever it is flipped; saving: the chat list has not caught up yet. */
export function useChatSwitch(agentId: string, isDemo: boolean) {
  const [saving, setSaving] = useState(false);
  const set = async (on: boolean) => {
    if (isDemo) return toast('info', DEMO_NOTICE);
    const read = agentDetailRead(agentId, isDemo);
    const show = (detail: AgentDetail | null, chat: AgentChatState) => detail && { ...detail, chat };
    setSaving(true);
    try {
      await instantSave<AgentDetail | null, { chat: boolean }>({
        read,
        tables: ['team_members', 'api_keys', 'team_member_permissions'],
        apply: (detail, change) => (detail?.chat ? show(detail, { ...detail.chat, on: change.chat, issue: null }) : detail),
        merge: (_, second) => second,
        send: async (change) => {
          const { chat } = await workspaceApi<{ chat: AgentChatState }>(`/api/workspace/agents/${encodeURIComponent(agentId)}`, { method: 'PATCH', body: change });
          return show(peekReadBase(read) ?? null, chat);
        },
      }, { chat: on });
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save. Try again.');
    } finally {
      setSaving(false);
    }
  };
  return { saving, set };
}

/** "People can chat with this agent", or why it cannot be turned on yet and where to fix that. */
export function ChatSwitch({ chat, onChange, onSettings }: { chat: AgentChatState; onChange: (on: boolean) => void; onSettings: () => void }) {
  if (!chat.on && chat.issue) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 basis-56 text-sm text-zinc-300">{chatBlockedWords(chat.issue, chat.can_change)}</p>
        {chat.can_change && <Button size="sm" variant="secondary" onClick={onSettings}>Open Settings</Button>}
      </div>
    );
  }
  return (
    <Toggle size="sm" checked={chat.on} onChange={onChange} disabled={!chat.can_change} label={CHAT_SWITCH_LABEL}
      description={chat.on && !chat.answers ? `${CHAT_SWITCH_HELP} Nothing has answered for it yet: check where it runs in Settings.` : CHAT_SWITCH_HELP} />
  );
}
