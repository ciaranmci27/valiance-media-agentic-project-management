'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { useAssistantRequest } from '@/components/ai/assistant/assistant-setup-client';
import { EmptyState } from '@/components/ui/EmptyState';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { StepFrame } from '@/components/welcome/StepFrame';
import { aiHomeHref } from '@/lib/ai-home';
import { ASSISTANTS_SETUP_HREF, type MyAssistantView } from '@/lib/assistant';
import { ASSISTANT_VS_COMPANY } from '@/lib/assistant-setup';
import { useAuth } from '@/lib/auth-context';
import { AFTER_SETUP_PATH } from '@/lib/setup/gate';
import { formatAgo } from '@/lib/time-format';

/**
 * Everything around the steps: why there is nothing to set up yet and who
 * can change that, and the screens for someone who is done.
 */

const MY_ASSISTANT = aiHomeHref('assistant');
const FEATURES = '/settings/workspace#features';

export function SetupLoading() {
  return (
    <Skeleton label="Loading your assistant" className="space-y-4">
      <Bone className="h-8 w-72 max-w-full" />
      <Bone className="h-4 w-96 max-w-full" />
      <div className="space-y-3 pt-6"><Bone className="h-16 w-16 rounded-full!" /><Bone className="h-9 max-w-md rounded-lg" /></div>
    </Skeleton>
  );
}

export function SetupFailed({ onRetry }: { onRetry: () => void }) {
  return <EmptyState variant="error" title="Couldn’t load your assistant" description="Check your connection and try again." onRetry={onRetry} />;
}

/** AI Agents, or assistants alone, are switched off for the workspace. */
export function SetupOff({ part }: { part: 'agents' | 'assistants' }) {
  const router = useRouter();
  const isOwner = useAuth().access?.role === 'owner';
  const what = part === 'agents' ? 'AI Agents are' : 'Personal assistants are';
  return (
    <StepFrame title={`${what} off`} description={isOwner ? 'Turn them on for your workspace, then come back to set up yours.' : 'An Owner can turn them on for the workspace. Then you can set up yours here.'}
      onSubmit={() => router.push(!isOwner ? AFTER_SETUP_PATH : part === 'agents' ? FEATURES : ASSISTANTS_SETUP_HREF)}
      primaryLabel={!isOwner ? 'Go to Dashboard' : part === 'agents' ? 'Open Features' : 'Open AI Agents setup'} />
  );
}

export function SetupGuest() {
  const router = useRouter();
  return (
    <StepFrame title="Assistants are for the team" description="Guests can’t set one up. If you need one, ask the person who invited you to add you as a team member."
      onSubmit={() => router.push(AFTER_SETUP_PATH)} primaryLabel="Go to Dashboard" />
  );
}

/** No assistant yet: an Owner makes their own, anyone else asks an Owner. It moves on by itself once there is one. */
export function NoAssistant({ label }: { label: string }) {
  const router = useRouter();
  const { isOwner, request, busy, make, ask } = useAssistantRequest();
  const [error, setError] = useState<string | null>(null);
  const word = label.toLowerCase();
  const leave = () => router.push(MY_ASSISTANT);
  const run = async (work: () => Promise<string | null>) => {
    setError(null);
    setError(await work());
  };

  if (isOwner) return (
    <StepFrame title={`Make your own ${word}`} description={`${ASSISTANT_VS_COMPANY} It keeps your work moving and answers you in chat.`}
      onSubmit={() => void run(make)} onSkip={leave} skipLabel="Not now" busy={busy} busyLabel="Making it" primaryLabel={`Make my ${word}`} error={error} />
  );
  const view = request.data;
  if (!view) return request.failed
    ? <EmptyState variant="error" title="Couldn’t check your request" description="Check your connection and try again." onRetry={request.reload} />
    : <SetupLoading />;
  if (view.state === 'pending') return (
    <StepFrame title="Waiting for an Owner"
      description={`You asked ${view.at ? formatAgo(view.at, { midSentence: true }) : 'just now'}. Once an Owner approves, setup starts right here. You can close this page and come back.`}
      onSubmit={leave} primaryLabel="Close" />
  );
  if (view.state === 'unavailable') return view.reason === 'no_owner' ? (
    <StepFrame title="No one can approve it yet" description="An Owner gives people their assistant, and there is no other Owner here right now." onSubmit={leave} primaryLabel="Close" />
  ) : (
    <StepFrame title="You can’t ask for one right now" description="Ask an Owner whether assistants are set up for your workspace." onSubmit={() => request.reload()} primaryLabel="Check again" onSkip={leave} skipLabel="Close" />
  );
  const declined = view.state === 'declined';
  return (
    <StepFrame title={declined ? 'An Owner said not now' : `Get your own ${word}`}
      description={declined ? `You can ask again whenever you like. ${ASSISTANT_VS_COMPANY}` : `${ASSISTANT_VS_COMPANY} Ask an Owner, and they approve it with one tap.`}
      onSubmit={() => void run(ask)} onSkip={leave} skipLabel="Not now" busy={busy} busyLabel="Asking" primaryLabel={declined ? 'Ask again' : 'Ask for one'} error={error} />
  );
}

type Assistant = NonNullable<MyAssistantView['assistant']>;

function Face({ assistant }: { assistant: Assistant }) {
  return <AgentAvatar id={assistant.id} name={assistant.name} src={assistant.avatar_url} tone={assistant.avatar_tone} size="xl" />;
}

/** Opened again after finishing: change things on its page, or go through it once more. */
export function AlreadySetUp({ assistant, isDemo, error, onAgain }: {
  assistant: Assistant;
  isDemo: boolean;
  error: string | null;
  onAgain: () => void;
}) {
  const router = useRouter();
  return (
    <StepFrame title={`${assistant.name} is set up`} description={isDemo ? 'Change anything on its page. You can also look through setup: the demo saves nothing.'
      : 'Change anything on its page. You can also go through setup again. What you chose stays as it is.'}
      onSubmit={() => router.push(MY_ASSISTANT)} primaryLabel="Go to your assistant" onSkip={onAgain} skipLabel={isDemo ? 'Look through setup' : 'Run setup again'}
      error={error}>
      <Face assistant={assistant} />
    </StepFrame>
  );
}

/** The end: it answered. Chat first, its page second, and where else to reach it. */
export function Finished({ view, assistant }: { view: MyAssistantView; assistant: Assistant }) {
  const router = useRouter();
  const apps = [...new Set(view.connections.filter(connection => connection.enabled).map(connection => connection.provider_label))];
  return (
    <StepFrame title={`${assistant.name} is ready`} description="Ask it anything in chat. Change what it helps with any time on its Abilities tab."
      onSubmit={() => router.push(`/ai/chat?agent=${encodeURIComponent(assistant.id)}`)} primaryLabel="Open chat"
      onSkip={() => router.push(MY_ASSISTANT)} skipLabel="Go to your assistant">
      <div className="space-y-6">
        <Face assistant={assistant} />
        {apps.length > 0 && (
          <p className="text-sm text-zinc-400">
            Want to talk in {new Intl.ListFormat('en', { type: 'disjunction' }).format(apps)} too?{' '}
            <Link href={aiHomeHref('assistant', { view: 'connections' })} className="rounded font-medium text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Link your account in Connections</Link>
          </p>
        )}
      </div>
    </StepFrame>
  );
}
