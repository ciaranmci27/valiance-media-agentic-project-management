'use client';

import { useMemo } from 'react';
import { Download } from 'lucide-react';
import { AgentTroubleNotice } from '@/components/agent/AgentTroubleNotice';
import { CopyButton, SecretOnce } from '@/components/agent/ConnectPanel';
import { ServerHandoff } from '@/components/ai/assistant/ServerHandoff';
import { ServerUpdateGuide } from '@/components/ai/AiServerUpdates';
import { ExternalButton } from '@/components/settings/updates/parts';
import { Button } from '@/components/ui/Button';
import { ModalAdvanced } from '@/components/ui/Modal';
import { Select } from '@/components/ui/inputs/Select';
import { StepFrame } from '@/components/welcome/StepFrame';
import {
  agentRuntimeImage, aiServerDownSince, AI_SERVER_DOCS_URL, pmUrlFrom, RUNTIME_PROVIDERS, runtimeCommands, runtimeComposeFile, runtimeEnvFile,
  runtimeInstallCommand, runtimeReplaceKeyCommand, runtimeSwitchCommands, serverUpdateStatus, type AiServerView, type RuntimeProvider, type ServerStage,
} from '@/lib/ai-server';
import { formatAgo } from '@/lib/time-format';
import { currentVersion } from '@/lib/updates/config';
import { Command, DoneRow, Instruction, Instructions, Note, WatchLine } from './parts';
import { isProvider, type AiChoice } from './setup-memory';
import { useNow, type Watch } from './use-watch';

const OWN_GUIDE_URL = `${AI_SERVER_DOCS_URL}#building-your-own-runtime`;
const DOCKER_URL = 'https://docs.docker.com/engine/install/';
/** How long a healthy first start can take before the screen says what to try. */
const SLOW_AFTER_MS = 4 * 60_000;

/** A key just made, held only by this page: install writes both files, replace changes the one line a server has. */
export interface MadeKey {
  id: string;
  secret: string;
  mode: 'install' | 'replace';
  /** The workspace has listed it: from then on, missing means removed. */
  seen: boolean;
}

export interface ConnectStepProps {
  stage: ServerStage;
  view: AiServerView;
  serverKey: AiServerView['keys'][number] | null;
  choice: AiChoice;
  model?: string;
  onModel: (model: string) => void;
  made: MadeKey | null;
  /** The key this browser made is gone. */
  removed: boolean;
  watch: Watch;
  busy: boolean;
  error: string | null;
  passphrase: string;
  /** A connected server moving to this provider. */
  switching: RuntimeProvider | null;
  onMake: (mode: MadeKey['mode']) => void;
  onResume: () => void;
  onNext: () => void;
  onBack?: () => void;
}

/** Step 2, as the server really stands: each stage has its own screen, and the page moves between them by itself. */
export function ConnectStep(props: ConnectStepProps) {
  const { stage, made, choice, switching, serverKey } = props;
  if (switching) {
    const beat = serverKey?.heartbeat;
    return stage === 'ready' && beat?.provider === switching
      ? <Connected key="ready" {...props} /> : <SwitchProvider key="switch" {...props} provider={switching} />;
  }
  switch (stage) {
    case 'none': return <PrepareKey key="prepare" {...props} />;
    case 'waiting':
      if (!made) return <ResumeWaiting key="resume" {...props} />;
      if (made.mode === 'replace') return <ReplaceKey key="replace" {...props} made={made} />;
      return choice === 'own' ? <OwnSoftware key="own" {...props} made={made} /> : <Install key="install" {...props} made={made} provider={choice} />;
    case 'paused': return <Paused key="paused" {...props} />;
    case 'offline': return <Offline key="offline" {...props} />;
    case 'provider': return <ProviderSignIn key="provider" {...props} />;
    case 'feed': return <FeedDown key="feed" {...props} />;
    default: return <Connected key="ready" {...props} />;
  }
}

