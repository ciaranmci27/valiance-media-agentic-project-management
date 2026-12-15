'use client';

import { useState } from 'react';
import Link from 'next/link';
import {
  AtSign, BellRing, BookA, Bot, Briefcase, CircleHelp, Hand, Lightbulb, MessageCircle, Server, Settings2, ShieldCheck, Split, ThumbsUp, Users,
} from 'lucide-react';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { ShowMore } from '@/components/ui/ShowMore';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { AiDiagram } from '@/components/guides/ai/AiDiagram';
import { useAiGuide, type AiGuideData } from '@/components/guides/ai/ai-guide-data';
import {
  GuideCallout, GuideFacts, GuideGlossary, GuideHero, GuideLiveState, GuidePage, GuidePrompts, GuideRows, GuideSteps, GuideText, type GuideSection,
} from '@/components/guides/GuidePage';
import { GUIDE_SETUP_HREFS, canRunCompanyAi, guideHref } from '@/components/guides/registry';
import { agentLine, chatPresence } from '@/components/chat/chat-ui';
import { HIRE_HREF, aiHomeHref } from '@/lib/ai-home';
import { useAuth } from '@/lib/auth-context';

/**
 * The "Company AI" guide: the agents that work for the whole team, in plain
 * words. What sets them apart from a personal assistant (the diagram), who
 * they are (the agents this viewer may message, live, each with Message),
 * how to ask them (example prompts that open the chat with the words typed),
 * Needs you, and what they never do alone. People who manage or hire agents
 * get a chapter on running them: the AI server, hiring, rules and the setup
 * checklist, with live state. Every name is the workspace's own, read at
 * render; with none known it says "your lead agent".
 */
