'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useModuleSwitch } from '@/components/settings/workspace/workspace-modules';
import { assistantPilotRead } from '@/components/ai/assistant/AssistantPilot';
import { GuidedFrame } from '@/components/setup/GuidedFrame';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { StepFrame } from '@/components/welcome/StepFrame';
import { isModuleEnabled } from '@/lib/access-control';
import { workspaceApi } from '@/lib/agent-workspace';
import { aiHomeHref, namesInWords } from '@/lib/ai-home';
import { mainServerKey, makeBackupPassphrase, serverStage, type RuntimeProvider } from '@/lib/ai-server';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { MODULE_IDS } from '@/lib/modules/registry';
import { invalidateTables, useRead, warmRead } from '@/lib/query-cache';
import { aiServerRead, assistantSettingsRead } from '@/lib/reads';
import { AFTER_SETUP_PATH } from '@/lib/setup/gate';
import { useApp } from '@/lib/store';
import { ConnectStep, type MadeKey } from './ConnectStep';
import { FinishScreen, OverviewScreen } from './EndScreens';
import { AI_SETUP_STEPS } from './parts';
import { PickStep } from './PickStep';
import { isProvider, keyWasRemoved, landingPlace, readMemory, writeMemory, type AiChoice, type Place, type SetupMemory } from './setup-memory';
import { TryStep } from './TryStep';
import { useNow, useWatch } from './use-watch';

const SETUP_TAB = aiHomeHref('setup');

/** Setting up the company's AI, full screen: who may, then where it really stands. */
export function AiSetupWizard() {
  const router = useRouter();
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  if (isDemoMode) return (
    <Gate>
      <StepFrame title="Not in the sample workspace" description="AI setup connects a real server, so it is not part of the demo. In your own workspace it starts here."
        onSubmit={() => router.push(aiHomeHref())} primaryLabel="Back to AI Agents" />
    </Gate>
  );
  if (!access || !teamMemberId) return <Loading />;
  if (access.role !== 'owner' || access.status !== 'active') return <NotOwner agentsOn={isModuleEnabled(access, 'agents')} />;
  if (!isModuleEnabled(access, 'agents')) return <TurnOnAgents />;
  return <OwnerWizard key={teamMemberId} memberId={teamMemberId} />;
}

function Gate({ children }: { children: ReactNode }) {
  return <GuidedFrame steps={AI_SETUP_STEPS} current={0} hideProgress>{children}</GuidedFrame>;
}

function Loading() {
  return (
    <GuidedFrame steps={AI_SETUP_STEPS} current={0} hideProgress>
      <Skeleton label="Checking your AI setup" className="space-y-4">
        <Bone className="h-8 w-64 max-w-full" /><Bone className="h-4 w-full max-w-md" /><Bone className="h-28 w-full" /><Bone className="h-28 w-full" />
      </Skeleton>
    </GuidedFrame>
  );
}

function NotOwner({ agentsOn }: { agentsOn: boolean }) {
  const router = useRouter();
  const { team } = useApp();
  const owners = team.filter((member) => member.role === 'owner' && member.status === 'active').map((member) => member.name);
  return (
    <Gate>
      <StepFrame title="An Owner sets this up"
        description={owners.length ? `Ask ${namesInWords(owners)} to connect the company's AI. Your own assistant can start after that.` : "Ask an Owner of this workspace to connect the company's AI. Your own assistant can start after that."}
        onSubmit={() => router.push(agentsOn ? aiHomeHref() : AFTER_SETUP_PATH)} primaryLabel={agentsOn ? 'Go to AI Agents' : 'Go to Dashboard'} />
    </Gate>
  );
}

function TurnOnAgents() {
  const router = useRouter();
  const { enabled, save, saving } = useModuleSwitch();
  const [error, setError] = useState<string | null>(null);
  const turnOn = async () => {
    setError(null);
    const result = await save(MODULE_IDS.filter((id) => id === 'agents' || enabled.includes(id)));
    if (!result.ok) setError(`Could not turn on AI agents. ${result.message}`);
  };
  return (
    <Gate>
      <StepFrame title="Turn on AI agents" description="AI agents are off in this workspace. Turning them on adds AI Agents to the menu. Nothing runs until you connect a server."
        onSubmit={() => void turnOn()} onSkip={() => router.push(AFTER_SETUP_PATH)} skipLabel="Not now"
        primaryLabel="Turn on and continue" busy={saving} busyLabel="Turning on" error={error} />
    </Gate>
  );
}

