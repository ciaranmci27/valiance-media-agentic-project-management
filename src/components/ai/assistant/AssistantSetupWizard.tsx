'use client';

import { useState } from 'react';
import { MessagesSquare } from 'lucide-react';
import { ExamplePrompts } from '@/components/ai/HowToUseMe';
import { AssistantChatCard } from '@/components/assistant/AssistantChatCard';
import { saveMyAssistant } from '@/components/assistant/assistant-api';
import { MyInboxSetup } from '@/components/settings/email/MyInboxSetup';
import { ASSISTANT_SETUP_RETURN, EMAIL_GUIDES } from '@/components/settings/email/email-links';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Select } from '@/components/ui/inputs/Select';
import { Pill } from '@/components/ui/Pill';
import { StepFooter, StepPanel, Stepper } from '@/components/ui/Stepper';
import { AssistantControls } from '@/components/assistant/AssistantControls';
import { useAuth } from '@/lib/auth-context';
import { useRead } from '@/lib/query-cache';
import { canChoosePersonalGoals, personalGoals } from '@/lib/setup/personal-goals';
import { openAsk } from '@/lib/chat/app-chat-client';
import { ICONS } from '@/lib/icons';
import { PERSON_STATE_WORDS, type MyAssistantView } from '@/lib/assistant';
import {
  ASSISTANT_VS_COMPANY, SETUP_STEPS, assistantExamples, type SetupChange, type SetupProgress, type SetupStep,
} from '@/lib/assistant-setup';
import { assistantAccessRead } from './AssistantAccessCard';
import { finalSetupStep } from './assistant-view';
import { AssistantInboxes } from './AssistantInboxes';
import { AssistantRoutines } from './AssistantRoutines';

type Assistant = NonNullable<MyAssistantView['assistant']>;

const destinations = {
  review: 'Review settings', enable: 'Review feature', request: 'Review access request', connect: 'Review inbox setup',
};

/** Selecting a topic stays on this step. Settings owns confirmation and any changes. */
function PersonalGoals({ agentId, capabilities, busy }: {
  agentId: string;
  capabilities: MyAssistantView['capabilities'];
  busy: boolean;
}) {
  const { teamMemberId, access } = useAuth();
  const [value, setValue] = useState('');
  const member = canChoosePersonalGoals(access) && access.member_id === teamMemberId ? access : null;
  const read = useRead(member ? assistantAccessRead(member.member_id, agentId) : null);
  const goals = personalGoals(member, agentId, capabilities, read.data);
  const goal = goals.find(item => item.value === value);
  const retry = read.failed && (
    <div className="flex flex-wrap items-center gap-2 text-sm text-zinc-400" role="alert">
      Couldn’t load extra features.
      <Button size="sm" variant="ghost" onClick={read.reload} disabled={busy}>Try again</Button>
    </div>
  );
  if (!goals.length) return read.loading ? <p role="status" className="text-sm text-zinc-400">Checking available features</p> : retry;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 grow basis-52">
          <Select label="Choose a goal (optional)" placeholder="Choose a goal" options={goals} value={goal?.value ?? ''}
            onChange={setValue} disabled={busy} />
        </div>
        {goal && !busy && <Button size="sm" variant="secondary" href={goal.href}>{destinations[goal.action]}</Button>}
      </div>
      {retry}
      {goal && <p className="text-xs text-zinc-400">{goal.action === 'request'
        ? 'An owner needs to approve this. You decide whether to send a request in Settings.'
        : 'Review this in Settings. Choosing a goal here leaves your access unchanged.'}</p>}
    </div>
  );
}

