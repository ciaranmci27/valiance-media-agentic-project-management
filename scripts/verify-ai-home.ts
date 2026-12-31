/**
 * The AI home (/ai): where old addresses land, who sees which part (assistants
 * off, roles), what Needs you lists and from where (questions, approvals,
 * stuck work from the agent's event or its "[BLOCKED]" comment, reviews,
 * suggestions, reply drafts), and that its counts agree with the Needs you
 * count the rest of the app shows. Pure logic plus a look at the route files;
 * nothing touches a database.
 *
 *   npm run -s test:ai-home
 */
import { AGENT_TAB_LABELS, agentTabOf, assistantPanel } from '../src/lib/agent-sections';
import { canWatchAiServer, agentSetupNotice } from '@/lib/agent-setup-notice';
import type { AccessContext } from '@/lib/access-control';
import { agentReadScopes, reduceAgentRows } from '@/lib/agent-read-scope';
import { chatAccountGroups, type ChatConnectionCard } from '../src/lib/assistant';
import { availableAssistantView } from '@/components/ai/assistant/assistant-view';
import { personalSorting, sharedSorting } from '@/components/ai/assistant/inbox-status';
import { createElement } from 'react';
import { SubNav } from '@/components/ui/Tabs';
import { AnalyticsFilters } from '@/components/agent/analytics/AnalyticsFilters';
import { renderToStaticMarkup } from 'react-dom/server';
import { SampleTasks } from '@/components/settings/workspace/ProjectLayoutPreview';
import { compatibility, presets, type WorkspaceDefaults } from '@/lib/project-experience';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { computeNeedsYou } from '@/lib/autonomy';
import { attentionRows, myAttention, type AttentionRow } from '@/lib/my-attention';
import { buildAgentNeedsYou } from '@/lib/agents-tab';
import { agentBounds, canPlaceAgent, fitAgents, isArrangement, positionAgents, zoomAgents } from '@/lib/agent-canvas-view';
import { AGENT_HEIGHT, AGENT_WIDTH, layoutAgents } from '@/lib/agent-canvas';
import {
  ASSISTANT_VIEWS, AI_SECTION_HREFS, COMPANY_KNOWLEDGE_HREF, CONNECT_HREF, movedToSettingsHref, PROVIDER_PLANS_HREF, agentPageHref, agentPageOpens, aiHomeAccess, memberPageHref, aiTabFrom, assistantViewFrom, assistantTabLabel, blockedCommentSignals, activityViewFrom, activityViewsFor, aiTabsFor, legacyNeedsHref,
  legacyAgentProfileRedirect, legacyAgentsRedirect, legacyAssistantRedirect, legacyAssistantSettingsRedirect, legacyHireRedirect,
  orgChartRows, orgChartSplit, orgChartView, orgPresence, aiHomeState, namesInWords, companyRunByLine, companyAgentHowTo, personalHireRedirect, NO_AI_SERVER_LABEL, AGENT_NO_MANAGE_TITLE, runsOnItsOwn, knownHostKeys, companyServerConnected, type AiHomeStateInput, type AiHomeViewer,
} from '@/lib/ai-home';
import type { QuestionView } from '@/lib/questions';
import { budgetWaitView, extendAmountProblem, extendedLine, extendLabel, extendStepOf, usedUpMeta, usedUpTitle, withExtension } from '@/lib/ai-budgets-ui';
import { chatWait, type AppChatBudgetWait } from '@/lib/chat/app-chat';
import type { AiBudgetUsage } from '@/lib/ai-budgets';
import { SETTINGS_GROUPS, movedSectionHref, settingsHrefForSection } from '@/components/settings/settings-groups';
import { HOST_KEY_EXPIRES_IN_DAYS, hostKeyExpiry, hostRunsLine, hostServesSummary, makeHostKey } from '@/lib/host-keys-ui';
import type { Comment, Project, Task, TeamMember } from '@/lib/types';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}

// Connection, consent, agent availability and handler access are separate.
{
  const bot = (id: string, workspace_id: string | null, enabled: boolean): ChatConnectionCard => ({
    id, workspace_id, enabled, display_name: id, provider: 'slack', provider_label: 'Slack', open_url: null, bot_handle: null,
  });
  const accounts = [
    { id: 'a', provider: 'slack', workspace_id: 'one', verified: true },
    { id: 'b', provider: 'slack', workspace_id: 'two', verified: false },
    { id: 'c', provider: 'telegram', workspace_id: null, verified: true },
  ];
  const groups = chatAccountGroups([bot('offline', 'one', false), bot('first', 'one', true), bot('second', 'one', true), bot('other', 'two', true)], accounts);
  check('chat accounts: all three bots appear under one verified account', groups.accounts.length === 3
    && groups.accounts[0].connections.map((bot) => bot.id).join() === 'offline,first,second');
  check('chat accounts: a different workspace or unverified account cannot make a bot connected',
    groups.available.map((bot) => bot.id).join() === 'other' && groups.accounts[1].connections.length === 0);
  check('chat accounts: a linked identity stays manageable after its bot goes away', groups.accounts[2].identity.id === 'c' && !groups.accounts[2].connections.length);
  check('chat accounts: setup lists only identities that match an available bot', chatAccountGroups([bot('first', 'one', true)], accounts, true).accounts.length === 1);
}
{
  const base = { connected: true, enabled: true, state: 'working', inboxes: ['configured'] } as const;
  check('sorting permission alone never promises a running routine', personalSorting(base).accessReady && personalSorting(base).summary === 'Sorting allowed');
  check('off stays off', /off/i.test(personalSorting({ ...base, enabled: false }).message));
  check('no inbox prompts connection', personalSorting({ ...base, connected: false }).action === 'connect');
  for (const state of ['paused', 'getting_ready', 'broken', 'on_hold'] as const) {
    check(`sorting waits while ${state}`, !personalSorting({ ...base, state }).accessReady);
  }
  for (const state of ['missing_access', 'missing_handler'] as const) {
    check(`one inbox needs repair for ${state}`, personalSorting({ ...base, inboxes: ['configured', state] }).action === 'repair');
    check(`never offer repair while off for ${state}`, personalSorting({ ...base, enabled: false, inboxes: [state] }).action === null);
  }
  for (const state of ['unknown', 'unavailable', 'off', 'no_assistant', 'no_handler'] as const) {
    check(`sorting unconfirmed for ${state}`, !personalSorting({ ...base, inboxes: [state] }).accessReady);
  }
  check('missing report is not proof of access', !personalSorting({ ...base, inboxes: [] }).accessReady);
  check('no shared inbox guidance for unrelated powers', sharedSorting(['tasks.read']) === null);
  check('read alone cannot sort', sharedSorting(['inbound_email.read'])?.includes('Triage inbox email') === true);
  check('triage alone cannot read', sharedSorting(['inbound_email.triage'])?.includes('View inbox') === true);
  const scopes = ['inbound_email.read', 'inbound_email.triage'];
  check('no single key carries both powers', sharedSorting(scopes, scopes.map((scope) => ({ scopes: [scope] })))?.includes('same key') === true);
  check('handler still needed with powers', sharedSorting(scopes, [{ scopes }])?.includes('handler') === true);
}

const ME = '00000000-0000-4000-8000-000000000001';
const MATE = '00000000-0000-4000-8000-000000000002';
const ORCH = '00000000-0000-4000-8000-0000000000a1';
const DEV = '00000000-0000-4000-8000-0000000000a2';
const MINE = '00000000-0000-4000-8000-0000000000a3';
const PROJECT_ID = '00000000-0000-4000-8000-0000000000b1';

const team = [
  { id: ME, name: 'Ciara Owner', role: 'owner' },
  { id: MATE, name: 'Aleisha Mate', role: 'member' },
  { id: ORCH, name: 'Alexa', role: 'agent' },
  { id: DEV, name: 'Jeff', role: 'agent' },
  { id: MINE, name: 'Ashley', role: 'agent', delegate_of: ME },
] as TeamMember[];
const projects = [{ id: PROJECT_ID, name: 'Site' }] as Project[];

const comment = (id: string, user: string, text: string, at: string): Comment => ({ id, user_id: user, text, created_at: at });

function task(id: string, fields: Partial<Task> = {}): Task {
  return {
    id, project_id: PROJECT_ID, title: id, description: '', status: 'in_progress', priority: 'medium',
    assignee_ids: [], due_date: null, tags: [], comments: [], acceptance_criteria: [], blocked_by_ids: [], parent_task_id: null,
    created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z',
    ...fields,
  } as Task;
}

function question(id: string, fields: Partial<QuestionView> = {}): QuestionView {
  return {
    id, project_id: PROJECT_ID, project_name: 'Site', task_id: null, task_title: null,
    asked_by: DEV, asked_by_name: 'Jeff', asked_to: ME, asked_to_name: 'Ciara Owner',
    question: 'Ship it?', choices: ['Yes', 'No'], allow_other: false, status: 'open',
    answer_choice: null, answer_text: null, answered_by: null, answered_by_name: null, answered_at: null,
    cancelled_by: null, cancelled_at: null, expires_at: null,
    created_at: '2026-11-20T10:00:00Z', updated_at: '2026-11-20T10:00:00Z', can_answer: true, can_cancel: false,
    ...fields,
  };
}

