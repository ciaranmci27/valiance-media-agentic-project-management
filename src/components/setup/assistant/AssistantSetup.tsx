'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Eye } from 'lucide-react';
import { assistantAccessRead } from '@/components/ai/assistant/AssistantAccessCard';
import { assistantInboxesRead } from '@/components/ai/assistant/AssistantInboxes';
import { saveMyAssistant } from '@/components/assistant/assistant-api';
import { OutcomeLine } from '@/components/settings/workspace/OutcomeLine';
import { GuidedFrame } from '@/components/setup/GuidedFrame';
import { Button } from '@/components/ui/Button';
import { isModuleEnabled } from '@/lib/access-control';
import { aiHomeHref } from '@/lib/ai-home';
import type { MyAssistantView } from '@/lib/assistant';
import {
  assistantSetupStatus, emailInWorkspace, STORED_STEP, WIZARD_STEPS, type SetupStepState, type WizardStep,
} from '@/lib/assistant-setup';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { loadRead, useRead, warmReads } from '@/lib/query-cache';
import { agentAutonomyRead, appChatThreadRead, myAssistantRead, myInboxesRead, personalizationRead, useAssistantAccessRefresh } from '@/lib/reads';
import { EmailStep } from './EmailStep';
import { HelloStep } from './HelloStep';
import { HelpStep } from './HelpStep';
import { NameStep } from './NameStep';
import { saveName, type NameEdit } from './save-name';
import { AlreadySetUp, Finished, NoAssistant, SetupFailed, SetupGuest, SetupLoading, SetupOff } from './SetupScreens';

/** While something is about to change by itself (it is starting, an Owner is deciding). */
const WATCH_MS = 10_000;

type Assistant = NonNullable<MyAssistantView['assistant']>;

const problem = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

/**
 * Setting up your own assistant, full screen: name it, choose what it helps
 * with, connect email if they want that, and say hello if they like. Each step saves as
 * it goes, so a refresh or another device picks up where they were. Every
 * state in between has its own screen, with who can fix it and what is next.
 */
export function AssistantSetup() {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const agentsOn = isModuleEnabled(access, 'agents');
  const guest = access?.role === 'guest' || access?.role === 'agent';
  const read = myAssistantRead(isDemoMode);
  const { data: view, failed, reload } = useRead(access && agentsOn && !guest && teamMemberId ? read : null);
  useAssistantAccessRefresh(!!view);

  const state = view?.assistant?.state;
  const watching = !isDemoMode && !!view && (!view.assistant || (!!state && state !== 'working'));
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') loadRead(myAssistantRead(false), { force: true }).catch(() => undefined);
    }, WATCH_MS);
    return () => clearInterval(timer);
  }, [watching]);

  const screen = !access ? <SetupLoading />
    : guest ? <SetupGuest />
    : !agentsOn || view?.agents_on === false ? <SetupOff part="agents" />
    : !view ? failed ? <SetupFailed onRetry={reload} /> : <SetupLoading />
    : !view.enabled ? <SetupOff part="assistants" />
    : !view.assistant ? <NoAssistant label={view.label || 'Assistant'} />
    : null;
  if (screen || !view?.assistant) return <GuidedFrame steps={[]} current={0} hideProgress>{screen}</GuidedFrame>;
  return <Wizard key={view.assistant.id} view={view} assistant={view.assistant} isDemo={isDemoMode} />;
}

