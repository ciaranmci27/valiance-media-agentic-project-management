'use client';

import { useMemo, useState } from 'react';
import { Check, Inbox, MessagesSquare, Send } from 'lucide-react';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { AssistantChatCard } from '@/components/assistant/AssistantChatCard';
import { saveMyAssistant } from '@/components/assistant/assistant-api';
import { MyInboxSetup } from '@/components/settings/email/MyInboxSetup';
import { ASSISTANT_SETUP_RETURN, EMAIL_GUIDES } from '@/components/settings/email/email-links';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Pill } from '@/components/ui/Pill';
import { StepFooter, StepPanel, Stepper } from '@/components/ui/Stepper';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { toast } from '@/components/ui/Toast';
import { useAuth } from '@/lib/auth-context';
import { aiHomeHref } from '@/lib/ai-home';
import { openAsk } from '@/lib/chat/app-chat-client';
import { ICONS } from '@/lib/icons';
import { ASSISTANT_SWITCHES, SWITCH_WORDS, type AssistantSwitch, type MyAssistantView } from '@/lib/assistant';
import {
  ASSISTANT_VS_COMPANY, EMPTY_SETUP, applySetupChange, assistantExamples, type SetupChange, type SetupProgress, type SetupStep,
} from '@/lib/assistant-setup';
import { InboxSorting } from './InboxSorting';
import { sortingFor } from './inbox-status';
import { askWithText } from './assistant-setup-client';

type Assistant = NonNullable<MyAssistantView['assistant']>;

/**
 * Setting up your own assistant, one thing per step, in the page body of AI >
 * Your assistant: meet it (its name), your inbox (optional, first so Sort my
 * inbox can be turned on next), what it may do (the five switches), where you
 * talk to it, and three things to try. Each
 * step is saved as it is done (assistant_preferences.setup), so it resumes
 * where the person left it, on any device. Switches save at once, as on the
 * settings card.
 */