// ── Old addresses land at their new homes, deep links kept ──────────────
{
  const p = (s: string) => new URLSearchParams(s);
  check('/agent opens the roster', legacyAgentsRedirect(p('')) === '/ai?tab=agents');
  check('/agent?tab=agents opens the roster', legacyAgentsRedirect(p('tab=agents')) === '/ai?tab=agents');
  check('/agent?tab=runs keeps its filters', legacyAgentsRedirect(p('tab=runs&agent=x&status=failed&page=2')) === '/ai?tab=activity&view=runs&agent=x&status=failed&page=2',
    legacyAgentsRedirect(p('tab=runs&agent=x&status=failed&page=2')));
  check('/agent?tab=analytics opens Analytics', legacyAgentsRedirect(p('tab=analytics')) === '/ai?tab=analytics');
  check('the old usage name opens Analytics', legacyAgentsRedirect(p('tab=usage')) === '/ai?tab=analytics');
  check('an old roster selection opens that agent', legacyAgentsRedirect(p('tab=agents&agent=abc')) === '/ai/agents/abc');
  check('the open task comes along', legacyAgentsRedirect(p('task=t1')) === '/ai?tab=agents&task=t1');
  check('/agent/<id>?tab=rules keeps its tab', legacyAgentProfileRedirect('abc', p('tab=rules')) === '/ai/agents/abc?tab=rules');
  check('/agent/new keeps the project and mode', legacyHireRedirect(p('project=p1&mode=ai')) === '/ai/agents/new?project=p1&mode=ai');
  check('/assistant opens Your assistant', legacyAssistantRedirect(p('')) === '/ai?tab=assistant');
  check('Settings > Assistants opens Setup', legacyAssistantSettingsRedirect() === '/ai?tab=setup');
  check('connecting an AI tool has its own Settings page, and old links to it on the AI home go there',
    settingsHrefForSection('connect-ai') === CONNECT_HREF && CONNECT_HREF === '/settings/connect'
    && movedToSettingsHref('connect-ai') === CONNECT_HREF && movedToSettingsHref('my-keys') === '/settings/developers#my-keys'
    && movedToSettingsHref('chat-accounts') === null && movedToSettingsHref('') === null);
  check('an old /settings/account#connect-ai link goes on to Connect, and stays there',
    movedSectionHref('/settings/account', 'connect-ai', {}) === '/settings/connect#connect-ai'
    && movedSectionHref('/settings/connect', 'connect-ai', {}) === null
    && movedSectionHref('/settings/account', 'my-keys', {}) === '/settings/developers#my-keys');
  check('chat accounts (and the old linked-accounts anchor) moved to Your assistant',
    AI_SECTION_HREFS['chat-accounts'] === '/ai?tab=assistant#chat-accounts' && AI_SECTION_HREFS['linked-accounts'] === '/ai?tab=assistant#chat-accounts');
  check('chat apps moved to Setup', AI_SECTION_HREFS['chat-connections'] === '/ai?tab=setup#chat-connections');
  check('an agent page link names the Access tab', agentPageHref('abc', 'access') === '/ai/agents/abc?tab=access');

  // Team is people: an agent's name goes to its own page only for who can open it (the /ai/agents gate), else its read-only Team profile.
  const manager = { agentsOn: true, manageAgents: true };
  check('member link: a person always opens their Team profile', memberPageHref({ id: 'p1', role: 'member' }, manager) === '/team/p1');
  check('member link: an agent opens its page for who manages agents', memberPageHref({ id: 'a1', role: 'agent' }, manager) === '/ai/agents/a1');
  check('member link: anyone else gets the agent\'s Team profile (which sends its owners on)', memberPageHref({ id: 'a1', role: 'agent' }, { agentsOn: true, manageAgents: false }) === '/team/a1');
  check('member link: with the agents module off an agent stays on Team', memberPageHref({ id: 'a1', role: 'agent' }, { agentsOn: false, manageAgents: true }) === '/team/a1');
  check('team profile: an agent goes to its page for a manager of agents', agentPageOpens({ agentsOn: true, manageAgents: true, isOwner: null }) === true);
  check('team profile: and for its owner, once the read says so', agentPageOpens({ agentsOn: true, manageAgents: false, isOwner: true }) === true
    && agentPageOpens({ agentsOn: true, manageAgents: false, isOwner: undefined }) === false);
  check('team profile: anyone else keeps the read-only profile', agentPageOpens({ agentsOn: true, manageAgents: false, isOwner: false }) === false);
  check('team profile: with the module off nobody leaves Team', agentPageOpens({ agentsOn: false, manageAgents: true, isOwner: true }) === false);
  check('knowledge has its own tab', COMPANY_KNOWLEDGE_HREF === '/ai?tab=knowledge');

  // Each old route file sends people on with the helper above.
  const app = join(process.cwd(), 'src', 'app', '(protected)');
  const routes: [string, string][] = [
    ['agent/page.tsx', 'legacyAgentsRedirect'],
    ['agent/[id]/page.tsx', 'legacyAgentProfileRedirect'],
    ['agent/new/page.tsx', 'legacyHireRedirect'],
    ['agent/analytics/page.tsx', 'legacyAgentsRedirect'],
    ['assistant/page.tsx', 'legacyAssistantRedirect'],
    ['settings/(sections)/assistants/page.tsx', 'legacyAssistantSettingsRedirect'],
  ];
  for (const [file, helper] of routes) {
    const path = join(app, file);
    check(`${file} redirects with ${helper}`, existsSync(path) && readFileSync(path, 'utf8').includes(helper));
  }
  check('the AI home and the agent pages exist', ['ai/page.tsx', 'ai/agents/[id]/page.tsx', 'ai/agents/new/page.tsx'].every((f) => existsSync(join(app, f))));
  const account = readFileSync(join(app, 'settings', '(sections)', 'account', 'page.tsx'), 'utf8');
  check('Settings > Account keeps no AI settings', !/ConnectAi|LinkedAccounts/.test(account));
  const groups = readFileSync(join(process.cwd(), 'src', 'components', 'settings', 'settings-groups.ts'), 'utf8');
  check('Settings > Workspace shows company knowledge only while AI agents is off', /companyKnowledge: [^\n]*&& !agentsOn/.test(groups));
  check('only an Owner outside demo mode is sent on to the provider plans in Analytics', /isOwner && !isDemoMode \? MOVED_TO_AI_FOR_OWNERS : MOVED_TO_AI/.test(groups));
  const workspacePage = readFileSync(join(app, 'settings', '(sections)', 'workspace', 'page.tsx'), 'utf8');
  check('Settings > Workspace renders no sign-in methods, encryption or provider plans', !/SignInMethods|Encryption|ProviderPlans/.test(workspacePage));
  const analytics = readFileSync(join(process.cwd(), 'src', 'components', 'agent', 'analytics', 'AgentAnalytics.tsx'), 'utf8');
  check('Analytics holds the provider plans, for Owners outside demo mode', /editsPlans = access\?\.role === 'owner' && !isDemoMode/.test(analytics) && analytics.includes('{editsPlans && <ProviderPlans />}'));
}

// ── Settings sections that moved ────────────────────────────────────────
{
  const ids = (key: string) => SETTINGS_GROUPS.find((g) => g.key === key)?.sectionIds ?? [];
  check('Settings > Workspace keeps the workspace-wide sections only',
    ids('workspace').join() === 'features,projects-mode,project-experience,working-days,sidebar,brand,region,company-knowledge', ids('workspace'));
  const preview = (defaults: WorkspaceDefaults, viewer = 'member', phone = false) =>
    renderToStaticMarkup(createElement(SampleTasks, { defaults, viewer, phone }));
  check('Project experience shows unassigned work on the team Board', preview(presets.board).includes('Unassigned'));
  check('Mine and assigned-only previews do not expose other work', !preview(compatibility).includes('Choose cover')
    && !preview(presets.board, 'restricted', true).includes('Unassigned'));
  check('Preview offers the empty case on a phone', preview(presets.list, 'empty', true).includes('No matching tasks'));
  check('List follows column visibility', preview(presets.list).includes('5 min ago') && !preview({ ...presets.list, updated: false }).includes('5 min ago'));
  check('Board follows tag and section visibility', !preview({ ...presets.board, showTags: false, showSection: false }).includes('Editorial')
    && preview(presets.board).includes('Content'));
  check('Calendar shows dated and undated work', preview(presets.calendar).includes('May 6') && preview(presets.calendar).includes('No date'));
  check('Settings > Security opens with sign-in methods and ends with encryption',
    ids('security')[0] === 'sign-in-methods' && ids('security').at(-1) === 'encryption', ids('security'));
  check('old #sign-in-methods and #encryption links find Security',
    settingsHrefForSection('sign-in-methods') === '/settings/security' && settingsHrefForSection('encryption') === '/settings/security',
    [settingsHrefForSection('sign-in-methods'), settingsHrefForSection('encryption')]);
  check('provider plans live in Analytics, scrolled to their card', PROVIDER_PLANS_HREF === '/ai?tab=analytics#provider-plans', PROVIDER_PLANS_HREF);
  check('an old /settings/workspace#sign-in-methods link goes on to Security',
    movedSectionHref('/settings/workspace', 'sign-in-methods', {}) === '/settings/security#sign-in-methods');
  check('an old /settings/workspace#encryption link goes on to Security',
    movedSectionHref('/settings/workspace', 'encryption', {}) === '/settings/security#encryption');
  check('on Security itself the anchor stays put', movedSectionHref('/settings/security', 'encryption', {}) === null);
  check('an anchor that did not move stays put', movedSectionHref('/settings/workspace', 'brand', {}) === null && movedSectionHref('/settings/workspace', '', {}) === null);
  check('a section moved out of Settings goes to its new place',
    movedSectionHref('/settings/workspace', 'provider-plans', { 'provider-plans': PROVIDER_PLANS_HREF }) === PROVIDER_PLANS_HREF);
  check('provider plans stay put for someone not sent on', movedSectionHref('/settings/workspace', 'provider-plans', {}) === null);
  check('an old /settings#provider-plans link goes on to Analytics for an Owner',
    movedSectionHref('/settings', 'provider-plans', { 'provider-plans': PROVIDER_PLANS_HREF }) === PROVIDER_PLANS_HREF);
  const settingsIndex = readFileSync(join(process.cwd(), 'src', 'app', '(protected)', 'settings', 'page.tsx'), 'utf8');
  const waiting = settingsIndex.indexOf('if (loading) return null;');
  const target = settingsIndex.indexOf("movedSectionHref('/settings', id, movedSections)");
  check('/settings sends a moved section on, once access has loaded',
    waiting >= 0 && target > waiting && settingsIndex.includes('if (destination) router.replace(destination);')
    && settingsIndex.includes("destination === '' ? <SettingsList /> : null"));
}

