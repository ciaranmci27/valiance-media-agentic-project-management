'use client';

import {
  BellRing, BookA, BookHeart, CheckSquare, Hand, Inbox, Lightbulb, ListChecks, Lock, MessageCircle, Settings2, ShieldCheck, Split,
} from 'lucide-react';
import { ICONS } from '@/lib/icons';
import Link from 'next/link';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { Button } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { AiDiagram } from '@/components/guides/ai/AiDiagram';
import { sortingFor } from '@/components/ai/assistant/inbox-status';
import { useAiGuide, withArticle, type AiGuideData } from '@/components/guides/ai/ai-guide-data';
import {
  GuideCallout, GuideFacts, GuideGlossary, GuideHero, GuideLiveState, GuidePage, GuidePrompts, GuideRows, GuideSteps, GuideText, type GuideSection,
} from '@/components/guides/GuidePage';
import { GUIDE_SETUP_HREFS, guideHref } from '@/components/guides/registry';
import { BROKEN_WORDS, HOLD_WORDS, SWITCH_WORDS, fixerWords, type BrokenReason, type HoldReason } from '@/lib/assistant';
import { CHAT_PROVIDERS, chatProviderLabel } from '@/lib/chat/types';

/**
 * The "Your assistant" guide: a person's own AI helper, in plain words. What
 * sets it apart from company AI (the diagram), what it does for them (with
 * example prompts that open the chat with the words typed), where they talk
 * to it, what it remembers and how to make it forget, and what it never does
 * without asking. Live: their assistant's name and state, its switches, the
 * chat apps the workspace connected. Owners get a chapter on giving people
 * assistants. Every name is the workspace's own, read at render.
 */
