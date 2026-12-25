'use client';

import { useState } from 'react';
import { AgentStatePill } from '@/components/agent/AgentAvatar';
import { ExtendBudget } from '@/components/ai/budgets/ExtendBudget';
import { saveMyAssistant } from '@/components/assistant/assistant-api';
import { OutcomeLine } from '@/components/settings/workspace/OutcomeLine';
import { Button } from '@/components/ui/Button';
import { hasPermission } from '@/lib/access-control';
import { ASSISTANT_STATE } from '@/lib/agent-state';
import { extendStepOf } from '@/lib/ai-budgets-ui';
import { aiHomeHref } from '@/lib/ai-home';
import { BROKEN_WORDS, HOLD_WORDS, HOST_DOWN_WORDS, type BrokenReason, type HoldReason, type MyAssistantView } from '@/lib/assistant';
import { useAuth } from '@/lib/auth-context';
import { useRead } from '@/lib/query-cache';
import { myAiBudgetRead } from '@/lib/reads';
import { COMPANY_AI_SETUP_PATH } from '@/lib/setup/gate';

type Assistant = NonNullable<MyAssistantView['assistant']>;

/** What is going on while it cannot answer, in one or two plain sentences. */
export function awayWords(assistant: Pick<Assistant, 'name' | 'state' | 'reason' | 'host_down' | 'fixer'>, isOwner: boolean): string {
  const { name, state, reason, host_down, fixer } = assistant;
  // An Owner gets the button; anyone else reads who is on it.
  const who = isOwner ? '' : fixer === 'admin' ? ' Your admin has been told.' : ' Ask an Owner to check its connection.';
  if (state === 'getting_ready') return `${name} is starting for the first time. This takes a few minutes, and this page moves on by itself.`;
  if (state === 'paused') return `You paused ${name}. Resume it to say hello.`;
  if (state === 'broken') return `${reason ? BROKEN_WORDS[reason as BrokenReason] : `${name} is not connected.`}${who}`;
  if (state === 'on_hold') return `${reason ? HOLD_WORDS[reason as HoldReason].person : `${name} is paused.`}${host_down ? ` ${HOST_DOWN_WORDS}${who}` : ''}`;
  return '';
}

/** Why it cannot answer right now, who fixes it, and the one thing this person can do about it. */
export function AssistantAway({ assistant }: { assistant: Assistant }) {
  const { access } = useAuth();
  const isOwner = access?.role === 'owner';
  const { state, reason } = assistant;
  const outOfBudget = state === 'on_hold' && reason === 'budget_used_up' && hasPermission(access, 'agents.budgets');
  const budget = useRead(outOfBudget ? myAiBudgetRead(false) : null).data?.budget;
  const [resuming, setResuming] = useState(false);
  const [error, setError] = useState('');
  if (state === 'working') return null;

  const resume = async () => {
    setResuming(true);
    setError('');
    try {
      await saveMyAssistant(false, { paused: false });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not resume it. Try again.');
    } finally {
      setResuming(false);
    }
  };
  const action = state === 'paused' ? <Button type="button" size="sm" disabled={resuming} onClick={() => void resume()}>{resuming ? 'Resuming' : 'Resume'}</Button>
    : isOwner && (state === 'broken' || assistant.host_down) ? <Button size="sm" href={COMPANY_AI_SETUP_PATH}>Open AI setup</Button>
    : isOwner && reason === 'agents_paused' ? <Button size="sm" variant="secondary" href={aiHomeHref('agents')}>Open AI Agents</Button>
    : budget?.state === 'used_up' ? (
      <ExtendBudget undo="toast" target={{ subjectId: budget.subject.id, name: budget.subject.kind === 'person' ? 'you' : budget.subject.name,
        periodStart: budget.period_start, stepUsd: extendStepOf(budget) }} />
    ) : null;
  return (
    <div role="status" className="space-y-3 rounded-xl bg-white/[0.04] px-4 py-3">
      <AgentStatePill state={ASSISTANT_STATE[state]} />
      <p className="text-sm leading-relaxed text-zinc-300">{awayWords(assistant, isOwner)}</p>
      {action}
      {error && <OutcomeLine outcome={{ tone: 'error', text: error }} />}
    </div>
  );
}
