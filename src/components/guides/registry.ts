import type { ComponentType } from 'react';
import { Inbox, Mail, Users, type LucideIcon } from 'lucide-react';
import { ICONS } from '@/lib/icons';
import { hasPermission, isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { aiHomeAccess, aiHomeHref } from '@/lib/ai-home';

/**
 * The guides (/guides/<slug>): plain-words explainers of how part of the app
 * works, each with its live state and a way into the right setup. A guide is
 * declared once here: its address, title, where it is linked from, who may
 * read it and its content. Guides are one-off pages linked from the place
 * each explains (its `home`), never a sidebar entry or a list of guides:
 * /guides itself only sends people on.
 *
 * Who may read a guide is a rule on the viewer's access, using the same
 * permissions as the feature it explains, never a list of people or this
 * install's settings, so every install shows the right guides on its own.
 * A guide nobody here may read answers as the app's not-found.
 *
 * A few rules also need one workspace setting the access does not carry
 * (assistants on or off): `GuideWorkspace`, read by useGuideWorkspace. Left
 * out, that setting counts as off, so a guide never shows before it is known.
 *
 * The content loads only when the guide opens (`load`), so the list and this
 * file stay small. The rules are pure: scripts/verify-guides.ts checks them.
 */

/** The workspace settings a guide's rule may need beside the viewer's access. */
export interface GuideWorkspace {
  /** Personal assistants are on (AI Agents > Setup). */
  assistantsOn: boolean;
}

export interface GuideDefinition {
  /** The address: /guides/<slug>. Lower case and dashes. */
  slug: string;
  /** Sentence case, as the person knows the feature ("Your inbox"). */
  title: string;
  /** One sentence under the title explaining what the guide covers. */
  summary: string;
  icon: LucideIcon;
  /**
   * Where the guide is linked from, and where its Back goes: a guide is a
   * one-off page reached from the place it explains, never from a list of guides.
   */
  home: { href: string; label: string };
  /**
   * The setup wizard that also links the guide (its first step): opened from
   * there (`guideHref(slug, { fromSetup: true })`), Back returns to it instead.
   */
  setupHome?: { href: string; label: string };
  /** Whether this viewer may read it. */
  visible: (access: AccessContext | null | undefined, workspace?: GuideWorkspace | null) => boolean;
  /** The content, loaded when the guide opens. */
  load: () => Promise<{ default: ComponentType }>;
}

/** A person, not an agent's session: guides are written for people. */
const isPerson = (access: AccessContext | null | undefined) =>
  !!access && access.status === 'active' && access.role !== 'agent';

/** Who can have a personal inbox: the permission Settings > Email > Your inbox uses. */
export function canHavePersonalInbox(access: AccessContext | null | undefined): boolean {
  return isPerson(access) && hasPermission(access, 'inbound_email.personal');
}

/** Who reads team inboxes (slug shared-inboxes, kept so links stay put): the people Settings > Email lists their team inboxes for. */
export function canReadSharedInboxes(access: AccessContext | null | undefined): boolean {
  if (!isPerson(access)) return false;
  return hasPermission(access, 'inbound_email.read')
    || hasPermission(access, 'inbound_email.manage')
    || hasPermission(access, 'inbound_email.personal');
}

/** Who sets team inboxes up (Owners and Admins by default): they also see the guide's setup chapter. */
export function canSetUpSharedInboxes(access: AccessContext | null | undefined): boolean {
  return isPerson(access) && hasPermission(access, 'inbound_email.manage');
}

/** The AI home's rules for this viewer (who sees Your assistant and Company AI), from their access. */
function aiAccess(access: AccessContext | null | undefined, workspace?: GuideWorkspace | null) {
  return aiHomeAccess({
    role: access?.role,
    agentsOn: isModuleEnabled(access, 'agents'),
    assistantsOn: !!workspace?.assistantsOn,
    manageAgents: hasPermission(access, 'agents.manage'),
  });
}

/**
 * Who reads "Your assistant": any person, guests included (an Owner may give
 * anyone one), while the AI agents module and assistants are both on.
 */
export function canHaveAssistant(access: AccessContext | null | undefined, workspace?: GuideWorkspace | null): boolean {
  return isPerson(access) && aiAccess(access, workspace).assistantContent;
}

/** Who reads "Company AI": the people with company knowledge access (every person but a guest, with the module on). */
export function canUseCompanyAi(access: AccessContext | null | undefined): boolean {
  return isPerson(access) && aiAccess(access).knowledge;
}

/** Who sees the Company AI guide's chapter on running the agents: people who manage or hire them. */
export function canRunCompanyAi(access: AccessContext | null | undefined): boolean {
  return canUseCompanyAi(access) && (hasPermission(access, 'agents.manage') || hasPermission(access, 'agents.hire'));
}

/** Where each guide's setup button goes: the wizard opens from this query on Settings > Email. */
export const GUIDE_SETUP_HREFS = {
  myInbox: '/settings/email?setup=my-inbox',
  sharedInbox: '/settings/email?setup=shared-inbox',
  /** Your assistant: its own page, with what it remembers and its chat apps. */
  assistant: aiHomeHref('assistant'),
  /** Where Owners give people assistants and connect the AI server. */
  aiSetup: aiHomeHref('setup'),
  /** Company AI: the company agents on the Agents tab. */
  companyAi: aiHomeHref('agents'),
} as const;

/** The pages that link a guide, and the guide's way back to them. */
export const GUIDE_HOMES = {
  email: { href: '/settings/email', label: 'Settings, Email' },
  /** The wizards' first steps, which link their guide too. */
  myInboxSetup: { href: '/settings/email/inbox', label: 'Your inbox setup' },
  teamInboxSetup: { href: '/settings/email/shared/new', label: 'New team inbox' },
  assistant: { href: aiHomeHref('assistant'), label: 'AI Agents, Your assistant' },
  companyAi: { href: aiHomeHref('agents'), label: 'AI Agents' },
} as const;

export const GUIDES: readonly GuideDefinition[] = [
  {
    slug: 'my-inbox',
    title: 'Your inbox',
    summary: 'Learn how to connect your inbox and who can read it.',
    icon: Mail,
    home: GUIDE_HOMES.email,
    setupHome: GUIDE_HOMES.myInboxSetup,
    visible: canHavePersonalInbox,
    load: () => import('@/components/guides/email/MyInboxGuide'),
  },
  {
    slug: 'shared-inboxes',
    title: 'Team inboxes',
    summary: 'See who reads and sorts mail sent to a team address.',
    icon: Inbox,
    home: GUIDE_HOMES.email,
    setupHome: GUIDE_HOMES.teamInboxSetup,
    visible: canReadSharedInboxes,
    load: () => import('@/components/guides/email/SharedInboxesGuide'),
  },
  {
    slug: 'your-assistant',
    title: 'Your assistant',
    summary: 'Learn what your assistant can do and what stays private.',
    icon: ICONS.ai,
    home: GUIDE_HOMES.assistant,
    visible: canHaveAssistant,
    load: () => import('@/components/guides/ai/YourAssistantGuide'),
  },
  {
    slug: 'company-ai',
    title: 'Company AI',
    summary: 'Learn how to ask company agents for help and what needs approval.',
    icon: Users,
    home: GUIDE_HOMES.companyAi,
    visible: canUseCompanyAi,
    load: () => import('@/components/guides/ai/CompanyAiGuide'),
  },
];

/** The guides this viewer may read, in the order above. */
export function guidesFor(access: AccessContext | null | undefined, workspace?: GuideWorkspace | null): GuideDefinition[] {
  return GUIDES.filter((guide) => guide.visible(access, workspace));
}

/** One guide by its address, only when this viewer may read it; null otherwise (not-found). */
export function findGuide(slug: string, access: AccessContext | null | undefined, workspace?: GuideWorkspace | null): GuideDefinition | null {
  const guide = GUIDES.find((item) => item.slug === slug);
  return guide && guide.visible(access, workspace) ? guide : null;
}

/** Only read assistant settings when they can change the route decision. */
export function needsGuideWorkspace(access: AccessContext | null | undefined, slug?: string): boolean {
  const resolve = (assistantsOn: boolean) => slug === undefined
    ? guidesFor(access, { assistantsOn })[0]
    : findGuide(slug, access, { assistantsOn });
  return resolve(false) !== resolve(true);
}

/** The query a setup wizard adds to its guide link, so the guide's Back returns to the wizard. */
export const FROM_SETUP_PARAM = 'from';
export const FROM_SETUP_VALUE = 'setup';

/** Opened from the assistant setup wizard (its inbox step): Back returns there. */
export const FROM_ASSISTANT_VALUE = 'assistant';
const ASSISTANT_SETUP_BACK = { href: '/ai?tab=assistant', label: 'AI Agents, Your assistant' };

const FROM_AGENTS_VALUE = 'agents';

export const guideHref = (slug: string, options: { fromSetup?: boolean; fromAssistant?: boolean; fromAgents?: boolean } = {}) => {
  const from = options.fromAgents ? FROM_AGENTS_VALUE : options.fromAssistant ? FROM_ASSISTANT_VALUE : options.fromSetup ? FROM_SETUP_VALUE : null;
  return `/guides/${slug}${from ? `?${FROM_SETUP_PARAM}=${from}` : ''}`;
};

/** Where a guide's Back goes: the wizard it was opened from, else the page that links it. */
export function guideBack(guide: GuideDefinition, from: string | null | undefined): { href: string; label: string } {
  if (from === FROM_AGENTS_VALUE && guide.slug === 'your-assistant') return GUIDE_HOMES.companyAi;
  if (from === FROM_ASSISTANT_VALUE) return ASSISTANT_SETUP_BACK;
  return from === FROM_SETUP_VALUE && guide.setupHome ? guide.setupHome : guide.home;
}
