'use client';

import { Clock, SlidersHorizontal } from 'lucide-react';
import { AsksFirstCard, AsksFirstSkeleton } from '@/components/agent/profile/AsksFirst';
import { ChoiceGrid } from '@/components/agent/profile/ChoiceGrid';
import { AssistantAccessCard } from '@/components/ai/assistant/AssistantAccessCard';
import { AssistantRoutines } from '@/components/ai/assistant/AssistantRoutines';
import { YourInboxSettings } from '@/components/settings/email/MyInboxPage';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { Card } from '@/components/ui/Card';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { type MyAssistantView } from '@/lib/assistant';
import { useAuth } from '@/lib/auth-context';
import { useRead } from '@/lib/query-cache';
import { agentDetailRead } from '@/lib/reads';

type Assistant = NonNullable<MyAssistantView['assistant']>;

/**
 * Abilities of your own assistant: when it asks first, what it does for you,
 * your inbox and its routines. Someone who manages agents also sees its task
 * rules here, beside the email one.
 */
export function AssistantAbilities({ assistant, capabilities, isDemo, management }: {
  assistant: Assistant;
  capabilities: MyAssistantView['capabilities'];
  isDemo: boolean;
  management: boolean;
}) {
  const { access } = useAuth();
  const guest = access?.role === 'guest';
  const mail = !guest && isModuleEnabled(access, 'inbox') && hasPermission(access, 'inbound_email.personal');
  const detail = useRead(management ? agentDetailRead(assistant.id, isDemo) : null).data ?? null;
  return (
    <div className="space-y-6">
      {!guest && (
        <AsksFirstCard agentId={assistant.id} name={assistant.name} isDemo={isDemo} detail={detail}
          managed={!management ? null : detail && !detail.can_manage ? 'read' : 'edit'}
          inboxes={mail && assistant.has_personal_inbox ? 'mine' : null} />
      )}
      <AssistantAccessCard assistant={assistant} capabilities={capabilities} isDemo={isDemo} />
      {mail && <YourInboxSettings />}
      {!isDemo && !guest && (
        <Card id="assistant-routines" title="Routines" icon={<Clock />}>
          <AssistantRoutines assistant={assistant} />
        </Card>
      )}
    </div>
  );
}

export function AssistantAbilitiesSkeleton() {
  return (
    <Skeleton label="Loading abilities" className="space-y-6">
      <AsksFirstSkeleton />
      <Card className="@container" title="What it does for you" icon={<SlidersHorizontal />}>
        <Bone className="mb-4 h-4 w-32" />
        <ChoiceGrid>
          {[0, 1, 2, 3, 4, 5].map(item => (
            <div key={item} className="space-y-2">
              <div className="flex items-center gap-2.5"><Bone className="h-6 w-11 shrink-0 rounded-full!" /><Bone className="h-4 w-1/2" /></div>
              <Bone className="h-3 w-5/6" />
            </div>
          ))}
        </ChoiceGrid>
      </Card>
    </Skeleton>
  );
}