export default function CompanyAiGuide() {
  const { access } = useAuth();
  const data = useAiGuide();
  const { lead, ask, hub } = data;
  const leadName = lead?.name ?? 'your lead agent';
  const LeadName = lead?.name ?? 'Your lead agent';
  const runs = canRunCompanyAi(access);
  const assistantName = data.assistant?.name ?? null;
  // Example prompts go to the lead agent when this person may message it, else open the chooser.
  const pick = data.canChat && data.companyAgents.length > 0 ? (text: string) => ask(text, lead?.id ?? null) : undefined;
  // Needs you: Company AI's for people who manage agents, Your assistant's tab for everyone else.
  const needsHref = hub.access.companyAgents ? aiHomeHref('company', { view: 'needs' }) : GUIDE_SETUP_HREFS.assistant;
  const waiting = (hub.access.companyAgents ? hub.company : hub.mine).items.length;

  const sections: GuideSection[] = [
    {
      id: 'short-version',
      title: 'The short version',
      icon: <Lightbulb />,
      children: (
        <GuideRows
          rows={[
            { icon: <Users />, title: 'They work for the whole team', detail: 'Company agents are shared: anyone they are shared with can ask them for help.' },
            { icon: <Briefcase />, title: 'Each one has a job', detail: `Like support, reports or bookkeeping. ${LeadName} keeps the work moving between them.` },
            { icon: <Hand />, title: 'They ask before anything risky', detail: 'Money, deleting and access always wait for a person to say yes.' },
          ]}
        />
      ),
    },
    {
      id: 'two-kinds',
      title: 'Company AI and your assistant',
      icon: <Split />,
      children: (
        <div className="space-y-4">
          <AiDiagram assistantName={assistantName} leadAgentName={lead?.name} focus="company" />
          <GuideText>
            <p>
              Company AI belongs to the company, not to one person. It follows your company&apos;s rules and works on the
              projects it is given, for everyone it is shared with.
            </p>
            <p>
              A personal assistant works for one person only and keeps what it knows about them private.
              {hub.access.assistantContent && (
                <> The <Link href={guideHref('your-assistant')} className="rounded text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Your assistant guide</Link> covers yours.</>
              )}
            </p>
          </GuideText>
        </div>
      ),
    },
    {
      id: 'who',
      title: 'Who the company agents are',
      icon: <Bot />,
      action: data.canHire ? <Button href={HIRE_HREF} variant="secondary" size="sm">Hire an agent</Button> : undefined,
      children: (
        <div className="space-y-4">
          {hub.access.companyAgents && (
            <GuideText>
              <p>In Company AI, switch between Canvas view to see who directs whom and List view to check access and status. Drag an agent to arrange your own view. Reporting lines stay the same.</p>
            </GuideText>
          )}
          <AgentList data={data} />
        </div>
      ),
    },
    {
      id: 'how-to-ask',
      title: 'How to ask them',
      icon: <MessageCircle />,
      children: (
        <div className="space-y-5">
          <GuideSteps
            steps={[
              { title: 'Open Ask and pick who to ask', detail: 'Ask sits at the top of the sidebar. Not sure who? Start with ' + leadName + '.' },
              { title: 'Say what you need, in plain words', detail: 'The way you would ask a colleague. No special commands.' },
              { title: 'Point at the work', detail: <>Type <AtSign size={12} className="inline align-[-1px]" aria-label="at sign" /> to add a task, project or person, so it knows exactly what you mean.</> },
            ]}
          />
          <div>
            <p className="mb-3 text-sm font-medium text-white">{pick ? 'Try one: it opens the chat with the words typed, ready to change or send' : 'Things to try'}</p>
            <GuidePrompts
              onPick={pick}
              prompts={[
                'What is everyone working on?',
                'What is blocked right now?',
                'Give me this week’s summary',
                'Which projects are behind?',
              ]}
            />
          </div>
        </div>
      ),
    },
    {
      id: 'needs-you',
      title: 'Needs you',
      icon: <BellRing />,
      action: <Button href={needsHref} variant="secondary" size="sm">{waiting > 0 ? `Open Needs you (${waiting})` : 'Open Needs you'}</Button>,
      children: (
        <div className="space-y-4">
          <GuideText>
            <p>{hub.access.companyAgents
              ? 'Open Needs you in Company AI to review team decisions. Requests addressed to you personally appear on your own home screen in AI Agents.'
              : 'Open your home screen in AI Agents to answer questions and review requests from agents.'}</p>
          </GuideText>
          <GuideRows
            rows={[
              { icon: <CircleHelp />, title: 'Questions', aside: <Pill tone="info" dot>Question</Pill>, detail: 'It is stuck and needs a fact or a decision. Answer in a line and it carries on.' },
              { icon: <ThumbsUp />, title: 'Approvals', aside: <Pill tone="waiting" dot>Waiting on you</Pill>, detail: 'It wants to do something that needs a yes first. Nothing happens until you approve.' },
              { icon: <Lightbulb />, title: 'Suggestions', aside: <Pill tone="neutral" dot>Suggested</Pill>, detail: 'Work it thinks should happen. Accept it as a task, or let it go.' },
            ]}
          />
        </div>
      ),
    },
    {
      id: 'never-alone',
      title: 'What they never do alone',
      icon: <ShieldCheck />,
      children: (
        <GuideFacts
          yesTitle="They do on their own"
          yes={[
            'The work they are given, on the projects they are given.',
            'Answer questions about that work, for anyone they are shared with.',
            'Hand a job to the agent whose role fits it.',
          ]}
          noTitle="They always ask a person first"
          no={[
            'Send or move money, or pay anything.',
            'Delete anything for good.',
            'Change who can see or do what.',
            'Anything your company’s rules mark as needing approval.',
          ]}
        />
      ),
    },
    ...(runs ? [runningSection(data)] : []),
    {
      id: 'words',
      title: 'Words you’ll see',
      icon: <BookA />,
      children: (
        <GuideGlossary
          terms={[
            { term: 'Company AI', meaning: 'The agents that work for the whole team, each with a job.' },
            { term: 'Agent', meaning: 'One AI team member with a role, like support or reports.' },
            { term: 'Lead agent', meaning: `The agent the others report to, here ${leadName}. A good first one to ask.` },
            { term: 'Needs you', meaning: 'Where agents ask you questions and wait for your approval.' },
            { term: 'Approval', meaning: 'A yes a person gives before an agent may do something.' },
            { term: 'AI server', meaning: 'The one place your company set up that runs its agents.' },
            { term: 'Personal assistant', meaning: 'An AI helper that works for one person only.' },
          ]}
        />
      ),
    },
  ];

  return (
    <GuidePage
      hero={(
        <GuideHero
          icon={<Users />}
          lead="Company AI is your team’s agents: each has a job, works for everyone it’s shared with, and asks before anything risky."
          live={<LiveState data={data} />}
        >
          <p>It is not your personal assistant, which works for you alone. This guide is about the agents you share with your team.</p>
        </GuideHero>
      )}
      sections={sections}
    />
  );
}

const FIRST = 8;