/** While PM waits, the primary action looks again at once; the page keeps looking on its own. */
const waitingFrame = (watch: Watch) => ({ onSubmit: watch.check, primaryLabel: 'Check now', busy: watch.checking && watch.checkedAt === null, busyLabel: 'Checking' });

/** "ChatGPT", "OpenAI", "Anthropic": the provider without how it signs in. */
const shortName = (provider: RuntimeProvider) => RUNTIME_PROVIDERS[provider].title.replace(/ (login|API key)$/, '');

const folder = <>In the server&apos;s folder, usually <span className="font-mono text-xs text-zinc-200">~/ai-server</span>.</>;

function PrepareKey({ choice, model, onModel, removed, busy, error, onMake, onBack }: ConnectStepProps) {
  const provider = isProvider(choice) ? RUNTIME_PROVIDERS[choice] : null;
  const local = typeof window !== 'undefined' && /^(localhost|127\.|\[::1\])/.test(window.location.hostname);
  return (
    <StepFrame
      title="Connect the server"
      description={provider
        ? 'Your agents run on a computer you control. Get these three things ready first.'
        : 'Your software connects with one key and reports in like the standard server.'}
      onSubmit={() => onMake('install')}
      onBack={onBack}
      busy={busy}
      busyLabel="Making the key"
      primaryLabel={removed ? 'Make a new key' : 'Make the connection key'}
      error={error}
    >
      <div className="space-y-6">
        {removed && <Note tone="caution">The last connection key was removed, so a server using it can no longer connect. Make a new one to carry on.</Note>}
        {local && <Note tone="caution">You opened PM at {window.location.host}. Only this computer can reach that address. For a server elsewhere, open setup from PM&apos;s own web address.</Note>}
        {provider && (
          <Instructions>
            <Instruction n={1} title="A computer that stays on" line="A small Linux server from any hosting company works. The AI server uses up to 3 GB of memory. When the computer is off, nobody gets an answer." />
            <Instruction n={2} title="Docker, installed on it" line="Free software that runs the AI server for you.">
              <ExternalButton href={DOCKER_URL}>Install Docker</ExternalButton>
            </Instruction>
            {provider.envKey
              ? <Instruction n={3} title={`Your ${provider.title}`} line="You add it on the server. PM never sees it.">
                <ModalAdvanced label="Choose the model">
                  <Select className="sm:max-w-xs" visibleLabel="Model" value={model ?? provider.models[0].value} options={provider.models} onChange={onModel} />
                </ModalAdvanced>
              </Instruction>
              : <Instruction n={3} title="Your ChatGPT account" line="You sign in once, on the server." />}
          </Instructions>
        )}
        {!provider && <ExternalButton href={OWN_GUIDE_URL}>Server guide</ExternalButton>}
        {provider && <ServerHandoff />}
      </div>
    </StepFrame>
  );
}

const OnceNote = () => (
  <Note tone="caution">Your connection key is inside, and PM shows it only now. If you lose it before the server connects, make a new one here.</Note>
);

