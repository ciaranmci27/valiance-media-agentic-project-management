'use client';

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { AgentTroubleNotice } from '@/components/agent/AgentTroubleNotice';
import { ServerUpdateGuide } from '@/components/ai/AiServerUpdates';
import { companyHireAllowed } from '@/components/agent/hire/hire-access';
import { Button } from '@/components/ui/Button';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { StepFrame } from '@/components/welcome/StepFrame';
import { aiHomeHref, HIRE_HREF } from '@/lib/ai-home';
import { modelHoldLine, RUNTIME_PROVIDERS, serverUpdateStatus, type AiServerView } from '@/lib/ai-server';
import { useAuth } from '@/lib/auth-context';
import { ASSISTANT_SETUP_PATH } from '@/lib/setup/gate';
import { formatAgo } from '@/lib/time-format';
import { ActionRow, DoneRow, Note } from './parts';
import { isProvider } from './setup-memory';
import { Reply, type Answer } from './TryStep';
import { useNow } from './use-watch';

/** An answer older than this was not given just now, and the screen says so. */
const FRESH_MS = 15 * 60_000;

/** The end: the real answer when there is one, and where to go next. Without a test it never claims it works. */
export function FinishScreen({ answer, assistantsOn, onBack, onArrive }: {
  answer: Answer | null;
  assistantsOn: boolean;
  onBack?: () => void;
  /** Runs once: the setup is over, whatever they press next. */
  onArrive?: () => void;
}) {
  const arrive = useRef(onArrive);
  useEffect(() => { arrive.current?.(); }, []);
  const router = useRouter();
  const { access } = useAuth();
  const now = useNow(60_000);
  const old = !!answer?.at && now - Date.parse(answer.at) > FRESH_MS;
  const [title, description] = !answer
    ? ['Your server is connected', 'You skipped the test, so PM has not seen an answer yet. You can come back and run it any time.']
    : old
      ? ['It has answered before', `Your assistant passed this test ${formatAgo(answer.at!, { midSentence: true })}. Ask it something new in chat.`]
      : ['It works', 'Your assistant read your tasks and answered.'];
  return (
    <StepFrame title={title} description={description} onBack={onBack}
      onSubmit={() => router.push(assistantsOn ? ASSISTANT_SETUP_PATH : aiHomeHref())}
      primaryLabel={assistantsOn ? 'Set up your own assistant' : 'Go to AI Agents'}>
      <div className="space-y-8">
        {answer && (answer.text !== null ? <Reply text={answer.text} />
          : <Skeleton label="Opening the answer" className="space-y-2"><Bone className="h-4 w-3/4" /><Bone className="h-4 w-1/2" /></Skeleton>)}
        <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06] pt-3.5">
          {answer && <ActionRow title="Keep talking" line="The conversation is in your chat." action={<Button size="sm" variant="secondary" href={answer.chatHref}>Open chat</Button>} />}
          {companyHireAllowed(access, false) && <ActionRow title="Hire a company agent" line="A shared agent with one job, for the whole team." action={<Button size="sm" variant="secondary" href={HIRE_HREF}>Hire an agent</Button>} />}
          {assistantsOn && <ActionRow title="AI Agents" line="See everyone who works here, and what they are doing." action={<Button size="sm" variant="secondary" href={aiHomeHref()}>Go to AI Agents</Button>} />}
        </ul>
      </div>
    </StepFrame>
  );
}

/** A running server: what is connected, and what can be changed. */
export function OverviewScreen({ view, serverKey, onTry, onChangeAi, onReplaceKey, onClose }: {
  view: AiServerView;
  serverKey: AiServerView['keys'][number];
  onTry: () => void;
  onChangeAi: () => void;
  onReplaceKey: () => void;
  onClose: () => void;
}) {
  useNow(15_000);
  const beat = serverKey.heartbeat;
  const provider = isProvider(beat?.provider) ? RUNTIME_PROVIDERS[beat.provider] : null;
  const update = serverUpdateStatus(serverKey, view.app_version);
  const hosted = beat?.agents_hosted ?? 0;
  const hold = modelHoldLine(beat?.model_hold);
  const trouble = beat?.account ?? null;
  return (
    <StepFrame title={trouble ? 'Your AI can’t answer right now' : 'Your AI is running'} description="One server answers for every agent and assistant here." onSubmit={onClose} primaryLabel="Done">
      <div className="space-y-8">
        {trouble && <AgentTroubleNotice trouble={trouble} name="Your AI" canFix />}
        {beat?.rival && (
          <Note tone="caution">
            <p>A second server tried to use this connection {formatAgo(beat.rival.seen_at, { midSentence: true })}. Only one can.</p>
            <Button className="mt-2" size="sm" variant="secondary" href={aiHomeHref('setup', {}, 'ai-server')}>Choose which one</Button>
          </Note>
        )}
        <ul className="divide-y divide-white/[0.06]">
          <DoneRow title="Connected" line={`${beat ? `Last report ${formatAgo(beat.reported_at, { midSentence: true })}. ` : ''}Running ${hosted} ${hosted === 1 ? 'agent' : 'agents'}.`} />
          {!trouble && <DoneRow title={provider ? `Using ${provider.title}` : 'Your AI account is ready'}
            line={beat?.model || hold ? <>{beat?.model && `Model ${beat.model}. `}{hold}</> : undefined} />}
        </ul>
        <section aria-labelledby="ai-setup-change">
          <h2 id="ai-setup-change" className="mb-4 text-sm font-semibold text-white">What you can change</h2>
          <ul className="divide-y divide-white/[0.06]">
            <ActionRow title="See it answer" line="Ask your own assistant a real question." action={<Button type="button" size="sm" variant="secondary" onClick={onTry}>Run the test</Button>} />
            {provider && <ActionRow title="Your AI" line={<span className="flex items-center gap-2"><ProviderLogo provider={provider.logo} size="sm" decorative />{provider.title}</span>}
              action={<Button type="button" size="sm" variant="secondary" onClick={onChangeAi}>Change</Button>} />}
            <ActionRow title="Updates" line={update.line} action={<ServerUpdateGuide guide={update.guide} version={view.app_version} />} />
            <ActionRow title="Connection key" line="Replace it if it was seen by someone else, or the server moved."
              action={<Button type="button" size="sm" variant="secondary" onClick={onReplaceKey}>Replace</Button>} />
          </ul>
        </section>
      </div>
    </StepFrame>
  );
}
