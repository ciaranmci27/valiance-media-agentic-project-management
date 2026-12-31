import { Bell, CircleArrowUp, Code2, Database, Globe, LayoutGrid, Mail, Plug, Receipt, ShieldCheck, SlidersHorizontal, User, type LucideIcon } from 'lucide-react';
import { AI_SECTION_HREFS, COMPANY_KNOWLEDGE_HREF, CONNECT_HREF, PROVIDER_PLANS_HREF } from '@/lib/ai-home';
import { canConnectTools } from '@/lib/connect-ai';
import { hourApprovalsExist } from '@/lib/finance/finance-views';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission, isModuleEnabled, type AccessContext, type PermissionKey } from '@/lib/access-control';
import { customSettingsGroups, useCustomSettingsVisibility } from '@/lib/extensions/hooks';
import { ownKeysInSettings, seesDevelopers, webhooksSectionState } from '@/lib/developers-settings';

/**
 * The Settings area's menu: one page per group, each listing the ids of the
 * sections it holds. The ids are the old /settings#<id> anchors, so an old
 * deep link finds its page here (see /settings) and still scrolls to its
 * section there.
 */

/** Core groups, then the install's own Settings sections (src/custom), keyed `custom:<key>`. */
export type SettingsGroupKey = 'workspace' | 'updates' | 'account' | 'preferences' | 'notifications' | 'connect' | 'billing' | 'portal' | 'email' | 'developers' | 'security' | 'data' | `custom:${string}`;

export interface SettingsGroup {
  key: SettingsGroupKey;
  href: string;
  label: string;
  icon: LucideIcon;
  sectionIds: string[];
  /** Sections that moved to a sub-page of the group (Email's are pages of their own). */
  sectionHrefs?: Record<string, string>;
  /** Where someone who cannot see this group lands instead of Account (an old link to it, say). */
  fallbackHref?: string;
  /** One line under the page title on the group's own page (not its sub-pages): what the page is about. */
  subtitle: string;
}

/** The pages under Settings > Email, each linked from its overview. */
export const EMAIL_PAGES = {
  overview: '/settings/email',
  /** Your own inbox: anyone who may connect one. */
  mine: '/settings/email/inbox',
  handler: '/settings/email/handler',
  /** Every personal inbox's health, and the switch for whether Owners read them. */
  personal: '/settings/email/personal',
  addresses: '/settings/email/addresses',
  rules: '/settings/email/rules',
  sending: '/settings/email/sending',
  /** Mail server: the one-time receiving setup (relay domain, MX record, receiving key). */
  receiving: '/settings/email/receiving',
  /** The new shared inbox wizard. */
  newShared: '/settings/email/shared/new',
} as const;

export const PREFERENCES_HREF = '/settings/preferences';