function Install({ made, provider, model, view, watch, passphrase, busy, error, onBack }: ConnectStepProps & { made: MadeKey; provider: RuntimeProvider }) {
  const info = RUNTIME_PROVIDERS[provider];
  const files = useMemo(() => {
    const chosen = model ?? info.models[0]?.value;
    try {
      return {
        compose: runtimeComposeFile({ image: agentRuntimeImage(), version: view.app_version || currentVersion() }),
        env: runtimeEnvFile({
          pmUrl: pmUrlFrom(window.location.origin), key: made.secret, provider, model: chosen, keyOnServer: true,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, backupPassphrase: passphrase,
        }),
      };
    } catch (issue) {
      return { problem: issue instanceof Error ? issue.message : 'Could not write the setup files.' };
    }
  }, [info, made.secret, model, passphrase, provider, view.app_version]);
  const commands = runtimeCommands(provider, true, model);
  return (
    <StepFrame title="Connect the server" description="Do these on the server, top to bottom. This page notices when it connects."
      onBack={onBack} error={files.problem ?? error} {...waitingFrame(watch)} busy={busy}>
      <div className="space-y-6">
        <Instructions>
          <Instruction n={1} title="Open a terminal on the server" line="Paste this to check Docker is ready. It prints a version number.">
            <Command text="docker compose version" />
          </Instruction>
          {files.env && files.compose && (
            <Instruction n={2} title="Create the setup files" line="One paste makes a private folder called ai-server with everything in it. Paste it only into the server's terminal.">
              <div className="flex flex-wrap items-center gap-3">
                <CopyButton text={runtimeInstallCommand({ compose: files.compose, env: files.env })} what="Command" label="Copy command" />
                <ModalAdvanced label="Download files instead">
                  <p className="text-sm text-zinc-400">Put both in a folder called ai-server on the server, with exactly these names. Then open a terminal in that folder.</p>
                  <div className="flex flex-wrap gap-2">
                    <FileButton name="compose.yml" text={files.compose} />
                    <FileButton name=".env" text={files.env} />
                  </div>
                </ModalAdvanced>
              </div>
              <OnceNote />
            </Instruction>
          )}
          {info.envKey ? (
            <Instruction n={3} title="Add your API key and start" line={`It asks for your ${info.title}. Nothing shows while you paste it. The first start downloads the server, which can take a few minutes.`}>
              <Command text={commands[0]} />
            </Instruction>
          ) : <>
            <Instruction n={3} title="Start the server" line="The first start downloads it, which can take a few minutes.">
              <Command text={commands[0]} />
            </Instruction>
            <Instruction n={4} title="Sign in to ChatGPT" line="It shows a link and a code. Open the link on any device and enter the code.">
              <Command text={commands[1]} />
            </Instruction>
          </>}
          <Instruction n={info.envKey ? 4 : 5} title="Keep the backup passphrase" line="The server backs itself up, encrypted. Without this passphrase, nobody can open a backup, PM included. Save it in your password manager.">
            <CopyButton text={passphrase} what="Backup passphrase" label="Copy passphrase" />
          </Instruction>
        </Instructions>
        <Waiting watch={watch} since={view.keys.find((key) => key.id === made.id)?.created_at} />
      </div>
    </StepFrame>
  );
}

