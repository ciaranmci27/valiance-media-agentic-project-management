'use client';

import { Clock, Loader2 } from 'lucide-react';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { toast } from '@/components/ui/Toast';
import { ICONS } from '@/lib/icons';
import { formatAgo } from '@/lib/time-format';
import { ASSISTANT_VS_COMPANY } from '@/lib/assistant-setup';
import { useAssistantRequest } from './assistant-setup-client';

const article = (word: string) => (/^[aeiou]/i.test(word) ? 'an' : 'a');

/**
 * No assistant yet. An Owner makes their own right here (one tap). Anyone
 * else asks the Owners for one. Each Owner gets an approval in Ready for review,
 * and approving gives it; until then this says it is waiting, and asking
 * twice changes nothing. An Owner who said no leaves "Ask again".
 */
export function AssistantRequestCard({ label }: { label: string }) {
  const { isOwner, isDemo: isDemoMode, request, busy, make: create, ask: send } = useAssistantRequest();
  const word = label.toLowerCase();
  const Icon = ICONS.ai;
  const make = async () => {
    const problem = await create();
    toast(problem ? 'error' : 'success', problem ?? `Your ${word} is ready to set up`);
  };
  const ask = async () => {
    const problem = await send();
    if (problem) toast('error', problem);
  };

  const busyIcon = busy ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : undefined;

  if (isOwner) {
    return (
      <EmptyState
        framed
        icon={<Icon />}
        title={`Make your own ${word}`}
        description={`${ASSISTANT_VS_COMPANY} It keeps your work moving and answers you in chat.`}
        action={isDemoMode ? undefined : <Button size="sm" onClick={make} disabled={busy} icon={busyIcon}>{busy ? 'Making it' : `Make my ${word}`}</Button>}
      />
    );
  }

  const view = request.data;
  if (request.loading && !view) {
    return (
      <Skeleton label="Checking your request" className="glass-card flex flex-col items-center gap-3 rounded-xl px-4 py-6">
        <Bone className="h-6 w-6 rounded-full!" />
        <Bone className="h-4 w-40 max-w-full" />
        <Bone className="h-3 w-72 max-w-full" />
        <Bone className="h-8 w-28 rounded-lg" />
      </Skeleton>
    );
  }
  if (request.failed && !view) {
    return <EmptyState framed variant="error" title="Couldn't check your request" description="Check your connection and try again." onRetry={request.reload} />;
  }
  if (view?.state === 'pending') {
    return (
      <EmptyState
        framed
        icon={<Clock />}
        title="Waiting for an Owner"
        description={`You asked ${view.at ? formatAgo(view.at, { midSentence: true }) : 'just now'}. Once an Owner approves, your ${word} shows up here to set up.`}
      />
    );
  }
  if (view?.state === 'unavailable' && view.reason === 'no_owner') {
    return <EmptyState framed icon={<Icon />} title={`No one can give you ${article(word)} ${word} yet`} description="An Owner gives people their assistant, and there is no other Owner here right now." />;
  }
  const declined = view?.state === 'declined';
  return (
    <EmptyState
      framed
      icon={<Icon />}
      title={declined ? 'An Owner said not now' : `Get your own ${word}`}
      description={declined
        ? `You can ask again whenever you like. ${ASSISTANT_VS_COMPANY}`
        : `${ASSISTANT_VS_COMPANY} Ask an Owner and they approve it with one tap.`}
      action={isDemoMode ? undefined : (
        <Button size="sm" onClick={ask} disabled={busy} icon={busyIcon}>{busy ? 'Asking' : declined ? 'Ask again' : 'Ask for one'}</Button>
      )}
    />
  );
}
