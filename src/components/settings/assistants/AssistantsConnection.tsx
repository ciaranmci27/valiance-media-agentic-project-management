'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ExternalLink, KeyRound, Loader2 } from 'lucide-react';
import { SecretOnce } from '@/components/agent/ConnectPanel';
import { AiServerLine, type AiServerStatus } from '@/components/ai/AiServerLine';
import { Button } from '@/components/ui/Button';
import { toast } from '@/components/ui/Toast';
import { StepNumber } from '@/components/ui/StepNumber';
import { workspaceApi } from '@/lib/agent-workspace';
import { useDemo } from '@/lib/demo-context';
import { invalidateTables, useRead } from '@/lib/query-cache';
import { assistantServiceReadFor } from '@/lib/reads';
import { timeAgo } from '@/lib/task-times';
import { ASSISTANTS_DOCS_URL, type AssistantServiceView } from '@/lib/assistant';
import { demoBlocked } from './demo';

const GUIDE_URL = `${ASSISTANTS_DOCS_URL}#3-connect-your-ai-server`;

const STATUS: Record<AssistantServiceView['state'], AiServerStatus> = { none: 'none', waiting: 'waiting', connected: 'connected' };

/** A link out to the published guide. */
function GuideLink({ children = 'How to connect your AI server' }: { children?: React.ReactNode }) {
  return (
    <a href={GUIDE_URL} target="_blank" rel="noreferrer"
      className="inline-flex items-center gap-1 rounded text-sm font-medium text-brand-300 underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      {children}
      <ExternalLink size={12} aria-hidden="true" />
    </a>
  );
}

/**
 * The AI server card's Assistants line (AI > Setup): the AI server is the
 * server that runs your agents and assistants. The app holds each
 * assistant's settings, chat and record; it never runs the AI itself. Until
 * the server connects, every assistant stays "Getting ready", then "Not
 * working". The steps make the assistants key here (assistants.provision,
 * webhooks.manage and the scopes the assistants need), shown once, link the
 * guide, and read "Waiting for your AI server" until it collects its first
 * assistant's key, then "Connected". Status rows that need it point here
 * (#assistant-service). While assistants are off it says so in one line.
 */
export function AssistantsConnection({ assistantsOn }: { assistantsOn: boolean }) {
  const { isDemoMode } = useDemo();
  const read = useRead(assistantsOn ? assistantServiceReadFor(isDemoMode) : null);
  const view = read.data;
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<string | null>(null);

  const makeKey = async () => {
    if (demoBlocked(isDemoMode)) return;
    setBusy(true);
    try {
      const answer = await workspaceApi<{ secret: string }>('/api/workspace/assistants/service', { method: 'POST' });
      setMade(answer.secret);
      invalidateTables(['api_keys']);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not make the key. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const state = view?.state ?? 'none';
  const key = view?.keys[0] ?? null;
  const headingId = 'ai-server-assistants';

  if (!assistantsOn) {
    return (
      <AiServerLine headingId={headingId} title="Separate assistant host" status="off"
        line={<>Assistants are off, so your AI server runs none and leaves them out of its counts. <a href="/ai?tab=setup#assistants-switch"
          className="rounded font-medium text-brand-300 underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Turn them on</a></>} />
    );
  }
  if (read.loading && !view) {
    return (
      <AiServerLine headingId={headingId} title="Separate assistant host" status={null}
        line={<span className="inline-flex items-center gap-2" role="status"><Loader2 size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />Checking</span>} />
    );
  }
  if (read.failed && !view) {
    return (
      <AiServerLine headingId={headingId} title="Separate assistant host" status={null} line={<span role="alert">Could not check the assistants connection.</span>}
        action={<Button variant="secondary" size="sm" onClick={read.reload}>Try again</Button>} />
    );
  }

  const line = state === 'connected' && view
    ? <>Running {view.collected} {view.collected === 1 ? 'assistant' : 'assistants'}.{key && <> {key.name} <span className="font-mono">{key.prefix}</span>{key.last_used_at ? `, last used ${timeAgo(key.last_used_at)}` : ', not used yet'}.</>}</>
    : state === 'waiting' && key
      ? <>Your AI server has its key ({key.name}, <span className="font-mono">{key.prefix}</span>) but has not collected an assistant&apos;s key yet. {key.last_used_at ? `It last called ${timeAgo(key.last_used_at)}.` : 'It has not called yet.'}</>
      : 'Create a separate key only if you run your own assistant service outside the standard server.';

  return (
    <div className="space-y-4">
      <AiServerLine headingId={headingId} title="Separate assistant host" status={made ? 'waiting' : STATUS[state]} line={line}
        action={state === 'connected' ? <GuideLink>Guide</GuideLink> : undefined} />
      {made ? (
        <div className="space-y-4">
          <SecretOnce
            secret={{ secret: made }}
            heading="Copy the assistants key now. It is not shown again."
            what="Assistants key"
            copyLabel="Copy key"
            hint={<>Store it only in the private settings of your separate host. It can collect each assistant’s key.</>}
          />
          <p className="text-sm text-zinc-300">This reads &quot;Waiting for your AI server&quot; until it collects its first assistant&apos;s key. <GuideLink>Setup guide</GuideLink></p>
          <div className="flex justify-end"><Button onClick={() => { setMade(null); read.reload(); }}>Done</Button></div>
        </div>
      ) : state !== 'connected' && (
        <div className="space-y-4">
          <ol className="space-y-3">
            <Step n={1} done={state !== 'none'} title="Make the assistants key" line="One key for every assistant. It is shown once, here.">
              {state === 'none' && (
                <Button size="sm" className="mt-2" icon={<KeyRound size={13} aria-hidden="true" />} disabled={busy} onClick={() => void makeKey()}>
                  {busy ? 'Making the key' : 'Make the assistants key'}
                </Button>
              )}
            </Step>
            <Step n={2} done={state !== 'none'} title="Give it to your AI server" line="Use it only on your separate host. Keep it private.">
              <div className="mt-1.5"><GuideLink /></div>
            </Step>
            <Step n={3} done={false} title="Your AI server starts each assistant" line="It collects every assistant's own key and listens for their chat. Assistants read Getting ready until then." />
          </ol>
          {state === 'waiting' && (
            <p className="text-xs text-zinc-500">Lost the key? <button type="button" onClick={() => void makeKey()} disabled={busy}
              className="rounded font-medium text-zinc-300 underline-offset-2 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Make a new one</button>, then revoke the old one in <Link href="/settings/developers#api-keys" className="text-zinc-300 underline-offset-2 hover:underline">Settings &gt; Developers</Link>.</p>
          )}
        </div>
      )}
    </div>
  );
}

/** One numbered step: done ones show a tick. */
function Step({ n, done, title, line, children }: { n: number; done: boolean; title: string; line: string; children?: React.ReactNode }) {
  return (
    <li className="flex items-start gap-3">
      <StepNumber n={n} done={done} className="mt-0.5" />
      <div className="min-w-0">
        <p className="text-sm font-medium text-zinc-100">{title}{done && <span className="sr-only"> (done)</span>}</p>
        <p className="text-xs text-zinc-500">{line}</p>
        {children}
      </div>
    </li>
  );
}