function FileButton({ name, text }: { name: string; text: string }) {
  const save = () => {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <Button type="button" size="sm" variant="secondary" aria-label={`Download ${name}`} icon={<Download size={13} aria-hidden="true" />} onClick={save}>{name}</Button>;
}

function OwnSoftware({ made, watch, error, serverKey, onBack }: ConnectStepProps & { made: MadeKey }) {
  return (
    <StepFrame title="Connect your software" description="Give it the key, then start it. This page notices when it reports in."
      onBack={onBack} error={error} {...waitingFrame(watch)}>
      <div className="space-y-6">
        <Instructions>
          <Instruction n={1} title="Copy the key">
            <SecretOnce secret={{ secret: made.secret }} heading="Copy the key now. PM shows it only once." what="Connection key" copyLabel="Copy key"
              hint="Keep it in your software's private settings. If you lose it, make a new one here." />
          </Instruction>
          <Instruction n={2} title="Follow the server guide" line="It lists what your software has to report, and how it picks up work.">
            <ExternalButton href={OWN_GUIDE_URL}>Server guide</ExternalButton>
          </Instruction>
        </Instructions>
        <WatchLine watch={watch} waitingFor="Waiting for your software to report" />
        <p className="text-xs text-zinc-400">{serverKey?.last_used_at ? `The key was used ${formatAgo(serverKey.last_used_at, { midSentence: true })}, but no report has arrived.` : 'Nothing has used the key yet.'}</p>
      </div>
    </StepFrame>
  );
}

function ReplaceKey({ made, watch, error, view }: ConnectStepProps & { made: MadeKey }) {
  return (
    <StepFrame title="Give the server its new key" description="The old key stopped working. Your agents answer again once the server has this one."
      error={error} {...waitingFrame(watch)}>
      <div className="space-y-6">
        <Instructions>
          <Instruction n={1} title="Open a terminal on the server" line={folder}><Command text="cd ~/ai-server" /></Instruction>
          <Instruction n={2} title="Swap the key and restart" line="Everything else on the server stays as it is.">
            <Command text={runtimeReplaceKeyCommand(made.secret)} />
            <OnceNote />
          </Instruction>
        </Instructions>
        <Waiting watch={watch} since={view.keys.find((key) => key.id === made.id)?.created_at} />
      </div>
    </StepFrame>
  );
}

/** Back after a refresh: the key exists, but PM cannot show it again. */
function ResumeWaiting({ serverKey, watch, busy, error, choice, onMake, onBack }: ConnectStepProps) {
  const madeWhen = serverKey ? formatAgo(serverKey.created_at, { midSentence: true }) : '';
  return (
    <StepFrame title="Waiting for your server" description={`You made its connection key ${madeWhen}. Nothing has connected with it yet.`}
      onBack={onBack} error={error} {...waitingFrame(watch)}>
      <div className="space-y-6">
        <Waiting watch={watch} since={serverKey?.created_at} standard={choice !== 'own'} />
        <ul className="divide-y divide-white/[0.06]">
          <li className="space-y-2 pb-5">
            <p className="text-sm font-medium text-zinc-100">{choice === 'own' ? 'Your software already has the key?' : 'Already ran the setup commands?'}</p>
            <p className="text-sm text-zinc-400">{choice === 'own' ? 'Start it, and leave this page open. It moves on by itself.' : 'Leave this page open. It moves on by itself once the server starts.'}</p>
            {choice === 'codex' && <>
              <p className="text-sm text-zinc-400">If you have not signed in to ChatGPT yet, run this in the server&apos;s folder.</p>
              <Command text={runtimeCommands('codex')[1]} />
            </>}
          </li>
          <li className="space-y-2 pt-5">
            <p className="text-sm font-medium text-zinc-100">Did not finish, or lost the key?</p>
            <p className="text-sm text-zinc-400">PM cannot show a key twice. Make a new one and start again. The old one stops working.</p>
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => onMake('install')}>{busy ? 'Making the key' : 'Make a new key'}</Button>
          </li>
        </ul>
      </div>
    </StepFrame>
  );
}

/** The live line, and what to try once a normal start would have finished. */
function Waiting({ watch, since, standard = true }: { watch: Watch; since?: string; standard?: boolean }) {
  const now = useNow(15_000);
  const slow = !!since && now - Date.parse(since) > SLOW_AFTER_MS;
  return (
    <div className="space-y-6">
      <WatchLine watch={watch} waitingFor="Waiting for your server to connect" />
      {slow && standard && (
        <section aria-labelledby="ai-setup-slow">
          <h2 id="ai-setup-slow" className="text-sm font-semibold text-white">Taking longer than usual?</h2>
          <p className="mb-4 mt-1 text-sm text-zinc-400">{folder} Run these one at a time.</p>
          <Instructions>
            <Instruction n={1} title="Is it running?" line="It should list runtime as up. If the list is empty, run the start command again."><Command text="docker compose ps" /></Instruction>
            <Instruction n={2} title="Does PM accept its key?" line="It says ok or refused. Refused means the key is wrong or was removed: make a new one."><Command text="docker compose exec runtime runtime check" /></Instruction>
            <Instruction n={3} title="What does it say?" line="The last lines name what is missing, such as an API key."><Command text="docker compose logs --tail 20 runtime" /></Instruction>
          </Instructions>
        </section>
      )}
    </div>
  );
}