// ── Who sees which part ─────────────────────────────────────────────────
{
  const base: AiHomeViewer = { role: 'member', agentsOn: true, assistantsOn: true, manageAgents: false };
  const member = aiHomeAccess(base);
  check('a member sees Your assistant and company knowledge, not the company agents or Setup',
    member.entry && member.assistant && member.assistantContent && member.knowledge && !member.companyAgents && !member.setup, member);
  check('members see the roster, activity and knowledge', aiTabsFor(member).join() === 'agents,activity,knowledge');
  check('activity defaults to updates, restricted run and decision links stay private',
    ['runs', 'decided', 'other'].every((view) => activityViewFrom(view, member) === 'updates'));
  const memberOff = aiHomeAccess({ ...base, assistantsOn: false });
  check('assistants off: a member sees nothing about assistants', !memberOff.assistantContent, memberOff);
  check('assistants off: the first part is named for AI tools, not assistants', assistantTabLabel(false, 'Assistant') === 'Your AI');
  check('assistants on: the first part takes the workspace word', assistantTabLabel(true, 'Helper') === 'Your helper' && assistantTabLabel(true, null) === 'Your assistant');
  const manager = aiHomeAccess({ ...base, role: 'admin', manageAgents: true });
  check('a manager sees Company AI, not Setup', manager.knowledge && manager.companyAgents && !manager.setup, manager);
  check('managing agents alone does not grant suggestion review', aiTabsFor(manager).join() === 'agents,activity,knowledge,analytics');
  check('a reviewer can open suggestions without management privileges',
    aiTabsFor(aiHomeAccess({ ...base, manageSuggestions: true })).join() === 'agents,suggestions,activity,knowledge');
  check('managers see runs and decisions inside activity', activityViewsFor(manager).join() === 'updates,runs,decided'
    && activityViewFrom('runs', manager) === 'runs' && aiTabFrom('company', manager, 'runs') === 'activity');
  check('old Needs you anchors and queue links point to My Tasks and carry the open task',
    legacyAgentsRedirect(new URLSearchParams('tab=needs&task=t1')) === '/my-tasks?task=t1'
    && legacyNeedsHref('company', 'needs', '', 'x&y') === '/my-tasks?task=x%26y'
    && legacyNeedsHref('company', 'agents', 'needs-you-company', null) === '/my-tasks'
    && legacyNeedsHref('assistant', null, 'needs-you-mine', null) === '/my-tasks'
    && legacyNeedsHref('company', 'agents', '', null) === null);
  check('knowledge bookmarks and personal detail retain their destinations',
    aiTabFrom('company', member, 'knowledge') === 'knowledge' && aiTabFrom('assistant', member, 'profile') === 'assistant');
  check('unknown addresses land on the roster', aiTabFrom('nope', member) === 'agents');
  const owner = aiHomeAccess({ ...base, role: 'owner', manageAgents: true, assistantsOn: false });
  check('an Owner sees all three parts', owner.assistant && owner.knowledge && owner.setup, owner);
  check('assistants off: an Owner sees no assistant either (Setup turns them on)', !owner.assistantContent);
  const guest = aiHomeAccess({ ...base, role: 'guest', manageAgents: true, manageBudgets: true, manageSuggestions: true });
  check('guest: only personal tools and updates, even with stale permissions',
    aiTabsFor(guest).join() === 'agents,activity' && activityViewsFor(guest).join() === 'updates');
  check('full access: one tab bar with personal management one level down',
    aiTabsFor(aiHomeAccess({ ...base, role: 'owner', manageAgents: true, manageBudgets: true, manageSuggestions: true })).join() === 'agents,suggestions,activity,knowledge,analytics,budgets,setup');
  check('no links work after the module is turned off', aiTabFrom('assistant', aiHomeAccess({ ...base, agentsOn: false })) === null);
  check('a guest never sees Company AI, its knowledge included', !guest.knowledge && !guest.companyAgents && !guest.setup);
  check('analytics is its own destination, including old Company AI bookmarks', aiTabFrom('analytics', manager) === 'analytics'
    && aiTabFrom('company', manager, 'analytics') === 'analytics');
  check('neither analytics address grants report access', [member, guest].every((viewer) =>
    aiTabFrom('analytics', viewer) === 'agents' && aiTabFrom('company', viewer, 'analytics') !== 'analytics'));
  check('everyone with the AI page finds old updates links in Activity', [manager, member, guest, owner].every((viewer) => aiTabFrom('updates', viewer) === 'activity'));
  check('old agent updates anchors open Updates', aiTabFrom('company', manager, null, 'agent-updates') === 'activity' && aiTabFrom('assistant', member, null, 'agent-updates') === 'activity');
  const pending = { access: memberOff, assistant: null };
  check('assistant links keep their intended view only while checking access',
    ASSISTANT_VIEWS.every(key => availableAssistantView(key, pending, false, { pending: true }) === key)
    && availableAssistantView('profile', pending, false) === 'overview'
    && availableAssistantView('connections', pending, true) === 'overview'
    && availableAssistantView('connections', pending, false) === 'overview');
  const assigned = { access: member, assistant: { assistant: { id: 'personal' } } };
  check('a settled assistant without memory never opens a memory bookmark',
    availableAssistantView('memory', assigned, false) === 'profile' && availableAssistantView('profile', assigned, true) === 'overview');
  check('an assistant has the same five tabs as every agent',
    ASSISTANT_VIEWS.map(key => AGENT_TAB_LABELS[agentTabOf(key)]).join() === 'Overview,Abilities,Profile,Connections,Settings');
  check('old Advanced links open Settings', assistantViewFrom('advanced') === 'access' && assistantPanel('access') === 'limits');
  const managed = { ...assigned, access: manager };
  check('management bookmarks never grant management to members, guests or disabled assistants',
    (['projects', 'limits', 'access', 'history', 'agent-runs', 'rules'] as const).every(key =>
      assistantViewFrom(key) === key && availableAssistantView(key, managed, false) === key
      && [availableAssistantView(key, assigned, false), availableAssistantView(key, managed, true)]
        .every(view => view === (key === 'projects' ? 'connections' : 'overview'))
      && availableAssistantView(key, { ...managed, access: { ...manager, assistantContent: false } }, false) === 'overview'));
  check('an old billing link opens Limits', assistantViewFrom('billing') === 'limits');
  check('profile and memory open from links', assistantViewFrom('profile') === 'profile' && assistantViewFrom('memory') === 'memory'
    && assistantViewFrom('settings', 'assistant-memory') === 'memory' && assistantViewFrom('activity', 'assistant-profile') === 'profile');
  check('old assistant links open the control they point to', ['sort-inbox', 'draft-replies'].every((id) => assistantViewFrom(null, id) === 'settings')
    && ['chat-accounts', 'linked-accounts'].every((id) => assistantViewFrom(null, id) === 'connections'));
  check('personal views do not inherit company filters', assistantViewFrom('runs') === 'overview'
    && assistantViewFrom('activity') === 'overview' && assistantViewFrom('settings', 'chat-accounts') === 'connections');
  check('an agent sees nothing', !aiHomeAccess({ ...base, role: 'agent', manageAgents: true }).entry);
  check('with AI agents off nobody sees the AI home', !aiHomeAccess({ ...base, role: 'owner', manageAgents: true, agentsOn: false }).entry);
  check('a part someone cannot see falls back to their first', aiTabFrom('setup', member) === 'agents' && aiTabFrom(null, member) === 'agents' && aiTabFrom('company', manager) === 'agents' && aiTabFrom(null, owner) === 'agents');
  // Budgets: whoever manages AI budgets (agents.budgets), with the AI agents module on; not tied to managing agents.
  check('budgets: shown to someone who manages AI budgets', aiHomeAccess({ ...base, role: 'admin', manageBudgets: true }).budgets === true
    && aiHomeAccess({ ...base, role: 'owner', manageAgents: true, manageBudgets: true }).budgets === true);
  check('budgets: hidden without the permission, even for someone who manages agents', !aiHomeAccess({ ...base, role: 'admin', manageAgents: true }).budgets && !member.budgets);
  check('budgets: hidden with AI agents off, and never for an agent', !aiHomeAccess({ ...base, role: 'owner', manageBudgets: true, agentsOn: false }).budgets
    && !aiHomeAccess({ ...base, role: 'agent', manageBudgets: true }).budgets);
  check('budgets: ?tab=budgets opens it only for who sees it', aiTabFrom('budgets', aiHomeAccess({ ...base, role: 'admin', manageBudgets: true })) === 'budgets' && aiTabFrom('budgets', member) === 'agents');
}

