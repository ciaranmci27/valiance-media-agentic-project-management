'use client';

import { useState, type ReactNode } from 'react';
import { Pause, Play, SlidersHorizontal } from 'lucide-react';
import { AssistantControls } from './AssistantControls';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Button } from '@/components/ui/Button';
import { toast } from '@/components/ui/Toast';
import type { MyAssistantView } from '@/lib/assistant';
import { saveMyAssistant } from './assistant-api';
import { Select } from '@/components/ui/inputs/Select';
import { UndoLine } from '@/components/ui/UndoLine';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';
import { useRead } from '@/lib/query-cache';
import { agentAutonomyRead } from '@/lib/reads';
import {
  AUTONOMY_FIELD_LABEL, AUTONOMY_WORDS, autonomyChangedLine, autonomyChoices, mayChangeAutonomy, type AutonomyLevel,
} from '@/lib/autonomy-levels';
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
  const mail = !isDemo && isModuleEnabled(access, 'inbox') && hasPermission(access, 'inbound_email.personal');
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
  const autonomyRead = useRead(access?.role === 'guest' ? null : agentAutonomyRead(assistant.id, isDemo));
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

  return (
    <Card id="assistant-settings-heading" title="Assistant settings" icon={<SlidersHorizontal />} action={action}>
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="min-w-40 flex-1 text-xs text-zinc-400">
            {pausedByAdmin
              ? 'An admin paused it. They can resume it. Chat messages wait for it until then.'
              : pausedByYou
                ? 'Your assistant is paused. It will catch up on waiting messages when you resume it.'
                : 'Pause it any time. Chat messages you send while it is paused reach it when you resume (the newest 20).'}
          </p>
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
        {capabilities && (!!capabilities.configurable.length || !!capabilities.revocable.length || (mail && (assistant.has_personal_inbox || capabilities.inboxSetup))) && (
          <div className="space-y-3 border-t border-white/[0.06] pt-4">
            <h3 className="text-sm font-medium text-zinc-200">What it does for you</h3>
            <AssistantControls assistant={assistant} capabilities={capabilities} isDemo={isDemo}
              busy={savingSort || !!busy} onSaving={onSavingSort} />
          </div>
        )}
        {autonomyRead.loading && <AutonomySkeleton />}
        {autonomyRead.failed && (
          <EmptyState compact variant="error" title="Could not load approval choices" onRetry={autonomyRead.reload} />
        )}
        {autonomy && level && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-start gap-3">
              <div className="min-w-[14rem] flex-1">
                <Select
                  label={AUTONOMY_FIELD_LABEL}
                  value={level}
                  onChange={(level) => void setLevel(level as AutonomyLevel)}
                  options={autonomyChoices({ level: autonomy.level, may_set: [...autonomy.may_set, level] })}
                  disabled={isDemo || busy === 'level' || !mayChangeAutonomy(autonomy)}
                  description={AUTONOMY_WORDS[level].description}
                />
              </div>
              <div className="sm:pt-6"><AutonomyRequest agentId={assistant.id} view={autonomy} isDemo={isDemo} /></div>
            </div>
            {levelUndo && levelUndo.to === level && (
              <UndoLine onUndo={() => void setLevel(levelUndo.from, true)} busy={busy === 'level'}>
                {`${autonomyChangedLine(assistant.name, levelUndo.to)}.`}
              </UndoLine>
            )}
          </div>
        )}
      </div>
    </Card>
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
    <Card title="Assistant settings" icon={<SlidersHorizontal />} action={<Bone className="h-7 w-32 rounded-lg" />}>
      <Skeleton label="Loading assistant settings" className="space-y-6">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <Bone className="h-3 w-full max-w-xl" />
            <Bone className="h-3 w-2/3 max-w-sm" />
          </div>
          <Bone className="h-7 w-20 rounded-lg" />
        </div>
        <div className="space-y-3 border-t border-white/[0.06] pt-4">
          <Bone className="h-5 w-40" />
          <div className="grid gap-6 lg:grid-cols-2">
            {[0, 1].map(group => (
              <div key={group}>
                <Bone className="mb-1.5 h-4 w-28" />
                {[0, 1].map(item => (
                  <div key={item} className="space-y-1.5 py-3 last:pb-0">
                    <div className="flex items-center gap-2.5">
                      <Bone className="h-6 w-11 rounded-full!" />
                      <Bone className="h-4 w-32" />
                    </div>
                    <Bone className="h-3 w-5/6" />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      </Skeleton>
    </Card>
  );
}
