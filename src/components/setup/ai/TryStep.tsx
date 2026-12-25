'use client';

import { useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { RefreshCw } from 'lucide-react';
import { useAssistantPilot } from '@/components/ai/assistant/AssistantPilot';
import { ServerUpdateGuide } from '@/components/ai/AiServerUpdates';
import { ChatMarkdown } from '@/components/chat/ChatMarkdown';
import { EmptyState } from '@/components/ui/EmptyState';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { useInstantSave } from '@/components/ui/useInstantSave';
import { StepFrame } from '@/components/welcome/StepFrame';
import { workspaceApi } from '@/lib/agent-workspace';
import { aiHomeHref } from '@/lib/ai-home';
import { RUNTIME_PROVIDERS, runtimeCommands, serverUpdateStatus, type AiServerView } from '@/lib/ai-server';
import { invalidateTables, setReadData, useRead } from '@/lib/query-cache';
import { assistantSettingsRead } from '@/lib/reads';
import { Command, Note } from './parts';
import { isProvider } from './setup-memory';
import { useNow } from './use-watch';

/** The heart of the question the server sends (lib/api/assistant-pilot.ts), shown before it goes. */
const QUESTION = 'What needs my attention today?';
const SLOW_AFTER_MS = 60_000;
const STUCK_AFTER_MS = 3 * 60_000;

type ServerKey = AiServerView['keys'][number];

export interface Answer {
  text: string | null;
  at: string | null;
  chatHref: string;
}

/**
 * Step 3: a real question and the real answer, on this page. It is over only
 * once the server confirmed the assistant looked at the person's tasks and
 * replied; the finish screen then shows that reply.
 */
export function TryStep({ memberId, view, serverKey, onBack, onSkip, works }: {
  memberId: string;
  view: AiServerView;
  serverKey: ServerKey | null;
  onBack?: () => void;
  onSkip: () => void;
  /** The screen for a confirmed answer. */
  works: (answer: Answer) => ReactNode;
}) {
  const router = useRouter();
  const settings = useRead(assistantSettingsRead);
  const switches = useInstantSave<boolean>('assistants-settings');
  const on = settings.data?.enabled === true;
  const pilot = useAssistantPilot(on ? memberId : null);
  const now = useNow(5000);
  const { view: test, reply, message, error } = pilot;
  const state = !settings.data ? null : !on ? 'off' : test?.state ?? null;
  const base = { onBack, onSkip, skipLabel: 'Skip the test', error };

  if ((settings.failed && !settings.data) || (on && pilot.failed && !test)) return (
    <StepFrame key="failed" title="See it work" {...base} onSubmit={settings.data ? pilot.reload : settings.reload} primaryLabel="Try again">
      <EmptyState compact variant="error" title="Could not check your assistant" description="Check your connection and try again." />
    </StepFrame>
  );
  if (state === null) return (
    <StepFrame key="loading" title="See it work" {...base} onSubmit={() => {}} primaryLabel="Ask it" primaryDisabled>
      <Skeleton label="Checking your assistant" className="space-y-3"><Bone className="ml-auto h-9 w-3/5" /><Bone className="h-4 w-1/2" /></Skeleton>
    </StepFrame>
  );

  const chatHref = test?.agent_id ? `/ai/chat?agent=${encodeURIComponent(test.agent_id)}` : aiHomeHref('agents');
  if (state === 'verified') return works({ text: reply?.text ?? null, at: reply?.at ?? null, chatHref });

  if (state === 'manual' || state === 'paused' || state === 'no_access') {
    const [title, description, label, href] = {
      manual: ['Your assistant runs somewhere else', 'It is connected to separate software, so a test here would not prove this server works. Ask it something in chat instead.', 'Open chat', chatHref],
      paused: ['Your assistant is paused', 'A paused assistant does not answer. Its page says why and lets you resume it. Then come back here.', 'Open your assistant', aiHomeHref('assistant')],
      no_access: ['Your assistant cannot see your tasks', 'The test asks about your tasks, and it may not read them. Change that in Abilities, then come back here.', 'Open Abilities', aiHomeHref('assistant', { view: 'settings' })],
    }[state];
    return (
      <StepFrame key={state} title={title} description={description} {...base} skipLabel="Finish without a test"
        onSubmit={() => router.push(href)} primaryLabel={label} />
    );
  }

  const allow = (enabled: boolean) => void switches.save('enabled', enabled, async () => {
    const next = await workspaceApi<{ enabled: boolean; label: string; custom_label: string | null }>('/api/workspace/assistants/settings', { method: 'PATCH', body: { enabled } });
    setReadData(assistantSettingsRead, () => next);
    invalidateTables(['business_settings']);
  });

  const waiting = state === 'waiting' || state === 'looked_up';
  const starting = state === 'connecting';
  const slow = waiting && !!message && now - Date.parse(message.at) > SLOW_AFTER_MS;
  const [title, description] = state === 'off'
    ? ['See it work', 'The test asks your own assistant a real question. Personal assistants are off, so turn them on first.']
    : state === 'expired'
    ? ['No answer came', 'The server is connected, but your assistant did not finish an answer within ten minutes.']
    : state === 'failed'
      ? ['It could not finish', 'The server is connected and your assistant got the question, but something stopped it before it had an answer.']
    : state === 'unverified'
      ? ['It answered, but skipped your tasks', 'The AI replies. PM could not confirm it looked at your real tasks first, so ask once more.']
      : ['See it work', 'Ask your own assistant a real question. It reads your tasks and changes nothing.'];

  return (
    <StepFrame key="ask" title={title} description={description} {...base}
      onSubmit={() => void pilot.send()}
      busy={pilot.busy}
      busyLabel={state === 'missing' ? 'Making your assistant' : 'Asking'}
      primaryLabel={state === 'expired' || state === 'failed' || state === 'unverified' ? 'Ask again' : waiting ? 'Waiting for the answer' : starting ? 'Starting' : 'Ask it'}
      primaryDisabled={state === 'off' || waiting || starting}
      skipLabel={state === 'unverified' ? 'Finish anyway' : 'Skip the test'}
    >
      {state === 'off' ? (
        <div className="rounded-lg bg-white/[0.04] px-3.5 py-3">
          <Toggle checked={switches.value('enabled', false)} onChange={allow} label="Turn on personal assistants"
            description="People you choose get an assistant for their own tasks. Any that were set up before start again." />
        </div>
      ) : (
        <div className="space-y-6">
          <div className="space-y-4" aria-live="polite">
            <p className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-brand-500/[0.14] px-3.5 py-2 text-sm leading-relaxed text-zinc-100">{QUESTION}</p>
            {state === 'missing' && !pilot.busy && <p className="text-sm text-zinc-400">You do not have an assistant yet, so asking makes one. You can name it and set it up afterwards.</p>}
            {waiting && <Thinking>{state === 'looked_up' ? 'It read your tasks and is writing the answer' : 'Your assistant has the question'}</Thinking>}
            {(state === 'unverified' || state === 'failed') && reply && <Reply text={reply.text} />}
          </div>
          {starting && <Starting view={view} serverKey={serverKey} asked={pilot.asked} />}
          {slow && <Note>Slower than usual. A first answer can take a few minutes. You can leave: it arrives in your chat either way.</Note>}
          {(state === 'expired' || state === 'failed') && <Checks view={view} serverKey={serverKey} account />}
          {pilot.refreshFailed && <Note>Could not check for the answer. Trying again.</Note>}
        </div>
      )}
    </StepFrame>
  );
}

function Thinking({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-center gap-2.5 text-sm text-zinc-300">
      <RefreshCw size={14} className="flex-shrink-0 animate-spin text-zinc-400 [animation-duration:3s] motion-reduce:animate-none" aria-hidden="true" />
      {children}
    </p>
  );
}

/** What the assistant really said. */
export function Reply({ text }: { text: string }) {
  return (
    <div className="w-fit max-w-full rounded-2xl rounded-bl-md bg-white/[0.05] px-3.5 py-2.5 text-sm leading-relaxed text-zinc-200">
      <ChatMarkdown text={text} />
    </div>
  );
}

/** Mounted while the server collects the assistant's key, so the wait is counted from when it began. */
function Starting({ view, serverKey, asked }: { view: AiServerView; serverKey: ServerKey | null; asked: boolean }) {
  const [since] = useState(() => Date.now());
  const stuck = useNow(5000) - since > STUCK_AFTER_MS;
  return (
    <div className="space-y-6">
      <Thinking>{stuck ? 'Your assistant is still not ready'
        : `Your server is picking up your assistant. This usually takes about a minute.${asked ? ' The question goes as soon as it is ready.' : ''}`}</Thinking>
      {stuck && <Checks view={view} serverKey={serverKey} />}
    </div>
  );
}

/** What to look at when nothing came: an old server first, then the AI account, then the server's own words. */
function Checks({ view, serverKey, account = false }: { view: AiServerView; serverKey: ServerKey | null; account?: boolean }) {
  const beat = serverKey?.heartbeat;
  const status = serverKey ? serverUpdateStatus(serverKey, view.app_version) : null;
  const behind = status && ['Update available', 'Update failed', 'Version unknown'].includes(status.label) ? status : null;
  const provider = isProvider(beat?.provider) ? beat.provider : null;
  const model = provider ? RUNTIME_PROVIDERS[provider].models.find((row) => row.value === beat?.model)?.value : undefined;
  const problem = beat?.errors.at(-1);
  return (
    <section aria-labelledby="ai-setup-try-help" className="space-y-4">
      <h2 id="ai-setup-try-help" className="text-sm font-semibold text-white">What to check</h2>
      {behind && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-white/[0.04] px-3.5 py-3">
          <p className="min-w-0 flex-1 basis-56 text-sm text-zinc-300">Your server may need an update. {behind.line}</p>
          <ServerUpdateGuide guide={behind.guide} version={view.app_version} />
        </div>
      )}
      {account && provider && (
        <div className="space-y-2">
          <p className="text-sm text-zinc-400">{provider === 'codex'
            ? 'ChatGPT may have refused the sign-in, or your plan is at its limit. To sign in again, run this in the server’s folder.'
            : 'The provider may have refused your API key, or the account is out of credit. To add the key again, run this in the server’s folder.'}</p>
          <Command text={provider === 'codex' ? runtimeCommands('codex')[1] : runtimeCommands(provider, true, model)[0]} />
        </div>
      )}
      <div className="space-y-2">
        <p className="text-sm text-zinc-400">{problem
          ? <>The server last reported: <span className="wrap-anywhere text-zinc-200">{problem.slice(0, 200)}</span></>
          : 'The server’s own log names the problem.'}</p>
        <Command text="docker compose logs --tail 20 runtime" />
      </div>
    </section>
  );
}