// ── Needs you: every source, each thing once, counts that agree ─────────
{
  const tasks: Task[] = [
    // The typed blocked event (activity) on Jeff's task.
    task('event-blocked', { claimed_by: DEV, updated_at: '2026-11-21T09:00:00Z' }),
    // Stuck only by its comment: "[BLOCKED] ..." from Alexa, then nothing newer from an agent.
    task('comment-blocked', { assignee_ids: [ORCH, ME], comments: [
      comment('c1', ORCH, 'Started on it.', '2026-11-22T08:00:00Z'),
      comment('c2', ORCH, '[BLOCKED] Need the staging password\nDetails: the vault entry is empty.', '2026-11-22T09:00:00Z'),
      comment('c3', ME, 'Looking', '2026-11-22T07:00:00Z'),
      // Another agent writing after it does not answer it.
      comment('c3b', DEV, 'I can take the copy meanwhile.', '2026-11-22T09:30:00Z'),
    ] }),
    // A person replied after the block: answered, it leaves.
    task('comment-answered', { comments: [
      comment('c10', DEV, '[BLOCKED] Which font?', '2026-11-22T09:00:00Z'),
      comment('c11', ME, 'Inter, as on the site.', '2026-11-22T09:20:00Z'),
    ] }),
    // The structured flag, no prefix.
    task('flag-blocked', { comments: [{ ...comment('c12', DEV, 'Need the DNS login for the client domain', '2026-11-22T12:00:00Z'), blocked: true }] }),
    // Blocked while in progress; the task has moved to review since.
    task('moved-on', { status: 'in_review', comments: [{ ...comment('c13', DEV, '[BLOCKED] waiting on QA', '2026-11-22T12:00:00Z'), blocked: true, blocked_task_status: 'in_progress' } as Comment] }),
    // An agent comment after the block clears it.
    task('comment-cleared', { comments: [
      comment('c4', DEV, '[BLOCKED] waiting on copy', '2026-11-22T09:00:00Z'),
      comment('c5', DEV, 'Got it, carrying on.', '2026-11-22T11:00:00Z'),
    ] }),
    // A person writing [BLOCKED] is not an agent's ask.
    task('person-blocked', { comments: [comment('c6', MATE, '[BLOCKED] me too', '2026-11-22T09:00:00Z')] }),
    // Done work is never stuck.
    task('done-blocked', { status: 'done', comments: [comment('c7', DEV, '[blocked]: old', '2026-11-22T09:00:00Z')] }),
    // Both signals on one task: one row.
    task('both-blocked', { claimed_by: DEV, updated_at: '2026-11-21T10:00:00Z', comments: [comment('c8', DEV, '[BLOCKED] same thing', '2026-11-21T10:00:00Z')] }),
    // My assistant stuck on a task not assigned to me.
    task('assistant-blocked', { comments: [comment('c9', MINE, '[BLOCKED] Which calendar?', '2026-11-23T09:00:00Z')] }),
    // Agent work in review (a review row for managers).
    task('review', { status: 'in_review', claimed_by: DEV, updated_at: '2026-11-21T12:00:00Z' }),
  ];
  const agentActivity = [
    { activity_type: 'blocked', reference_type: 'task', reference_id: 'event-blocked', title: 'Blocked: needs a key', description: 'Needs the API key', created_at: '2026-11-21T09:00:00Z' },
    { activity_type: 'blocked', reference_type: 'task', reference_id: 'both-blocked', title: 'Blocked: same', description: 'Same thing', created_at: '2026-11-21T10:00:00Z' },
  ];
  const questions = [
    question('q-plain'),
    question('q-approval', { kind: 'approval', action: { type: 'merge', summary: 'Merge it' } as never, created_at: '2026-11-19T10:00:00Z' }),
    // Asked to someone else: not mine to answer.
    question('q-other', { asked_to: MATE, asked_to_name: 'Aleisha Mate' }),
  ];
  const signals = blockedCommentSignals(tasks, team);
  check('comment sources: agents\' blocked comments (flag or [BLOCKED]) on open tasks that did not move, not answered by a person or the agent since',
    [...new Set(signals.map((c) => c.task_id))].sort().join() === 'assistant-blocked,both-blocked,comment-blocked,flag-blocked',
    signals.map((c) => c.task_id));
  const needsYou = computeNeedsYou({ tasks, suggestions: [], projects, teamMemberId: ME, includeSuggestions: false, oversight: true, agentActivity, questions, blockedComments: signals });
  const agents = buildAgentNeedsYou({ needsYou, tasks, team, suggestions: [], projects });
  const fromComment = agents.blocked.find((b) => b.task.id === 'comment-blocked');
  check('the comment reads without its prefix, keeping its details for More', fromComment?.question === 'Need the staging password\nDetails: the vault entry is empty.', fromComment?.question);
  check('the comment names the agent that wrote it, and when it started waiting', fromComment?.agentId === ORCH && fromComment?.commentId === 'c2' && fromComment?.since === '2026-11-22T09:00:00Z', fromComment);
  check('one Needs you: a blocked comment is a blocked item, never a second kind', needsYou.filter((i) => i.kind === 'blocked' && i.commentId).length === 3, needsYou.map((i) => `${i.kind}:${i.task?.id}`));

  const { items, review } = myAttention({ all: needsYou, agents, me: ME, oversight: true, hidden: new Set(), now: new Date(), reminders: [] });
  const company = [...attentionRows(items, agents), ...attentionRows(review, agents)];
  const kinds = (items: AttentionRow[]) => items.map((i) => `${i.kind}:${i.key}`);
  check('company: questions and approvals are listed', company.some((i) => i.key === 'q:q-plain' && i.kind === 'question') && company.some((i) => i.key === 'q:q-approval' && i.kind === 'approval'), kinds(company));
  check('company: a question for someone else is not', !company.some((i) => i.key === 'q:q-other'));
  check('company: stuck work from the event is listed', company.some((i) => i.key === 'b:event-blocked' && i.kind === 'blocked'));
  check('company: stuck work from a comment is listed, waiting since the comment', company.some((i) => i.key === 'b:comment-blocked' && i.kind === 'blocked' && i.at === '2026-11-22T09:00:00Z'));
  check('company: one stuck task with both signals is one row', company.filter((i) => i.key === 'b:both-blocked').length === 1);
  check('company: agent work in review is listed', company.some((i) => i.key === 'r:review' && i.kind === 'review'));
  check('the two bands retain all agent tasks and questions once', company.length === agents.total && new Set(company.map(i => i.key)).size === agents.total);
  check('blockers come first, in waiting order', company[0].kind === 'blocked' && company[0].at <= company[1].at);
  const decisions = company.filter((i) => i.kind === 'question' || i.kind === 'approval');
  check('decisions: the one waiting longest comes first', decisions[0].key === 'q:q-approval', kinds(decisions));

  check('the shared list carries the blocked assistant task once', company.filter((i) => i.key === 'b:assistant-blocked').length === 1);
}

// ── The org chart ───────────────────────────────────────────────────────
{
  const group = new Map([['a', { x: -100, y: 30 }], ['b', { x: 280, y: 300 }]]);
  const bounds = agentBounds(group);
  const mobile = { width: 324, height: 360 };
  const view = fitAgents(bounds, mobile);
  check('fit includes moved agents and both edges at phone width', bounds.left * view.scale + view.x >= 12
    && bounds.right * view.scale + view.x <= mobile.width - 12 && bounds.top * view.scale + view.y >= 12
    && bounds.bottom * view.scale + view.y <= mobile.height - 12);
  const zoom = zoomAgents(view, mobile, 1.2);
  check('zoom holds the team point in the center', Math.abs((mobile.width / 2 - view.x) / view.scale - (mobile.width / 2 - zoom.x) / zoom.scale) < 0.01);
  check('moving a node cannot hide its neighbor', !canPlaceAgent(group, 'a', { x: 310, y: 310 }) && canPlaceAgent(group, 'a', { x: -88, y: 36 }));
  const saved = { tree: 't', moves: { b: { x: 520, y: 20 } } };
  check('personal placement can only affect this team', positionAgents(group, 't', saved).get('b')?.x === 520 && positionAgents(group, 'changed', saved).get('b')?.x === 280);
  check('stale or invalid coordinates never hide an agent', !isArrangement({tree:'t', moves:{b:{x:10, y:NaN}}})
    && !isArrangement({tree:'t', moves:{a:'bad'}}) && isArrangement(saved)
    && positionAgents(group, 't', {tree:'t', moves:{b:{x:-100, y:30}}}).get('b')?.x === 280);
}

