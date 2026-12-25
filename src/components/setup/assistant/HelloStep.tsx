'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { AgentTroubleNotice } from '@/components/agent/AgentTroubleNotice';
import { ChatMarkdown } from '@/components/chat/ChatMarkdown';
import { Button } from '@/components/ui/Button';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { StepFrame } from '@/components/welcome/StepFrame';
import { isAccountTrouble } from '@/lib/agent-trouble';
import type { MyAssistantView } from '@/lib/assistant';
import { assistantExamples } from '@/lib/assistant-setup';
import { useAuth } from '@/lib/auth-context';
import { discardAppChat, makeChatMessage, markAppChatRead, postChatMessage, retryAppChat, useOutbox } from '@/lib/chat/app-chat-client';
import { useRead, warmRead } from '@/lib/query-cache';
import { appChatThreadRead } from '@/lib/reads';
import { useAgentTroubles } from '@/lib/use-agent-troubles';
import { AssistantAway } from './AssistantAway';
import { helloState, type HelloState } from './hello-state';

const CHECK_MS = 3_000;
const ANYTHING = 'What can you help me with?';

/** The last step, and an optional one: a real message in their private chat, and its real reply. */
export function HelloStep({ view, assistant, isDemo, error, later, onBack, onSkip, onFinish }: {
  view: MyAssistantView;
  assistant: NonNullable<MyAssistantView['assistant']>;
  isDemo: boolean;
  error: string | null;
  /** Its abilities have not loaded, so they come back to choose them. */
  later: boolean;
  onBack: () => void;
  onSkip: () => void;
  onFinish: () => void;
}) {
  const { access, teamMemberId } = useAuth();
  const { id, name } = assistant;
  const trouble = useAgentTroubles()(id);
  const thread = useRead(isDemo ? null : appChatThreadRead(id));
  const outbox = useOutbox(isDemo ? null : id);
  const [sentId, setSentId] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const examples = assistantExamples(view.capabilities);
  const offered = examples.length ? examples : [ANYTHING];
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? offered[0];

  const found = helloState({ thread: thread.data, outbox, sentId, now });
  const hello: HelloState = asking && found.kind !== 'sending' ? { kind: 'idle' } : found;
  const open = hello.kind === 'waiting' || hello.kind === 'sending' || hello.kind === 'held';
  const working = assistant.state === 'working';
  // Back after a refresh: they may have asked already, so it can be typed but not sent twice.
  const checking = hello.kind === 'idle' && !asking && !thread.data && thread.loading;

  // Live sync brings the reply. This also asks, so a dropped connection never leaves it hanging.
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => {
      setNow(Date.now());
      // Joins a check still under way: starting over each time, a slow one would never land.
      if (document.visibilityState === 'visible') void warmRead({ ...appChatThreadRead(id), ttlMs: 0 });
    }, CHECK_MS);
    return () => clearInterval(timer);
  }, [open, id]);

  // They read it right here, so it is not waiting as unread in chat.
  const replyId = 'reply' in hello ? hello.reply.id : null;
  const marked = useRef<string | null>(null);
  useEffect(() => {
    if (!replyId || marked.current === replyId) return;
    marked.current = replyId;
    void markAppChatRead(id);
  }, [replyId, id]);

  const send = useCallback((words: string) => {
    const question = words.trim();
    if (!question || !teamMemberId) return;
    const message = makeChatMessage(id, question, null);
    setSentId(message.clientId);
    setAsking(false);
    setNow(Date.now());
    postChatMessage(teamMemberId, message);
  }, [id, teamMemberId]);

  if (isDemo) return (
    <StepFrame title="Say hello" description={`In your own workspace you send ${name} a real message here and read its real reply. Chat is off in the demo.`}
      onSubmit={onFinish} onBack={onBack} primaryLabel="Close" />
  );

  // It cannot answer now. What they chose is saved, so leaving is fine too.
  if (!working && hello.kind !== 'replied') return (
    <StepFrame title={`Say hello to ${name}`} description={later ? 'Everything you chose so far is saved. You can wait here, or finish later.' : 'Everything you chose is saved. You can wait here, or finish now and say hello in chat any time.'}
      onSubmit={onSkip} onBack={onBack} error={error} primaryLabel={later ? 'Finish later' : 'Finish'}>
      <div className="space-y-6">
        <AssistantAway assistant={assistant} />
        {hello.kind !== 'idle' && <Conversation hello={hello} assistant={assistant} away />}
      </div>
    </StepFrame>
  );

  const again = () => {
    if (hello.kind === 'failed' && hello.clientId) { setNow(Date.now()); retryAppChat(hello.clientId); }
    else if (hello.kind === 'failed' || hello.kind === 'unanswered' || hello.kind === 'broke') send(hello.question);
  };
  const other = () => {
    if (hello.kind === 'failed' && hello.clientId) discardAppChat(hello.clientId);
    if ('question' in hello) setTyped(hello.question);
    setSentId(null);
    setAsking(true);
  };
  const stuck = hello.kind === 'failed' || hello.kind === 'unanswered' || hello.kind === 'broke';
  return (
    <StepFrame title={`Say hello to ${name}`}
      description={hello.kind === 'replied' ? 'That is all it takes. Ask it anything in chat, any time.' : 'Optional: send it a first question. Only you see this chat.'}
      onSubmit={hello.kind === 'idle' ? () => send(text) : stuck ? again : onFinish} onBack={onBack}
      onSkip={hello.kind === 'replied' ? undefined : onSkip} skipLabel="Skip"
      error={error}
      primaryLabel={hello.kind === 'idle' ? 'Send' : stuck ? 'Try again' : 'Finish'}
      primaryDisabled={hello.kind === 'idle' ? checking || !text.trim() : open}>
      {trouble && isAccountTrouble(trouble) && hello.kind !== 'replied' && <div className="mb-4 max-w-lg"><AgentTroubleNotice trouble={trouble} name={name} canFix={access?.role === 'owner'} /></div>}
      {hello.kind === 'idle' ? (
        <div className="max-w-lg space-y-4">
          <TextInput label="Your message" value={text} maxLength={500} autoComplete="off" onChange={setTyped} />
          {offered.length > 1 && (
            <div role="group" aria-label="Or ask one of these" className="flex flex-wrap gap-2">
              {offered.filter(example => example !== text).map(example => (
                <Button key={example} type="button" size="sm" variant="secondary" className="!whitespace-normal text-left" onClick={() => setTyped(example)}>{example}</Button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <Conversation hello={hello} assistant={assistant} />
          {hello.kind === 'replied' && (
            <p role="status" className="flex items-center gap-2 text-sm font-medium text-emerald-300"><Check size={16} aria-hidden="true" />It works</p>
          )}
          {(stuck || hello.kind === 'replied') && <Button type="button" variant="ghost" size="sm" onClick={other}>{stuck ? 'Change the question' : 'Ask something else'}</Button>}
        </div>
      )}
    </StepFrame>
  );
}

function Conversation({ hello, assistant, away = false }: {
  hello: Exclude<HelloState, { kind: 'idle' }>;
  assistant: NonNullable<MyAssistantView['assistant']>;
  away?: boolean;
}) {
  const { id, name, avatar_url, avatar_tone } = assistant;
  const line = hello.kind === 'broke' ? hello.reply.text
    : hello.kind === 'failed' ? hello.error ?? 'Your message was not sent. Check your connection and try again.'
    : hello.kind === 'unanswered' ? away ? `${name} did not answer. Ask it again in chat once it is back.` : `${name} did not answer in time. Try again, or skip this.`
    : hello.kind === 'held' ? `${name} gets this as soon as it is back.`
    : away ? `${name} stopped before it answered. If the answer still comes, it is in your chat.`
    : hello.kind === 'waiting' && hello.slow ? 'Still working on it. A first reply can take a few minutes. It also lands in your chat, so you can skip this.'
    : null;
  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <p className="max-w-[85%] rounded-2xl bg-brand-500/[0.22] px-3.5 py-2 text-sm leading-relaxed text-zinc-100 ring-1 ring-inset ring-brand-400/20 wrap-anywhere">
          <span className="sr-only">You: </span>{hello.question}
        </p>
      </div>
      <div className="flex items-start gap-3">
        <AgentAvatar id={id} name={name} src={avatar_url} tone={avatar_tone} size="sm" />
        <div className="min-w-0 flex-1 pt-1" aria-live="polite">
          {hello.kind === 'replied' ? <ChatMarkdown text={hello.reply.text} className="text-sm leading-relaxed text-zinc-200" />
            : line ? <p className={`text-sm leading-relaxed ${hello.kind === 'failed' || hello.kind === 'broke' ? 'text-red-300' : 'text-zinc-400'}`}>{line}</p>
            : (
              <span className="flex h-5 items-center gap-1 text-zinc-400" role="img" aria-label={hello.kind === 'sending' ? 'Sending' : `${name} is writing`}>
                <span className="typing-dot h-1 w-1 rounded-full bg-current" />
                <span className="typing-dot h-1 w-1 rounded-full bg-current" />
                <span className="typing-dot h-1 w-1 rounded-full bg-current" />
              </span>
            )}
        </div>
      </div>
    </div>
  );
}