/** Choosing a prompt opens an editable request. Only explicit navigation saves progress. */
export function AssistantSetupWizard({ view, assistant, progress, label, isDemo }: {
  view: MyAssistantView;
  assistant: Assistant;
  progress: SetupProgress;
  /** What the workspace calls assistants ("Assistant"). */
  label: string;
  isDemo: boolean;
}) {
  const { access } = useAuth();
  const guest = access?.role === 'guest';
  const steps = progress.steps;
  // Keep the same step when another one appears or disappears during setup.
  const [selected, setSelected] = useState<SetupStep>(progress.next ?? 'meet');
  const current = steps.find(step => step.key === selected) ?? steps.find(step => step.key === progress.next) ?? steps[0];
  if (current.key !== selected) setSelected(current.key);
  const index = steps.indexOf(current);
  const [furthest, setFurthest] = useState(SETUP_STEPS.indexOf(current.key));
  const reached = Math.max(index, steps.filter(step => SETUP_STEPS.indexOf(step.key) <= furthest).length - 1);
  const [connecting, setConnecting] = useState(!assistant.has_personal_inbox);
  const [inboxReady, setInboxReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const working = assistant.state === 'working';
  const examples = working ? assistantExamples(view.capabilities) : [];
  const personal = view.connections.filter((connection) => connection.enabled);
  const AiIcon = ICONS.ai;

  const go = (next: number) => {
    const clamped = Math.max(0, Math.min(steps.length - 1, next));
    const key = steps[clamped].key;
    setSelected(key);
    setFurthest((r) => Math.max(r, SETUP_STEPS.indexOf(key)));
    if (key === 'inbox') { setInboxReady(false); setConnecting(!assistant.has_personal_inbox); }
    setError(null);
  };

  const save = async (change: SetupChange) => {
    setBusy(true);
    setError(null);
    try {
      if (!isDemo) await saveMyAssistant(false, { setup: change });
      if ('step' in change && index < steps.length - 1) go(index + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const back = index > 0 ? () => go(index - 1) : undefined;
  const finishStep = (step: SetupStep, state: 'done' | 'skipped') => save({ step, state });
  const prompts = <ExamplePrompts agentId={assistant.id} examples={examples} chatWorks={working && !isDemo && !busy} />;
  const chat = working && !isDemo && <Button variant="ghost" disabled={busy}
    onClick={() => openAsk({ agentId: assistant.id, context: null })}>Open chat</Button>;

  return (
    <Card
      id="assistant-setup"
      title={`Set up ${assistant.name}`}
      icon={<AiIcon size={16} />}
      action={!isDemo && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void save({ deferred: true })}>Finish later</Button>}
      afterTitle={<Pill tone="info">Setup {progress.handled} of {progress.total}</Pill>}
    >
      <div className="space-y-6">
        <Stepper steps={steps} current={index} reached={reached} onJump={busy ? undefined : go} label={`Setting up ${assistant.name}`} />

        {current.key === 'meet' && (
          <StepPanel stepKey="meet" title="What would you like help with?"
            description={`Your personal ${label.toLowerCase()} works in PM. ${ASSISTANT_VS_COMPANY}`}>
            <div className="max-w-2xl space-y-3">
              {!isDemo && <PersonalGoals key={assistant.id} agentId={assistant.id} capabilities={view.capabilities} busy={busy} />}
              {prompts}
              <p className="text-sm text-zinc-400">{examples.length
                ? 'Choose a request to edit in chat. You decide when to send it.'
                : working ? 'Ask your own question in chat, or choose what to allow in Settings.' : 'You can choose settings while you wait.'}</p>
            </div>
            <StepFooter onNext={() => void finishStep('meet', 'done')} nextLabel="Continue setup" extra={chat} busy={busy} error={error} />
          </StepPanel>
        )}

        {current.key === 'may_do' && (
          <StepPanel stepKey="may_do" title={`What ${assistant.name} may do`}
            description={view.capabilities?.configurable.length
              ? 'Pick what it does for you. Each switch saves at once. You can change it later in Settings.'
              : 'Review saved access for features you can no longer use.'}>
            <AssistantControls setup assistant={assistant} capabilities={view.capabilities} isDemo={isDemo} busy={busy} onSaving={setBusy} />
            {!guest && assistant.preferences.switches.sort_inbox && view.capabilities?.configurable.includes('sort_inbox') &&
              <AssistantRoutines assistant={assistant} triageOnly />}
            <StepFooter onBack={back} onNext={() => void finishStep('may_do', 'done')} busy={busy} error={error} />
          </StepPanel>
        )}

        {current.key === 'inbox' && (
          <StepPanel stepKey="inbox" title="Help with email" description="Optional. Forward a copy of your mail to PM, check that it arrives and choose which inboxes to share.">
            {connecting ? isDemo ? (
              <p className="text-sm text-zinc-400">Connecting an inbox is off in the demo.</p>
            ) : (
              <MyInboxSetup onDone={() => setConnecting(false)} doneLabel="Choose inboxes" guideLink={EMAIL_GUIDES.myInboxFromAssistant} returnTo={ASSISTANT_SETUP_RETURN} />
            ) : (
              <AssistantInboxes assistant={assistant} onReadyChange={setInboxReady} busy={busy} onSaving={setBusy} />
            )}
            <StepFooter onBack={back} busy={busy} error={error}
              onNext={!connecting && inboxReady ? () => void finishStep('inbox', 'done') : undefined}
              extra={<Button variant="ghost" onClick={() => void finishStep('inbox', 'skipped')} disabled={busy}>Skip for now</Button>} />
          </StepPanel>
        )}

        {current.key === 'chat' && (
          <StepPanel stepKey="chat" title="Where to chat"
            description="Linking a chat account is optional.">
            <div className="max-w-2xl space-y-4">
              <div className="flex flex-wrap items-center gap-3 rounded-lg bg-white/[0.04] px-3 py-3">
                <span className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-zinc-300" aria-hidden="true">
                  <MessagesSquare size={15} />
                </span>
                <div className="min-w-0 flex-1 basis-32">
                  <p className="text-sm font-medium text-zinc-100">Private chat in PM</p>
                  <p className="wrap-anywhere text-xs text-zinc-400">
                    {isDemo ? 'Chat is off in the demo.' : working ? `Talk with ${assistant.name} here.`
                      : `${PERSON_STATE_WORDS[assistant.state]}. You can finish setup before chat is ready.`}
                  </p>
                </div>
                {chat}
              </div>
              <AssistantChatCard setup connections={personal} assistantName={assistant.name} isDemo={isDemo} />
            </div>
            <StepFooter onBack={back}
              onNext={() => void finishStep('chat', current.state === 'done' ? 'done' : 'skipped')}
              nextLabel={current.state === 'done' ? 'Next' : 'Continue in PM'} busy={busy} error={error} />
          </StepPanel>
        )}

        {current.key === 'try' && (
          <StepPanel stepKey="try" {...finalSetupStep(assistant.state, guest)}>
            {prompts}
            <StepFooter onBack={back} onNext={() => void finishStep('try', 'done')} nextLabel="Finish setup" busy={busy} error={error} extra={chat} />
          </StepPanel>
        )}
      </div>
    </Card>
  );
}