{
  check('several runs read Working, the count beside it', orgPresence('idle', 3).label === 'Working' && orgPresence('idle', 3).detail === '3 running');
  check('one waiting on a person needs you even while its other runs go on', orgPresence('blocked', 3).label === 'Needs you' && orgPresence('blocked', 3).tone === 'waiting');
  check('one run reads Working', orgPresence('idle', 1).label === 'Working' && orgPresence('working', 0).label === 'Working');
  check('a quiet agent reads Online', orgPresence('idle', 0).label === 'Online');
  check('a paused agent reads Paused, whatever its runs', orgPresence('paused', 2).label === 'Paused');
  const nodes = [
    { id: 'a', name: 'Alexa', orchestrator_id: null, depth: 0, report_ids: ['b', 'c'] },
    { id: 'b', name: 'Jeff', orchestrator_id: 'a', depth: 1, report_ids: ['d'] },
    { id: 'd', name: 'Junior', orchestrator_id: 'b', depth: 2, report_ids: [] },
    { id: 'c', name: 'John', orchestrator_id: 'a', depth: 1, report_ids: [] },
    { id: 'e', name: 'Greg', orchestrator_id: null, depth: 0, report_ids: [] },
  ];
  check('nine company agents open in Canvas', orgChartView(9, null, false) === 'canvas');
  check('ten company agents open in List', orgChartView(10, null, false) === 'list');
  check('phones start in List even with one agent', orgChartView(1, null, true) === 'list');
  check('a saved choice wins even when the team size changes',
    orgChartView(1, 'list', false) === 'list' && orgChartView(100, 'canvas', true) === 'canvas');
  check('every agent shows, teams under their orchestrator', orgChartRows(nodes).rows.map((n) => n.id).join() === 'a,b,d,c,e');
  check('a window keeps whole branches', orgChartRows(nodes, { topShown: 1 }).rows.map((n) => n.id).join() === 'a,b,d,c' && orgChartRows(nodes, { topShown: 1 }).tops === 2);
  check('a search keeps the match and the orchestrators above it', orgChartRows(nodes, { match: (n) => n.name === 'Junior' }).rows.map((n) => n.id).join() === 'a,b,d');
  const filtered = layoutAgents(orgChartRows(nodes, { match: (n) => n.name === 'Junior' }).rows);
  check('canvas: hidden reports and roots leave no space in a search', filtered.size === 3
    && ['a', 'b', 'd'].every((id, i) => filtered.get(id)?.x === 0 && filtered.get(id)?.y === i * (AGENT_HEIGHT + 56)));
  // QA with 63 agents: suspended ones go in one collapsed row at the end; one still heading a live team stays in place.
  const withSuspended = [
    { id: 'a', name: 'Alexa', orchestrator_id: null, depth: 0, report_ids: ['b', 's1'], status: 'suspended' },
    { id: 'b', name: 'Jeff', orchestrator_id: 'a', depth: 1, report_ids: [], status: 'active' },
    { id: 's1', name: 'Old test', orchestrator_id: 'a', depth: 1, report_ids: [], status: 'suspended' },
    { id: 'p', name: 'Paula', orchestrator_id: null, depth: 0, report_ids: [], status: 'paused' },
    { id: 's2', name: 'Test 2', orchestrator_id: null, depth: 0, report_ids: [], status: 'suspended' },
  ];
  const split = orgChartSplit(withSuspended);
  check('suspended agents leave the chart for one row at the end; paused ones stay; a suspended orchestrator of a live agent stays',
    split.chart.map((n) => n.id).join() === 'a,b,p' && split.suspended.map((n) => n.id).join() === 's1,s2', split);
}

{
  const agent = (id: string, orchestrator_id: string | null = null) => ({ id, orchestrator_id });
  const column = AGENT_WIDTH + 24;
  const level = AGENT_HEIGHT + 56;
  const positions = layoutAgents([
    agent('lead'),
    agent('left', 'lead'), agent('one', 'left'), agent('two', 'left'),
    agent('right', 'lead'), agent('three', 'right'), agent('junior', 'three'),
    agent('solo'), agent('next'),
  ]);
  const at = (id: string) => positions.get(id)!;
  check('canvas: each team has room for its reports in reading order', ['one', 'two', 'three'].every((id, i) =>
    at(id).x === i * column && at(id).y === 2 * level));
  check('canvas: managers sit over their direct reports even when teams differ in size',
    at('left').x === column / 2 && at('right').x === at('three').x && at('left').y === level && at('right').y === level
    && at('lead').x === (at('left').x + at('right').x) / 2 && at('lead').y === 0);
  check('canvas: roots share a row until full, then clear its deepest team', at('solo').x === 3 * column && at('solo').y === 0
    && at('junior').y === 3 * level && at('next').x === 0 && at('next').y === 4 * level);

  const solos = Array.from({ length: 17 }, (_, i) => agent(String(i)));
  const grid = layoutAgents(solos);
  check('canvas: unconnected agents fill four columns before wrapping', solos.every(({ id }, i) =>
    grid.get(id)?.x === (i % 4) * column && grid.get(id)?.y === Math.floor(i / 4) * level));
  const reports = solos.slice(0, 6).map(({ id }) => agent(id, 'lead'));
  const wide = layoutAgents([agent('lead'), ...reports, agent('next')]);
  check('canvas: a wide team stays together on its own row', reports.every(({ id }, i) =>
    wide.get(id)?.x === i * column && wide.get(id)?.y === level) && wide.get('next')?.y === 2 * level);
  const partial = layoutAgents([agent('first', 'missing'), agent('second', 'first')]);
  check('canvas: a hidden manager makes the visible team a root', partial.size === 2
    && partial.get('first')?.y === 0 && partial.get('second')?.y === level);
  const cycle = layoutAgents([agent('a', 'b'), agent('b', 'a'), agent('c', 'c')]);
  check('canvas: a reporting cycle still places each agent once', cycle.size === 3 && cycle.get('a')?.y === 0
    && cycle.get('b')?.y === level && cycle.get('c')?.x === column);
  const chain = Array.from({ length: 10_000 }, (_, i) => agent(String(i), i ? String(i - 1) : null));
  check('canvas: a long reporting chain keeps every level', layoutAgents(chain).get('9999')?.y === 9999 * level);
}

// ── Agent server keys (lib/host-keys-ui.ts) ─────────────────────────────
{
  check('agent server: a new server key never expires (an Owner makes it; no workspace lifetime caps an Owner)', HOST_KEY_EXPIRES_IN_DAYS === null, HOST_KEY_EXPIRES_IN_DAYS);
  const now = new Date('2026-12-02T12:00:00Z');
  const fmt = (iso: string) => iso.slice(0, 10);
  check('agent server: no expiry, nothing to show', hostKeyExpiry(null, now, fmt) === null);
  const far = hostKeyExpiry('2027-03-01T00:00:00Z', now, fmt);
  check('agent server: a far expiry is a quiet date', far?.soon === false && far.label === 'Expires 2027-03-01', far);
  const near = hostKeyExpiry('2026-12-12T12:00:00Z', now, fmt);
  check('agent server: inside 14 days it warns, in days', near?.soon === true && near.label === 'Expires in 10 days', near);
  const edge = hostKeyExpiry('2026-12-16T11:00:00Z', now, fmt);
  check('agent server: 13 days and change still warns', edge?.soon === true && edge.label === 'Expires in 14 days', edge);
  const tomorrow = hostKeyExpiry('2026-12-03T06:00:00Z', now, fmt);
  check('agent server: under a day reads "in 1 day"', tomorrow?.soon === true && tomorrow.label === 'Expires in 1 day', tomorrow);
  const agents = [
    { id: 'a', name: 'Alexa', status: 'active' },
    { id: 'j', name: 'Jeff', status: 'active' },
    { id: 's', name: 'Scout', status: 'suspended' },
  ];
  check('agent server: a suspended agent is named as not served', hostServesSummary(agents) === 'Runs Alexa and Jeff. Scout is suspended, not served', hostServesSummary(agents));
  check('agent server: Serves wording for Settings', hostServesSummary(agents.slice(0, 2), 'Serves') === 'Serves Alexa and Jeff');
  check('ai server: every assistant joins the line', hostRunsLine({ agent_ids: ['a'], all_assistants: true, agents: [agents[0], { id: 'p1', name: 'Nova', status: 'active' }] }) === 'Runs Alexa and every assistant',
    hostRunsLine({ agent_ids: ['a'], all_assistants: true, agents: [agents[0], { id: 'p1', name: 'Nova', status: 'active' }] }));
  check('ai server: only assistants', hostRunsLine({ agent_ids: [], all_assistants: true, agents: [{ id: 'p1', name: 'Nova', status: 'active' }] }) === 'Runs every assistant');
  check('ai server: off, the ticked agents alone', hostRunsLine({ agent_ids: [agents[0].id], all_assistants: false, agents: [agents[0], { id: 'p1', name: 'Nova', status: 'active' }] }) === hostServesSummary([agents[0]]));
  check('agent server: only suspended ones', hostServesSummary([agents[2]]) === 'Runs no agents yet. Scout is suspended, not served', hostServesSummary([agents[2]]));
}


