'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { Check, ChevronRight, Server } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { aiServerRead, chatConnectionsReadFor } from '@/lib/reads';
import { workingHostKeys, nextHostKeyName } from '@/lib/host-keys-ui';
import { ICONS } from '@/lib/icons';
import {
  HIRE_HREF, aiHomeHref, companyHealthParts, namesInWords, type AiHomeState, type CompanySetup, type CompanySetupStepKey,
} from '@/lib/ai-home';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Pill } from '@/components/ui/Pill';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { AiServerSetup, aiServerHealth } from '../AiServerSetup';
import { AgentServerDialog } from '../AgentServerDialog';

/** A step's mark, like the AI server setup's live checks: done, the one to do now, later. */
const STEP_MARK = {
  done: 'bg-emerald-500/[0.14] text-emerald-300',
  next: 'bg-brand-500/[0.16] text-brand-200',
  later: 'bg-white/[0.06] text-zinc-400',
} as const;

const CHAT_APPS = ['telegram', 'slack', 'discord'] as const;
const CHAT_HREF = aiHomeHref('setup', {}, 'chat-connections');
const SERVER_HREF = aiHomeHref('setup', {}, 'ai-server');

/**
 * The AI server's live state for Company AI's first run (Owners): whether
 * its heartbeat is live, and its health line. Null while unknown (not an
 * Owner, the demo, still loading or failed).
 */
export function useAiServerLive(enabled: boolean) {
  const server = useRead(enabled ? aiServerRead : null);
  const health = !server.failed && server.data ? aiServerHealth(server.data) : null;
  return { server, health, live: health ? health.status === 'connected' : null };
}

/**
 * Company AI's first run, on Company AI > Agents for an Owner
 * (companySetup): three steps with live state, each done on its own as it
 * happens. Set up the AI server (inline: the same guided setup as the AI
 * server card, done once its heartbeat is live), Hire your first agent, and
 * Connect a chat app (a company bot on Telegram, Slack or Discord). Once all
 * three are done it is one health line (AI server, pause state and chat
 * apps) that opens to the same three rows.
 */
