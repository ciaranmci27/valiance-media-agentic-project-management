'use client';

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Clock, Download, KeyRound, RefreshCw } from 'lucide-react';
import { CopyButton, SecretOnce } from '@/components/agent/ConnectPanel';
import { Button } from '@/components/ui/Button';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { ChoiceCard, ChoiceGroup, StepFooter, StepPanel, Stepper, type FlowStep } from '@/components/ui/Stepper';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { Select } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { currentVersion } from '@/lib/updates/config';
import { ServerUpdateGuide } from './AiServerUpdates';
import { toast } from '@/components/ui/Toast';
import { workspaceApi } from '@/lib/agent-workspace';
import {
  agentRuntimeImage, AI_SERVER_SECRET_PATTERN, AI_SERVER_DOCS_URL, BACKUP_PASSPHRASE_NOTE, makeBackupPassphrase, AI_SERVER_KEY_CAN, AI_SERVER_KEY_CANNOT, aiServerDownLine, aiServerDownSince, aiServerWorking, liveChecks, pmUrlFrom, RUNTIME_PROVIDERS,
  serverRelease, runtimeCommands, runtimeComposeFile, runtimeEnvFile, type AiServerView, type LiveCheck, type RuntimeProvider,
} from '@/lib/ai-server';
import { useDemo } from '@/lib/demo-context';
import { invalidateTables, warmRead } from '@/lib/query-cache';
import { aiServerReadFor } from '@/lib/reads';

type Kind = 'standard' | 'own';

const STANDARD_STEPS: readonly FlowStep[] = [
  { key: 'runtime', label: 'Server' },
  { key: 'key', label: 'Connection' },
  { key: 'provider', label: 'AI provider' },
  { key: 'download', label: 'Install' },
  { key: 'check', label: 'Check' },
];
const OWN_STEPS: readonly FlowStep[] = [STANDARD_STEPS[0], STANDARD_STEPS[1], STANDARD_STEPS[4]];