function Wizard({ view, assistant, isDemo }: { view: MyAssistantView; assistant: Assistant; isDemo: boolean }) {
  const router = useRouter();
  const { access, teamMemberId } = useAuth();
  /** Steps finished here, before the server has said so. */
  const [done, setDone] = useState<ReadonlySet<WizardStep>>(new Set());
  const [chosen, setChosen] = useState<WizardStep | null>(null);
  const [justFinished, setJustFinished] = useState(false);
  /** Going through it again is only remembered here: an assistant that is set up stays so, wherever they stop. */
  const [again, setAgain] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsaved, setUnsaved] = useState<{ step: WizardStep; state: SetupStepState; text: string } | null>(null);
  const [unnamed, setUnnamed] = useState<{ edit: NameEdit; text: string } | null>(null);

  const status = assistantSetupStatus(view, access)!;
  const finished = status.finished && !again;
  const viewer = `${teamMemberId}/${access?.role}`;

  // Where they were is read once: a save landing later must not move the page under them.
  if (!chosen && !finished) setChosen(status.next ?? 'name');

  // What the later steps show is read while they are on an earlier one, so each opens complete.
  const { id } = assistant;
  const { ready } = status;
  const mail = ready && emailInWorkspace(access);
  useEffect(() => {
    if (isDemo || !teamMemberId || finished) return;
    warmReads([
      personalizationRead(id, viewer), agentAutonomyRead(id, false), appChatThreadRead(id),
      ...(ready ? [assistantAccessRead(teamMemberId, id)] : []),
      ...(mail ? [assistantInboxesRead(teamMemberId, id), myInboxesRead(false)] : []),
    ]);
  }, [isDemo, teamMemberId, finished, id, viewer, ready, mail, chosen]);

  if (finished) return (
    <GuidedFrame steps={status.steps} current={0} hideProgress>
      <div key={justFinished ? 'finished' : 'already'} className="animate-fadeIn">
        {justFinished ? <Finished view={view} assistant={assistant} /> : (
          <AlreadySetUp assistant={assistant} isDemo={isDemo} error={error} onAgain={() => {
            setError(null);
            setDone(new Set());
            setChosen('name');
            setAgain(true);
          }} />
        )}
      </div>
    </GuidedFrame>
  );

  const keys = status.steps.map(step => step.key);
  const isOpen = (key: WizardStep) => !done.has(key) && status.steps.some(step => step.key === key && step.state === null);
  const after = (from: WizardStep) => WIZARD_STEPS.slice(WIZARD_STEPS.indexOf(from) + 1).find(key => keys.includes(key)) ?? 'hello';
  // Email went off again, or its abilities have arrived: they choose those before saying hello.
  const wanted = chosen && keys.includes(chosen) ? chosen : chosen ? after(chosen) : 'name';
  const step = wanted === 'hello' && status.ready && isOpen('help') && !isDemo ? 'help' : wanted;
  const index = keys.indexOf(step);
  const firstOpen = keys.findIndex(isOpen);

  const go = (key: WizardStep) => { setChosen(key); setError(null); };
  const back = () => go(keys[Math.max(0, index - 1)]);

  const record = (key: WizardStep, state: SetupStepState) => {
    setUnsaved(null);
    if (isDemo) return;
    saveMyAssistant(false, { setup: { step: STORED_STEP[key], state } })
      .catch(failure => setUnsaved({ step: key, state, text: `Your place was not saved. ${problem(failure, 'Check your connection.')}` }));
  };
  const next = (key: WizardStep, state: SetupStepState = 'done') => {
    // Before its abilities load nobody can choose any, so that step stays open and comes back.
    if (key !== 'help' || status.ready) {
      setDone(all => new Set([...all, key]));
      record(key, state);
    }
    go(after(key));
  };

  const rename = (edit: NameEdit) => {
    setUnnamed(null);
    saveName(id, viewer, edit)
      .catch(failure => setUnnamed({ edit, text: `Its name and picture were not saved. ${problem(failure, 'Check your connection.')}` }));
  };
  const chooseEmail = async (on: boolean) => {
    if (!isDemo) await saveMyAssistant(false, { setup: { email: on } });
  };

  const leave = () => {
    // Every choice is saved already. This only stops setup from asking again.
    if (!isDemo) saveMyAssistant(false, { setup: { deferred: true } }).catch(() => undefined);
    router.push(aiHomeHref('assistant'));
  };
  /** Everything they had to choose is saved, so setup is over without a hello too. */
  const skipHello = () => {
    if (!status.ready) return leave();
    if (!isDemo) saveMyAssistant(false, { setup: { step: STORED_STEP.hello, state: 'skipped' } }).catch(() => undefined);
    router.push(aiHomeHref('assistant'));
  };
  const finish = async () => {
    if (isDemo) { leave(); return; }
    setError(null);
    // Their assistant just answered, so the last screen shows at once. Refused, this step comes back and says why.
    setJustFinished(true);
    setAgain(false);
    try {
      await saveMyAssistant(false, { setup: { step: STORED_STEP.hello, state: 'done' } });
    } catch (failure) {
      setError(`Could not finish setup. ${problem(failure, 'Try again.')}`);
    }
  };

  const props = { view, assistant, isDemo };
  return (
    <GuidedFrame steps={status.steps} current={index} reached={Math.max(index, firstOpen)} onJump={i => go(keys[i])}
      headerAction={(isDemo || step !== 'hello') && <Button type="button" variant="ghost" size="sm" onClick={leave}>{isDemo || again ? 'Close' : 'Finish later'}</Button>}
      banner={isDemo ? (
        <p role="status" className="mb-8 flex items-start gap-2.5 rounded-lg bg-brand-500/[0.08] px-3.5 py-3 text-sm text-zinc-300 ring-1 ring-inset ring-brand-500/20">
          <Eye size={15} className="mt-0.5 flex-shrink-0 text-brand-300" aria-hidden="true" />
          <span>Demo: look around. Nothing you change here is saved.</span>
        </p>
      ) : undefined}>
      {unsaved && <OutcomeLine className="mb-6" outcome={{ tone: 'error', text: unsaved.text, onRetry: () => record(unsaved.step, unsaved.state) }} />}
      {unnamed && <OutcomeLine className="mb-6" outcome={{ tone: 'error', text: unnamed.text, onRetry: () => rename(unnamed.edit) }} />}
      {/* Keyed by step, so each one arrives fresh and takes focus. */}
      <div key={step} className="animate-fadeIn">
        {step === 'name' && <NameStep assistant={assistant} isDemo={isDemo} onNext={edit => { if (edit) rename(edit); next('name'); }} />}
        {step === 'help' && <HelpStep {...props} onEmail={chooseEmail} onBack={back} onNext={() => next('help')} />}
        {step === 'email' && <EmailStep {...props} onBack={back} onNext={state => next('email', state)} />}
        {step === 'hello' && <HelloStep {...props} error={error} onBack={back} later={!status.ready} onSkip={skipHello} onFinish={() => void finish()} />}
      </div>
    </GuidedFrame>
  );
}
