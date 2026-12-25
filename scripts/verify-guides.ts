/**
 * Guides (/guides, src/components/guides/registry.ts): who may read which
 * guide, by role, permission, module and status; that an unknown or hidden
 * guide answers as not-found; the setup chapter's rule; the wizard deep links;
 * where each guide is linked from and where its Back goes (never a /guides
 * list or a sidebar entry); and that every guide's route and content are in place. Pure logic plus a
 * look at the files; nothing touches a database.
 *
 *   npm run -s test:guides
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PersonalForwardingTabs, SharedForwardingTabs } from '@/components/guides/email/ForwardingTabs';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AccessContext, PermissionKey, TeamRole } from '@/lib/access-control';
import { MODULE_IDS } from '@/lib/modules/registry';
import {
  GUIDES, GUIDE_SETUP_HREFS, canHaveAssistant, canHavePersonalInbox, canReadSharedInboxes, canRunCompanyAi, canSetUpSharedInboxes, canUseCompanyAi,
  GUIDE_HOMES, needsGuideWorkspace, findGuide, guideBack, guideHref, guidesFor, type GuideWorkspace,
} from '@/components/guides/registry';
import { AI_TAB_GUIDES, aiGuideFor } from '@/components/ai/ai-guide-links';
import { EMAIL_CARD_GUIDES, EMAIL_GUIDES, emailCardGuide } from '@/components/settings/email/email-links';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}

function viewer(role: TeamRole, permissions: Array<PermissionKey | '*'>, fields: Partial<AccessContext> = {}): AccessContext {
  return { member_id: '00000000-0000-4000-8000-000000000001', role, status: 'active', app_permissions: permissions, api_permissions: permissions, project_ids: [], ...fields };
}

// Realistic roles: what each holds of the inbox permissions by default.
const owner = viewer('owner', ['*']);
const admin = viewer('admin', ['inbound_email.read', 'inbound_email.manage', 'inbound_email.personal', 'tasks.read']);
const member = viewer('member', ['inbound_email.read', 'inbound_email.personal', 'tasks.read']);
const reader = viewer('member', ['inbound_email.read', 'tasks.read']);
const noEmail = viewer('member', ['tasks.read']);
const guest = viewer('guest', ['tasks.read_assigned']);
const agent = viewer('agent', ['*']);
const suspended = viewer('member', ['inbound_email.read', 'inbound_email.personal'], { status: 'suspended' });
const inboxOff = viewer('owner', ['*'], { modules: MODULE_IDS.filter((id) => id !== 'inbox') });

check('email and company guides need no assistant read', ['my-inbox', 'shared-inboxes', 'company-ai', 'unknown'].every(slug => !needsGuideWorkspace(owner, slug)));
check('assistant guide checks workspace availability', needsGuideWorkspace(owner, 'your-assistant'));
check('legacy guide redirect skips an irrelevant assistant read', !needsGuideWorkspace(owner));
check('legacy guide redirect checks assistant availability before company AI', needsGuideWorkspace(noEmail));
check('ineligible roles never wait for assistants', !needsGuideWorkspace(agent, 'your-assistant'));

const slugs = (access: AccessContext | null) => guidesFor(access).map((guide) => guide.slug).filter((slug) => !AI_SLUGS.includes(slug));
const AI_SLUGS = ['your-assistant', 'company-ai'];

// ── Who sees which guide ────────────────────────────────────────────────
check('owner sees both email guides', JSON.stringify(slugs(owner)) === JSON.stringify(['my-inbox', 'shared-inboxes']), slugs(owner));
check('admin sees both email guides', JSON.stringify(slugs(admin)) === JSON.stringify(['my-inbox', 'shared-inboxes']), slugs(admin));
check('member sees both email guides', JSON.stringify(slugs(member)) === JSON.stringify(['my-inbox', 'shared-inboxes']), slugs(member));
check('a reader without a personal inbox sees only Team inboxes', JSON.stringify(slugs(reader)) === JSON.stringify(['shared-inboxes']), slugs(reader));
check('a member with no email permission sees none', slugs(noEmail).length === 0, slugs(noEmail));
check('a guest sees none', slugs(guest).length === 0, slugs(guest));
check('an agent session sees none, even holding every permission', slugs(agent).length === 0, slugs(agent));
check('a suspended member sees none', slugs(suspended).length === 0, slugs(suspended));
check('with the Inbox module off, even an Owner sees none', slugs(inboxOff).length === 0, slugs(inboxOff));
check('signed out sees none', slugs(null).length === 0);

// ── The setup chapter of Team inboxes ──────────────────────────────────
check('owner sets shared inboxes up', canSetUpSharedInboxes(owner));
check('admin sets shared inboxes up', canSetUpSharedInboxes(admin));
check('member does not set shared inboxes up', !canSetUpSharedInboxes(member));
check('an agent session never sets one up', !canSetUpSharedInboxes(agent));
check('Inbox off: nobody sets one up', !canSetUpSharedInboxes(inboxOff));
check('manage alone reads shared inboxes', canReadSharedInboxes(viewer('member', ['inbound_email.manage'])));
check('personal alone may have an inbox', canHavePersonalInbox(viewer('member', ['inbound_email.personal'])));

// ── The AI guides: Your assistant and Company AI ────────────────────────
// Realistic roles: what each holds of the agent permissions by default.
const on: GuideWorkspace = { assistantsOn: true };
const off: GuideWorkspace = { assistantsOn: false };
const aiOwner = viewer('owner', ['*']);
const aiAdmin = viewer('admin', ['agents.manage', 'tasks.read', 'inbound_email.read']);
const aiMember = viewer('member', ['tasks.read', 'inbound_email.read']);
const aiGuest = viewer('guest', ['tasks.read_assigned']);
const aiAgent = viewer('agent', ['*']);
const aiSuspended = viewer('member', ['tasks.read'], { status: 'suspended' });
const agentsOff = viewer('owner', ['*'], { modules: MODULE_IDS.filter((id) => id !== 'agents') });
const memberAgentsOff = viewer('member', ['tasks.read'], { modules: MODULE_IDS.filter((id) => id !== 'agents') });
const hirer = viewer('member', ['agents.hire', 'tasks.read']);
const aiSlugs = (access: AccessContext | null, workspace?: GuideWorkspace) =>
  guidesFor(access, workspace).map((guide) => guide.slug).filter((slug) => AI_SLUGS.includes(slug));
const same = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);

check('owner, assistants on: both AI guides', same(aiSlugs(aiOwner, on), AI_SLUGS), aiSlugs(aiOwner, on));
check('admin, assistants on: both AI guides', same(aiSlugs(aiAdmin, on), AI_SLUGS), aiSlugs(aiAdmin, on));
check('member, assistants on: both AI guides', same(aiSlugs(aiMember, on), AI_SLUGS), aiSlugs(aiMember, on));
check('guest, assistants on: only Your assistant (no company AI)', same(aiSlugs(aiGuest, on), ['your-assistant']), aiSlugs(aiGuest, on));
check('owner, assistants off: only Company AI', same(aiSlugs(aiOwner, off), ['company-ai']), aiSlugs(aiOwner, off));
check('member, assistants off: only Company AI', same(aiSlugs(aiMember, off), ['company-ai']), aiSlugs(aiMember, off));
check('guest, assistants off: none', aiSlugs(aiGuest, off).length === 0, aiSlugs(aiGuest, off));
check('assistants not known yet: no Your assistant', !aiSlugs(aiMember).includes('your-assistant'), aiSlugs(aiMember));
check('agents module off: no AI guide, even for an Owner with assistants on', aiSlugs(agentsOff, on).length === 0, aiSlugs(agentsOff, on));
check('agents module off: no AI guide for a member', aiSlugs(memberAgentsOff, on).length === 0, aiSlugs(memberAgentsOff, on));
check('an agent session sees no AI guide, even holding every permission', aiSlugs(aiAgent, on).length === 0, aiSlugs(aiAgent, on));
check('a suspended member sees no AI guide', aiSlugs(aiSuspended, on).length === 0, aiSlugs(aiSuspended, on));
check('signed out sees no AI guide', aiSlugs(null, on).length === 0);
check('a guest is not-found on Company AI', findGuide('company-ai', aiGuest, on) === null);
check('assistants off: Your assistant is not-found, even for an Owner', findGuide('your-assistant', aiOwner, off) === null);
check('member opens Your assistant with assistants on', findGuide('your-assistant', aiMember, on)?.slug === 'your-assistant');
check('a guest may have an assistant', canHaveAssistant(aiGuest, on));
check('Company AI: every person but a guest', canUseCompanyAi(aiMember) && canUseCompanyAi(aiAdmin) && canUseCompanyAi(aiOwner) && !canUseCompanyAi(aiGuest));

// The chapter on running company agents: people who manage or hire them.
check('owner runs company AI', canRunCompanyAi(aiOwner));
check('admin (manages agents) runs company AI', canRunCompanyAi(aiAdmin));
check('a member who may hire runs company AI', canRunCompanyAi(hirer));
check('member does not run company AI', !canRunCompanyAi(aiMember));
check('guest does not run company AI', !canRunCompanyAi(aiGuest));
check('an agent session never runs company AI', !canRunCompanyAi(aiAgent));
check('agents module off: nobody runs company AI', !canRunCompanyAi(agentsOff));

check('assistant page link', GUIDE_SETUP_HREFS.assistant === '/ai?tab=assistant');
check('AI setup link', GUIDE_SETUP_HREFS.aiSetup === '/ai?tab=setup');
check('company AI link', GUIDE_SETUP_HREFS.companyAi === '/ai?tab=agents');
check('guide links', guideHref('your-assistant') === '/guides/your-assistant' && guideHref('company-ai') === '/guides/company-ai');

// ── Where each guide is linked from, and where its Back goes ───────────
// Guides are one-off pages linked from the place each explains, never a hub.
const homeOf = (slug: string) => GUIDES.find((guide) => guide.slug === slug)?.home;
check('email guides go back to Settings > Email', homeOf('my-inbox')?.href === '/settings/email' && homeOf('shared-inboxes')?.href === '/settings/email');
check('Your assistant goes back to AI Agents > Your assistant', homeOf('your-assistant')?.href === '/ai?tab=assistant', homeOf('your-assistant'));
check('Company AI goes back to AI Agents > Agents', homeOf('company-ai')?.href === '/ai?tab=agents', homeOf('company-ai'));
check('no guide goes back to /guides', GUIDES.every((guide) => !guide.home.href.startsWith('/guides')));
check('each home is one of GUIDE_HOMES', GUIDES.every((guide) => Object.values(GUIDE_HOMES).includes(guide.home as never)));

// Opened from a wizard's first step, Back returns to that wizard; anything else goes home.
const guideOf = (slug: string) => GUIDES.find((guide) => guide.slug === slug)!;
check('my-inbox from its wizard goes back to the wizard', guideBack(guideOf('my-inbox'), 'setup').href === '/settings/email/inbox');
check('shared-inboxes from its wizard goes back to the wizard', guideBack(guideOf('shared-inboxes'), 'setup').href === '/settings/email/shared/new');
check('without ?from=setup an email guide goes back to Settings > Email', guideBack(guideOf('my-inbox'), null).href === '/settings/email' && guideBack(guideOf('shared-inboxes'), 'elsewhere').href === '/settings/email');
check('a guide without a wizard ignores ?from=setup', guideBack(guideOf('company-ai'), 'setup').href === '/ai?tab=agents');
check('the wizards link their guide with ?from=setup', EMAIL_GUIDES.myInboxFromSetup === '/guides/my-inbox?from=setup' && EMAIL_GUIDES.sharedFromSetup === '/guides/shared-inboxes?from=setup');

// Settings > Email: one quiet link per card, each to that card's own guide, by the registry's rules.
check('Your inbox links its guide', emailCardGuide('yourInbox', member)?.href === '/guides/my-inbox' && emailCardGuide('yourInbox', member)?.label === 'How your inbox works');
check('Team inboxes links Team inboxes', emailCardGuide('teamInboxes', admin)?.href === '/guides/shared-inboxes' && emailCardGuide('teamInboxes', admin)?.label === 'How team inboxes work');
check('a reader without a personal inbox gets no Your inbox link', emailCardGuide('yourInbox', reader) === null && !!emailCardGuide('teamInboxes', reader));
check('no email permission: no card links', emailCardGuide('yourInbox', noEmail) === null && emailCardGuide('teamInboxes', noEmail) === null);
check('Inbox module off: no card links, even for an Owner', emailCardGuide('yourInbox', inboxOff) === null && emailCardGuide('teamInboxes', inboxOff) === null);
check('a guest gets no card links', emailCardGuide('yourInbox', guest) === null && emailCardGuide('teamInboxes', guest) === null);
check('each card guide is in the registry', Object.values(EMAIL_CARD_GUIDES).every((guide) => GUIDES.some((each) => each.slug === guide.slug)));

// The two parts of the agents directory each have their own guide.
check('AI Agents > Your assistant links Your assistant', aiGuideFor('assistant', aiMember, on)?.href === '/guides/your-assistant' && aiGuideFor('assistant', aiMember, on)?.label === 'How your assistant works');
check('AI Agents > Agents links Company AI', aiGuideFor('agents', aiMember, on)?.href === '/guides/company-ai' && aiGuideFor('agents', aiMember, on)?.label === 'How company AI works');
check('AI Agents > Setup links no guide', aiGuideFor('setup', aiOwner, on) === null);
check('assistants off: no Your assistant link, even for an Owner', aiGuideFor('assistant', aiOwner, off) === null);
check('assistants off: the Company AI link stays', aiGuideFor('agents', aiOwner, off)?.href === '/guides/company-ai');
check('a guest gets the assistant link but never Company AI', !!aiGuideFor('assistant', aiGuest, on) && aiGuideFor('agents', aiGuest, on) === null);
check('agents module off: no AI guide link', aiGuideFor('assistant', agentsOff, on) === null && aiGuideFor('agents', agentsOff, on) === null);
check('an agent session gets no AI guide link', aiGuideFor('assistant', aiAgent, on) === null && aiGuideFor('agents', aiAgent, on) === null);
check('each AI tab guide is in the registry', Object.values(AI_TAB_GUIDES).every((guide) => !!guide && GUIDES.some((each) => each.slug === guide.slug)));
check('each AI guide goes back to its own page', homeOf(AI_TAB_GUIDES.assistant!.slug)?.href === '/ai?tab=assistant' && homeOf(AI_TAB_GUIDES.agents!.slug)?.href === '/ai?tab=agents');

const personalCard = aiGuideFor('assistant', aiMember, on, { fromAgents: true });
const assistantGuide = findGuide('your-assistant', aiMember, on)!;
check('the personal card links to its own guide and Back returns to the directory',
  personalCard?.href === '/guides/your-assistant?from=agents'
  && guideBack(assistantGuide, new URL(personalCard.href, 'https://example.org').searchParams.get('from')).href === '/ai?tab=agents');
check('the same guide opened in Manage returns to the assistant', guideBack(assistantGuide, null).href === '/ai?tab=assistant');
check('the directory return address applies only to the personal guide', guideBack(findGuide('my-inbox', member)!, 'agents').href === GUIDE_HOMES.email.href);

// ── Not-found ───────────────────────────────────────────────────────────
check('a known guide opens for someone who may read it', findGuide('my-inbox', member)?.slug === 'my-inbox');
check('a hidden guide is not-found (reader, my-inbox)', findGuide('my-inbox', reader) === null);
check('an unknown slug is not-found', findGuide('nope', owner) === null);
check('a guest gets not-found for every guide', GUIDES.every((guide) => findGuide(guide.slug, guest) === null));

// ── The registry itself ─────────────────────────────────────────────────
const seen = new Set<string>();
for (const guide of GUIDES) {
  check(`${guide.slug}: slug is lower case and dashes`, /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(guide.slug));
  check(`${guide.slug}: slug is unique`, !seen.has(guide.slug));
  seen.add(guide.slug);
  // Sentence case; a word in capitals (AI) is a name, not a title-cased word.
  const rest = guide.title.split(' ').slice(1).filter((word) => !/^[A-Z]{2,}$/.test(word)).join(' ');
  check(`${guide.slug}: title is sentence case`, guide.title[0] === guide.title[0].toUpperCase() && rest === rest.toLowerCase(), guide.title);
  check(`${guide.slug}: no em dashes in its words`, !/—/.test(guide.title + guide.summary));
  check(`${guide.slug}: content loads lazily`, typeof guide.load === 'function');
  check(`${guide.slug}: href`, guideHref(guide.slug) === `/guides/${guide.slug}`);
}

// ── Team inboxes: the name people know, at the address links already use ─
const team = GUIDES.find((guide) => guide.slug === 'shared-inboxes');
check('the shared-inboxes guide is titled Team inboxes', team?.title === 'Team inboxes', team?.title);
check('its summary says who sorts it, never who answers', !!team && /sorts/.test(team.summary) && !/answer/i.test(team.summary), team?.summary);

// ── Wizard deep links: the setup buttons open the right wizard ──────────
check('my-inbox setup link', GUIDE_SETUP_HREFS.myInbox === GUIDE_HOMES.myInboxSetup.href);
check('shared inbox setup link', GUIDE_SETUP_HREFS.sharedInbox === GUIDE_HOMES.teamInboxSetup.href);

// ── Files: the routes, and content without em dashes or a hard-coded install ─
const root = process.cwd();
for (const file of ['src/app/(protected)/guides/page.tsx', 'src/app/(protected)/guides/[slug]/page.tsx']) {
  check(`route ${file} exists`, existsSync(join(root, file)));
}
const AI_GUIDE_FILES = [
  'src/components/guides/ai/AiDiagram.tsx', 'src/components/guides/ai/YourAssistantGuide.tsx',
  'src/components/guides/ai/CompanyAiGuide.tsx', 'src/components/guides/ai/ai-guide-data.ts',
];
// The AI guides name the workspace's own assistant and agents at render: never one install's names.
const INSTALL_NAMES = /\b(alexa?|jeff|john|greg|ashley|acme|valiance)\b/i;
for (const file of AI_GUIDE_FILES) {
  const source = readFileSync(join(root, file), 'utf8');
  const hit = source.match(INSTALL_NAMES);
  check(`${file}: no install names`, !hit, hit?.[0]);
}
// The email guides' words: team inboxes are sorted, never answered (nothing is sent from the app),
// and Google account verification is separate from confirming a forwarding address.
for (const file of ['src/components/guides/email/SharedInboxesGuide.tsx', 'src/components/guides/email/ForwardingTabs.tsx', 'src/components/guides/EmailJourney.tsx']) {
  const source = readFileSync(join(root, file), 'utf8');
  const hit = source.match(/shared inbox|\banswers?\b(?! to &ldquo;)/i);
  check(`${file}: says team inbox and sorts, not shared inbox or answers`, !hit, hit?.[0]);
}
const tabs = readFileSync(join(root, 'src/components/guides/email/ForwardingTabs.tsx'), 'utf8');
for (const [name, guide] of [
  ['personal', createElement(PersonalForwardingTabs, { forwardTo: 'relay@example.com' })],
  ['team', createElement(SharedForwardingTabs, { example: 'team@example.com' })],
] as const) {
  const text = renderToStaticMarkup(guide).replace(/<[^>]+>/g, ' ');
  check(name + ' guide puts relay setup first and never suggests a sample destination',
    text.includes('relay domain') && !text.includes('relay@example.com') && text.indexOf('relay domain') < text.indexOf('Add a forwarding address'));
  check(name + ' Gmail distinguishes identity verification from an optional address check',
    text.includes('Google asks') && text.includes('If Gmail asks') && text.includes('confirmation link'));
  check(name + ' Gmail explains when to use the forwarding code and how to finish',
    text.includes('Verify') && text.includes('forwarding code') && text.includes('Save Changes'));
}
const configuredGuide = renderToStaticMarkup(createElement(PersonalForwardingTabs, { forwardTo: 'me@inbox.acme.test' }));
check('a configured personal guide shows the actual destination', configuredGuide.includes('me@inbox.acme.test'));
check('the guide skips setup for a configured address', !configuredGuide.includes('relay domain'));
const wizard = readFileSync(join(root, 'src/components/settings/email/ForwardingGuide.tsx'), 'utf8');
check('setup never requires waiting for a Gmail code', !/Type in the confirmation code|Waiting for Gmail|Gmail sends a confirmation code/.test(wizard));
check('no step says the app confirms Gmail for you', !/confirms it for you/i.test(tabs));
check('iCloud steps name Settings, then Forwarding (not General)', /open Settings, then Forwarding/.test(tabs) && !/General/.test(tabs));
// The links in the pages' headers: a secondary "Guide" button with the guide icon, like its neighbours,
// named in full for screen readers.
const guideButton = (size: string, href: string, label: string) => `variant="secondary" icon={<ICONS.guide size={${size}} aria-hidden="true" />} href={${href}} aria-label={${label}}>Guide</Button>`;
const settingsFrame = readFileSync(join(root, 'src/components/settings/SettingsFrame.tsx'), 'utf8');
check('the Settings page header links no email guide (the cards do)', !/How email works|emailGuideFor/.test(settingsFrame));
const yourInboxCard = readFileSync(join(root, 'src/components/settings/email/YourInboxCard.tsx'), 'utf8');
check('Your inbox links its guide in the card header', /emailCardGuide\('yourInbox'/.test(yourInboxCard) && yourInboxCard.includes(guideButton('14', 'inboxGuide.href', 'inboxGuide.label'))
  && (yourInboxCard.match(/action=\{guideLink\}/g) ?? []).length === 1);
check('Your inbox has no second inbox guide link in its body', !/EMAIL_GUIDES\.myInbox\b/.test(yourInboxCard));
const teamCard = readFileSync(join(root, 'src/components/settings/email/TeamInboxesCard.tsx'), 'utf8');
check('Team inboxes links its guide in the card header', /emailCardGuide\('teamInboxes'/.test(teamCard) && teamCard.includes(guideButton('14', 'guide.href', 'guide.label')));
check('Team inboxes has no second guide link in its body', !/EMAIL_GUIDES\.shared\b/.test(teamCard));
for (const [file, key] of [['MyInboxSetup.tsx', 'myInboxFromSetup'], ['NewSharedInboxWizard.tsx', 'sharedFromSetup']] as const) {
  const source = readFileSync(join(root, 'src/components/settings/email', file), 'utf8');
  // MyInboxSetup takes its link from the wizard it sits in (Settings > Email's by default, the assistant setup's inside it).
  const linked = source.includes(`<Link href={EMAIL_GUIDES.${key}}`) || (source.includes(`guideLink = EMAIL_GUIDES.${key}`) && source.includes('<Link href={guideLink}'));
  check(`${file}: its guide link opens in the same tab and comes back`, linked && !/target="_blank"[^>]*(EMAIL_GUIDES|guideLink)|(EMAIL_GUIDES|guideLink)[^>]*target="_blank"/.test(source));
}
const aiHome = readFileSync(join(root, 'src/components/ai/AiHomePage.tsx'), 'utf8');
const aiHeader = aiHome.slice(aiHome.indexOf('<Header'), aiHome.indexOf('<Tabs'));
const directory = aiHome.slice(aiHome.indexOf("panel('agents'"), aiHome.indexOf("panel('suggestions'"));
check('only the personal detail page keeps its own header guide',
  aiHome.includes("const personalGuide = personal && guideButton('assistant', true);")
  && aiHeader.match(/personalGuide/g)?.length === 2 && !aiHeader.includes('guideButton('));
check('the personal card and both company rosters get the correct guide',
  /<AssistantCard .*guide=\{guideButton\('assistant'\)/.test(directory)
  && /<AgentOrgChart .*guide=\{guideButton\('agents'\)/.test(directory)
  && /<WhoYouCanAsk .*guide=\{guideButton\('agents'\)/.test(directory));
const aiSource = (file: string) => readFileSync(join(root, 'src/components/ai', file + '.tsx'), 'utf8');
check('assigned and unassigned assistant cards both show the personal guide',
  (aiSource('YourAssistantTab').match(/\{guide\}/g) ?? []).length === 2);
check('the company guide appears alongside roster controls, including on the member card',
  aiSource('AgentOrgChart').includes('{guide}') && aiSource('company/WhoYouCanAsk').includes('action={guide}'));
// No sidebar entry and no list of guides: /guides only sends people on.
const sidebar = readFileSync(join(root, 'src/components/layout/Sidebar.tsx'), 'utf8');
check('the sidebar has no Guides entry', !/['"`]\/guides/.test(sidebar) && !/guidesFor|useGuideWorkspace/.test(sidebar));
const indexPage = readFileSync(join(root, 'src/app/(protected)/guides/page.tsx'), 'utf8');
check('/guides is no hub: it redirects to a guide\'s home', /router\.replace\(/.test(indexPage) && /\.home\.href/.test(indexPage) && !/guideHref|<Card|<Link/.test(indexPage));
const slugPage = readFileSync(join(root, 'src/app/(protected)/guides/[slug]/page.tsx'), 'utf8');
check('a guide nobody here may read answers with notFound()', /findGuide\(/.test(slugPage) && /notFound\(\)/.test(slugPage));
check('a guide\'s Back goes to its home or wizard, never /guides', /guideBack\(guide, from\)/.test(slugPage) && /href=\{home\.href\}/.test(slugPage) && !/['"`]\/guides['"`]/.test(slugPage));
for (const file of [
  'src/components/guides/GuidePage.tsx', 'src/components/guides/EmailJourney.tsx',
  'src/components/guides/email/MyInboxGuide.tsx', 'src/components/guides/email/SharedInboxesGuide.tsx', 'src/components/guides/email/ForwardingTabs.tsx',
  ...AI_GUIDE_FILES,
]) {
  const source = readFileSync(join(root, file), 'utf8');
  check(`${file}: no em dashes`, !/—/.test(source));
  check(`${file}: no install-specific address`, !/valiance|@acme\./i.test(source));
}

if (failures.length > 0) {
  console.error(`guides: ${failures.length} failed, ${passed} passed`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}
console.log(`guides: ${passed} checks passed`);
