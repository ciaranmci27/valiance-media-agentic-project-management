'use client';

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Clock, Download, KeyRound, Package, RefreshCw, Wrench } from 'lucide-react';
import { CopyButton, SecretOnce } from '@/components/agent/ConnectPanel';
import { Button } from '@/components/ui/Button';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { ChoiceCard, ChoiceGroup, StepFooter, StepPanel, Stepper, type FlowStep } from '@/components/ui/Stepper';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { toast } from '@/components/ui/Toast';
import { workspaceApi } from '@/lib/agent-workspace';
import {
  agentRuntimeImage, AI_SERVER_DOCS_URL, BACKUP_PASSPHRASE_NOTE, makeBackupPassphrase, AI_SERVER_KEY_CAN, AI_SERVER_KEY_CANNOT, aiServerDownLine, aiServerDownSince, aiServerWorking, liveChecks, pmUrlFrom, RUNTIME_PROVIDERS,
  runtimeCommands, runtimeComposeFile, runtimeEnvFile, type AiServerView, type LiveCheck, type RuntimeProvider,
} from '@/lib/ai-server';
import { invalidateTables } from '@/lib/query-cache';

type Kind = 'standard' | 'own';

const STANDARD_STEPS: readonly FlowStep[] = [
  { key: 'runtime', label: 'Runtime' },
  { key: 'key', label: 'Key' },
  { key: 'provider', label: 'AI provider' },
  { key: 'download', label: 'Files' },
  { key: 'check', label: 'Check' },
];
const OWN_STEPS: readonly FlowStep[] = [STANDARD_STEPS[0], STANDARD_STEPS[1], STANDARD_STEPS[4]];

/** A placeholder for the key when it was made earlier and is not on screen any more. */
const KEY_PLACEHOLDER = 'paste-your-ai-server-key-here';