export const SETTINGS_GROUPS: SettingsGroup[] = [
  // Your own account first: everyone has it, so it is also where /settings opens.
  { key: 'account', href: '/settings/account', label: 'Account', icon: User,
    subtitle: 'Manage your profile and how you sign in.', sectionIds: ['profile', 'sign-in', 'password'] },
  // New versions of the app and how to install them (Owners only).
  { key: 'updates', href: '/settings/updates', label: 'Updates', icon: CircleArrowUp,
    subtitle: 'Check for new versions and choose when to install them.', sectionIds: ['updates'] },
  // Workspace-wide: the modules, the home project, the sidebar, the brand and the region (Owners only).
  // Company knowledge lives in AI Agents > Company AI > Knowledge; it shows here only while the AI agents module is off
  // (useSettingsAccess), and an old #company-knowledge link moves on to the AI home while it is on (SettingsFrame).
  // AI provider plans moved to AI Agents > Analytics, beside the estimate they feed; sign-in methods and
  // the encryption key moved to Security. Old /settings/workspace#<id> links move on (movedSections).
  { key: 'workspace', href: '/settings/workspace', label: 'Workspace', icon: LayoutGrid,
    subtitle: 'Choose which features your team uses and how the workspace looks.', sectionIds: ['features', 'projects-mode', 'project-experience', 'working-days', 'sidebar', 'brand', 'region', 'company-knowledge'] },
  // What someone may set for themselves, beside the workspace's own choices. Notifications, right below, keep their own page.
  { key: 'preferences', href: PREFERENCES_HREF, label: 'Preferences', icon: SlidersHorizontal,
    subtitle: 'Choose how projects, times and colors work for you.', sectionIds: ['project-view', 'timezone', 'appearance'] },
  { key: 'notifications', href: '/settings/notifications', label: 'Notifications', icon: Bell,
    subtitle: 'Choose which updates you receive and how they reach you.', sectionIds: ['notifications'] },
  // Your own Claude, ChatGPT or other AI tool, over MCP: one page for everyone, whether or not AI agents are on.
  { key: 'connect', href: CONNECT_HREF, label: 'Connect', icon: Plug,
    subtitle: 'Use Claude, ChatGPT or another AI tool with your work here, through MCP.', sectionIds: ['connect-ai'] },
  // Invoice details (Client invoicing) and hour approvals (either money
  // module). Was Business, at /settings/business, which still redirects here;
  // 'business' keeps old /settings#business links landing on this page.
  { key: 'billing', href: '/settings/billing', label: 'Billing', icon: Receipt,
    subtitle: 'Set invoice details and decide when hours need approval.', sectionIds: ['invoice-details', 'hour-approvals', 'business'] },
  // Portal-wide settings, while the Client portal is on.
  { key: 'portal', href: '/settings/portal', label: 'Client portal', icon: Globe,
    subtitle: 'Choose which IP addresses to exclude from portal analytics.', sectionIds: ['analytics-exclusions'] },
  {
    key: 'email',
    href: '/settings/email',
    label: 'Email',
    icon: Mail,
    subtitle: 'Check how your workspace sends and receives email.',
    sectionIds: ['smtp', 'my-inbox', 'email-inboxes', 'personal-inboxes', 'email-addresses', 'mail-rules', 'receiving'],
    sectionHrefs: {
      smtp: EMAIL_PAGES.sending,
      'my-inbox': EMAIL_PAGES.mine,
      'email-inboxes': EMAIL_PAGES.handler,
      'personal-inboxes': EMAIL_PAGES.personal,
      'email-addresses': EMAIL_PAGES.addresses,
      'mail-rules': EMAIL_PAGES.rules,
      receiving: EMAIL_PAGES.receiving,
    },
  },
  // Assistants, chat apps and the AI server moved to AI > Setup; chat accounts to AI > Your assistant (AI_SECTION_HREFS).
  // Developers: one API keys section for every member but a guest (their own keys; Owners and whoever manages every key also get People and Agents),
  // then key lifetimes, webhooks and the addresses for Owners, key managers and webhook managers.
  { key: 'developers', href: '/settings/developers', label: 'Developers', icon: Code2,
    subtitle: 'Connect other tools to your workspace through the API.', sectionIds: ['my-keys', 'api-keys', 'key-lifetimes', 'webhooks', 'webhook-retries', 'developer-docs'] },
  // How people sign in, the kill switch for every agent, whether people may connect AI tools, the audit log and how
  // long it is kept, how long other data is kept and, while it needs attention, the encryption key (Owners only).
  { key: 'security', href: '/settings/security', label: 'Security', icon: ShieldCheck,
    subtitle: 'Choose how people sign in and how long to keep data.', sectionIds: ['sign-in-methods', 'agents-pause', 'connect-ai-setting', 'audit-log', 'audit-settings', 'data-retention', 'encryption'] },
  { key: 'data', href: '/settings/data', label: 'Data', icon: Database,
    subtitle: 'Find deleted work and restore it to your workspace.', sectionIds: ['trash', 'asana-import', 'demo-mode'] },
  // The install's own sections, after core's.
  ...customSettingsGroups().map(group => ({ ...group, subtitle: 'Review the settings your team added to this workspace.' })),
];

export const SETTINGS_SUBTITLE = 'Choose your account preferences and workspace settings.';

