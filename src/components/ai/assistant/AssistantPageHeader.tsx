'use client';

import { useState, type ReactNode } from 'react';
import { PauseCircle, PlayCircle, RotateCcw } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { AgentPageStatus, AgentPageTitle } from '@/components/agent/AgentPage';
import { saveMyAssistant } from '@/components/assistant/assistant-api';
import { Button } from '@/components/ui/Button';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import { toast } from '@/components/ui/Toast';
import { ASSISTANT_STATE } from '@/lib/agent-state';
import { stateWithTrouble } from '@/lib/agent-trouble';
import type { MyAssistantView } from '@/lib/assistant';
import { assistantSetupStatus } from '@/lib/assistant-setup';
import { useAuth } from '@/lib/auth-context';
import { openAsk } from '@/lib/chat/app-chat-client';
import { ICONS } from '@/lib/icons';
import { ASSISTANT_SETUP_PATH } from '@/lib/setup/gate';
import { useApp } from '@/lib/store';
import { useAgentTroubles } from '@/lib/use-agent-troubles';

type Assistant = NonNullable<MyAssistantView['assistant']>;

/** Your assistant's page header: the same picture, name, status, Chat and menu as every agent. */
export function AssistantPageTitle({ assistant }: { assistant: Assistant }) {
  const { team } = useApp();
  const trouble = useAgentTroubles()(assistant.id);
  const src = assistant.avatar_url === undefined ? team.find(person => person.id === assistant.id)?.avatar : assistant.avatar_url;
  return (
    <AgentPageTitle id={assistant.id} name={assistant.name} src={src} tone={assistant.avatar_tone}
      status={<AgentPageStatus state={stateWithTrouble(ASSISTANT_STATE[assistant.state], trouble)} />} />
  );
}

export function AssistantPageActions({ assistant, isDemo, guide }: { assistant: Assistant; isDemo: boolean; guide: ReactNode }) {
  const router = useRouter();
  const { access } = useAuth();
  const [saving, setSaving] = useState(false);
  const paused = assistant.state === 'paused';
  // Only an admin lifts an admin's pause. Overview says so.
  const locked = assistant.state === 'on_hold' && assistant.reason === 'paused_by_admin';
  const pause = async () => {
    setSaving(true);
    try {
      await saveMyAssistant(isDemo, { paused: !paused });
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save. Try again.');
    } finally {
      setSaving(false);
    }
  };
  // Pausing is rare, so it sits in the menu. Resume shows in the header while it is paused.
  const actions = isDemo ? [] : [
    ...(!paused && !locked ? [{ label: 'Pause', icon: <PauseCircle size={14} />, onClick: () => void pause(), disabled: saving }] : []),
    ...(!assistantSetupStatus({ assistant }, access)?.needed ? [{ label: 'Run setup again', icon: <RotateCcw size={14} />, onClick: () => router.push(ASSISTANT_SETUP_PATH) }] : []),
  ];
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {actions.length > 0 && (
        <RowActionsMenu label={`More actions for ${assistant.name}`}
          triggerClassName="liquid-glass !p-0 h-9 w-9 flex items-center justify-center !text-zinc-300"
          actions={actions} />
      )}
      {guide}
      {paused && (
        <Button variant="secondary" disabled={isDemo || saving} onClick={() => void pause()}
          icon={<PlayCircle size={16} aria-hidden="true" />}>Resume</Button>
      )}
      {!isDemo && assistant.state === 'working' && (
        <Button icon={<ICONS.chats size={16} aria-hidden="true" />} onClick={() => openAsk({ agentId: assistant.id, context: null })}>Chat</Button>
      )}
    </div>
  );
}