function ProviderSignIn({ serverKey, choice, model, watch, error, onBack }: ConnectStepProps) {
  const reported = serverKey?.heartbeat?.provider;
  const provider = isProvider(reported) ? reported : isProvider(choice) ? choice : null;
  const info = provider && RUNTIME_PROVIDERS[provider];
  return (
    <StepFrame title={provider === 'codex' ? 'Sign in to ChatGPT' : 'Add your API key'}
      description={provider === 'codex' ? 'Your server is connected. It has no working ChatGPT sign-in, so it cannot answer yet.' : 'Your server is connected. It has no working AI account, so it cannot answer yet.'}
      onBack={onBack} error={error} {...waitingFrame(watch)}>
      <div className="space-y-6">
        <Instructions>
          <Instruction n={1} title="Open a terminal on the server" line={folder}><Command text="cd ~/ai-server" /></Instruction>
          {provider === 'codex'
            ? <Instruction n={2} title="Sign in" line="It shows a link and a code. Open the link on any device and enter the code."><Command text={runtimeCommands('codex')[1]} /></Instruction>
            : provider && info
              ? <Instruction n={2} title={`Add your ${info.title}`} line="It asks for the key, saves it on the server and restarts."><Command text={runtimeCommands(provider, true, model)[0]} /></Instruction>
              : <Instruction n={2} title="Check the AI account in your software" line="It reported that its AI account is not ready." />}
        </Instructions>
        <WatchLine watch={watch} waitingFor={provider === 'codex' ? 'Waiting for the sign-in' : 'Waiting for the AI account'} />
      </div>
    </StepFrame>
  );
}

function FeedDown({ watch, error, onBack }: ConnectStepProps) {
  return (
    <StepFrame title="Almost connected" description="Your server reports in, but it cannot hear new messages yet. This often clears within a minute."
      onBack={onBack} error={error} {...waitingFrame(watch)}>
      <div className="space-y-6">
        <WatchLine watch={watch} waitingFor="Waiting for the message connection" />
        <Instructions>
          <Instruction n={1} title="Still here after a minute?" line={<>Restart it. {folder}</>}><Command text="docker compose restart runtime" /></Instruction>
          <Instruction n={2} title="Check PM's address on the server" line={<>PM_URL in .env should be <span className="wrap-anywhere font-mono text-xs text-zinc-200">{pmUrlFrom(window.location.origin)}</span>.</>} />
        </Instructions>
      </div>
    </StepFrame>
  );
}

function Paused({ serverKey, busy, error, onResume }: ConnectStepProps) {
  return (
    <StepFrame title="The connection is paused"
      description={`Someone paused it${serverKey?.paused_at ? ` ${formatAgo(serverKey.paused_at, { midSentence: true })}` : ''}. Until it resumes, the server gets no work and nobody gets an answer.`}
      onSubmit={onResume} primaryLabel="Resume" busy={busy} busyLabel="Resuming" error={error} />
  );
}

function Offline({ serverKey, view, watch, busy, error, onMake }: ConnectStepProps) {
  const beat = serverKey?.heartbeat;
  const since = aiServerDownSince(view) ?? beat?.reported_at;
  return (
    <StepFrame title="Your AI server is offline"
      description={`It stopped responding ${since ? formatAgo(since, { midSentence: true }) : 'a while ago'}. Until it is back, your agents and assistants cannot answer.`}
      error={error} {...waitingFrame(watch)}>
      <div className="space-y-6">
        <Instructions>
          <Instruction n={1} title="Check the computer is on and online" line="A restart or a lost connection is the usual cause." />
          <Instruction n={2} title="Start the server again" line={folder}><Command text="cd ~/ai-server && docker compose up -d" /></Instruction>
          <Instruction n={3} title="Still offline after a minute?" line="These show the reason. Refused means PM no longer accepts its key.">
            <Command text="docker compose exec runtime runtime check" />
            <Command text="docker compose logs --tail 20 runtime" />
          </Instruction>
        </Instructions>
        <WatchLine watch={watch} waitingFor="Waiting for it to come back" />
        <ModalAdvanced label="The key was refused, or the computer is gone">
          <p className="text-sm leading-relaxed text-zinc-400">A new key replaces the old one. On a new computer, your agents, chats and settings are still in PM. To bring back what the server itself saved, follow the recovery guide before you start it.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => onMake('replace')}>New key, same computer</Button>
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => onMake('install')}>Set up a new computer</Button>
            <ExternalButton href={`${AI_SERVER_DOCS_URL}#backups`}>Recovery guide</ExternalButton>
          </div>
        </ModalAdvanced>
      </div>
    </StepFrame>
  );
}