/** Describe only the controls this person can see, including direct links into Email. */
export function settingsSubtitle(group: SettingsGroup | null, pathname: string, show: ReturnType<typeof useSettingsAccess>['show']): string {
  if (!group) return SETTINGS_SUBTITLE;
  if (group.key === 'workspace' && !show.features) return 'Read the company information your team shares across projects.';
  if (group.key === 'billing') {
    if (!show.invoiceDetails) return 'Decide when your team’s hours need approval for pay.';
    if (!show.hourApprovals) return 'Choose which business details appear on client invoices.';
  }
  if (group.key === 'data' && show.asanaImport) return 'Restore deleted work or import projects from Asana.';
  if (group.key === 'email') {
    if (pathname === EMAIL_PAGES.mine && show.myInbox) return 'Connect your own address and check that mail arrives.';
    if (pathname === EMAIL_PAGES.handler && show.emailInboxes) return 'Choose who reads and sorts mail in each team inbox.';
    if (pathname === EMAIL_PAGES.personal && show.personalInboxes) return 'Check whether personal inboxes are receiving mail.';
    if (pathname === EMAIL_PAGES.addresses && show.emailInboxes) return 'List the addresses mail comes in on and whose each one is.';
    if (pathname === EMAIL_PAGES.rules && show.mailRules) return 'Choose how to handle mail from specific senders or domains.';
    if (pathname === EMAIL_PAGES.sending && show.smtp) return 'Set up the accounts your workspace uses to send email.';
    if (pathname === EMAIL_PAGES.receiving && show.receiving) return 'Set up your domain to receive mail in this workspace.';
    if (pathname === EMAIL_PAGES.newShared && show.emailInboxes) return 'Connect a shared address and choose who can read its mail.';
    if (!show.smtp) return 'Check how incoming mail reaches your workspace.';
    const incoming = show.myInbox || show.sharedYoureIn || show.emailInboxes || show.receiving || show.mailRules;
    if (!incoming) return 'Review how your workspace sends outgoing email.';
  }
  return group.subtitle;
}

export const DEFAULT_SETTINGS_HREF = '/settings/account';

/** Sections that left Settings while the AI agents module is on, by their old anchor. */
const MOVED_TO_AI: Readonly<Record<string, string>> = { 'company-knowledge': COMPANY_KNOWLEDGE_HREF };
/** Owners also had AI provider plans in Settings > Workspace; they live in Analytics now. */
const MOVED_TO_AI_FOR_OWNERS: Readonly<Record<string, string>> = { ...MOVED_TO_AI, 'provider-plans': PROVIDER_PLANS_HREF };
const NONE_MOVED: Readonly<Record<string, string>> = {};

/**
 * Sections that left one Settings page for another, by id: an old
 * /settings/<group>#<id> link on the wrong page goes on to the page that holds
 * it now. Only these ids, so an anchor inside a page never sends anyone away.
 */
export const MOVED_WITHIN_SETTINGS: readonly string[] = ['sign-in-methods', 'encryption', 'timezone', 'appearance', 'connect-ai', 'my-keys'];

/**
 * Where an old #<id> link on this Settings page goes instead, or null to stay:
 * a section that left Settings (moved, for this person), or one that moved to
 * another Settings page. Pure, so scripts/verify-ai-home.ts checks it.
 */
export function movedSectionHref(pathname: string, id: string, moved: Readonly<Record<string, string>>): string | null {
  if (!id) return null;
  if (Object.hasOwn(moved, id)) return moved[id];
  if (!MOVED_WITHIN_SETTINGS.includes(id)) return null;
  const href = settingsHrefForSection(id);
  return href && href !== pathname ? `${href}#${id}` : null;
}

/** The list of Settings pages on phones (on wider screens it opens Account, whose menu sits beside it). */
export const SETTINGS_HOME_HREF = '/settings';

/** The page that holds an old /settings#<id> section, or null for an unknown id. */
export function settingsHrefForSection(id: string): string | null {
  // AI's sections moved out of Settings into the AI home.
  if (Object.hasOwn(AI_SECTION_HREFS, id)) return AI_SECTION_HREFS[id];
  // Old SMTP anchors had suffixes (#smtp-accounts, say); they all mean Sending.
  const key = id.startsWith('smtp') ? 'smtp' : id;
  const group = SETTINGS_GROUPS.find((g) => g.sectionIds.includes(key));
  return group ? group.sectionHrefs?.[key] ?? group.href : null;
}

/** The group a /settings/<group> path belongs to, or null outside the menu. */
export function settingsGroupForPath(pathname: string): SettingsGroup | null {
  return SETTINGS_GROUPS.find((g) => pathname === g.href || pathname.startsWith(`${g.href}/`)) ?? null;
}