// ── Where a person stands with AI (aiHomeState) ─────────────────────────
{
  const base: AiHomeStateInput = { role: 'member', agentsOn: true, assistantsOn: true, manageAgents: false, manageTeam: false };
  const member = aiHomeState(base);
  check('state: a member with nothing loaded knows nothing yet (null, never false)', member.role === 'member' && !member.isGuest && !member.canHire
    && member.chatAppsConnected.company === null && member.chatAppsConnected.personal === null && member.myChatLinked === null
    && member.companyAgentCount === null && member.agentServerConnected === null && member.aiServer.agents === null && !member.hasAssistant && member.assistantSetup === null, member);
  const owner = aiHomeState({ ...base, role: 'owner', manageAgents: true, manageTeam: true, chatConnections: [], companyAgents: [], hostKeys: [], assistantService: { state: 'none' } });
  check('state: an Owner who manages the team hires', owner.canHire && owner.manageAgents, owner);
  check('state: an Owner with nothing set up reads every gap as false', owner.chatAppsConnected.company === false && owner.chatAppsConnected.personal === false
    && owner.companyAgentCount === 0 && owner.agentServerConnected === false && owner.aiServer.agents === false && owner.aiServer.assistants === false, owner);
  check('state: an Owner without team.manage does not hire', !aiHomeState({ ...base, role: 'owner', manageAgents: true }).canHire);
  check('state: nobody hires in the demo', !aiHomeState({ ...base, role: 'owner', manageAgents: true, manageTeam: true, isDemo: true }).canHire);
  check('state: an admin who manages agents does not hire', !aiHomeState({ ...base, role: 'admin', manageAgents: true, manageTeam: true }).canHire);
  const guest = aiHomeState({ ...base, role: 'guest', manageAgents: true });
  check('state: a guest is a guest, never managing agents', guest.isGuest && !guest.manageAgents && !guest.canHire && !guest.access.knowledge, guest);
  check('state: with AI agents off, assistants are off too', !aiHomeState({ ...base, agentsOn: false }).assistantsOn);

  const chat = aiHomeState({ ...owner, ...{ role: 'owner', manageAgents: true, manageTeam: true }, chatConnections: [{ kind: 'company', enabled: true }, { kind: 'personal', enabled: false }] });
  check('state: chat apps by kind, a switched-off bot not counted', chat.chatAppsConnected.company === true && chat.chatAppsConnected.personal === false, chat.chatAppsConnected);
  check('state: a member knows only their personal bots', aiHomeState({ ...base, personalBots: 2 }).chatAppsConnected.personal === true
    && aiHomeState({ ...base, personalBots: 2 }).chatAppsConnected.company === null);

  const keyUsed = { last_used_at: '2026-12-01T00:00:00Z', paused_at: null };
  check('state: a used agent server key is connected', aiHomeState({ ...base, hostKeys: [keyUsed] }).agentServerConnected === true);
  check('state: a key never used is not connected yet', aiHomeState({ ...base, hostKeys: [{ last_used_at: null }] }).agentServerConnected === false);
  check('state: a paused key is not connected', aiHomeState({ ...base, hostKeys: [{ ...keyUsed, paused_at: '2026-12-02T00:00:00Z' }] }).agentServerConnected === false);
  const serviceOnly = aiHomeState({ ...base, hostKeys: [], assistantService: { state: 'connected' } });
  check('state: the assistants connection alone counts as an AI server, and says which', serviceOnly.agentServerConnected === true && serviceOnly.aiServer.agents === false && serviceOnly.aiServer.assistants === true, serviceOnly);

  check('state: retired agents are not counted', aiHomeState({ ...base, companyAgents: [{}, { retired_at: '2026-11-01T00:00:00Z' }, { retired_at: null }] }).companyAgentCount === 2);
  check('state: every agent paused', aiHomeState({ ...base, pausedAt: '2026-12-01T00:00:00Z' }).agentsPaused && !member.agentsPaused);

  const fresh = aiHomeState({ ...base, assistant: { state: 'getting_ready', reason: null }, identities: [] });
  check('state: a new assistant is made, not yet running, chat not linked', fresh.hasAssistant && fresh.assistantSetup?.done === 1 && fresh.assistantSetup.total === 3 && fresh.assistantSetup.next === 'running', fresh.assistantSetup);
  const running = aiHomeState({ ...base, assistant: { state: 'working', reason: null }, identities: [{ verified: false }] });
  check('state: running, an unverified chat account is not linked yet', running.assistantSetup?.next === 'chat' && running.myChatLinked === false, running.assistantSetup);
  const all = aiHomeState({ ...base, assistant: { state: 'paused', reason: 'paused_by_admin' }, identities: [{ verified: true }] });
  check('state: all set up, paused or not', all.assistantSetup?.done === 3 && all.assistantSetup.next === null && all.myChatLinked === true, all.assistantSetup);
  check('state: never connected reads as not running', aiHomeState({ ...base, assistant: { state: 'broken', reason: 'no_key' } }).assistantSetup?.next === 'running');
  check('state: with assistants off there is no assistant to set up', !aiHomeState({ ...base, assistantsOn: false, assistant: { state: 'working', reason: null } }).hasAssistant);

  // The org chart's words in each state.
  check('org: every agent paused reads Paused, whatever it was doing', orgPresence('idle', 0, { agentsPaused: true }).label === 'Paused' && orgPresence('working', 2, { agentsPaused: true }).label === 'Paused');
  check('org: a suspended one reads Paused and says why', orgPresence('suspended', 0, { agentsPaused: true }).label === 'Paused' && orgPresence('suspended', 0).detail === 'Suspended');
  const quiet = { agentServerConnected: false, runsOnItsOwn: false } as const;
  check('org: no AI server and no sign of its own runtime, an idle agent is offline and says why', orgPresence('idle', 0, quiet).label === 'Offline' && orgPresence('idle', 0, quiet).detail === NO_AI_SERVER_LABEL && orgPresence('idle', 0, quiet).noServer);
  check('org: offline stays Offline, a problem, never replaced', orgPresence('offline', 0, quiet).label === 'Offline' && orgPresence('offline', 0, quiet).tone === 'problem');
  check('org: unknown server state keeps Online', orgPresence('idle', 0, { agentServerConnected: null, runsOnItsOwn: false }).label === 'Online');
  check('org: unknown own runtime (roster not loaded) keeps Online', orgPresence('idle', 0, { agentServerConnected: false }).label === 'Online');
  check('org: an agent that runs on its own is left Online', orgPresence('idle', 0, { agentServerConnected: false, runsOnItsOwn: true }).label === 'Online');
  check('own runtime: a heartbeat or telemetry ever seen counts', runsOnItsOwn({ lastSeenAt: 1_700_000_000_000 }) && runsOnItsOwn({ hasHealth: true }));
  check('own runtime: its own key used counts, and an external agent', runsOnItsOwn({ ownKeyUsed: true }) && runsOnItsOwn({ external: true }));
  check('own runtime: nothing seen and no key used is none', !runsOnItsOwn({ lastSeenAt: 0, hasHealth: false, ownKeyUsed: false, external: false }));
  // The keys behind "Not running" are known only to an Owner, once they have loaded.
  const used = [{ last_used_at: '2026-12-01T00:00:00Z', paused_at: null }];
  const known = (state: Partial<{ owner: boolean; demo: boolean; loading: boolean; failed: boolean }>) => knownHostKeys(() => used, { owner: true, demo: false, loading: false, failed: false, ...state });
  check('server keys: unknown while the keys load (no flash of Not connected)', known({ loading: true }) === null && companyServerConnected(known({ loading: true })) === null);
  check('server keys: unknown when they failed to load, for anyone but an Owner, and in the demo', known({ failed: true }) === null && known({ owner: false }) === null && known({ demo: true }) === null);
  check('server keys: an Owner with loaded keys knows', companyServerConnected(known({})) === true && companyServerConnected(knownHostKeys(() => [], { owner: true, demo: false, loading: false, failed: false })) === false);
  check('org: a working agent is Working even with no server read', orgPresence('idle', 1, { agentServerConnected: false }).label === 'Working');

  const aiSetup = readFileSync(join(process.cwd(), 'src', 'components', 'agent', 'hire', 'AiSetupFlow.tsx'), 'utf8');
  check('Set it up with AI links Connect AI where it lives now, never Settings > Account', !aiSetup.includes('/settings/account') && aiSetup.includes('href={CONNECT_HREF}'));
  const layout = readFileSync(join(process.cwd(), 'src', 'app', '(protected)', 'ai', 'agents', 'layout.tsx'), 'utf8');
  check('an agent page tells someone who cannot manage it who can', layout.includes('AGENT_NO_MANAGE_TITLE') && AGENT_NO_MANAGE_TITLE === 'Only people who manage agents can change this agent.');
  // Hire is company agents only: the old personal path goes to Your assistant.
  check('hire: ?kind=personal goes to Your assistant', personalHireRedirect(new URLSearchParams('kind=personal')) === '/ai?tab=assistant');
  check('hire: a company or plain hire stays', personalHireRedirect(new URLSearchParams('kind=company')) === null && personalHireRedirect(new URLSearchParams('')) === null);
  check('hire: the old /agent/new?kind=personal goes to Your assistant', legacyHireRedirect(new URLSearchParams('kind=personal')) === '/ai?tab=assistant');
  const hireLayout = readFileSync(join(process.cwd(), 'src', 'app', '(protected)', 'ai', 'agents', 'layout.tsx'), 'utf8');
  check('hire: its layout forwards the personal path, before the hire gate', hireLayout.includes('personalHireRedirect') && hireLayout.indexOf('if (forward) return null') < hireLayout.indexOf("anyOf={['agents.manage']}"));
  check('hire: no personal-or-company first screen', !existsSync(join(process.cwd(), 'src', 'components', 'agent', 'hire', 'HireStart.tsx'))
    && !existsSync(join(process.cwd(), 'src', 'components', 'agent', 'hire', 'PersonalHireFlow.tsx')));
}