/** Saves a text file from the browser; nothing is sent anywhere. */
function saveFile(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Connect the AI server, one thing per screen (DESIGN Rule 18), on the AI
 * server card (Owners): choose the standard runtime or your own, make the
 * AI server key (shown once), choose the AI provider, download compose.yml
 * and .env made here in the browser (the key and this app's address filled
 * in; a model API key and the backup passphrase never leave the browser), then a live check driven by
 * the runtime's heartbeat. "I have my own" skips the provider and files and
 * links the contract.
 */
export function AiServerSetup({ view, reload, onDone, onHostKey, initialSecret, startAt = 0 }: {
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
  const [kind, setKind] = useState<Kind>('standard');
  const steps = kind === 'standard' ? STANDARD_STEPS : OWN_STEPS;
  const [index, setIndex] = useState(startAt);
  const [reached, setReached] = useState(startAt);
  const [secret, setSecret] = useState<string | null>(initialSecret ?? null);
  const [making, setMaking] = useState(false);
  const [provider, setProvider] = useState<RuntimeProvider>('codex');
  const [providerKey, setProviderKey] = useState('');
  // Made here and only ever put in the .env file: the app never receives it, so it can never open a backup.
  const [backupPassphrase] = useState(() => makeBackupPassphrase());
  const step = steps[Math.min(index, steps.length - 1)].key;
  const hasKey = !!secret || (view?.keys.length ?? 0) > 0;

  const go = (next: number) => {
    setIndex(next);
    setReached((r) => Math.max(r, next));
  };

  const makeKey = async () => {
    setMaking(true);
    try {
      const made = await workspaceApi<{ secret: string }>('/api/workspace/ai-server/key', { method: 'POST' });
      setSecret(made.secret);
      invalidateTables(['api_keys']);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not make the key. Try again.');
    } finally {
      setMaking(false);
    }
  };

  // The live check reads the heartbeat every few seconds while it is on screen.
  useEffect(() => {
    if (step !== 'check') return;
    const timer = setInterval(reload, 5000);
    return () => clearInterval(timer);
  }, [step, reload]);

  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const timeZone = typeof Intl === 'undefined' ? 'UTC' : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const compose = useMemo(() => runtimeComposeFile({ image: agentRuntimeImage(), version: view?.app_version ?? 'latest' }), [view?.app_version]);
  const env = useMemo(() => runtimeEnvFile({ pmUrl: pmUrlFrom(origin), key: secret ?? KEY_PLACEHOLDER, provider, providerKey, timeZone, backupPassphrase }),
    [origin, secret, provider, providerKey, timeZone, backupPassphrase]);
  const envNote = [
    secret ? null : 'Paste your AI server key where it says so.',
    BACKUP_PASSPHRASE_NOTE,
    (view?.keys.length ?? 0) > 0 ? 'If your server already has one, keep that one.' : null,
  ].filter(Boolean).join(' ');
  const checks = liveChecks(view, kind === 'standard' ? provider : null);
  const working = aiServerWorking(checks);

  return (
    <div className="space-y-6">
      <Stepper steps={steps} current={Math.min(index, steps.length - 1)} reached={reached} onJump={go} label="AI server setup progress" />

      {step === 'runtime' && (
        <StepPanel stepKey="ai-runtime" title="What runs your agents?"
          description="The AI server is a program on a computer you control. This app keeps the work; the AI server runs the AI for every assistant and agent on it.">
          <ChoiceGroup label="Runtime" className="grid gap-3 sm:grid-cols-2">
            <ChoiceCard id="runtime-standard" selected={kind === 'standard'} focusable={kind === 'standard'} onSelect={() => setKind('standard')}
              icon={<Package size={18} />} title="Standard runtime (recommended)"
              description="A ready-made program. You download two files and run one command on any server with Docker."
              meta="About ten minutes" />
            <ChoiceCard id="runtime-own" selected={kind === 'own'} focusable={kind === 'own'} onSelect={() => setKind('own')}
              icon={<Wrench size={18} />} title="I have my own"
              description={<>Your own program that follows <a href={AI_SERVER_DOCS_URL} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="font-medium text-brand-300 underline-offset-2 hover:underline">the runtime contract</a>.</>}
              meta="For developers" />
          </ChoiceGroup>
          <StepFooter onNext={() => go(1)} />
        </StepPanel>
      )}

      {step === 'key' && (
        <StepPanel stepKey="ai-key" title="Make the AI server key"
          description="One key for the whole AI server. It is shown once, here.">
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
          <div className="mt-4">
            {secret ? (
              <SecretOnce secret={{ secret }} heading="Copy the AI server key now. It is not shown again." what="AI server key" copyLabel="Copy key"
                hint={kind === 'standard' ? 'The next steps put it in the .env file for you. Keep that file private.' : 'Give it to your program as its AI server key. Keep it private.'} />
            ) : (view?.keys.length ?? 0) > 0 ? (
              <p className="text-sm text-zinc-300">
                You already have one: {view!.keys[0].name} <span className="font-mono text-xs text-zinc-500">{view!.keys[0].prefix}...</span>.
                {' '}Lost it? <button type="button" onClick={() => void makeKey()} disabled={making}
                  className="rounded font-medium text-brand-300 underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Make a new one</button>, then revoke the old one in Settings &gt; Developers.
              </p>
            ) : (
              <Button icon={<KeyRound size={14} aria-hidden="true" />} disabled={making} onClick={() => void makeKey()}>{making ? 'Making the key' : 'Make AI server key'}</Button>
            )}
          </div>
          {kind === 'own' && onHostKey && (
            <p className="mt-4 text-xs text-zinc-400">
              Your program runs only some company agents, each connected by hand?{' '}
              <button type="button" onClick={onHostKey}
                className="rounded font-medium text-brand-300 underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Make a host key for those agents instead</button>.
            </p>
          )}
          <StepFooter onBack={() => go(0)} onNext={() => go(2)} nextDisabled={!hasKey} />
        </StepPanel>
      )}

      {step === 'provider' && (
        <StepPanel stepKey="ai-provider" title="Which AI does it use?"
          description="Your agents think with this provider. Its sign-in or key stays on your server: this app never sees it.">
          <ChoiceGroup label="AI provider" className="grid gap-3 sm:grid-cols-3">
            {(Object.keys(RUNTIME_PROVIDERS) as RuntimeProvider[]).map((id) => (
              <ChoiceCard key={id} id={`provider-${id}`} selected={provider === id} focusable={provider === id} onSelect={() => setProvider(id)}
                icon={<ProviderLogo provider={RUNTIME_PROVIDERS[id].logo} size="sm" decorative />}
                title={RUNTIME_PROVIDERS[id].title} description={RUNTIME_PROVIDERS[id].line} />
            ))}
          </ChoiceGroup>
          {RUNTIME_PROVIDERS[provider].envKey && (
            <div className="mt-5 max-w-md">
              <TextInput type="password" label={`${RUNTIME_PROVIDERS[provider].title} (optional)`} value={providerKey} onChange={setProviderKey} autoComplete="off"
                description="Fills it into the .env file in this browser only. It is never sent to or stored by this app. Leave it empty to paste it on your server instead." />
            </div>
          )}
          <StepFooter onBack={() => go(1)} onNext={() => go(3)} />
        </StepPanel>
      )}

      {step === 'download' && (
        <StepPanel stepKey="ai-download" title="Put two files on your server"
          description="Any computer with Docker that stays on. Make a folder, save both files in it, then run the commands there.">
          <div className="grid gap-4 lg:grid-cols-2">
            <FileBlock name="compose.yml" text={compose} />
            <FileBlock name=".env" text={env} note={envNote} />
          </div>
          <div className="mt-5 rounded-2xl bg-white/[0.025] p-4 ring-1 ring-inset ring-white/[0.06]">
            <p className="text-sm font-medium text-white">Then run</p>
            <ol className="mt-2 space-y-2">
              {runtimeCommands(provider).map((command, i) => (
                <li key={command} className="flex flex-wrap items-center gap-2">
                  <code className="min-w-0 flex-1 break-all rounded-lg bg-black/30 px-3 py-2 font-mono text-xs text-white">{command}</code>
                  <CopyButton text={command} what="Command" />
                  {i === 1 && <span className="w-full text-xs text-zinc-500">Once: it shows a code to sign in with your ChatGPT account.</span>}
                </li>
              ))}
            </ol>
          </div>
          <StepFooter onBack={() => go(2)} onNext={() => go(4)} nextLabel="I ran it" />
        </StepPanel>
      )}

      {step === 'check' && (
        <StepPanel stepKey="ai-check" title={working ? 'It works, try it' : 'Checking your AI server'}
          description={working ? 'Your AI server is running. Message an assistant or agent and it answers.' : 'This updates on its own every few seconds. Each step says what to do if it is stuck.'}>
          <ul className="divide-y divide-white/[0.06] rounded-2xl bg-white/[0.025] ring-1 ring-inset ring-white/[0.06]" aria-live="polite">
            {checks.map((check) => <CheckRow key={check.key} check={check} />)}
          </ul>
          <StepFooter onBack={() => go(kind === 'standard' ? 3 : 1)} onNext={onDone} nextLabel={working ? 'Done' : 'Finish later'}
            extra={<Button variant="secondary" icon={<RefreshCw size={14} aria-hidden="true" />} onClick={reload}>Retry</Button>} />
        </StepPanel>
      )}
    </div>
  );
}

function FileBlock({ name, text, note }: { name: string; text: string; note?: string }) {
  return (
    <div className="flex min-w-0 flex-col rounded-2xl bg-white/[0.025] p-4 ring-1 ring-inset ring-white/[0.06]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-mono text-sm text-white">{name}</p>
        <div className="flex items-center gap-2">
          <CopyButton text={text} what={name} />
          <Button size="sm" variant="secondary" icon={<Download size={14} aria-hidden="true" />} onClick={() => saveFile(name, text)}>Download</Button>
        </div>
      </div>
      {note && <p className="mt-1 text-xs text-zinc-500">{note}</p>}
      <pre className="mt-3 max-h-72 flex-1 overflow-auto rounded-lg bg-black/30 p-3 font-mono text-xs leading-relaxed text-zinc-200">{text}</pre>
    </div>
  );
}

const CHECK_ICON = {
  done: { icon: Check, className: 'bg-emerald-500/[0.14] text-emerald-300', label: 'Done' },
  waiting: { icon: Clock, className: 'bg-white/[0.06] text-zinc-400', label: 'Waiting' },
  problem: { icon: AlertTriangle, className: 'bg-amber-500/[0.14] text-amber-300', label: 'Needs a fix' },
} as const;

function CheckRow({ check }: { check: LiveCheck }) {
  const state = CHECK_ICON[check.state];
  const Icon = state.icon;
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <span className={`flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full ${state.className}`}>
        <Icon size={13} aria-hidden="true" />
        <span className="sr-only">{state.label}</span>
      </span>
      <div className="min-w-0">
        <p className="text-sm font-medium text-zinc-100">{check.title}{check.optional && <span className="ml-1.5 text-xs font-normal text-zinc-500">Optional</span>}</p>
        <p className="text-xs text-zinc-400">{check.line}</p>
      </div>
    </li>
  );
}

/** The AI server's one health line on the card, once set up: Connected, Waiting or Needs a fix, and why. */
export function aiServerHealth(view: AiServerView | null): { status: 'connected' | 'waiting' | 'problem'; line: string } {
  // Down (the alert people were told about): said plainly, before any check.
  const downSince = aiServerDownSince(view);
  if (downSince) return { status: 'problem', line: aiServerDownLine(downSince) };
  const checks = liveChecks(view, null);
  if (aiServerWorking(checks)) {
    const beat = view?.heartbeat;
    return {
      status: 'connected',
      line: `Running ${beat?.agents_hosted ?? 0} ${beat?.agents_hosted === 1 ? 'agent' : 'agents'}${beat?.version ? `, version ${beat.version}` : ''}.${beat?.model ? ` Model: ${beat.model}.` : ''}`,
    };
  }
  const problem = checks.find((check) => check.state === 'problem');
  if (problem) return { status: 'problem', line: `${problem.title}: ${problem.line}` };
  return { status: 'waiting', line: checks.find((check) => check.state === 'waiting' && !check.optional)?.line ?? 'Waiting for your AI server.' };
}