function SwitchProvider({ stage, provider, model, serverKey, watch, error, onBack }: ConnectStepProps & { provider: RuntimeProvider }) {
  const info = RUNTIME_PROVIDERS[provider];
  const [command, login] = runtimeSwitchCommands(provider, model);
  const from = serverKey?.heartbeat?.provider;
  return (
    <StepFrame title={`Switch to ${shortName(provider)}`} description="Your agents pause for a moment while the server restarts."
      onBack={onBack} error={error} {...waitingFrame(watch)}>
      <div className="space-y-6">
        <Instructions>
          <Instruction n={1} title="Open a terminal on the server" line={folder}><Command text="cd ~/ai-server" /></Instruction>
          <Instruction n={2} title={info.envKey ? `Add your ${info.title}` : 'Change the AI'}
            line={info.envKey ? 'It asks for the key, saves it on the server and restarts. PM never sees it.' : 'This updates the settings and restarts the server.'}>
            <Command text={command} />
          </Instruction>
          {login && <Instruction n={3} title="Sign in to ChatGPT" line="It shows a link and a code. Open the link on any device and enter the code."><Command text={login} /></Instruction>}
        </Instructions>
        <WatchLine watch={watch} waitingFor={isProvider(from) && from !== provider ? `Still using ${shortName(from)}` : stage === 'provider' ? 'Waiting for the AI account' : 'Waiting for the server to restart'} />
      </div>
    </StepFrame>
  );
}

function Connected({ view, serverKey, switching, onNext }: ConnectStepProps) {
  const beat = serverKey?.heartbeat;
  const update = serverKey ? serverUpdateStatus(serverKey, view.app_version) : null;
  const provider = beat?.provider;
  const trouble = beat?.account ?? null;
  return (
    <StepFrame title={trouble ? 'Connected, but it can’t answer yet' : switching ? 'Your AI is changed' : 'Connected'} onSubmit={onNext} primaryLabel={switching ? 'Done' : 'Continue'}
      description={trouble ? 'Your server is on. Its AI account needs you first.' : switching ? 'Your agents and assistants use it from now on.' : 'Your server is on, signed in and listening. Next, ask it something.'}>
      {trouble && <div className="mb-6"><AgentTroubleNotice trouble={trouble} name="Your AI" canFix /></div>}
      <ul className="divide-y divide-white/[0.06]">
        <DoneRow title="The server reached PM" line={beat ? `Last report ${formatAgo(beat.reported_at, { midSentence: true })}.` : undefined} />
        {!trouble && <DoneRow title={isProvider(provider) ? `Using ${RUNTIME_PROVIDERS[provider].title}` : 'Your AI account is ready'} line={beat?.model ? `Model ${beat.model}.` : undefined} />}
        {!trouble && <DoneRow title="Listening for messages" />}
      </ul>
      {update?.guide === 'link' && (
        <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-5">
          <div className="min-w-0 flex-1 basis-56">
            <p className="text-sm font-medium text-zinc-100">Keep it up to date (optional)</p>
            <p className="mt-0.5 text-xs text-zinc-400">Link it once, and the server follows every PM update by itself.</p>
          </div>
          <ServerUpdateGuide guide="link" version={view.app_version} />
        </div>
      )}
    </StepFrame>
  );
}
