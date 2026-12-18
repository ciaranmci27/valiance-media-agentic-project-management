'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { AssistantInboxes } from '@/components/ai/assistant/AssistantInboxes';
import { ExamplePrompts } from '@/components/ai/HowToUseMe';
import { actionRules } from '@/lib/assistant-actions';
import { assistantExamples } from '@/lib/assistant-setup';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { InboxSorting } from '@/components/ai/assistant/InboxSorting';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { Button } from '@/components/ui/Button';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { toast } from '@/components/ui/Toast';
import { SWITCH_GROUPS, SWITCH_WORDS, type AssistantSwitch, type AssistantSwitches, type MyAssistantView } from '@/lib/assistant';
import { saveMyAssistant } from './assistant-api';

/** Both setup and settings use the same list. Saved preferences are never evidence of access. */
export function AssistantControls({ assistant, capabilities, isDemo, busy, onSaving, setup = false }: {
  assistant: NonNullable<MyAssistantView['assistant']>;
  capabilities: MyAssistantView['capabilities'];
  isDemo: boolean;
  busy: boolean;
  onSaving: (saving: boolean) => void;
  setup?: boolean;
}) {
  const params = useSearchParams();
  const [example, setExample] = useState<AssistantSwitch>();
  const id = !setup && params.get('tab') === 'assistant' && params.get('view') === 'settings' ? params.get('action') : null;
  const setting = id && Object.hasOwn(actionRules, id) ? actionRules[id].setting : null;
  const target = setting && capabilities?.configurable.includes(setting) ? setting : null;
  useEffect(() => {
    if (!target) return;
    const el = document.getElementById('assistant-action-' + id) ?? document.getElementById('assistant-switch-' + target);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: 'center' });
  }, [target, id]);
  if (!capabilities) return null;
  const { configurable, revocable, inboxSetup } = capabilities;
  const choices = !setup && !isDemo && assistant.has_personal_inbox;
  const save = async (switches: Partial<AssistantSwitches>) => {
    if (isDemo || busy) return;
    onSaving(true);
    try {
      await saveMyAssistant(false, { switches });
      setExample((Object.keys(switches) as AssistantSwitch[]).find(key => switches[key]));
    } catch (failure) {
      toast('error', failure instanceof Error ? failure.message : 'Could not save. Try again.');
    } finally {
      onSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {choices && (
        <div id="sort-inbox" tabIndex={-1} className="scroll-mt-24">
          <AssistantInboxes assistant={assistant} busy={busy} onSaving={onSaving} />
        </div>
      )}
      {!!configurable.length && <div className="grid gap-6 lg:grid-cols-2">
        {SWITCH_GROUPS.map((group) => {
          const available = group.switches.filter(key => configurable.includes(key));
          if (!available.length) return null;
          return (
            <div className="min-w-0 only:col-span-full" key={group.label}>
              <GroupLabel as="h4">{group.label}</GroupLabel>
              <ul className="divide-y divide-white/[0.06]">
                {available.map(key => (
                  <li key={key} id={setup ? undefined : 'assistant-switch-' + key} tabIndex={setup ? undefined : -1}
                    className="scroll-mt-24 space-y-2 py-3 last:pb-0 focus:outline-none focus:ring-2 focus:ring-brand-500">
                    {key === 'sort_inbox' ? (
                      <>
                        <InboxSorting anchored assistant={assistant} isDemo={isDemo} busy={busy} onSaving={onSaving}
                          onSaved={enabled => setExample(enabled ? key : undefined)} />
                        {!setup && !isDemo && assistant.preferences.switches.sort_inbox && (
                          <Button size="sm" variant="secondary" href="#assistant-routines">Check sorting schedule</Button>
                        )}
                      </>
                    ) : (
                      <div id={!setup && key === 'draft_replies' ? 'draft-replies' : undefined} className="scroll-mt-24">
                        <Toggle
                          checked={assistant.preferences.switches[key]}
                          onChange={(value) => void save({ [key]: value })}
                          disabled={isDemo || busy}
                          label={SWITCH_WORDS[key].label}
                          description={SWITCH_WORDS[key].help}
                        />
                      </div>
                    )}
                    {example === key && assistant.state === 'working' &&
                      <ExamplePrompts agentId={assistant.id} examples={assistantExamples(capabilities, key)} chatWorks={!isDemo && !busy} />}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>}
      {!setup && inboxSetup && !isDemo && !choices && (
        <Button id="sort-inbox" size="sm" variant="secondary" href={EMAIL_PAGES.mine}>Connect your inbox</Button>
      )}
      {!!revocable.length && (
        <RemoveSavedAccess
          key={[assistant.id, ...revocable].join('/')}
          count={revocable.length}
          disabled={isDemo || busy}
          onRemove={() => void save(Object.fromEntries(revocable.map(key => [key, false])))}
        />
      )}
    </div>
  );
}

// A change to the affected choices remounts this row and closes any stale confirmation.
function RemoveSavedAccess({ count, disabled, onRemove }: {
  count: number;
  disabled: boolean;
  onRemove: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-xs text-zinc-400">
        {count === 1 ? 'One option you allowed is unavailable.' : `${count} options you allowed are unavailable.`}
      </p>
      <Button size="sm" variant="secondary" disabled={disabled} onClick={() => setConfirming(true)}>
        Remove saved access
      </Button>
      <ConfirmDialog
        isOpen={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={onRemove}
        title="Remove saved access?"
        message={`${count === 1
          ? 'This clears 1 previously allowed option. It will stay off if it returns.'
          : `This clears ${count} previously allowed options. They will stay off if they return.`} Your currently available choices stay as they are.`}
        confirmLabel="Remove access"
      />
    </div>
  );
}
