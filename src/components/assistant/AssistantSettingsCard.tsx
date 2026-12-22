'use client';

import { useState, type ReactNode } from 'react';
import { Clock, Pause, Play, SlidersHorizontal } from 'lucide-react';
import { AssistantAccessCard } from '@/components/ai/assistant/AssistantAccessCard';
import { AssistantRoutines } from '@/components/ai/assistant/AssistantRoutines';
import { Pill } from '@/components/ui/Pill';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Button } from '@/components/ui/Button';
import { toast } from '@/components/ui/Toast';
import { PERSON_STATE_WORDS, type MyAssistantView } from '@/lib/assistant';
import { saveMyAssistant } from './assistant-api';
import { Select } from '@/components/ui/inputs/Select';
import { UndoLine } from '@/components/ui/UndoLine';
import { useAuth } from '@/lib/auth-context';
import { useRead } from '@/lib/query-cache';
import { agentAutonomyRead } from '@/lib/reads';
import {
  AUTONOMY_FIELD_LABEL, AUTONOMY_WORDS, autonomyChangedLine, autonomyChoices, mayChangeAutonomy, type AutonomyLevel,
} from '@/lib/autonomy-levels';
import { useAutonomyChange } from '@/components/agent/useAutonomyChange';
import { saveAgentAutonomy } from '@/components/agent/autonomy-api';
import { AutonomyRequest } from '@/components/agent/AutonomyRequest';

type Assistant = NonNullable<MyAssistantView['assistant']>;