/** Saves a text file from the browser; nothing is sent anywhere. */
function saveFile(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Owner-only installation. Provider credentials and backups stay in the local file. */
export function AiServerSetup({ active, view, reload, onDone, onHostKey, initialSecret, startAt = 0 }: {
  active: boolean;
  view: AiServerView | null;
  /** A key just made elsewhere (Replace key), shown once on the key step and filled into .env. */
  initialSecret?: string;
  /** "I have my own" for only some company agents: a host key for the agents ticked (AgentServerDialog). */
  onHostKey?: () => void;
  reload: () => void;
  onDone: () => void;
  /** Opened again from a connected card: straight to the live check. */
  startAt?: number;
}) {
  const { isDemoMode } = useDemo();
  const [kind, setKind] = useState<Kind>('standard');
  const [showKeyDetails, setShowKeyDetails] = useState(false);
  const steps = kind === 'standard' ? STANDARD_STEPS : OWN_STEPS;
  const [index, setIndex] = useState(startAt);
  const [reached, setReached] = useState(startAt);
  const [secret, setSecret] = useState<string | null>(initialSecret ?? null);
  const [madeId, setMadeId] = useState<string | null>(null);
  const [savedKey, setSavedKey] = useState('');
  const [making, setMaking] = useState(false);
  const [provider, setProvider] = useState<RuntimeProvider>('codex');
  const [model, setModel] = useState('');
  const [keyOnServer, setKeyOnServer] = useState(false);
  const [providerKey, setProviderKey] = useState('');
  // Made here and only ever put in the .env file: the app never receives it, so it can never open a backup.
  const [backupPassphrase] = useState(() => makeBackupPassphrase());
  const existing = view?.keys.filter((key) => !key.paused_at) ?? [];
  const serverKey = secret ?? savedKey;
  const matched = existing.find((key) => serverKey.startsWith(key.prefix));
  const hasKey = !!secret || (!!matched && AI_SERVER_SECRET_PATTERN.test(savedKey));
  // If an existing key disappeared while installing, return to the connection step.
  const current = !hasKey && index > 1 && index !== 4 ? 1 : index;
  const step = steps[current].key;
  const providerInfo = RUNTIME_PROVIDERS[provider];

  const changeProvider = (next: RuntimeProvider) => {
    if (next === provider) return;
    setProvider(next);
    setModel(RUNTIME_PROVIDERS[next].models[0]?.value ?? '');
    setProviderKey('');
    setKeyOnServer(false);
    setReached(current);
  };

  const go = (next: number) => {
    setIndex(next);
    setReached((r) => Math.max(r, next));
  };

  const makeKey = async () => {
    setMaking(true);
    try {
      const made = await workspaceApi<{ secret: string; key: { id: string } }>('/api/workspace/ai-server/key', { method: 'POST' });
      setSecret(made.secret);
      setMadeId(made.key.id);
      setSavedKey('');
      invalidateTables(['api_keys']);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not make the key. Try again.');
    } finally {
      setMaking(false);
    }
  };

  // The live check reads the heartbeat every few seconds while it is on screen.
  useEffect(() => {
    if (!active || step !== 'check') return;
    // Ignore the normal TTL but join any ongoing check. Superseding a slow
    // request on each tick could leave the wizard waiting indefinitely.
    const poll = { ...aiServerReadFor(isDemoMode), ttlMs: 0 };
    const check = () => {
      if (document.visibilityState === 'visible') void warmRead(poll);
    };
    check();
    const timer = setInterval(check, 5000);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [active, step, isDemoMode]);

  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const timeZone = typeof Intl === 'undefined' ? 'UTC' : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const version = view?.app_version || currentVersion();
  const compose = useMemo(() => runtimeComposeFile({ image: agentRuntimeImage(), version }), [version]);
  const { env, error } = useMemo(() => {
    if (!hasKey || kind !== 'standard') return {};
    try {
      return { env: runtimeEnvFile({ pmUrl: pmUrlFrom(origin), key: serverKey, provider, model, providerKey, keyOnServer, timeZone, backupPassphrase }) };
    } catch (issue) {
      return { error: issue instanceof Error ? issue.message : 'Check your connection settings.' };
    }
  }, [hasKey, kind, origin, serverKey, provider, model, providerKey, keyOnServer, timeZone, backupPassphrase]);
  // A different server reporting in cannot confirm a new installation.
  const target = madeId ? existing.find((key) => key.id === madeId) : matched;
  const checks = liveChecks(view && serverKey ? { ...view, heartbeat: target?.heartbeat ?? null } : view,
    hasKey && kind === 'standard' ? provider : null);
  const working = aiServerWorking(checks);
  const lastAvailable = !hasKey ? 1 : !env && kind === 'standard' ? 2 : steps.length - 1;

  return (
    <div className="space-y-6">
      <Stepper steps={steps} current={current} reached={making ? -1 : Math.min(reached, lastAvailable)} onJump={go} label="AI server setup progress" />

      {step === 'runtime' && (
        <StepPanel stepKey="ai-runtime" title="Connect one server for your team"
          description="Use a computer you control that stays on and has Docker Compose. One connection runs your personal assistants and company agents.">
          <p className="text-sm text-zinc-300">You’ll choose an AI provider, save two private files and start the server. Only an owner should handle these files. Never send them to IT or paste them into chat.</p>
          <div className="mt-4 space-y-3">
            <Checkbox label="Use my own software instead of the standard server" checked={kind === 'own'}
              onChange={(own) => { setKind(own ? 'own' : 'standard'); setReached(0); }} />
            {kind === 'own' && <Button size="sm" variant="secondary" href={AI_SERVER_DOCS_URL} target="_blank" rel="noreferrer">Custom software requirements</Button>}
          </div>
          <StepFooter onNext={() => go(1)} nextLabel={kind === 'own' ? 'Use custom software' : 'Use this server'}
            extra={!secret && <Button variant="secondary" onClick={onDone}>Finish later</Button>} />
        </StepPanel>
      )}

      {step === 'key' && (
        <StepPanel stepKey="ai-key" title="Connect to this workspace"
          description="One private key lets the server pick up work and collect each agent’s credentials. Keep it on a trusted server.">
          <Button size="sm" variant="secondary" aria-expanded={showKeyDetails} aria-controls="server-key-details" onClick={() => setShowKeyDetails(!showKeyDetails)}>
            {showKeyDetails ? 'Hide key details' : 'Show key details'}
          </Button>
          <div id="server-key-details" hidden={!showKeyDetails} className="mt-3 text-sm text-zinc-300">
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="rounded-2xl bg-white/[0.025] p-4 ring-1 ring-inset ring-white/[0.06]">
                <p className="text-sm font-medium text-white">What it can do</p>
                <ul className="mt-2 space-y-1.5">
                  {AI_SERVER_KEY_CAN.map((line) => (
                    <li key={line} className="flex items-start gap-2 text-xs leading-relaxed text-zinc-300"><Check size={13} className="mt-0.5 flex-shrink-0 text-emerald-300" aria-hidden="true" />{line}</li>
                  ))}
                </ul>
              </div>
              <div className="rounded-2xl bg-white/[0.025] p-4 ring-1 ring-inset ring-white/[0.06]">
                <p className="text-sm font-medium text-white">What it never does</p>
                <ul className="mt-2 space-y-1.5">
                  {AI_SERVER_KEY_CANNOT.map((line) => (
                    <li key={line} className="flex items-start gap-2 text-xs leading-relaxed text-zinc-300"><KeyRound size={13} className="mt-0.5 flex-shrink-0 text-zinc-500" aria-hidden="true" />{line}</li>
                  ))}
                </ul>
              </div>
            </div>
            {secret && kind === 'standard' && (
              <div className="mt-4"><CopyButton text={secret} what="AI server key" label="Copy server key" /></div>
            )}
          </div>
          <div className="mt-4">
            {secret ? kind === 'standard' ? (
              <p className="text-sm text-zinc-300">Your connection is ready to install. The private file will include your key automatically. Save it before leaving setup.</p>
            ) : (
              <SecretOnce secret={{ secret }} heading="Save this key now. It is shown once." what="AI server key" copyLabel="Copy key"
                hint="Add it to the private settings of your own server software." />
            ) : existing.length > 0 ? (
              <div className="space-y-3">
                <TextInput type="password" label="Saved AI server key" value={savedKey} autoComplete="off" onChange={setSavedKey}
                  description="Reuse your existing key from the server’s .env file. It stays in this browser."
                  error={savedKey && !hasKey ? 'Use the full key for an active server in this workspace.' : undefined} />
                <p className="text-xs text-zinc-400">Lost your key? Use Replace key in the AI server menu to disconnect the old server and create a new key.</p>
              </div>
            ) : (
              <p className="text-sm text-zinc-300">PM will make one key for this server. No separate key is needed for each person.</p>
            )}
          </div>
          {kind === 'own' && onHostKey && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-zinc-400">Use a host key to run only selected company agents.</p>
              <Button size="sm" variant="secondary" onClick={onHostKey}>Create host key</Button>
            </div>
          )}
          {hasKey || existing.length ? (
            <StepFooter onBack={() => go(0)} onNext={() => go(2)} nextDisabled={!hasKey} busy={making}
              extra={!secret && <Button variant="secondary" onClick={onDone}>Close setup</Button>} />
          ) : (
            <StepFooter onBack={() => go(0)} onNext={() => void makeKey()} nextLabel="Create connection" busy={making} busyLabel="Connecting" />
          )}
        </StepPanel>
      )}

      {step === 'provider' && (
        <StepPanel stepKey="ai-provider" title="Which AI does it use?"
          description="Your assistants and agents use this provider. Sign in on the server or use a paid API account.">
          <ChoiceGroup label="AI provider" className="grid gap-3 sm:grid-cols-3">
            {(Object.keys(RUNTIME_PROVIDERS) as RuntimeProvider[]).map((id) => (
              <ChoiceCard key={id} id={`provider-${id}`} selected={provider === id} focusable={provider === id} onSelect={() => changeProvider(id)}
                icon={<ProviderLogo provider={RUNTIME_PROVIDERS[id].logo} size="sm" decorative />}
                title={RUNTIME_PROVIDERS[id].title} description={RUNTIME_PROVIDERS[id].line} />
            ))}
          </ChoiceGroup>
          {providerInfo.envKey ? (
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <Select visibleLabel="Model" value={model} options={providerInfo.models} onChange={setModel} />
              <div className="space-y-3">
                {!keyOnServer && <TextInput type="password" label={providerInfo.title} value={providerKey} onChange={setProviderKey} autoComplete="off" required
                  description="This browser adds it to your private file. PM never receives it." />}
                <Checkbox label="Add the API key on the server instead" checked={keyOnServer}
                  onChange={(checked) => { setKeyOnServer(checked); setProviderKey(''); }} />
              </div>
            </div>
          ) : <p className="mt-4 text-sm text-zinc-300">The server automatically selects a model available to your ChatGPT account.</p>}
          <StepFooter onBack={() => go(1)} onNext={() => go(3)} nextDisabled={!env}
            error={providerInfo.envKey && !keyOnServer && !providerKey ? undefined : error} />
        </StepPanel>
      )}

      {step === 'download' && env && (
        <StepPanel stepKey="ai-download" title="Install on your server"
          description="Save both files in a private folder on the server. Keep the exact names below. Before replacing an existing .env file, save a private copy. Open a terminal in that folder.">
          <div className="grid gap-4 lg:grid-cols-2">
            <FileBlock name="compose.yml" text={compose} />
            <FileBlock name=".env" text={env} note="Contains private keys. Keep this file out of shared folders." />
          </div>
          <p className="mt-4 text-sm text-zinc-300">{BACKUP_PASSPHRASE_NOTE} If you already have backups, keep the original passphrase in .env.</p>
          {keyOnServer && <p className="mt-3 text-sm text-zinc-200" role="status">Before starting, open .env on the server. Paste your {providerInfo.title} after <code>{providerInfo.envKey}=</code> and save the file.</p>}
          <div className="mt-5 rounded-2xl bg-white/[0.025] p-4 ring-1 ring-inset ring-white/[0.06]">
            <p className="text-sm font-medium text-white">Then run</p>
            <ol className="mt-2 space-y-2">
              {runtimeCommands(provider, keyOnServer).map((command, i) => (
                <li key={command} className="flex flex-wrap items-center gap-2">
                  <code className="min-w-0 flex-auto basis-56 select-all rounded-lg bg-white/[0.06] px-3 py-2 font-mono text-xs wrap-anywhere text-white">{command}</code>
                  <CopyButton text={command} what="Command" />
                  {i === 1 && <span className="w-full text-xs text-zinc-500">Once: it shows a code to sign in with your ChatGPT account.</span>}
                </li>
              ))}
            </ol>
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-auto basis-56">
              <h3 className="text-sm font-medium text-white">Update with PM</h3>
              <p className="mt-1 text-xs text-zinc-400">Optional. Link once after connecting. When a PM update goes live, the AI server follows between jobs.</p>
            </div>
            <ServerUpdateGuide guide="link" version={version} />
          </div>
          <StepFooter onBack={() => go(2)} onNext={() => go(4)} nextLabel="I ran it" />
        </StepPanel>
      )}

      {step === 'check' && (
        <StepPanel stepKey="ai-check" title={working ? 'Server connected' : 'Checking your AI server'}
          description={working ? 'The server is ready. Send a message to your own assistant next to check that it replies.' : 'This updates on its own every few seconds. Each step says what to do if it is stuck.'}>
          <ul className="divide-y divide-white/[0.06] rounded-2xl bg-white/[0.025] ring-1 ring-inset ring-white/[0.06]" aria-live="polite">
            {checks.map((check) => <CheckRow key={check.key} check={check} heartbeat={serverKey ? target?.heartbeat : view?.heartbeat} />)}
          </ul>
          <StepFooter onBack={() => go(kind === 'standard' && env ? 3 : 1)} onNext={onDone} nextLabel={working ? 'Done' : 'Finish later'}
            extra={<Button variant="secondary" icon={<RefreshCw size={14} aria-hidden="true" />} onClick={reload}>Retry</Button>} />
        </StepPanel>
      )}
    </div>
  );
}

function FileBlock({ name, text, note }: { name: string; text: string; note?: string }) {
  const [preview, setPreview] = useState(false);
  return (
    <div className="flex min-w-0 flex-col rounded-2xl bg-white/[0.025] p-4 ring-1 ring-inset ring-white/[0.06]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-mono text-sm text-white">{name}</p>
        <Button size="sm" variant="secondary" aria-label={`Download ${name}`} icon={<Download size={14} aria-hidden="true" />} onClick={() => saveFile(name, text)}>Download</Button>
      </div>
      {name !== '.env' && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" aria-expanded={preview} onClick={() => setPreview(!preview)}>{preview ? 'Hide' : 'Preview'}</Button>
          <CopyButton text={text} what={name} />
        </div>
      )}
      {note && <p className="mt-1 text-xs text-zinc-500">{note}</p>}
      {name !== '.env' && preview && <pre className="mt-3 max-h-72 overflow-auto font-mono text-xs text-zinc-300">{text}</pre>}
    </div>
  );
}