export function AssistantSetupWizard({ view, assistant, progress, label, isDemo }: {
  view: MyAssistantView;
  assistant: Assistant;
  progress: SetupProgress;
  /** What the workspace calls assistants ("Assistant"). */
  label: string;
  isDemo: boolean;
}) {
  const { access, teamMemberId } = useAuth();
  const isOwner = access?.role === 'owner';
  const steps = progress.steps;
  const [index, setIndex] = useState(() => {
    // Inbox recovery links open the switches without completing any earlier step.
    const hash = typeof window === 'undefined' ? '' : window.location.hash;
    const initial = hash === '#sort-inbox' || hash === '#draft-replies' ? 'may_do' : progress.next;
    return Math.max(0, steps.findIndex((step) => step.key === initial));
  });
  const [reached, setReached] = useState(index);
  const [name, setName] = useState(assistant.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = steps[Math.min(index, steps.length - 1)];
  const switches = assistant.preferences.switches;
  const examples = useMemo(() => assistantExamples({ ...switches, sort_inbox: sortingFor(assistant).ready }), [assistant, switches]);
  const personal = view.connections.filter((connection) => connection.enabled);
  const AiIcon = ICONS.ai;

  const go = (next: number) => {
    const clamped = Math.max(0, Math.min(steps.length - 1, next));
    setIndex(clamped);
    setReached((r) => Math.max(r, clamped));
    setError(null);
  };

  /** Saves a step's state (and anything else the step changed), then moves on. */
  const finishStep = async (step: SetupStep, state: 'done' | 'skipped', extra: Parameters<typeof saveMyAssistant>[1] = {}) => {
    const change: SetupChange = { step, state };
    setBusy(true);
    setError(null);
    try {
      if (!isDemo) {
        await saveMyAssistant(false, { ...extra, setup: change }, (before) => (before.assistant
          ? { ...before, assistant: { ...before.assistant, setup: applySetupChange(before.assistant.setup ?? EMPTY_SETUP, change) } }
          : before));
      }
      if (index < steps.length - 1) go(index + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const flip = async (key: AssistantSwitch, value: boolean) => {
    if (isDemo || busy) return;
    setBusy(true);
    try {
      await saveMyAssistant(false, { switches: { [key]: value } }, (before) => (before.assistant
        ? { ...before, assistant: { ...before.assistant, preferences: { ...before.assistant.preferences, switches: { ...before.assistant.preferences.switches, [key]: value } } } }
        : before));
    } catch (failure) {
      toast('error', failure instanceof Error ? failure.message : 'Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const back = index > 0 ? () => go(index - 1) : undefined;
  const trimmed = name.trim();

  return (
    <Card
      id="assistant-setup"
      title={`Set up ${assistant.name}`}
      icon={<AiIcon size={16} />}
      afterTitle={<Pill tone="info">Setup {progress.handled} of {progress.total}</Pill>}
    >
      <div className="space-y-6">
        {current.key !== 'may_do' && (
          <InboxSorting assistant={assistant} isDemo={isDemo} busy={busy} onSaving={setBusy} className="hidden target:block" />
        )}
        <Stepper steps={steps} current={index} reached={reached} onJump={go} label={`Setting up ${assistant.name}`} />

        {current.key === 'meet' && (
          <StepPanel stepKey="meet" title={`Meet ${assistant.name}`}
            description={`Your own ${label.toLowerCase()}. It keeps your work moving, reminds you of what matters and answers you in chat. ${ASSISTANT_VS_COMPANY}`}>
            <div className="flex items-start gap-4">
              <AgentAvatar id={assistant.id} name={trimmed || assistant.name} src={assistant.avatar_url} tone={assistant.avatar_tone} size="lg" />
              <div className="min-w-0 flex-1 max-w-sm">
                <TextInput label="Its name" value={name} onChange={setName} maxLength={60} placeholder={label}
                  description="Call it anything you like. You can change it later." />
              </div>
            </div>
            <StepFooter onNext={() => void finishStep('meet', 'done', trimmed && trimmed !== assistant.name ? { name: trimmed } : {})}
              nextDisabled={!trimmed} busy={busy} error={error} />
          </StepPanel>
        )}

        {current.key === 'may_do' && (
          <StepPanel stepKey="may_do" title={`What ${assistant.name} may do`}
            description="Pick what it does for you. Each switch saves at once, and you can change them any time in its settings.">
            <ul className="max-w-2xl divide-y divide-white/[0.06]">
              {ASSISTANT_SWITCHES.map((key) => {
                if (key === 'sort_inbox') return (
                  <li key={key} className="pb-3">
                    <InboxSorting assistant={assistant} isDemo={isDemo} busy={busy} onSaving={setBusy} />
                  </li>
                );
                return (
                  <li key={key} id={key === 'draft_replies' ? 'draft-replies' : undefined} className="scroll-mt-24 py-3 first:pt-0">
                    <Toggle
                      checked={switches[key]}
                      onChange={(value) => void flip(key, value)}
                      disabled={isDemo || busy}
                      label={SWITCH_WORDS[key].label}
                      description={SWITCH_WORDS[key].help}
                    />
                  </li>
                );
              })}
            </ul>
            <StepFooter onBack={back} onNext={() => void finishStep('may_do', 'done')} busy={busy} error={error} />
          </StepPanel>
        )}

        {current.key === 'inbox' && (
          <StepPanel stepKey="inbox" title="Connect your inbox" description="Optional. Forward your own email here so it can help with it. You can skip this and do it later in Settings > Email.">
            {assistant.has_personal_inbox ? (
              <>
                <p className="flex items-center gap-2 text-sm text-zinc-200">
                  <Inbox size={16} className="text-emerald-400" aria-hidden="true" />
                  Your inbox is connected. {switches.sort_inbox ? 'Check sorting in the next step.' : 'Sorting is off. You can turn it on in the next step.'}
                </p>
                <StepFooter onBack={back} onNext={() => void finishStep('inbox', 'done')} busy={busy} error={error} />
              </>
            ) : (
              <>
                {isDemo ? (
                  <p className="text-sm text-zinc-400">Connecting an inbox is off in the demo.</p>
                ) : (
                  <MyInboxSetup onDone={() => void finishStep('inbox', 'done')} doneLabel="Next" guideLink={EMAIL_GUIDES.myInboxFromAssistant} returnTo={ASSISTANT_SETUP_RETURN} />
                )}
                <StepFooter onBack={back} busy={busy} error={error}
                  extra={<Button variant="ghost" onClick={() => void finishStep('inbox', 'skipped')} disabled={busy}>Skip for now</Button>} />
              </>
            )}
          </StepPanel>
        )}

        {current.key === 'chat' && (
          <StepPanel stepKey="chat" title={`Where you talk to ${assistant.name}`}
            description="In the app, always. Link a chat app too and it answers you there.">
            <div className="max-w-2xl space-y-4">
              <div className="flex items-center gap-3 rounded-lg bg-white/[0.04] px-3 py-3">
                <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-zinc-300" aria-hidden="true">
                  <MessagesSquare size={15} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-zinc-100">In the app</p>
                  <p className="text-xs text-zinc-500">Always on: open it from the robot button, bottom right</p>
                </div>
                <Pill tone="good" icon={<Check size={11} aria-hidden="true" />}>On</Pill>
              </div>
              {personal.length > 0 ? (
                <AssistantChatCard setup connections={personal} assistantName={assistant.name} isDemo={isDemo} />
              ) : isOwner ? (
                <div className="rounded-lg bg-white/[0.04] px-3 py-3">
                  <p className="text-sm font-medium text-zinc-100">Connect a chat app</p>
                  <p className="mt-0.5 text-sm text-zinc-400">Add Telegram, Slack or Discord once in Setup, and everyone here can talk to their assistant there.</p>
                  <Button size="sm" variant="secondary" className="mt-3" href={aiHomeHref('setup', {}, 'chat-connections')}>Connect a chat app</Button>
                </div>
              ) : (
                <p className="text-sm text-zinc-400">No chat app is connected here yet, so for now you talk to it in the app. An Owner can add Telegram, Slack or Discord.</p>
              )}
            </div>
            <StepFooter onBack={back} onNext={() => void finishStep('chat', 'done')} busy={busy} error={error} />
          </StepPanel>
        )}

        {current.key === 'try' && (
          <StepPanel stepKey="try" title="Try it" description="Tap one: the chat opens with it typed in, and you press Send.">
            <ul className="max-w-2xl space-y-2">
              {examples.map((example) => (
                <li key={example}>
                  <button
                    type="button"
                    disabled={isDemo}
                    onClick={() => { askWithText(assistant.id, example, teamMemberId); void finishStep('try', 'done'); }}
                    className="group flex w-full items-center gap-3 rounded-lg bg-white/[0.04] px-3 py-3 text-left text-sm text-zinc-200 transition-colors hover:bg-white/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <span className="min-w-0 flex-1">&ldquo;{example}&rdquo;</span>
                    <Send size={14} className="flex-shrink-0 text-zinc-500 transition-colors group-hover:text-brand-300" aria-hidden="true" />
                    <span className="sr-only">Opens the chat with this typed in</span>
                  </button>
                </li>
              ))}
            </ul>
            <StepFooter onBack={back} onNext={() => void finishStep('try', 'done')} nextLabel="Finish setup" busy={busy} error={error}
              extra={isDemo ? undefined : <Button variant="ghost" onClick={() => openAsk({ agentId: assistant.id, context: null })}>Open the chat</Button>} />
          </StepPanel>
        )}
      </div>
    </Card>
  );
}