// Boot, live sync and retry share these gates. A project grant is independent of agent oversight.
{
  const owner: AccessContext = { member_id: ME, role: 'owner', status: 'active', app_permissions: ['*'], api_permissions: ['*'], project_ids: [] };
  const member: AccessContext = { ...owner, role: 'member', app_permissions: ['projects.read'], project_ids: [PROJECT_ID] };
  const none = (access: AccessContext | null) => Object.values(agentReadScopes(access, false)).every(scope => scope === null);
  check('no agent reads without grants, even with full API access', none(member) && none({ ...member, role: 'guest' }));
  check('unknown, suspended and module-off viewers load no agent rows',
    none(null) && none({ ...owner, status: 'suspended' }) && none({ ...owner, modules: [] }));
  check('project data requires a project read grant', none({ ...member, app_permissions: ['goals.read', 'suggestions.manage'] }));
  const reviewer = agentReadScopes({ ...member, app_permissions: ['projects.read', 'suggestions.manage'] }, false);
  const writer = agentReadScopes({ ...member, app_permissions: ['projects.read_all', 'goals.read'] }, false);
  check('suggestions and goals load independently', !!reviewer.suggestions && !reviewer.goals && !reviewer.agentActivity
    && !!writer.goals && !writer.suggestions && !writer.agentActivity);
  const changed = agentReadScopes({ ...member, app_permissions: ['projects.read', 'suggestions.manage'], project_ids: [] }, false);
  check('a membership change withdraws previous rows and leaves row filtering to the database',
    !!changed.suggestions && reviewer.suggestions !== changed.suggestions);
  const agent = agentReadScopes({ ...member, role: 'agent', app_permissions: [] }, false);
  const manage = agentReadScopes({ ...member, app_permissions: ['agents.manage'] }, false);
  check('own activity and manager activity are distinct and need no project grant',
    !!agent.agentActivity && !!manage.agentActivity && agent.agentActivity !== manage.agentActivity && !manage.suggestions);
  const live = agentReadScopes(owner, false);
  const demo = agentReadScopes(owner, true);
  check('demo and live owners have separate rows', Object.values(live).every(Boolean) && Object.values(demo).every(Boolean)
    && live.suggestions !== demo.suggestions && !agentReadScopes({ ...owner, modules: [] }, true).agentActivity);

  const row = { project_id: PROJECT_ID, status: 'pending' };
  const initial = { scope: reviewer.suggestions, generation: 0, rows: [row] };
  const projects = (...project_ids: string[]) => agentReadScopes({
    ...member, app_permissions: ['projects.read', 'suggestions.manage'], project_ids,
  }, false).suggestions;
  const more = reduceAgentRows(initial, { scope: projects(PROJECT_ID, 'b') });
  const sorted = reduceAgentRows(more, { scope: projects('b', PROJECT_ID) });
  check('adding a project preserves a draft in a visible row', more.rows[0] === row && more.generation !== 0);
  check('a reordered project list keeps the same reads', sorted.generation === more.generation && sorted.rows === more.rows);
  const both = { ...more, rows: [row, { ...row, project_id: 'b' }] };
  const less = reduceAgentRows(both, { scope: reviewer.suggestions });
  check('only lost projects are withdrawn', less.rows.length === 1 && less.rows[0] === row);
  check('a change of viewer clears the complete list', !reduceAgentRows(initial, { scope: demo.suggestions }).rows.length);
  const approved = reduceAgentRows(initial, { generation: 0, value: rows => rows.map(item => ({ ...item, status: 'approved' })) });
  check('current optimistic updates still apply', approved.rows[0]!.status === 'approved');
  const denied = reduceAgentRows(approved, { scope: null });
  const restored = reduceAgentRows(denied, { scope: reviewer.suggestions });
  check('revoking access clears existing rows and rejects late responses even after regrant', !denied.rows.length
    && reduceAgentRows(denied, { generation: denied.generation, value: [row] }) === denied
    && reduceAgentRows(restored, { generation: 0, value: [row] }) === restored
    && reduceAgentRows(restored, { generation: restored.generation, value: [row] }).rows[0] === row);
}

// An incident comes from the workspace watch. An unused service or optional chat app is quiet.
{
  const owner: AccessContext = { member_id: ME, role: 'owner', status: 'active', app_permissions: ['*'], api_permissions: ['*'], project_ids: [] };
  const since = '2026-12-19T10:00:00Z';
  check('the active Owner can see a setup warning', canWatchAiServer(owner, ME, false));
  check('no warning read for a demo, missing identity, suspended Owner or disabled Agents',
    !canWatchAiServer(owner, ME, true) && !canWatchAiServer(owner, null, false)
    && !canWatchAiServer({ ...owner, status: 'suspended' }, ME, false) && !canWatchAiServer({ ...owner, modules: [] }, ME, false));
  for (const role of ['admin', 'member', 'guest', 'agent'] as const) {
    check(`no setup warning for ${role}`, !canWatchAiServer({ ...owner, role }, ME, false));
  }
  const incident = agentSetupNotice({ down_since: since }, '/ai', 'agents', null);
  check('a real outage links to the exact repair card', incident?.href === '/setup/ai');
  check('no announcement before the first confirmed outage or after recovery',
    !agentSetupNotice(undefined, '/', null, null) && !agentSetupNotice(null, '/', null, null));
  check('no repeat on Setup, unrelated tabs with the same name still see it',
    !agentSetupNotice({ down_since: since }, '/ai', 'setup', null) && !!agentSetupNotice({ down_since: since }, '/projects', 'setup', null));
  check('dismissing only this outage makes room for updates, another outage returns',
    !agentSetupNotice({ down_since: since }, '/projects', null, since) && !!agentSetupNotice({ down_since: '2026-12-19T16:00:00Z' }, '/', null, since));
  const account = { kind: 'usage_limit' as const, since, resets_at: null, detail: null };
  check('a connected server whose AI account is used up says so, and a server that is down says that first',
    agentSetupNotice({ down_since: null, account }, '/', null, null)?.message === 'AI agents can’t answer. The AI account is out of usage.'
    && agentSetupNotice({ down_since: since, account }, '/', null, null)?.message === 'AI agents aren’t responding.');
  const fix = agentSetupNotice({ account: { ...account, provider: 'codex' } }, '/', null, null);
  check('the banner goes straight to where it is fixed, or to Setup when nobody knows where', !!fix?.external && fix.action === 'Add usage' && fix.href.startsWith('https://chatgpt.com/')
    && agentSetupNotice({ account }, '/', null, null)?.href === '/ai?tab=setup' && agentSetupNotice({ account: { ...account, kind: 'signed_out' } }, '/', null, null)?.href === '/setup/ai');
  check('a usage limit whose reset time passed is over', !agentSetupNotice({ account: { ...account, resets_at: '2020-01-01T00:00:00Z' } }, '/', null, null));
}

// ── Who runs company AI and where to get help ────────────────────────────
{
  check('names: one, two, three, many', namesInWords(['Ciara']) === 'Ciara' && namesInWords(['Ciara', 'Sam']) === 'Ciara and Sam'
    && namesInWords(['A', 'B', 'C']) === 'A, B and C' && namesInWords(['A', 'B', 'C', 'D', 'E']) === 'A, B and 3 others', namesInWords(['A', 'B', 'C', 'D', 'E']));
  const runBy = companyRunByLine(['Ciara'], { manageAgents: false });
  check('who runs it: names the Owner and says to ask them', runBy === 'Ciara runs the company\'s agents. To get help from one, or to change what one does, ask Ciara.', runBy);
  check('who runs it: no names known, the Owners', companyRunByLine([], { manageAgents: false }).startsWith('your workspace Owners run'), companyRunByLine([], { manageAgents: false }));
  check('who runs it: a manager knows who can create the first agent', companyRunByLine(['Ciara', 'Sam'], { manageAgents: true }).includes('Ask them to create your first agent'));
  check('who runs it: never an em dash', !/—/.test(runBy + companyRunByLine(['A', 'B'], { manageAgents: true })));

  const howTo = companyAgentHowTo({ title: 'Developer', description: 'Builds features from tasks. Opens pull requests for review.', projects: ['Site', 'App'],
    rules: { agent_self_assign: true, agent_close_policy: 'review', agent_create_policy: 'approval' } });
  check('how to use: its own description first, then its projects and rules', howTo.does.join(' | ') === 'Builds features from tasks | Opens pull requests for review | Works on Site and App | Picks up work nobody has taken on its projects', howTo.does);
  check('how to use: what it will not do follows its rules', howTo.doesNot.join(' | ') === 'Close a task before a person has checked it | Add tasks without a person approving them | Change its own rules or what it may do', howTo.doesNot);
  check('how to use: an example names its first project', howTo.examples.length === 3 && howTo.examples[1] === 'What is left to do on Site?', howTo.examples);
  const bare = companyAgentHowTo({ title: 'Support lead' });
  check('how to use: no description, its title says its job', bare.does[0] === 'Works as your support lead' && bare.examples[1] === 'What could you take off my plate this week?', bare);
  check('how to use: knowing nothing still says something plain', companyAgentHowTo({}).does[0] === 'Takes on work you hand it and reports back');

  // A member asking for an assistant: a person's approval to each Owner (action assistant.create), not an agent's.
  const request = buildAgentNeedsYou({
    needsYou: [
      { kind: 'question', openQuestion: question('ask-assistant', { asked_by: MATE, asked_by_name: 'Aleisha Mate', kind: 'approval', action: { type: 'assistant.create', summary: 'Give Aleisha an assistant' } as never }) },
      { kind: 'question', openQuestion: question('person-other', { asked_by: MATE, asked_by_name: 'Aleisha Mate' }) },
    ] as never,
    tasks: [], team, suggestions: [], projects,
  });
  const ownerRows = attentionRows(request.questions.map(openQuestion => ({ kind: 'question', openQuestion })), request);
  check('an assistant request reaches the owner for review with the correct person',
    ownerRows.some((i) => i.key === 'q:ask-assistant' && i.kind === 'approval' && i.payload.question.asked_by === MATE));
  check('ordinary requests from a person stay out of agent work', !request.questions.some(q => q.id === 'person-other'));
}

// ── Agent server: make the key, then bind it (the setup dialog) ────────
const setupChecks = (async () => {
  const made = { key: { id: 'k1', name: 'Agent server' }, secret: 'pk_live_x' };
  const binds: string[][] = [];
  const ok = await makeHostKey(['a', 'j'], { create: async () => made, bind: async (_id, ids) => { binds.push(ids); return { key_id: 'k1', agent_ids: ids, agents: [] }; } });
  check('setup: makes the key, then binds the ticked agents', ok?.secret === 'pk_live_x' && ok.bindError === null && binds[0]?.join() === 'a,j', { ok, binds });
  const none = await makeHostKey([], { create: async () => made, bind: async () => { throw new Error('should not bind'); } });
  check('setup: nothing ticked makes the key and binds nothing', none?.secret === 'pk_live_x' && none.bindError === null && none.bound === null, none);
  const failed = await makeHostKey(['a'], { create: async () => made, bind: async () => { throw new Error('Every id must be an active agent'); } });
  check('setup: a failed bind keeps the secret and says so', failed?.secret === 'pk_live_x' && failed.bindError === 'Every id must be an active agent', failed);
  const allBinds: [string[], boolean | undefined][] = [];
  const everyAssistant = await makeHostKey([], { create: async () => made, bind: async (_id, ids, all) => { allBinds.push([ids, all]); return { key_id: 'k1', agent_ids: ids, all_assistants: all, agents: [] }; } }, true);
  check('setup: every assistant alone still binds, with the switch on', everyAssistant?.bound?.all_assistants === true && allBinds[0]?.[1] === true && allBinds[0][0].length === 0, allBinds);
  const notMade = await makeHostKey(['a'], { create: async () => undefined, bind: async () => { throw new Error('no'); } });
  check('setup: no key made, nothing to show', notMade === null, notMade);
})();
{
}