const CHECK_ICON = {
  done: { icon: Check, className: 'bg-emerald-500/[0.14] text-emerald-300', label: 'Done' },
  waiting: { icon: Clock, className: 'bg-white/[0.06] text-zinc-400', label: 'Waiting' },
  problem: { icon: AlertTriangle, className: 'bg-amber-500/[0.14] text-amber-300', label: 'Needs a fix' },
} as const;

function CheckRow({ check, heartbeat }: { check: LiveCheck; heartbeat?: AiServerView['heartbeat'] }) {
  const title = check.key === 'reached' ? 'Workspace connection' : check.key === 'keys' ? 'Agent keys' : check.title;
  const line = check.key === 'reached' && check.state === 'done' && heartbeat
    ? `The server can reach this workspace.${serverRelease(heartbeat.version) ? ` Version ${heartbeat.version}.` : ''}${heartbeat.model ? ` Model ${heartbeat.model}.` : ''} Hosting ${heartbeat.agents_hosted} ${heartbeat.agents_hosted === 1 ? 'agent' : 'agents'}.`
    : check.line;
  const state = CHECK_ICON[check.state];
  const Icon = state.icon;
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <span className={`flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full ${state.className}`}>
        <Icon size={13} aria-hidden="true" />
        <span className="sr-only">{state.label}</span>
      </span>
      <div className="min-w-0">
        <p className="text-sm font-medium text-zinc-100">{title}{check.optional && <span className="ml-1.5 text-xs font-normal text-zinc-500">Optional</span>}</p>
        <p className="break-words text-xs text-zinc-400">{line}</p>
      </div>
    </li>
  );
}

