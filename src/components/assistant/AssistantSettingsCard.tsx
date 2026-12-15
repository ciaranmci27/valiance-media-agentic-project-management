'use client';

import { useState, type ReactNode } from 'react';
import { Pause, Play, SlidersHorizontal } from 'lucide-react';
import { InboxSorting } from '@/components/ai/assistant/InboxSorting';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { toast } from '@/components/ui/Toast';
import {
  ASSISTANT_SWITCHES, SWITCH_WORDS,
  type AssistantSwitch, type MyAssistantView,
} from '@/lib/assistant';
import { saveMyAssistant } from './assistant-api';
import { Select } from '@/components/ui/inputs/Select';
import { UndoLine } from '@/components/ui/UndoLine';
import { useRead } from '@/lib/query-cache';
import { agentAutonomyRead } from '@/lib/reads';
import {
  AUTONOMY_FIELD_LABEL, AUTONOMY_WORDS, autonomyChangedLine, autonomyChoices, mayChangeAutonomy, type AutonomyLevel,
} from '@/lib/autonomy-levels';
import { saveAgentAutonomy } from '@/components/agent/autonomy-api';
import { AutonomyRequest } from '@/components/agent/AutonomyRequest';

type Assistant = NonNullable<MyAssistantView['assistant']>;

/** Work switches, approvals and availability. Each change saves in place. */
export function AssistantSettingsCard({ assistant, isDemo, action, savingSort, onSavingSort }: {
  assistant: Assistant;
  isDemo: boolean;
  action?: ReactNode;
  savingSort: boolean;
  onSavingSort: (saving: boolean) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);

  const pausedByYou = assistant.state === 'paused';
  const pausedByAdmin = assistant.state === 'on_hold' && assistant.reason === 'paused_by_admin';

  const save = async (key: string, patch: Parameters<typeof saveMyAssistant>[1], optimistic?: Parameters<typeof saveMyAssistant>[2], done?: string) => {
    setBusy(key);
    try {
      await saveMyAssistant(isDemo, patch, optimistic);
      if (done) toast('success', done);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const flip = (key: AssistantSwitch, value: boolean) => save(key, { switches: { [key]: value } }, (view) => (view.assistant
    ? { ...view, assistant: { ...view.assistant, preferences: { ...view.assistant.preferences, switches: { ...view.assistant.preferences.switches, [key]: value } } } }
    : view));

  // How much it asks: absent while the server has no levels.
  const autonomy = useRead(agentAutonomyRead(assistant.id, isDemo)).data ?? null;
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
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="min-w-0 space-y-4">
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

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-4 first:border-0 first:pt-0">
            <p className="min-w-40 flex-1 text-xs text-zinc-400">
              {pausedByAdmin
                ? 'An admin paused it. They can resume it. Chat messages wait for it until then.'
                : pausedByYou
                  ? 'Your assistant is paused. It will catch up on waiting messages when you resume it.'
                  : 'Pause it any time. Chat messages you send while it is paused reach it when you resume (the newest 20).'}
            </p>
            {pausedByYou ? (
              <Button size="sm" icon={<Play size={13} aria-hidden="true" />} disabled={isDemo || busy === 'pause'}
                onClick={() => void save('pause', { paused: false }, undefined, `${assistant.name} resumed`)}>
                Resume
              </Button>
            ) : (
              <Button size="sm" variant="secondary" icon={<Pause size={13} aria-hidden="true" />} disabled={isDemo || pausedByAdmin || busy === 'pause'}
                onClick={() => void save('pause', { paused: true }, undefined, `${assistant.name} paused`)}>
                Pause
              </Button>
            )}
          </div>
        </div>
        <div className="min-w-0 space-y-4">
          <div id="draft-replies" className="scroll-mt-24 space-y-3">
            <h3 className="text-xs font-medium text-zinc-400">What it does for you</h3>
            {ASSISTANT_SWITCHES.map((key) => {
              if (key === 'sort_inbox') return <InboxSorting key={key} assistant={assistant} isDemo={isDemo} busy={savingSort} onSaving={onSavingSort} />;
              return (
                <Toggle
                  key={key}
                  checked={assistant.preferences.switches[key]}
                  onChange={(value) => void flip(key, value)}
                  disabled={isDemo || busy === key}
                  label={SWITCH_WORDS[key].label}
                  description={SWITCH_WORDS[key].help}
                />
              );
            })}
          </div>
        </div>
      </div>
    </Card>
  );
}