export default function YourAssistantGuide() {
  const data = useAiGuide();
  const { assistant, word, lead, isOwner, ask } = data;
  const name = assistant?.name ?? null;
  const it = name ?? `your ${word.toLowerCase()}`;
  const It = name ?? `Your ${word.toLowerCase()}`;
  const switches = assistant?.preferences.switches ?? null;
  const connections = (data.hub.assistant?.connections ?? []).filter((connection) => connection.enabled);
  // Example prompts open the chat with the words typed, to the assistant itself when it is reachable.
  const pick = data.canChat && data.assistantChat ? (text: string) => ask(text, data.assistantChat!.id) : undefined;
  const openPage = (label: string, anchor: 'draft-replies' | 'assistant-memory' | 'assistant-profile') => (
    <Button href={`${GUIDE_SETUP_HREFS.assistant}#${anchor}`} variant="secondary" size="sm">{label}</Button>
  );
  const switchPill = (on: boolean | undefined) => (switches ? <Pill tone={on ? 'good' : 'neutral'} dot>{on ? 'On' : 'Off'}</Pill> : null);

  const sections: GuideSection[] = [
    {
      id: 'short-version',
      title: 'The short version',
      icon: <Lightbulb />,
      children: (
        <GuideRows
          rows={[
            { icon: <Lock />, title: 'It works for you, and only you', detail: `${It} acts as you, with exactly what you may see and do here. Nobody else gives it work.` },
            { icon: <CheckSquare />, title: 'It handles the small things', detail: 'Tasks, reminders, reply drafts and sorting your own email, when you switch those on.' },
            { icon: <Hand />, title: 'It asks before anything that matters', detail: 'Review questions and approvals in My Tasks.' },
          ]}
        />
      ),
    },
    {
      id: 'two-kinds',
      title: 'Your assistant and company AI',
      icon: <Split />,
      children: (
        <div className="space-y-4">
          <AiDiagram assistantName={name} leadAgentName={lead?.name} focus="assistant" />
          <GuideText>
            <p>
              {It} is yours alone: one per person, private to you. Company AI is the team&apos;s agents, each with a job,
              shared by the people who work with them and run under your company&apos;s rules.
            </p>
            <p>
              Ask {it} for something that is company work, like a report for the whole team, and it hands it to the right
              company agent. Both send questions and approvals to My Tasks.
            </p>
          </GuideText>
        </div>
      ),
    },
    {
      id: 'what-it-does',
      title: 'What it can do for you',
      icon: <ICONS.ai />,
      action: assistant ? openPage('Change what it does', 'draft-replies') : undefined,
      children: (
        <div className="space-y-5">
          <GuideRows
            rows={[
              { icon: <CheckSquare />, title: SWITCH_WORDS.create_tasks.label, aside: switchPill(switches?.create_tasks), detail: SWITCH_WORDS.create_tasks.help },
              { icon: <BellRing />, title: SWITCH_WORDS.remind_me.label, aside: switchPill(switches?.remind_me), detail: SWITCH_WORDS.remind_me.help },
              { icon: <MessageCircle />, title: SWITCH_WORDS.draft_replies.label, aside: switchPill(switches?.draft_replies), detail: `${SWITCH_WORDS.draft_replies.help} It never sends them. Review drafts in Inbox or choose Manage on your assistant and open Activity.` },
              { icon: <Inbox />, title: SWITCH_WORDS.sort_inbox.label, aside: switchPill(switches?.sort_inbox), detail: assistant ? sortingFor(assistant).message : SWITCH_WORDS.sort_inbox.help },
            ]}
          />
          <div>
            <p className="mb-3 text-sm font-medium text-white">{pick ? 'Try one: it opens the chat with the words typed, ready to change or send' : 'Things to try'}</p>
            <GuidePrompts
              onPick={pick}
              prompts={[
                'What should I focus on today?',
                'Remind me to follow up on this on Friday at 9',
                'Turn my notes into tasks: call the printer, send the quote, book the venue',
                'What is overdue on my plate?',
              ]}
            />
          </div>
        </div>
      ),
    },
    {
      id: 'where-to-talk',
      title: 'Where you talk to it',
      icon: <MessageCircle />,
      children: (
        <div className="space-y-4">
          <GuideRows
            rows={[
              {
                icon: <MessageCircle />,
                title: 'Here in the app',
                detail: 'Choose Chat on your assistant in AI Agents. Ask in the sidebar opens a chat beside any page.',
                aside: pick ? <Button variant="secondary" size="sm" onClick={() => ask('', data.assistantChat!.id)}>Open chat</Button> : null,
              },
            ]}
          />
          {connections.length > 0 ? (
            <div>
              <p className="mb-3 text-sm font-medium text-white">Also in the chat apps your workspace connected</p>
              <ul className="divide-y divide-white/[0.06]">
                {connections.map((connection) => (
                  <li key={connection.id} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
                    <ProviderLogo provider={connection.provider} size="md" decorative />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-white">{connection.provider_label}</p>
                      <p className="mt-0.5 text-sm text-zinc-400">
                        {connection.bot_handle ? `Message ${connection.bot_handle} and ${it} answers there.` : `Message ${connection.display_name} and ${it} answers there.`}
                      </p>
                    </div>
                    {connection.open_url && (
                      <Button href={connection.open_url} target="_blank" rel="noreferrer" variant="secondary" size="sm">Open {connection.provider_label}</Button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <GuideCallout title="Chat apps">
              {`${CHAT_PROVIDERS.map(chatProviderLabel).join(', ').replace(/, ([^,]*)$/, ' or $1')} can reach ${it} too, once an Owner connects one. Until then, the app is the place to talk.`}
            </GuideCallout>
          )}
        </div>
      ),
    },
    {
      id: 'profile',
      title: 'Name, photo and writing style',
      icon: <Settings2 />,
      action: assistant ? openPage('Edit profile', 'assistant-profile') : undefined,
      children: (
        <GuideText>
          <p>In AI Agents, choose Manage on your assistant. Open Profile to change the name, picture or initials. Choose a preset for chat, then set a different tone for email if you like. Settings controls what your assistant can do.</p>
          <p>Show guidance lets you read the instructions before saving. A live preview uses AI budget and sends the draft preferences and sample request to the model. It has no chat history or tools.</p>
          <p>Workspace Owners can read preferences. Keep client details out of writing samples.</p>
        </GuideText>
      ),
    },
    {
      id: 'memory',
      title: 'What it remembers',
      icon: <BookHeart />,
      action: assistant ? openPage('See what it remembers', 'assistant-memory') : undefined,
      children: (
        <div className="space-y-4">
          <GuideRows
            rows={[
              {
                icon: <BookHeart />,
                title: SWITCH_WORDS.remember.label,
                aside: switchPill(switches?.remember),
                detail: `Off until you turn it on. While it is on, ${it} keeps short notes about how you like to work, so you don't have to repeat yourself.`,
              },
              { icon: <ListChecks />, title: 'You see every note', detail: `Open Memory on ${it}'s page in AI Agents to review these notes.` },
              { icon: <Lock />, title: 'Make it forget', detail: 'Delete any note there and it is gone. Turn the switch off and it stops reading or adding notes.' },
            ]}
          />
          <GuideCallout tone="privacy" title="Private to you">
            In the app, only you and {it} can read your memory. Whoever runs the AI server can read memory and chats.
          </GuideCallout>
        </div>
      ),
    },
    {
      id: 'asks-first',
      title: 'What it never does without asking',
      icon: <ShieldCheck />,
      children: (
        <GuideFacts
          yesTitle="It does on its own"
          yes={[
            'Small, safe things you switched on, like a reminder or a task for you. Each one has Undo.',
            'Answers your questions about your own work.',
          ]}
          noTitle="It always asks you first"
          no={[
            'Sending anything to anyone outside the app. Replies stay drafts until you send them.',
            'Anything about money, accounts or people it doesn’t know.',
            'Deleting your work, or changing who can see what.',
            'Doing anything you could not do yourself.',
          ]}
        />
      ),
    },
    ...(isOwner ? [ownerSection(data)] : []),
    {
      id: 'words',
      title: 'Words you’ll see',
      icon: <BookA />,
      children: (
        <GuideGlossary
          terms={[
            { term: word, meaning: 'Your own AI helper. One per person, working only for you.' },
            { term: 'Company AI', meaning: 'The team’s agents, each with a job, shared by the people who work with them.' },
            { term: 'My Tasks', meaning: 'Check Needs you for blockers and due work. Other questions and approvals wait in Ready for review.' },
            { term: 'Draft', meaning: 'A reply written for you. Nothing is sent until you send it.' },
            { term: 'Undo', meaning: 'Puts back anything your assistant did, right where it did it.' },
            { term: 'Paused', meaning: 'It stops working until it is resumed. Nothing is lost.' },
          ]}
        />
      ),
    },
  ];

  return (
    <GuidePage
      hero={(
        <GuideHero
          icon={<ICONS.ai />}
          lead={`${It} is your own AI helper: it keeps your work moving and asks before anything that matters.`}
          live={<LiveState data={data} />}
        >
          <p>
            It is not the same as company AI, the agents that work for the whole team.
            {data.hub.access.knowledge && <> The <Link href={guideHref('company-ai')} className="rounded text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Company AI guide</Link> covers those.</>}
          </p>
        </GuideHero>
      )}
      sections={sections}
    />
  );
}

/** Owners only: how people get an assistant, and where it is set up. */
function ownerSection(data: AiGuideData): GuideSection {
  const server = data.state.aiServer.assistants;
  return {
    id: 'give-people-one',
    title: 'For Owners: giving people one',
    icon: <Settings2 />,
    action: <Button href={GUIDE_SETUP_HREFS.aiSetup} variant="secondary" size="sm">Open Setup</Button>,
    children: (
      <div className="space-y-4">
        <GuideSteps
          steps={[
            {
              title: 'Connect the AI server',
              detail: (
                <span className="inline-flex flex-wrap items-center gap-2">
                  One place that runs everyone&apos;s {data.word.toLowerCase()}. You set it up once.
                  {server !== null && <Pill tone={server ? 'good' : 'waiting'} dot>{server ? 'Connected' : 'Not connected yet'}</Pill>}
                </span>
              ),
            },
            { title: `Choose who gets ${withArticle(data.word)}`, detail: 'Everyone, or the people you pick. Guests can have one too.' },
            { title: 'Connect a chat app, if you like', detail: 'Optional. People can then message their own from Telegram, Slack or Discord.' },
          ]}
        />
        <GuideText>
          <p>Each person then names theirs, picks how it talks and switches on what it may do. You never see what it remembers about them.</p>
        </GuideText>
      </div>
    ),
  };
}

function LiveState({ data }: { data: AiGuideData }) {
  const { assistant, isOwner, canChat, assistantChat, ask, word } = data;
  if (!assistant) {
    return (
      <GuideLiveState
        tone="waiting"
        label="Not set up yet"
        detail={isOwner ? `Give yourself and your team ${withArticle(word)} in Setup.` : `Ask an Owner for ${withArticle(word)}.`}
        action={isOwner ? <Button href={GUIDE_SETUP_HREFS.aiSetup} size="sm">Open Setup</Button> : undefined}
      />
    );
  }
  const face = <AgentAvatar id={assistant.id} name={assistant.name} src={assistant.avatar_url} tone={assistant.avatar_tone} size="sm" />;
  const open = <Button href={GUIDE_SETUP_HREFS.assistant} size="sm">Open</Button>;
  switch (assistant.state) {
    case 'working':
      return (
        <GuideLiveState
          tone="done"
          leading={face}
          label="Ready"
          detail={`${assistant.name} is ready for you.`}
          action={canChat && assistantChat ? <Button size="sm" onClick={() => ask('', assistantChat.id)}>Say hello</Button> : undefined}
        />
      );
    case 'getting_ready':
      return <GuideLiveState tone="waiting" leading={face} label="Getting ready" detail={`${assistant.name} takes a few minutes to start.`} action={open} />;
    case 'paused':
      return <GuideLiveState tone="off" leading={face} label="Paused by you" detail={`${assistant.name} waits until you resume it.`} action={<Button href={GUIDE_SETUP_HREFS.assistant} size="sm">Resume</Button>} />;
    case 'on_hold':
      return <GuideLiveState tone="off" leading={face} label="On hold" detail={assistant.reason ? HOLD_WORDS[assistant.reason as HoldReason]?.person : undefined} />;
    default:
      return (
        <GuideLiveState
          tone="problem"
          leading={face}
          label="Not working"
          detail={assistant.reason ? `${BROKEN_WORDS[assistant.reason as BrokenReason] ?? ''} ${fixerWords(assistant.fixer)}`.trim() : fixerWords(assistant.fixer)}
          action={assistant.fixer === 'settings' && isOwner ? <Button href={GUIDE_SETUP_HREFS.aiSetup} size="sm">Fix</Button> : open}
        />
      );
  }
}