/** The company agents this person may message, each with what it does and Message. */
function AgentList({ data }: { data: AiGuideData }) {
  const [shown, setShown] = useState(FIRST);
  const { companyAgents, canChat, ask } = data;
  if (!canChat) {
    return <GuideText><p>Company agents are listed in AI Agents, each with what it does.</p></GuideText>;
  }
  if (data.chatsLoading) {
    return (
      <Skeleton label="Loading the agents" className="space-y-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center gap-3">
            <Bone className="h-7 w-7 rounded-full" />
            <Bone className="h-3 max-w-[14rem] flex-1" />
          </div>
        ))}
      </Skeleton>
    );
  }
  if (data.chatsFailed) {
    return <EmptyState variant="error" compact title="The agents didn’t load" description="Check your connection and try again." onRetry={data.reloadChats} />;
  }
  if (companyAgents.length === 0) {
    return (
      <EmptyState
        compact
        icon={<Bot />}
        title="No company agents shared with you yet"
        description={data.canHire ? 'Hire one and share it with the people it works for.' : 'When one is shared with you, it shows here with what it does.'}
        action={data.canHire ? <Button href={HIRE_HREF} size="sm">Hire an agent</Button> : undefined}
      />
    );
  }
  return (
    <div>
      <ul className="divide-y divide-white/[0.06]">
        {companyAgents.slice(0, shown).map((agent) => (
          <li key={agent.id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
            <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" {...chatPresence(agent)} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-white">{agent.name}</p>
              <p className="truncate text-xs text-zinc-400">{agentLine(agent)}</p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => ask('', agent.id)} aria-label={`Message ${agent.name}`}>Message</Button>
          </li>
        ))}
      </ul>
      <ShowMore shown={Math.min(shown, companyAgents.length)} total={companyAgents.length} step={FIRST} onMore={() => setShown((n) => n + FIRST)} noun="agents" className="mt-3" />
    </div>
  );
}

/** People who manage or hire agents: what runs them, hiring, rules and the checklist. */
function runningSection(data: AiGuideData): GuideSection {
  const { state } = data;
  const server = state.aiServer.agents;
  const count = state.companyAgentCount;
  return {
    id: 'running-them',
    title: 'For people who run them',
    icon: <Settings2 />,
    action: <Button href={GUIDE_SETUP_HREFS.companyAi} variant="secondary" size="sm">Open the checklist</Button>,
    children: (
      <div className="space-y-4">
        <GuideRows
          rows={[
            {
              icon: <Server />,
              title: 'The AI server',
              aside: server === null ? null : <Pill tone={server ? 'good' : 'waiting'} dot>{server ? 'Connected' : 'Not connected yet'}</Pill>,
              detail: 'One place your company sets up once, which runs every company agent. Agents can only work while it is connected.',
            },
            {
              icon: <Bot />,
              title: 'Hiring',
              aside: count === null ? null : <Pill tone="neutral">{count === 1 ? '1 agent' : `${count} agents`}</Pill>,
              detail: data.canHire
                ? 'Hire an agent for a job, give it the projects it works on and choose who may ask it.'
                : 'Owners hire agents. You can set up the ones you manage: their projects and who may ask them.',
            },
            {
              icon: <Bot />,
              title: 'Profile',
              detail: 'Open an agent and choose Profile to change its picture, purpose and writing style. Activity holds its history and runs.',
            },
            {
              icon: <ShieldCheck />,
              title: 'Rules',
              detail: 'Each agent follows your company’s rules and its own: what it may do alone, and what needs a yes first.',
            },
          ]}
        />
        {state.agentsPaused && (
          <GuideCallout title="Every agent is paused right now">
            Nothing runs until someone resumes them in AI Agents.
          </GuideCallout>
        )}
      </div>
    ),
  };
}

function LiveState({ data }: { data: AiGuideData }) {
  const { companyAgents, lead, ask, canChat, state } = data;
  if (!canChat) {
    return <GuideLiveState tone="off" label="Open AI Agents" detail="Company agents are listed there." action={<Button href={GUIDE_SETUP_HREFS.companyAi} size="sm">Open</Button>} />;
  }
  if (data.chatsLoading) return <GuideLiveState tone="waiting" label="" loading />;
  if (data.chatsFailed) {
    return <GuideLiveState tone="problem" label="Couldn't check" detail="The agents didn't load." action={<Button variant="secondary" size="sm" onClick={data.reloadChats}>Try again</Button>} />;
  }
  if (state.agentsPaused) {
    return <GuideLiveState tone="off" label="Paused" detail="Every agent is paused for now. They start again when someone resumes them." />;
  }
  if (companyAgents.length === 0) {
    return (
      <GuideLiveState
        tone="waiting"
        label="None shared with you yet"
        detail={data.canHire ? 'Hire your first agent to get started.' : 'Ask an Owner to share an agent with you.'}
        action={data.canHire ? <Button href={HIRE_HREF} size="sm">Hire an agent</Button> : undefined}
      />
    );
  }
  const n = companyAgents.length;
  const first = lead?.id ? companyAgents.find((agent) => agent.id === lead.id) ?? companyAgents[0] : companyAgents[0];
  return (
    <GuideLiveState
      tone="done"
      leading={<AgentAvatar id={first.id} name={first.name} src={first.avatar} tone={first.avatar_tone} size="sm" {...chatPresence(first)} />}
      label={n === 1 ? '1 agent you can ask' : `${n} agents you can ask`}
      detail={`Start with ${first.name}.`}
      action={<Button size="sm" onClick={() => ask('', first.id)}>Message {first.name}</Button>}
    />
  );
}