export function CompanySetupCard({ setup, state, server }: {
  setup: CompanySetup;
  state: AiHomeState;
  server: ReturnType<typeof useAiServerLive>;
}) {
  const { isDemoMode } = useDemo();
  const connections = useRead(chatConnectionsReadFor(isDemoMode)).data;
  const { apiKeys, team } = useApp();
  const [settingUp, setSettingUp] = useState(false);
  const [hostKey, setHostKey] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const chatApps = useMemo(() => (connections ?? []).filter((c) => c.kind === 'company' && c.enabled), [connections]);
  const serverKeyed = (server.server.data?.keys.length ?? 0) > 0;

  if (isDemoMode || (setup.mode !== 'checklist' && setup.mode !== 'health')) return null;

  const counted = (key: CompanySetupStepKey) => setup.steps.find((s) => s.key === key)?.done === true;
  // The AI server step can count as done from a used key while the server itself is down: it then reads
  // from the live health (its line, a pill, Check), never a green Done that disagrees with the health line.
  const serverDown = server.live === false;
  const serverUnknown = counted('server') && server.live === null;
  const doneOf = (key: CompanySetupStepKey) => counted(key) && (key !== 'server' || server.live === true);
  const isNext = (key: CompanySetupStepKey) => setup.next === key;

  const serverLine = server.health && (serverKeyed || serverDown || doneOf('server'))
    ? server.health.line
    : 'The program that runs your agents, on a computer you control. About ten minutes with the standard runtime.';
  const rows: { key: CompanySetupStepKey; title: string; line: ReactNode; action: ReactNode; extra?: ReactNode }[] = [
    {
      key: 'server',
      title: 'Set up the AI server',
      line: serverUnknown
        ? server.server.failed ? 'Could not check the AI server.' : 'Checking the AI server…'
        : serverLine,
      action: serverUnknown
        ? server.server.failed && <Button size="sm" variant="secondary" onClick={server.server.reload}>Try again</Button>
        : doneOf('server')
          ? <Button size="sm" variant="ghost" href={SERVER_HREF}>Manage</Button>
          : settingUp ? null : (
            <Button size="sm" variant={isNext('server') || serverDown ? 'primary' : 'secondary'} onClick={() => setSettingUp(true)}>{serverKeyed ? 'Check' : 'Set up'}</Button>
          ),
      extra: settingUp && !serverUnknown && !doneOf('server') && (
        <div className="mt-4">
          <AiServerSetup view={server.server.data ?? null} reload={server.server.reload} startAt={serverKeyed ? 4 : 0}
            onHostKey={() => setHostKey(nextHostKeyName(workingHostKeys(apiKeys, team)))}
            onDone={() => { setSettingUp(false); server.server.reload(); }} />
        </div>
      ),
    },
    {
      key: 'hire',
      title: 'Hire your first agent',
      line: doneOf('hire')
        ? `${state.companyAgentCount ?? 0} ${state.companyAgentCount === 1 ? 'agent' : 'agents'} hired.`
        : 'Say what it does and who it works for. Start with an orchestrator: it hands work to the agents you add under it.',
      action: doneOf('hire') ? null : state.canHire
        ? <Button size="sm" variant={isNext('hire') ? 'primary' : 'secondary'} href={HIRE_HREF}>Hire an agent</Button>
        : <span className="text-xs text-zinc-500">You need permission to hire agents</span>,
    },
    {
      key: 'chat',
      title: 'Connect a chat app',
      line: doneOf('chat')
        ? (chatApps.length ? `People message agents on ${namesInWords([...new Set(chatApps.map((c) => c.provider_label))])}.` : 'Connected.')
        : 'So people can message your agents from Telegram, Slack or Discord, not only in this app.',
      action: (
        <>
          <span className="hidden items-center gap-1.5 sm:flex">
            {(doneOf('chat') ? [...new Set(chatApps.map((c) => c.provider))] : CHAT_APPS).map((id) => (
              <ProviderLogo key={id} provider={id} size="sm" badge={doneOf('chat') ? 'done' : null} />
            ))}
          </span>
          {!doneOf('chat') && <Button size="sm" variant={isNext('chat') ? 'primary' : 'secondary'} href={CHAT_HREF}>Connect</Button>}
        </>
      ),
    },
  ];

  const list = (
    <ol className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
      {rows.map((row, i) => {
        const done = doneOf(row.key);
        return (
          <li key={row.key} className="px-4 py-3 lg:px-5">
            <div className="flex items-start gap-3">
              <span className={`flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full text-xs font-medium ${STEP_MARK[done ? 'done' : isNext(row.key) || (row.key === 'server' && serverDown) ? 'next' : 'later']}`}>
                {done ? <Check size={13} aria-hidden="true" /> : <span aria-hidden="true">{i + 1}</span>}
                <span className="sr-only">{done ? 'Done' : `Step ${i + 1}`}</span>
              </span>
              <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-3">
              <div className="min-w-0 flex-1 basis-56">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-white">
                  {row.title}
                  {done && <Pill tone="good" dot>Done</Pill>}
                  {!done && row.key === 'server' && (serverKeyed || serverDown) && server.health && server.health.status !== 'connected' && (
                    server.health.status === 'problem' || serverDown
                      ? <Pill tone="problem" dot>Needs a fix</Pill>
                      : <Pill tone="waiting" dot>Waiting for your AI server</Pill>
                  )}
                </p>
                <p className="mt-0.5 text-xs text-zinc-400">{row.line}</p>
              </div>
              {row.action && <div className="flex flex-shrink-0 items-center gap-2">{row.action}</div>}
              </div>
            </div>
            {row.extra}
          </li>
        );
      })}
    </ol>
  );

  const dialog = (
    <AgentServerDialog isOpen={!!hostKey} onClose={() => setHostKey(null)} title="Set up AI server" keyName={hostKey ?? ''} />
  );

  // Chat is optional. Once the server and first agent are ready it can wait behind the health line.
  if (setup.mode === 'health' || (setup.next === 'chat' && server.live === true)) {
    const parts = companyHealthParts({ serverLive: server.live, agentsPaused: state.agentsPaused, chatApps: chatApps.map((c) => c.provider_label) });
    return (
      <section className="glass-card overflow-hidden rounded-xl" aria-label="Company AI health">
        <button type="button" aria-expanded={open} aria-controls="company-ai-health" onClick={() => setOpen(!open)}
          className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 lg:px-5">
          <Server size={16} className="flex-shrink-0 text-zinc-500" aria-hidden="true" />
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-sm text-zinc-300">
            {parts.map((part, i) => (
              <span key={part} className="flex items-center gap-2">
                {i > 0 && <span aria-hidden="true" className="text-zinc-600">·</span>}
                {i === 0 ? <Pill tone={server.live === null ? 'neutral' : server.live ? 'good' : 'problem'} dot>{part}</Pill> : part}
              </span>
            ))}
          </span>
          <ChevronRight size={15} aria-hidden="true" className={`flex-shrink-0 text-zinc-500 transition-transform motion-reduce:transition-none ${open ? 'rotate-90' : ''}`} />
        </button>
        <div id="company-ai-health" hidden={!open}>{list}</div>
        {dialog}
      </section>
    );
  }

  const Bot = ICONS.agent;
  return (
    <Card
      title="Set up company AI"
      icon={<Bot />}
      id="company-ai-setup"
      afterTitle={<span className="text-xs font-normal tabular-nums text-zinc-500">{setup.steps.filter((s) => doneOf(s.key)).length} of {setup.total} done</span>}
      description="Connect your server and hire an agent to get started. A chat app is optional."
      bodyClassName="pb-1"
    >
      {list}
      {dialog}
    </Card>
  );
}