/** The AI server's one health line on the card, once set up: Connected, Waiting or Needs a fix, and why. */
export function aiServerHealth(view: AiServerView | null): { status: 'connected' | 'waiting' | 'problem'; line: string } {
  // Down (the alert people were told about): said plainly, before any check.
  const downSince = aiServerDownSince(view);
  if (downSince) return { status: 'problem', line: `${aiServerDownLine(downSince)} Make sure the server is on.` };
  const checks = liveChecks(view, null);
  if (aiServerWorking(checks)) {
    const beat = view?.heartbeat;
    return {
      status: 'connected',
      line: `Your AI provider is ready. The server is listening for messages and hosts ${beat?.agents_hosted ?? 0} ${beat?.agents_hosted === 1 ? 'agent' : 'agents'}.`,
    };
  }
  const problem = checks.find((check) => check.state === 'problem');
  if (problem) {
    const issue = {
      reached: 'The server stopped reporting. Make sure it is still running.',
      provider: 'Your AI provider needs a working sign-in or API key.',
      listening: 'The server cannot receive new messages.',
      keys: 'Some agents are missing keys. Allow a minute for the server to collect them.',
      typing: problem.line,
    }[problem.key];
    return { status: 'problem', line: `${issue} Check the connection for troubleshooting steps.` };
  }
  if (!view?.heartbeat) return { status: 'waiting', line: 'Start the server, then check the connection to see when it reaches this workspace.' };
  return { status: 'waiting', line: checks.find((check) => check.state === 'waiting' && !check.optional)?.line ?? 'Waiting for your AI server.' };
}