function OwnerWizard({ memberId }: { memberId: string }) {
  const router = useRouter();
  const { setApiKeyPaused } = useApp();
  const [memory, setMemory] = useState<SetupMemory>(() => readMemory(memberId));
  const [place, setPlace] = useState<Place | null>(null);
  const [made, setMade] = useState<MadeKey | null>(null);
  const [passphrase] = useState(() => makeBackupPassphrase());
  const [switching, setSwitching] = useState<RuntimeProvider | null>(null);
  /** Picking an AI also makes the key they asked for: this browser never knew their first choice. */
  const [keyAfterPick, setKeyAfterPick] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'leave' | MadeKey['mode'] | null>(null);

  const server = useRead(aiServerRead);
  const settings = useRead(assistantSettingsRead);
  const watch = useWatch(aiServerRead, place === 'connect' ? 5000 : 15_000);
  const now = useNow(5000);

  const view = server.data ?? null;
  const listed = !!made && !!view?.keys.some((key) => key.id === made.id);
  // A key just made that the last look has not listed yet is waiting, whatever that look said.
  const justMade = !!made && !made.seen && !listed;
  const serverKey = view ? view.keys.find((key) => key.id === made?.id) ?? (justMade ? null : mainServerKey(view)) : null;
  const stage = justMade ? 'waiting' : serverStage(serverKey, new Date(now));
  if (made && listed && !made.seen) setMade({ ...made, seen: true });
  // The step to open on is settled once, by the first answer. After that the person moves.
  if (view && place === null) setPlace(landingPlace(stage, memory));

  // The test step opens on its state: it is read while the server is being connected.
  const assistantsOn = settings.data?.enabled === true;
  useEffect(() => {
    if (assistantsOn && stage === 'ready' && place !== 'try') void warmRead(assistantPilotRead(memberId));
  }, [assistantsOn, stage, place, memberId]);

  const unsaved = !!made && stage === 'waiting';
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unsaved]);

  const remember = (patch: SetupMemory | null) => {
    const next = patch ? { ...memory, ...patch } : {};
    setMemory(next);
    writeMemory(memberId, patch ? next : null);
  };
  const go = (next: Place) => {
    setError(null);
    setPlace(next);
  };
  const leave = () => router.push(SETUP_TAB);

  const makeKey = async (mode: MadeKey['mode'], choice = memory.choice) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const old = serverKey?.id;
      const result = await workspaceApi<{ key: { id: string }; secret: string }>('/api/workspace/ai-server/key', { method: 'POST', body: old ? { replace_key_id: old } : {} });
      setMade({ id: result.key.id, secret: result.secret, mode, seen: false });
      setSwitching(null);
      remember({ choice, keyId: result.key.id, active: mode === 'install' || memory.active });
      setPlace('connect');
      invalidateTables(['api_keys']);
      void warmRead(aiServerRead, { force: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not make the key. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };
  /** A key a server already uses stops everything the moment it is replaced; one nothing used can just go. */
  const askForKey = (mode: MadeKey['mode']) => {
    if (serverKey && (serverKey.last_used_at || serverKey.heartbeat)) return setConfirm(mode);
    if (mode === 'install' && !memory.choice) {
      setKeyAfterPick(true);
      return go('pick');
    }
    void makeKey(mode);
  };
  const resume = async () => {
    if (!serverKey || busy) return;
    setBusy(true);
    setError(null);
    try {
      await setApiKeyPaused(serverKey.id, false);
      await warmRead(aiServerRead, { force: true });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not resume the connection. Try again.');
    } finally {
      setBusy(false);
    }
  };

  if (!view || !place) return server.failed ? (
    <GuidedFrame steps={AI_SETUP_STEPS} current={0} hideProgress headerAction={<Button variant="ghost" size="sm" onClick={leave}>Close</Button>}>
      <EmptyState variant="error" title="Could not check your AI setup" description="Check your connection and try again." onRetry={server.reload} />
    </GuidedFrame>
  ) : <Loading />;

  const reported = isProvider(serverKey?.heartbeat?.provider) ? serverKey.heartbeat.provider : null;
  const connectedBefore = !!serverKey?.heartbeat;
  // A server that stops under the test or the overview shows what happened, in the same place it gets fixed.
  const broken = place === 'overview' ? stage !== 'ready'
    : place === 'try' && ['none', 'waiting', 'offline', 'paused', 'provider'].includes(stage);
  const shown: Place = broken ? 'connect' : place;
  const guided = !!memory.active || shown === 'pick' ? !switching && !(shown === 'pick' && connectedBefore) : !connectedBefore && made?.mode !== 'replace';

  const pick = (choice: AiChoice) => {
    const model = choice === memory.choice ? memory.model : undefined;
    if (connectedBefore) {
      if (isProvider(choice)) setSwitching(choice);
      remember({ choice, model });
      return go('connect');
    }
    remember({ choice, model });
    if (keyAfterPick) {
      setKeyAfterPick(false);
      return void makeKey('install', choice);
    }
    go('connect');
  };
  const fromConnect = () => {
    if (switching) {
      setSwitching(null);
      return go('overview');
    }
    setMade(null);
    go(memory.active ? 'try' : 'overview');
  };
  const connectBack = switching ? () => { setSwitching(null); go('pick'); }
    : ['none', 'waiting', 'provider'].includes(stage) && made?.mode !== 'replace' ? () => go('pick') : undefined;

  const screen = () => {
    switch (shown) {
      case 'pick':
        return connectedBefore
          ? <PickStep key="change" initial={reported ?? 'codex'} current={reported} onPick={pick} onBack={() => go(stage === 'ready' ? 'overview' : 'connect')} />
          : <PickStep key="pick" initial={memory.choice ?? 'codex'} onPick={pick} />;
      case 'connect':
        return (
          <ConnectStep stage={stage} view={view} serverKey={serverKey} choice={memory.choice ?? reported ?? 'codex'} model={memory.model}
            onModel={(model) => remember({ model })} made={made} removed={stage === 'none' && (!!made?.seen || keyWasRemoved(view, memory))}
            watch={watch} busy={busy} error={error} passphrase={passphrase} switching={switching}
            onMake={askForKey} onResume={() => void resume()} onNext={fromConnect} onBack={connectBack} />
        );
      case 'try':
        return (
          <TryStep memberId={memberId} view={view} serverKey={serverKey} onBack={() => go(memory.active ? 'connect' : 'overview')}
            onSkip={() => { remember(null); go('finish'); }}
            works={(answer) => <FinishScreen key="works" answer={answer} assistantsOn onArrive={() => { if (memory.active) remember(null); }} />} />
        );
      case 'finish':
        return <FinishScreen answer={null} assistantsOn={settings.data?.enabled === true} onBack={() => go('try')} />;
      default:
        return serverKey && (
          <OverviewScreen view={view} serverKey={serverKey} onTry={() => go('try')} onChangeAi={() => go('pick')}
            onReplaceKey={() => askForKey('replace')} onClose={leave} />
        );
    }
  };

  const current = shown === 'pick' ? 0 : shown === 'connect' ? 1 : 2;
  return (
    <GuidedFrame steps={AI_SETUP_STEPS} current={current} hideProgress={!guided || shown === 'overview' || shown === 'finish'}
      headerAction={<Button variant="ghost" size="sm" onClick={() => { if (unsaved) setConfirm('leave'); else leave(); }}>
        {guided ? 'Finish later' : 'Close'}
      </Button>}>
      <div key={shown} className="animate-fadeIn">{screen()}</div>
      <ConfirmDialog isOpen={confirm === 'leave'} onClose={() => setConfirm(null)} onConfirm={leave}
        title="Leave setup?" confirmLabel="Leave" variant="default"
        message="PM cannot show this connection key again. If the server already has it, it still connects. If not, you make a new key when you come back." />
      <ConfirmDialog isOpen={confirm === 'install' || confirm === 'replace'} onClose={() => setConfirm(null)}
        onConfirm={() => { if (confirm === 'install' || confirm === 'replace') void makeKey(confirm); }}
        title="Replace the key?" confirmLabel="Replace key" variant="danger"
        message="The old key stops working at once. Your agents and assistants cannot answer until the server has the new one." />
    </GuidedFrame>
  );
}