/**
 * Who sees which section, read once so the pages and the menu agree. These are
 * the exact rules the single Settings page used.
 */
export function useSettingsAccess() {
  const { access } = useAuth();
  const { isDemoMode, isEnvForcedDemo } = useDemo();
  const canManageSettings = hasPermission(access, 'settings.manage');
  const canManageSmtp = hasPermission(access, 'smtp.manage');
  const canManageAgents = hasPermission(access, 'agents.manage');
  const agentsOn = isModuleEnabled(access, 'agents');
  const canManageAllKeys = hasPermission(access, 'api_keys.manage_all');
  // Webhooks show while the module is off too, so they can be found and turned on.
  const webhooksState = webhooksSectionState({
    isDemoMode,
    moduleOn: isModuleEnabled(access, 'webhooks'),
    holdsPermission: holdsIgnoringModules(access, 'webhooks.manage'),
    isOwner: access?.role === 'owner',
  });
  const canManageInboxes = hasPermission(access, 'inbound_email.manage');
  // Mail server: the relay domain and mail rules (Owners by default, grantable).
  const canSetUpReceiving = hasPermission(access, 'inbound_email.setup');
  const inboxOn = isModuleEnabled(access, 'inbox');
  // Connecting your own inbox: people only, never an agent's session.
  const canConnectOwnInbox = hasPermission(access, 'inbound_email.personal') && access?.role !== 'agent';
  // A role, not a permission: a module switch hides parts of the app from
  // everyone. The demo workspace signs in as an Owner, so it shows there too.
  const isOwner = access?.role === 'owner';
  // Guests are outside collaborators (a client, a contractor): no keys, no Trash.
  const isGuest = access?.role === 'guest';
  const developers = seesDevelopers({
    isOwner,
    isGuest,
    canManageAllKeys,
    holdsWebhooks: holdsIgnoringModules(access, 'webhooks.manage'),
  });

  const show = {
    features: isOwner,
    // The workspace's name, logo and colors: they change the app for everyone, so Owners only.
    brand: isOwner,
    // Name under the logo, the Projects item and the active projects section: they change the sidebar for everyone, so Owners only, as brand.
    sidebar: isOwner,
    // Currency, number and date format: every amount everyone sees, so Owners only.
    region: isOwner,
    // The app key and the values saved with it (Security). The demo workspace has no database to check.
    encryption: isOwner && !isDemoMode,
    // What every member and agent should know (workspace context): every member but a guest reads it,
    // as the server allows; Owners and settings managers write it. The demo shows sample entries.
    // Its home is AI Agents > Company AI > Knowledge; only while the AI agents module is off (the AI home
    // hidden, connected AI tools still reading it) does it show here.
    companyKnowledge: !isGuest && access?.role !== 'agent' && !agentsOn,
    // Owners only. In demo mode the page says updates are off there.
    updates: isOwner,
    // Billing: invoice details only mean something with Client invoicing on;
    // hour approvals only while hours wait for review (either money module).
    invoiceDetails: canManageSettings && isModuleEnabled(access, 'billing'),
    hourApprovals: canManageSettings && hourApprovalsExist(access),
    // Other people's and agents' keys (People and Agents in the one API keys section): Owners and whoever manages every key; none in demo mode.
    apiKeys: !isDemoMode && (isOwner || canManageAllKeys),
    // Your own keys: every member but a guest, AI agents on or off.
    myKeys: ownKeysInSettings({ isGuest, isDemoMode }),
    // Connecting your own AI tools: every person with something a tool could use.
    connect: canConnectTools(access),
    // How long new keys last, for people and agents: Owners only.
    keyLifetimes: isOwner && !isDemoMode,
    webhooks: webhooksState !== 'hidden',
    // Turning on retries writes a secret and Supabase Vault: Owners only, with webhooks on.
    webhookRetries: isOwner && !isDemoMode && isModuleEnabled(access, 'webhooks'),
    // The MCP and API addresses and docs: whoever has keys of their own to use them with, and whoever else sees Developers.
    developerDocs: developers || ownKeysInSettings({ isGuest, isDemoMode }),
    // SMTP is hidden in demo mode; inboxes show there too, on sample data whose changes last until a reload.
    // Settings > Email by role (20261205200000_email_groups.sql). Sending (outbound): smtp.manage, Owners by default.
    smtp: canManageSmtp && !isDemoMode,
    // Creating and editing shared inboxes: Owners and Admins by default.
    emailInboxes: canManageInboxes,
    myInbox: canConnectOwnInbox,
    // The shared inboxes you are in: every person who may open the Inbox at all.
    sharedYoureIn: inboxOn && access?.role !== 'agent' && (hasPermission(access, 'inbound_email.read') || canManageInboxes || canConnectOwnInbox),
    // Receiving setup: the relay domain, its MX record and (Owners only) the Resend keys, with the Inbox on.
    receiving: canSetUpReceiving && !isDemoMode && inboxOn,
    // Mail rules in Settings, under Mail server.
    mailRules: canSetUpReceiving,
    // Everyone's personal inboxes (their health, and turning one off): Owners only, never an Admin who manages shared inboxes.
    personalInboxes: canManageInboxes && isOwner,
    // Your own password and Google link. The demo workspace shows a sample, with nothing to change.
    signIn: true,
    // The exclusions filter portal analytics, so they go with the portal.
    analyticsExclusions: canManageSettings && isModuleEnabled(access, 'portal'),
    // Import from Asana: whoever holds Import data (Owners by default). The demo workspace has no database.
    asanaImport: hasPermission(access, 'data.import') && !isDemoMode,
    // Hidden when the environment forces demo mode on.
    demoMode: canManageSettings && !isEnvForcedDemo,
    // Pausing every agent at once: Owners only, whether or not AI agents are on
    // (agent keys and personal assistants keep working while the module is off).
    agentsPause: isOwner && !isDemoMode,
    // Who changed what, and how long that is kept: Owners only. The demo workspace has no log.
    auditLog: isOwner && !isDemoMode,
    // How long data that grows on its own is kept: Owners only. The demo workspace shows the defaults, with nothing to change.
    dataRetention: isOwner,
    // Email and password, Google or both (Security): Owners only. The demo workspace shows it, with nothing to change.
    signInMethods: isOwner,
    // Working days too. Projects + home project, Projects only or Home project only: Owners only. The demo workspace shows it, with nothing to change.
    projectsMode: isOwner,
    // Whether people may connect AI tools at all: Owners only.
    connectAiSetting: isOwner && !isDemoMode,
  };

  // A group shows in the menu while at least one of its sections does.
  const visibleGroups: Record<SettingsGroupKey, boolean> = {
    workspace: show.features || show.projectsMode || show.sidebar || show.brand || show.region || show.companyKnowledge,
    updates: show.updates,
    account: true,
    preferences: true,
    notifications: true,
    connect: show.connect,
    billing: show.invoiceDetails || show.hourApprovals,
    portal: show.analyticsExclusions,
    email: show.smtp || show.emailInboxes || show.myInbox || show.receiving || show.sharedYoureIn || show.mailRules,
    developers: show.myKeys || (developers && (show.apiKeys || show.keyLifetimes || show.webhooks || show.webhookRetries || show.developerDocs)),
    security: show.signInMethods || show.agentsPause || show.connectAiSetting || show.auditLog || show.dataRetention || show.encryption,
    data: !isGuest,
  };

  const customVisible = useCustomSettingsVisibility();
  // Sections that moved out of Settings for this person: an old #<id> link here goes on to their new place.
  // AI provider plans go on only for an Owner outside demo mode, the people who see them in Analytics.
  const movedSections: Readonly<Record<string, string>> = !agentsOn || isGuest || access?.role === 'agent'
    ? NONE_MOVED
    : isOwner && !isDemoMode ? MOVED_TO_AI_FOR_OWNERS : MOVED_TO_AI;

  return { canManageAgents, canManageSettings, isOwner, show, webhooksState, movedSections, visibleGroups: { ...visibleGroups, ...customVisible } };
}

/** Held by role or override, whether or not its module is on (hasPermission says no while it is off). */
function holdsIgnoringModules(access: AccessContext | null | undefined, permission: PermissionKey): boolean {
  if (!access || access.status !== 'active') return false;
  return access.app_permissions.includes('*') || access.app_permissions.includes(permission);
}