// The setup dialog's checks are async: report once they are done.
void setupChecks.then(() => {
  {
    const home = readFileSync(join(process.cwd(), 'src', 'components', 'ai', 'AiHomePage.tsx'), 'utf8');
    const store = readFileSync(join(process.cwd(), 'src/lib/store.tsx'), 'utf8');
    check('goals, suggestions and agent history can fail and retry independently', ['goals', 'suggestions', 'agentActivity'].every((key) =>
      new RegExp("safeLoad(?:<[^>]+>)?\\('" + key + "'").test(store) && store.includes("case '" + key + "':")));
    const agents = home.slice(home.indexOf("panel('agents'"), home.indexOf("panel('suggestions'"));
    const views = { items: [{ key: 'one', label: 'One', count: 3 }, { key: 'two', label: 'Two' }], active: 'one', label: 'Views', onChange: () => {} };
    const switcher = renderToStaticMarkup(createElement(SubNav, views));
    check('the view switch names the group and keeps its selection and count',
      switcher.includes('role="tablist" aria-label="Views"') && switcher.includes('aria-selected="true"')
      && switcher.includes('aria-selected="false"') && switcher.includes('>3</span>'));
    const compact = renderToStaticMarkup(createElement(SubNav, { ...views, size: 'sm' }));
    check('compact views keep the selected tab and count, and leave the default size alone',
      compact.includes('seg-compact') && compact.includes('aria-selected="true"') && compact.includes('>3</span>')
      && !renderToStaticMarkup(createElement(SubNav, views)).includes('seg-compact'));
    const filters = renderToStaticMarkup(createElement(AnalyticsFilters, {
      agents: [{ id: 'a', name: 'Agent', avatarName: 'Agent', breakdownName: 'Agent', avatar: null, personal: false }], selectedAgentIds: new Set(['a']), onAgents: () => {},
      projects: [{ id: 'p', name: 'Project' }], selectedProjectIds: new Set(['p']), onProjects: () => {},
      preset: '30d', onPreset: () => {}, todayKey: '2026-03-30',
      customStart: '', customEnd: '', onCustomStart: () => {}, onCustomEnd: () => {},
    }));
    check('the labeled analytics filter counts projects and agents beside the date range',
      filters.includes('aria-label="Filter, 2 active"') && filters.includes('>Filter</span>') && filters.includes('Date range'));
    const roster = readFileSync(join(process.cwd(), 'src/components/ai/company/WhoYouCanAsk.tsx'), 'utf8');
    check('a teammate can message without team access and only sees profile links with team access',
      agents.includes('!guest && <WhoYouCanAsk') && roster.includes("hasPermission(access, 'team.read')")
      && roster.includes("hasPermission(access, 'team.manage')") && /canOpenProfile\s*\?\s*\(?\s*<Link[^>]*memberPageHref/.test(roster)
      && roster.includes('openAsk({ agentId: agent.id })'));
    check('a personal card above the roster without a second action queue',
      agents.includes('<AssistantCard') && agents.indexOf('<AssistantCard') < agents.indexOf('<AgentOrgChart')
      && !agents.includes('<SubNav') && !home.includes('<NeedsYouView') && !agents.includes('<AgentUpdatesCard'));
    check('an agent profile does not duplicate the review queue or badge',
      !/NeedsYouView|agentNeeds\.total/.test(readFileSync(join(process.cwd(), 'src/components/agent/profile/AgentProfile.tsx'), 'utf8')));
    check('guests without an assistant do not get an assistant guide', home.includes('guestWithout') && assistantTabLabel(false, null) === 'Your AI');
    const setup = readFileSync(join(process.cwd(), 'src/components/ai/SetupTab.tsx'), 'utf8');
    check('setup and connection details live in Setup, outside the directory',
      !/CompanySetupCard|AiServerCard|AiServerSetup|useAiServerLive|useAiHomeState/.test(home)
      && setup.includes('id="ai-server"') && setup.includes('<AiServerCard') && setup.includes('<ChatConnectionsSection'));
    check('the empty company roster still tells a manager who can help', agents.includes('emptyNote={!isOwner ? runBy : undefined}'));
  }
  // ── AI budgets, used up (slice 2): Extend reads the same everywhere ──
  {
    const dec = '2026-12-01T00:00:00.000Z';
    check('Extend names the step', extendLabel(25) === 'Extend by $25' && extendLabel(12.5) === 'Extend by $12' && extendLabel(5) === 'Extend by $5', [extendLabel(25), extendLabel(12.5)]);
    check("the step is the server's when it sends one, else 25% of the monthly amount to $5, at least $5",
      extendStepOf({ base_usd: 50, extend_step_usd: 15 }) === 15 && extendStepOf({ base_usd: 50 }) === 15 && extendStepOf({ base_usd: 100 }) === 25 && extendStepOf({ base_usd: 8 }) === 5,
      [extendStepOf({ base_usd: 50 }), extendStepOf({ base_usd: 100 }), extendStepOf({ base_usd: 8 })]);
    check('the Undo line says what was added, to whom, for which month', extendedLine('Dana', 25, dec) === "Added $25 to Dana's budget for December.", extendedLine('Dana', 25, dec));
    check('your own budget reads "your budget"', extendedLine('you', 10, dec) === 'Added $10 to your budget for December.', extendedLine('you', 10, dec));
    check('Needs you: title and meta', usedUpTitle('Dana') === "Dana's AI budget is used up" && usedUpMeta({ used_usd: 50.4, limit_usd: 50, period_start: dec }) === 'about $50 of $50 · December',
      [usedUpTitle('Dana'), usedUpMeta({ used_usd: 50.4, limit_usd: 50, period_start: dec })]);
    check('Other amount refuses nothing, zero and more than $100,000', extendAmountProblem('') !== null && extendAmountProblem(0) !== null && extendAmountProblem(100_001) !== null && extendAmountProblem(40) === null);

    const row = { base_usd: 50, extended_usd: 0, limit_usd: 50, used_usd: 50.2, percent: 1.004, state: 'used_up', reached_at: dec } as Pick<AiBudgetUsage, 'base_usd' | 'extended_usd' | 'limit_usd' | 'used_usd' | 'percent' | 'state' | 'reached_at'>;
    const more = withExtension(row, 25);
    check('extended by $25 it is no longer used up, at once', more.limit_usd === 75 && more.extended_usd === 25 && more.state === 'under' && more.reached_at === null, more);
    const back = withExtension(more, -25);
    check('Undo takes it back to used up, never under $0 added', back.limit_usd === 50 && back.state === 'used_up' && withExtension(row, -10).extended_usd === 0, back);

    const budget: AppChatBudgetWait = { line: "This month's AI budget is used up. Olivia has been told.", told: { id: 'olivia', name: 'Olivia' }, can_extend: false, extend_step_usd: 15, subject_id: 'dana', subject_name: 'Dana' };
    const member = budgetWaitView(budget, 'dana');
    check('a person who cannot manage budgets gets the line and no button', member.line === budget.line && member.extend === null, member);
    const manager = budgetWaitView({ ...budget, can_extend: true }, 'dana');
    check('a manager gets the same line plus Extend by the step, on their own budget', manager.line === budget.line && manager.extend?.amountUsd === 15 && manager.extend.name === 'you' && manager.extend.subjectId === 'dana', manager);
    const under = budgetWaitView({ ...budget, can_extend: true }, 'dana', false);
    check("under the app's own line a manager gets Extend without the line again", under.line === null && under.extend?.amountUsd === 15, under);
    check("a manager in someone else's chat extends theirs by name", budgetWaitView({ ...budget, can_extend: true }, 'mia').extend?.name === 'Dana');

    const now = Date.parse('2026-12-05T12:00:00Z');
    const sent = [{ from: 'me' as const, status: 'waiting' as const, at: '2026-12-05T11:59:00Z', hold: 'held' as const }];
    const held = chatWait({ messages: sent, working: false, agent: { state: 'on_hold', state_words: 'AI budget used up', budget }, now });
    check('a held message under a used-up budget waits with why budget', held?.kind === 'away' && held.why === 'budget', held);
    const told = [...sent, { from: 'app' as const, status: null, at: '2026-12-05T11:59:01Z' }];
    check("under the app's own line a member sees nothing more", chatWait({ messages: told, working: false, agent: { state: 'on_hold', state_words: 'AI budget used up', budget }, now }) === null);
    const extendable = chatWait({ messages: told, working: false, agent: { state: 'on_hold', state_words: 'AI budget used up', budget: { ...budget, can_extend: true } }, now });
    check("under the app's own line a manager still gets Extend, without the line", extendable?.kind === 'away' && extendable.why === 'budget' && extendable.show_line === false, extendable);
    check('with no app line above, the wait shows its line', held?.kind === 'away' && held.why === 'budget' && held.show_line === true, held);
  }
  if (failures.length) {
    console.error(`ai-home: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  x ${failure}`);
    process.exit(1);
  }
  console.log(`ai-home: all ${passed} checks passed`);
});