/** Work switches, approvals and availability. Each change saves in place. */
export function AssistantSettingsCard({ assistant, capabilities, isDemo, action, savingSort, onSavingSort }: {
  assistant: Assistant;
  capabilities: MyAssistantView['capabilities'];
  isDemo: boolean;
  action?: ReactNode;
  savingSort: boolean;
  onSavingSort: (saving: boolean) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);

  const { access } = useAuth();
  const guest = access?.role === 'guest';
  const pausedByYou = assistant.state === 'paused';
  const pausedByAdmin = assistant.state === 'on_hold' && assistant.reason === 'paused_by_admin';

  const save = async (key: string, patch: Parameters<typeof saveMyAssistant>[1], done?: string) => {
    setBusy(key);
    try {
      await saveMyAssistant(isDemo, patch);
      if (done) toast('success', done);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save. Try again.');
    } finally {
      setBusy(null);
    }
  };

  // How much it asks: absent while the server has no levels.
  const autonomyRead = useRead(guest ? null : agentAutonomyRead(assistant.id, isDemo));
  const autonomy = autonomyRead.data;
  const [levelUndo, setLevelUndo] = useState<{ from: AutonomyLevel; to: AutonomyLevel } | null>(null);
  // Shown at once while it saves and until the read catches up; dropped if the save fails.
  const [optimistic, setOptimistic] = useState<AutonomyLevel | null>(null);
  if (optimistic && autonomy?.level === optimistic && busy !== 'level') setOptimistic(null);
  const level = optimistic ?? autonomy?.level ?? null;
  const setLevel = async (to: AutonomyLevel, undoing = false) => {
    if (!autonomy || !level || to === level) return;
    const from = level;
    setBusy('level');
    setOptimistic(to);
    setLevelUndo(undoing ? null : { from, to });
    try {
      await saveAgentAutonomy(assistant.id, to);
    } catch (error) {
      setOptimistic(null);
      setLevelUndo(null);
      toast('error', error instanceof Error ? error.message : 'Could not save. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const approval = useAutonomyChange(assistant.id, level, autonomy, isDemo || busy === 'level', setLevel);

  return (
    <div className="@container space-y-6">
      {approval.dialog}
      <Card id="assistant-settings-heading" title="Assistant settings" icon={<SlidersHorizontal />} action={action}>
        <div className="grid items-start gap-4 @3xl:grid-cols-2 lg:gap-6">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <Pill tone={assistant.state === 'working' ? 'good' : assistant.state === 'broken' ? 'problem' : 'waiting'} dot>
                {pausedByAdmin ? 'Paused by admin' : PERSON_STATE_WORDS[assistant.state]}
              </Pill>
              {pausedByYou ? (
                <Button size="sm" icon={<Play size={13} aria-hidden="true" />} disabled={isDemo || savingSort || !!busy}
                  onClick={() => void save('pause', { paused: false }, `${assistant.name} resumed`)}>
                  Resume
                </Button>
              ) : (
                <Button size="sm" variant="secondary" icon={<Pause size={13} aria-hidden="true" />} disabled={isDemo || pausedByAdmin || savingSort || !!busy}
                  onClick={() => void save('pause', { paused: true }, `${assistant.name} paused`)}>
                  Pause
                </Button>
              )}
            </div>
            <p className="text-xs text-zinc-400">
              {pausedByAdmin
                ? 'An admin can resume your assistant. Chat messages wait until then.'
                : pausedByYou
                  ? 'When you resume, your assistant gets the latest 20 messages sent while paused.'
                  : 'Pausing holds your chat messages. Your assistant gets the latest 20 when you resume.'}
            </p>
          </div>
          {autonomyRead.loading && <AutonomySkeleton />}
          {autonomyRead.failed && (
            <EmptyState compact variant="error" title="Could not load approval choices" onRetry={autonomyRead.reload} />
          )}
          {autonomy && level && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 grow basis-56">
                  <Select
                    label={AUTONOMY_FIELD_LABEL}
                    value={level}
                    onChange={(level) => approval.choose(level as AutonomyLevel)}
                    options={autonomyChoices({ level: autonomy.level, may_set: [...autonomy.may_set, level] })}
                    disabled={isDemo || busy === 'level' || !mayChangeAutonomy(autonomy)}
                    description={AUTONOMY_WORDS[level].description}
                  />
                </div>
                <div className="sm:pt-6"><AutonomyRequest agentId={assistant.id} view={autonomy} isDemo={isDemo} /></div>
              </div>
              {levelUndo && levelUndo.to === level && autonomy.may_set.includes(levelUndo.from) && (
                <UndoLine onUndo={() => approval.choose(levelUndo.from, true)} busy={busy === 'level'}>
                  {`${autonomyChangedLine(assistant.name, levelUndo.to)}.`}
                </UndoLine>
              )}
            </div>
          )}
        </div>
      </Card>
      <AssistantAccessCard assistant={assistant} capabilities={capabilities} isDemo={isDemo}
        busy={savingSort || !!busy} onSaving={onSavingSort} />
      {!isDemo && !guest && (
        <Card id="assistant-routines" title="Routines" icon={<Clock />}>
          <AssistantRoutines assistant={assistant} />
        </Card>
      )}
    </div>
  );
}

function AutonomySkeleton() {
  return (
    <Skeleton label="Loading approval choices" className="space-y-2">
      <Bone className="h-4 w-32" />
      <Bone className="h-9 w-full rounded-lg" />
      <Bone className="h-3 w-2/3" />
    </Skeleton>
  );
}

export function AssistantSettingsSkeleton() {
  return (
    <Skeleton label="Loading assistant settings" className="@container space-y-6">
      <Card title="Assistant settings" icon={<SlidersHorizontal />} action={<Bone className="h-7 w-32 rounded-lg" />}>
        <div className="grid gap-4 @3xl:grid-cols-2 lg:gap-6">
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <Bone className="h-5 w-28 rounded-full!" />
              <Bone className="h-7 w-20 rounded-lg" />
            </div>
            <Bone className="h-3 w-5/6" />
          </div>
          <AutonomySkeleton />
        </div>
      </Card>
      <div className="space-y-3">
        <Bone className="h-5 w-40" />
        <div className="grid gap-6 @3xl:grid-cols-2">
          {[0, 1].map(group => (
            <Card key={group}>
              <Bone className="mb-3 h-4 w-32" />
              {[0, 1].map(item => (
                <div key={item} className="space-y-2 py-3 last:pb-0">
                  <div className="flex items-center gap-3">
                    <Bone className="h-6 w-11 rounded-full!" />
                    <Bone className="h-4 w-32" />
                  </div>
                  <Bone className="h-3 w-5/6" />
                </div>
              ))}
            </Card>
          ))}
        </div>
      </div>
    </Skeleton>
  );
}
