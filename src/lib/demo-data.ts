import type { TeamMember, Contact, ContactEmail, Project, ProjectContact, Task, Lead, LeadInteraction, LeadProposal, LeadField, LeadContact, TeamActivity, PortalSettings, PortalUpdate, PortalUpdateAttachment, EntityFile, TimeEntry, Notification, ProjectGoal, TaskSuggestion, AgentActivity, ProjectInvoice, ClientCommunication, PortalAnalyticsResponse, PortalSessionSummary, EmployeeEarningsData, InvoiceLineItem, InvoiceStatus, Reminder } from './types';
import { DEFAULT_SECTION_ORDER } from './types';
import { DEFAULT_ITEM_COLOR } from '@/lib/brand';
import { dominantInvoiceType } from '@/lib/invoice-utils';
import { getWorkedHours } from '@/lib/time-entry-utils';
import { assignTemplateKeys, runDatesOf, planRun, type TaskTemplateRunView, type TaskTemplateView, type TemplateTask } from '@/lib/task-templates';
import { planStart } from '@/lib/template-run';
import type { TemplateDraftView } from '@/lib/api/template-drafts';
import type { RunTaskLink } from '@/lib/template-ui';
import { demoChangeRun, type DemoRunChange } from '@/lib/template-run-demo';
import type { ChangeTemplateRunInput } from '@/lib/template-run-view';
import { MONDAY_TO_FRIDAY, workCalendar } from '@/lib/work-calendar';
import type { RunDates } from '@/lib/task-templates';
import type { ProjectSection, ProjectSectionEntry } from './types';
import type { ProjectSectionDetail, ProjectSectionEntryView, ProjectSectionTemplateRun, ProjectSectionView } from '@/lib/project-sections';
import {
  addDays, dateInZone, describeRecurrence, lastOnOrBefore, nextAfter, nextOnOrAfter, upcomingDates,
  type Recurrence, type ScheduleOccurrenceView, type ScheduleView,
} from '@/lib/schedules';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function daysAgo(n: number): string {
  return new Date(Date.now() - n * 86_400_000).toISOString();
}

function hoursAgo(n: number): string {
  return new Date(Date.now() - n * 3_600_000).toISOString();
}

// ---------------------------------------------------------------------------
// Constants — used by auth-context to set the fake session
// ---------------------------------------------------------------------------
export const DEMO_USER_ID = 'demo-user-0000-0000-000000000000';
export const DEMO_ADMIN_TEAM_MEMBER_ID = 'a1a1a1a1-0001-4000-8000-000000000001';

// ---------------------------------------------------------------------------
// 1. TEAM MEMBERS
// ---------------------------------------------------------------------------
export const demoTeam: TeamMember[] = [
  { id: 'a1a1a1a1-0001-4000-8000-000000000001', auth_user_id: DEMO_USER_ID, name: 'Sarah Chen',     email: 'sarah@example.com',  avatar: '', role: 'owner',  timezone: 'America/Phoenix' },
  { id: 'a1a1a1a1-0002-4000-8000-000000000002', auth_user_id: null, name: 'Marcus Johnson',  email: 'marcus@example.com', avatar: '', role: 'member', timezone: 'America/New_York' },
  { id: 'a1a1a1a1-0003-4000-8000-000000000003', auth_user_id: null, name: 'Emily Rodriguez', email: 'emily@example.com',  avatar: '', role: 'member', timezone: 'America/Los_Angeles' },
  { id: 'a1a1a1a1-0004-4000-8000-000000000004', auth_user_id: null, name: 'Jake Thompson',   email: 'jake@example.com',   avatar: '', role: 'member', timezone: 'America/Chicago' },
  { id: 'a1a1a1a1-0005-4000-8000-000000000005', auth_user_id: null, name: 'Priya Patel',     email: 'priya@example.com',  avatar: '', role: 'guest',  timezone: 'Asia/Kolkata' },
  { id: 'a1a1a1a1-0006-4000-8000-000000000006', auth_user_id: null, name: 'Atlas',           email: 'atlas@agent.local',        avatar: '', role: 'agent',  timezone: 'UTC', billing_multiplier: 1.5 },
  { id: 'a1a1a1a1-0007-4000-8000-000000000007', auth_user_id: null, name: 'Scout',           email: 'scout@agent.local',        avatar: '', role: 'agent',  timezone: 'UTC', billing_multiplier: 1 },
  // Two more company agents for the AI home's org chart: Quill works for Atlas, Ledger is paused.
  { id: 'a1a1a1a1-0008-4000-8000-000000000008', auth_user_id: null, name: 'Quill',           email: 'quill@agent.local',        avatar: '', role: 'agent',  timezone: 'UTC', billing_multiplier: 1, title: 'Writer' },
  { id: 'a1a1a1a1-0009-4000-8000-000000000009', auth_user_id: null, name: 'Ledger',          email: 'ledger@agent.local',       avatar: '', role: 'agent',  timezone: 'UTC', billing_multiplier: 1, title: 'Bookkeeper', agent_paused_at: daysAgo(2) },
];

// ---------------------------------------------------------------------------
// 2. CONTACTS
// ---------------------------------------------------------------------------
export const demoContacts: Contact[] = [
  { id: 'b2b2b2b2-0001-4000-8000-000000000001', name: 'David Lawson',    email: 'david@crestfinancial.com',    phone: '(312) 555-0147', company: 'Crest Financial Group',  notes: 'CFO — prefers email. Budget-conscious but values quality.',           color: DEFAULT_ITEM_COLOR, avatar_url: '', created_at: daysAgo(90), updated_at: daysAgo(10) },
  { id: 'b2b2b2b2-0002-4000-8000-000000000002', name: 'Monica Reeves',   email: 'monica@bloomwell.co',         phone: '(415) 555-0293', company: 'Bloomwell Health',       notes: 'Head of Marketing. Very hands-on with creative direction.',          color: '#EC4899', avatar_url: '', created_at: daysAgo(85), updated_at: daysAgo(5) },
  { id: 'b2b2b2b2-0003-4000-8000-000000000003', name: 'Andre Williams',  email: 'andre@neoforge.io',           phone: '(646) 555-0184', company: 'NeoForge Technologies',  notes: 'CTO. Wants a modern web presence to attract Series B.',              color: '#8B5CF6', avatar_url: '', created_at: daysAgo(80), updated_at: daysAgo(3) },
  { id: 'b2b2b2b2-0004-4000-8000-000000000004', name: 'Rachel Kim',      email: 'rachel@solsticerealty.com',    phone: '(213) 555-0362', company: 'Solstice Realty',        notes: 'Broker-owner. Needs IDX integration and lead capture.',              color: '#F59E0B', avatar_url: '', created_at: daysAgo(75), updated_at: daysAgo(2) },
  { id: 'b2b2b2b2-0005-4000-8000-000000000005', name: 'Tom Nguyen',      email: 'tom.nguyen@peakoutdoors.com', phone: '(503) 555-0219', company: 'Peak Outdoor Co.',        notes: 'E-commerce director. Shopify Plus migration underway.',              color: '#10B981', avatar_url: '', created_at: daysAgo(180), updated_at: daysAgo(35) },
  { id: 'b2b2b2b2-0006-4000-8000-000000000006', name: 'Lisa Martinez',   email: 'lisa@crestfinancial.com',     phone: '(312) 555-0188', company: 'Crest Financial Group',  notes: 'Marketing coordinator. Day-to-day contact for the Crest account.',   color: '#3B82F6', avatar_url: '', created_at: daysAgo(88), updated_at: daysAgo(8) },
  { id: 'b2b2b2b2-0007-4000-8000-000000000007', name: 'James Okafor',    email: 'james@urbanpulse.co',         phone: '(718) 555-0445', company: 'UrbanPulse Media',        notes: 'Co-founder. Interested in podcast website & brand package.',         color: '#EF4444', avatar_url: '', created_at: daysAgo(200), updated_at: daysAgo(60) },
  { id: 'b2b2b2b2-0008-4000-8000-000000000008', name: 'Samantha Brooks', email: 'sam@bloomwell.co',            phone: '(415) 555-0301', company: 'Bloomwell Health',       notes: 'VP of Product. Technical contact for app integrations.',             color: '#06B6D4', avatar_url: '', created_at: daysAgo(85), updated_at: daysAgo(1) },
  { id: 'b2b2b2b2-0009-4000-8000-000000000009', name: 'Nathan Cross',    email: 'nathan@crosslegalbr.com',     phone: '(202) 555-0177', company: 'Cross Legal Group',       notes: 'Managing partner. Wants a clean, professional site redesign.',       color: '#8B5CF6', avatar_url: '', created_at: daysAgo(40), updated_at: daysAgo(7) },
  { id: 'b2b2b2b2-0010-4000-8000-000000000010', name: 'Yuki Tanaka',     email: 'yuki@kaizenfit.com',          phone: '(808) 555-0233', company: 'Kaizen Fitness',          notes: 'Founder. Building a fitness app — needs branding and landing page.', color: '#EF4444', avatar_url: '', created_at: daysAgo(30), updated_at: daysAgo(4) },
  { id: 'b2b2b2b2-0011-4000-8000-000000000011', name: 'Olivia Grant',    email: 'olivia@sunnysidecafe.com',    phone: '(541) 555-0198', company: 'Sunnyside Cafe',          notes: 'Owner-operator. Wants a warm, inviting site with online ordering.',  color: '#F97316', avatar_url: '', created_at: daysAgo(15), updated_at: daysAgo(8) },
  { id: 'b2b2b2b2-0012-4000-8000-000000000012', name: 'Marcus Lee',      email: 'mlee@velocityauto.com',       phone: '(469) 555-0411', company: 'Velocity Auto Group',     notes: 'VP Digital. Multi-location dealership, big potential account.',      color: '#14B8A6', avatar_url: '', created_at: daysAgo(5),  updated_at: daysAgo(5) },
  { id: 'b2b2b2b2-0013-4000-8000-000000000013', name: 'Diana Frost',     email: 'diana@frostinteriors.com',    phone: '(917) 555-0266', company: 'Frost Interiors',          notes: 'Interior designer. Needs a portfolio site to showcase her work.',    color: '#A855F7', avatar_url: '', created_at: daysAgo(3),  updated_at: daysAgo(3) },
  { id: 'b2b2b2b2-0014-4000-8000-000000000014', name: 'Kevin Park',      email: 'kevin@greenleafnursery.com',  phone: '(360) 555-0344', company: 'Greenleaf Nursery',        notes: 'Owner. Referred by Tom at Peak Outdoor. Wants e-commerce for plants.', color: '#22C55E', avatar_url: '', created_at: daysAgo(12), updated_at: daysAgo(6) },
  { id: 'b2b2b2b2-0015-4000-8000-000000000015', name: 'Amanda Chen',     email: 'achen@brightwaveai.com',      phone: '(650) 555-0122', company: 'BrightWave AI',            notes: 'CEO. AI startup pre-demo day. Needs full brand + website fast.',     color: '#0EA5E9', avatar_url: '', created_at: daysAgo(10), updated_at: daysAgo(2) },
  { id: 'b2b2b2b2-0016-4000-8000-000000000016', name: 'Robert Simmons',  email: 'rob@heartlandbrewing.com',    phone: '(614) 555-0289', company: 'Heartland Brewing Co.',    notes: 'Marketing director. Lost deal — went with cheaper local agency.',    color: '#78716C', avatar_url: '', created_at: daysAgo(30), updated_at: daysAgo(15) },
  { id: 'b2b2b2b2-0017-4000-8000-000000000017', name: 'Patricia Vega',   email: 'patricia@vegadental.com',     phone: '(305) 555-0399', company: 'Vega Dental Group',        notes: 'Practice manager. Looking for patient-facing website + booking.',    color: '#EC4899', avatar_url: '', created_at: daysAgo(8),  updated_at: daysAgo(2) },
  { id: 'b2b2b2b2-0018-4000-8000-000000000018', name: 'Derek Holt',      email: 'derek@holtconstruction.com',  phone: '(404) 555-0512', company: 'Holt Construction',        notes: 'Owner. Wants project showcase site + lead gen.',                     color: '#F59E0B', avatar_url: '', created_at: daysAgo(6),  updated_at: daysAgo(1) },
  { id: 'b2b2b2b2-0019-4000-8000-000000000019', name: 'Mei-Lin Chang',   email: 'meiling@savorstreet.co',      phone: '(212) 555-0678', company: 'Savor Street Food Hall',   notes: 'Founder. Multi-vendor food hall. Needs site + vendor portal.',       color: '#EF4444', avatar_url: '', created_at: daysAgo(2),  updated_at: daysAgo(1) },
  { id: 'b2b2b2b2-0020-4000-8000-000000000020', name: 'Jordan Blake',    email: 'jordan@crestfinancial.com',   phone: '(312) 555-0221', company: 'Crest Financial Group',   notes: 'IT director. Technical approvals for the website project.',          color: DEFAULT_ITEM_COLOR, avatar_url: '', created_at: daysAgo(33), updated_at: daysAgo(5) },
];

// Every contact's address is its primary; a few people have more than one.
export const demoContactEmails: ContactEmail[] = [
  ...demoContacts.filter(c => c.email).map((c, i) => ({
    id: `b3b3b3b3-${String(i + 1).padStart(4, '0')}-4000-8000-${String(i + 1).padStart(12, '0')}`,
    contact_id: c.id, email: c.email.toLowerCase(), is_primary: true, label: null,
    created_at: c.created_at, updated_at: c.created_at,
  })),
  { id: 'b3b3b3b3-0101-4000-8000-000000000101', contact_id: 'b2b2b2b2-0001-4000-8000-000000000001', email: 'dlawson@crestfinancial.com', is_primary: false, label: 'Alias', created_at: daysAgo(40), updated_at: daysAgo(40) },
  { id: 'b3b3b3b3-0102-4000-8000-000000000102', contact_id: 'b2b2b2b2-0002-4000-8000-000000000002', email: 'monica.reeves@outlook.com', is_primary: false, label: 'Personal', created_at: daysAgo(20), updated_at: daysAgo(20) },
];

// ---------------------------------------------------------------------------
// 3. PROJECTS
// ---------------------------------------------------------------------------
const memberMap: Record<string, string[]> = {
  'c3c3c3c3-0001-4000-8000-000000000001': ['a1a1a1a1-0001-4000-8000-000000000001','a1a1a1a1-0002-4000-8000-000000000002','a1a1a1a1-0003-4000-8000-000000000003'],
  'c3c3c3c3-0002-4000-8000-000000000002': ['a1a1a1a1-0001-4000-8000-000000000001','a1a1a1a1-0004-4000-8000-000000000004','a1a1a1a1-0003-4000-8000-000000000003'],
  'c3c3c3c3-0003-4000-8000-000000000003': ['a1a1a1a1-0002-4000-8000-000000000002','a1a1a1a1-0004-4000-8000-000000000004'],
  'c3c3c3c3-0004-4000-8000-000000000004': ['a1a1a1a1-0001-4000-8000-000000000001','a1a1a1a1-0002-4000-8000-000000000002','a1a1a1a1-0004-4000-8000-000000000004'],
  'c3c3c3c3-0005-4000-8000-000000000005': ['a1a1a1a1-0003-4000-8000-000000000003','a1a1a1a1-0004-4000-8000-000000000004'],
  'c3c3c3c3-0006-4000-8000-000000000006': ['a1a1a1a1-0002-4000-8000-000000000002','a1a1a1a1-0005-4000-8000-000000000005'],
};

export const demoProjects: Project[] = [
  { id: 'c3c3c3c3-0001-4000-8000-000000000001', name: 'Crest Financial Rebrand',        description: 'Full brand identity refresh - logo, guidelines, collateral, and website.',   color: DEFAULT_ITEM_COLOR, status: 'active',    start_date: '2026-01-15', due_date: '2026-04-30', hourly_tracking: true,  hourly_rate: 150, bills_client: true, client_time_billing: 'hourly', fixed_price: null, budget_type: 'hours',  budget_value: 80,    autonomous_enabled: true,  auto_merge_enabled: false, integration_branch: 'dev', production_branch: 'main', suggestions_per_cycle: 3, suggestion_queue_cap: 10, audit_interval_hours: 4, repo_path: null, member_ids: memberMap['c3c3c3c3-0001-4000-8000-000000000001'], created_at: daysAgo(70), updated_at: daysAgo(1) },
  { id: 'c3c3c3c3-0002-4000-8000-000000000002', name: 'Bloomwell Health App',           description: 'Patient portal mobile app - React Native, auth, appointments, messaging.',  color: '#EC4899', status: 'active',    start_date: '2026-02-01', due_date: '2026-06-15', hourly_tracking: true,  hourly_rate: 175, bills_client: true, client_time_billing: 'hourly', fixed_price: null, budget_type: null,     budget_value: null,  autonomous_enabled: true,  auto_merge_enabled: false, integration_branch: 'dev', production_branch: 'main', suggestions_per_cycle: 3, suggestion_queue_cap: 10, audit_interval_hours: 4, repo_path: null, member_ids: memberMap['c3c3c3c3-0002-4000-8000-000000000002'], created_at: daysAgo(70), updated_at: daysAgo(1) },
  { id: 'c3c3c3c3-0003-4000-8000-000000000003', name: 'NeoForge Website',               description: 'Marketing site for Series B push - Next.js, animations, CMS integration.',  color: '#8B5CF6', status: 'active',    start_date: '2026-01-20', due_date: '2026-03-31', hourly_tracking: false, hourly_rate: null, bills_client: true, client_time_billing: 'included', fixed_price: 18000, budget_type: 'amount', budget_value: 18000, autonomous_enabled: false, auto_merge_enabled: false, integration_branch: 'dev', production_branch: 'main', suggestions_per_cycle: 3, suggestion_queue_cap: 10, audit_interval_hours: 4, repo_path: null, member_ids: memberMap['c3c3c3c3-0003-4000-8000-000000000003'], created_at: daysAgo(65), updated_at: daysAgo(2) },
  { id: 'c3c3c3c3-0004-4000-8000-000000000004', name: 'Solstice Realty Platform',       description: 'Property search with IDX, lead capture, and agent profiles.',                color: '#F59E0B', status: 'active',    start_date: '2026-02-10', due_date: '2026-05-20', hourly_tracking: true,  hourly_rate: null, bills_client: true, client_time_billing: 'included', fixed_price: null, budget_type: 'amount', budget_value: 18000, autonomous_enabled: false, auto_merge_enabled: false, integration_branch: 'dev', production_branch: 'main', suggestions_per_cycle: 3, suggestion_queue_cap: 10, audit_interval_hours: 4, repo_path: null, member_ids: memberMap['c3c3c3c3-0004-4000-8000-000000000004'], created_at: daysAgo(48),  updated_at: daysAgo(1) },
  { id: 'c3c3c3c3-0005-4000-8000-000000000005', name: 'Peak Outdoor Shopify Migration', description: 'Migrate from legacy WooCommerce to Shopify Plus with custom theme.',         color: '#10B981', status: 'completed', start_date: '2025-10-01', due_date: '2026-01-15', hourly_tracking: false, hourly_rate: null, bills_client: true, client_time_billing: 'included', fixed_price: 24000, budget_type: 'amount', budget_value: 24000, autonomous_enabled: false, auto_merge_enabled: false, integration_branch: 'dev', production_branch: 'main', suggestions_per_cycle: 3, suggestion_queue_cap: 10, audit_interval_hours: 4, repo_path: null, member_ids: memberMap['c3c3c3c3-0005-4000-8000-000000000005'], created_at: daysAgo(140), updated_at: daysAgo(35) },
  { id: 'c3c3c3c3-0006-4000-8000-000000000006', name: 'UrbanPulse Brand Package',       description: 'Logo, color system, typography, and podcast microsite.',                     color: '#EF4444', status: 'archived',  start_date: '2025-08-15', due_date: '2025-11-30', hourly_tracking: false, hourly_rate: null, bills_client: false, client_time_billing: 'included', fixed_price: null, budget_type: null,     budget_value: null,  autonomous_enabled: false, auto_merge_enabled: false, integration_branch: 'dev', production_branch: 'main', suggestions_per_cycle: 3, suggestion_queue_cap: 10, audit_interval_hours: 4, repo_path: null, member_ids: memberMap['c3c3c3c3-0006-4000-8000-000000000006'], created_at: daysAgo(190), updated_at: daysAgo(80) },
];

// ---------------------------------------------------------------------------
// 4. PROJECT CONTACTS
// ---------------------------------------------------------------------------
function contactRef(id: string): Contact | undefined {
  return demoContacts.find(c => c.id === id);
}

export const demoProjectContacts: ProjectContact[] = [
  { id: 'd4d4d4d4-0001-4000-8000-000000000001', project_id: 'c3c3c3c3-0001-4000-8000-000000000001', contact_id: 'b2b2b2b2-0001-4000-8000-000000000001', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(35), contact: contactRef('b2b2b2b2-0001-4000-8000-000000000001') },
  { id: 'd4d4d4d4-0002-4000-8000-000000000002', project_id: 'c3c3c3c3-0001-4000-8000-000000000001', contact_id: 'b2b2b2b2-0006-4000-8000-000000000006', role: 'Primary Contact',   custom_role: null, is_primary_client: false, created_at: daysAgo(35), contact: contactRef('b2b2b2b2-0006-4000-8000-000000000006') },
  { id: 'd4d4d4d4-0003-4000-8000-000000000003', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', contact_id: 'b2b2b2b2-0002-4000-8000-000000000002', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(18), contact: contactRef('b2b2b2b2-0002-4000-8000-000000000002') },
  { id: 'd4d4d4d4-0004-4000-8000-000000000004', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', contact_id: 'b2b2b2b2-0008-4000-8000-000000000008', role: 'Technical Contact', custom_role: null, is_primary_client: false, created_at: daysAgo(18), contact: contactRef('b2b2b2b2-0008-4000-8000-000000000008') },
  { id: 'd4d4d4d4-0005-4000-8000-000000000005', project_id: 'c3c3c3c3-0003-4000-8000-000000000003', contact_id: 'b2b2b2b2-0003-4000-8000-000000000003', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(30), contact: contactRef('b2b2b2b2-0003-4000-8000-000000000003') },
  { id: 'd4d4d4d4-0006-4000-8000-000000000006', project_id: 'c3c3c3c3-0004-4000-8000-000000000004', contact_id: 'b2b2b2b2-0004-4000-8000-000000000004', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(9),  contact: contactRef('b2b2b2b2-0004-4000-8000-000000000004') },
  { id: 'd4d4d4d4-0007-4000-8000-000000000007', project_id: 'c3c3c3c3-0005-4000-8000-000000000005', contact_id: 'b2b2b2b2-0005-4000-8000-000000000005', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(140), contact: contactRef('b2b2b2b2-0005-4000-8000-000000000005') },
  { id: 'd4d4d4d4-0008-4000-8000-000000000008', project_id: 'c3c3c3c3-0006-4000-8000-000000000006', contact_id: 'b2b2b2b2-0007-4000-8000-000000000007', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(190), contact: contactRef('b2b2b2b2-0007-4000-8000-000000000007') },
  // Additional contacts on projects
  { id: 'd4d4d4d4-0009-4000-8000-000000000009', project_id: 'c3c3c3c3-0001-4000-8000-000000000001', contact_id: 'b2b2b2b2-0020-4000-8000-000000000020', role: 'Technical Contact', custom_role: null, is_primary_client: false, created_at: daysAgo(33), contact: contactRef('b2b2b2b2-0020-4000-8000-000000000020') },
  { id: 'd4d4d4d4-0010-4000-8000-000000000010', project_id: 'c3c3c3c3-0003-4000-8000-000000000003', contact_id: 'b2b2b2b2-0003-4000-8000-000000000003', role: 'Stakeholder',       custom_role: null, is_primary_client: false, created_at: daysAgo(28), contact: contactRef('b2b2b2b2-0003-4000-8000-000000000003') },
  { id: 'd4d4d4d4-0011-4000-8000-000000000011', project_id: 'c3c3c3c3-0004-4000-8000-000000000004', contact_id: 'b2b2b2b2-0004-4000-8000-000000000004', role: 'Billing Contact',   custom_role: null, is_primary_client: false, created_at: daysAgo(9),  contact: contactRef('b2b2b2b2-0004-4000-8000-000000000004') },
];

// ---------------------------------------------------------------------------
// 5. TASKS  (with subtasks + comments inline)
// ---------------------------------------------------------------------------
const TM1 = 'a1a1a1a1-0001-4000-8000-000000000001';
const TM2 = 'a1a1a1a1-0002-4000-8000-000000000002';
const TM3 = 'a1a1a1a1-0003-4000-8000-000000000003';
const TM4 = 'a1a1a1a1-0004-4000-8000-000000000004';

/** A demo subtask, written inline under its task and made a task below. */
type DemoSubtask = { id: string; task_id: string; title: string; completed: boolean; sort_order: number };
type DemoTask = Omit<Task, 'acceptance_criteria' | 'blocked_by_ids'> & {
  acceptance_criteria?: Task['acceptance_criteria'];
  blocked_by_ids?: string[];
  subtasks?: DemoSubtask[];
};

const demoTaskRows: DemoTask[] = [
  // === Crest Financial Rebrand (7 tasks) ===
  { id: 'e5e5e5e5-0001-4000-8000-000000000001', project_id: 'c3c3c3c3-0001-4000-8000-000000000001', title: 'Discovery & brand audit',          description: 'Review current brand assets, competitor analysis, and stakeholder interviews.',  status: 'done',        priority: 'high',   assignee_ids: [TM1], due_date: '2026-01-31', tags: ['research','branding'], subtasks: [], comments: [], created_at: daysAgo(35), updated_at: daysAgo(20) },
  { id: 'e5e5e5e5-0002-4000-8000-000000000002', project_id: 'c3c3c3c3-0001-4000-8000-000000000001', title: 'Logo concepts — round 1',          description: 'Present 3 logo directions based on discovery findings.',                        status: 'done',        priority: 'high',   assignee_ids: [TM3], due_date: '2026-02-14', tags: ['design','branding'], subtasks: [], comments: [], created_at: daysAgo(35), updated_at: daysAgo(14) },
  {
    id: 'e5e5e5e5-0003-4000-8000-000000000003', project_id: 'c3c3c3c3-0001-4000-8000-000000000001', title: 'Brand guidelines document',         description: 'Colors, typography, spacing, usage rules, do/don\'t examples.',                 status: 'in_progress', priority: 'high',   assignee_ids: [TM3], due_date: '2026-03-07', tags: ['design','branding'],
    subtasks: [
      { id: 'f6f6f6f6-0001-4000-8000-000000000001', task_id: 'e5e5e5e5-0003-4000-8000-000000000003', title: 'Define primary & secondary color palette', completed: true,  sort_order: 0 },
      { id: 'f6f6f6f6-0002-4000-8000-000000000002', task_id: 'e5e5e5e5-0003-4000-8000-000000000003', title: 'Select brand typefaces (heading + body)',   completed: true,  sort_order: 1 },
      { id: 'f6f6f6f6-0003-4000-8000-000000000003', task_id: 'e5e5e5e5-0003-4000-8000-000000000003', title: 'Write logo usage rules & clear space',      completed: false, sort_order: 2 },
      { id: 'f6f6f6f6-0004-4000-8000-000000000004', task_id: 'e5e5e5e5-0003-4000-8000-000000000003', title: 'Create do / don\'t examples page',           completed: false, sort_order: 3 },
      { id: 'f6f6f6f6-0005-4000-8000-000000000005', task_id: 'e5e5e5e5-0003-4000-8000-000000000003', title: 'Photography & iconography style guide',      completed: false, sort_order: 4 },
    ],
    comments: [
      { id: 'aabbccdd-0001-4000-8000-000000000001', task_id: 'e5e5e5e5-0003-4000-8000-000000000003', user_id: TM1, text: 'David approved the color palette in yesterday\'s call. Moving to typography next.',    created_at: daysAgo(3) },
      { id: 'aabbccdd-0002-4000-8000-000000000002', task_id: 'e5e5e5e5-0003-4000-8000-000000000003', user_id: TM3, text: 'I\'m leaning toward Inter for body and Fraunces for headings. Sending samples today.', created_at: daysAgo(2) },
      { id: 'aabbccdd-0003-4000-8000-000000000003', task_id: 'e5e5e5e5-0003-4000-8000-000000000003', user_id: TM1, text: 'Love the Fraunces pairing. Let\'s lock that in and move to the usage rules section.',  created_at: daysAgo(1) },
    ],
    created_at: daysAgo(25), updated_at: daysAgo(1),
  },
  {
    id: 'e5e5e5e5-0004-4000-8000-000000000004', project_id: 'c3c3c3c3-0001-4000-8000-000000000001', title: 'Business card & letterhead design', description: 'Print collateral matching new brand system.',                                   status: 'todo',        priority: 'medium', assignee_ids: [TM3], due_date: '2026-03-21', tags: ['design','print'],
    subtasks: [
      { id: 'f6f6f6f6-0027-4000-8000-000000000027', task_id: 'e5e5e5e5-0004-4000-8000-000000000004', title: 'Business card front/back layout', completed: false, sort_order: 0 },
      { id: 'f6f6f6f6-0028-4000-8000-000000000028', task_id: 'e5e5e5e5-0004-4000-8000-000000000004', title: 'Letterhead & envelope design',    completed: false, sort_order: 1 },
      { id: 'f6f6f6f6-0029-4000-8000-000000000029', task_id: 'e5e5e5e5-0004-4000-8000-000000000004', title: 'Print-ready file prep (CMYK)',    completed: false, sort_order: 2 },
    ],
    comments: [
      { id: 'aabbccdd-0016-4000-8000-000000000016', task_id: 'e5e5e5e5-0004-4000-8000-000000000004', user_id: TM3, text: 'Waiting on brand guidelines to be finalized before starting this.',  created_at: daysAgo(18) },
      { id: 'aabbccdd-0017-4000-8000-000000000017', task_id: 'e5e5e5e5-0004-4000-8000-000000000004', user_id: TM1, text: 'Lisa mentioned they need 500 cards for a conference on April 5.',    created_at: daysAgo(10) },
    ],
    created_at: daysAgo(20), updated_at: daysAgo(10),
  },
  {
    id: 'e5e5e5e5-0005-4000-8000-000000000005', project_id: 'c3c3c3c3-0001-4000-8000-000000000001', title: 'Website wireframes',                description: 'Low-fi wireframes for homepage, about, services, contact, and blog.',          status: 'in_progress', priority: 'high',   assignee_ids: [TM1, TM2], due_date: '2026-03-14', tags: ['design','web'],
    subtasks: [
      { id: 'f6f6f6f6-0006-4000-8000-000000000006', task_id: 'e5e5e5e5-0005-4000-8000-000000000005', title: 'Homepage wireframe',            completed: true,  sort_order: 0 },
      { id: 'f6f6f6f6-0007-4000-8000-000000000007', task_id: 'e5e5e5e5-0005-4000-8000-000000000005', title: 'About page wireframe',           completed: true,  sort_order: 1 },
      { id: 'f6f6f6f6-0008-4000-8000-000000000008', task_id: 'e5e5e5e5-0005-4000-8000-000000000005', title: 'Services page wireframe',        completed: false, sort_order: 2 },
      { id: 'f6f6f6f6-0009-4000-8000-000000000009', task_id: 'e5e5e5e5-0005-4000-8000-000000000005', title: 'Blog listing + post wireframe',  completed: false, sort_order: 3 },
      { id: 'f6f6f6f6-0010-4000-8000-000000000010', task_id: 'e5e5e5e5-0005-4000-8000-000000000005', title: 'Contact page wireframe',         completed: false, sort_order: 4 },
    ],
    comments: [
      { id: 'aabbccdd-0004-4000-8000-000000000004', task_id: 'e5e5e5e5-0005-4000-8000-000000000005', user_id: TM2, text: 'Homepage wireframe is looking solid. Lisa from Crest had some feedback on the hero section.', created_at: daysAgo(5) },
      { id: 'aabbccdd-0005-4000-8000-000000000005', task_id: 'e5e5e5e5-0005-4000-8000-000000000005', user_id: TM1, text: 'Updated based on Lisa\'s notes — moved the value prop above the fold.',                       created_at: daysAgo(4) },
    ],
    created_at: daysAgo(20), updated_at: daysAgo(4),
  },
  {
    id: 'e5e5e5e5-0006-4000-8000-000000000006', project_id: 'c3c3c3c3-0001-4000-8000-000000000001', title: 'Website development — Next.js',    description: 'Build out approved wireframes in Next.js with Tailwind and Sanity CMS.',        status: 'todo',        priority: 'high',   assignee_ids: [TM2], due_date: '2026-04-15', tags: ['development','web'],
    subtasks: [
      { id: 'f6f6f6f6-0030-4000-8000-000000000030', task_id: 'e5e5e5e5-0006-4000-8000-000000000006', title: 'Project scaffold & Tailwind config', completed: false, sort_order: 0 },
      { id: 'f6f6f6f6-0031-4000-8000-000000000031', task_id: 'e5e5e5e5-0006-4000-8000-000000000006', title: 'Homepage build',                    completed: false, sort_order: 1 },
      { id: 'f6f6f6f6-0032-4000-8000-000000000032', task_id: 'e5e5e5e5-0006-4000-8000-000000000006', title: 'Inner pages (about, services)',      completed: false, sort_order: 2 },
      { id: 'f6f6f6f6-0033-4000-8000-000000000033', task_id: 'e5e5e5e5-0006-4000-8000-000000000006', title: 'Sanity CMS integration',            completed: false, sort_order: 3 },
      { id: 'f6f6f6f6-0034-4000-8000-000000000034', task_id: 'e5e5e5e5-0006-4000-8000-000000000006', title: 'Blog with MDX support',             completed: false, sort_order: 4 },
      { id: 'f6f6f6f6-0035-4000-8000-000000000035', task_id: 'e5e5e5e5-0006-4000-8000-000000000006', title: 'Contact form with email delivery',  completed: false, sort_order: 5 },
    ],
    comments: [
      { id: 'aabbccdd-0018-4000-8000-000000000018', task_id: 'e5e5e5e5-0006-4000-8000-000000000006', user_id: TM2, text: 'Going to start scaffolding once wireframes are signed off. Already set up the repo.', created_at: daysAgo(12) },
    ],
    created_at: daysAgo(15), updated_at: daysAgo(12),
  },
  {
    id: 'e5e5e5e5-0007-4000-8000-000000000007', project_id: 'c3c3c3c3-0001-4000-8000-000000000001', title: 'Final QA & launch',                description: 'Cross-browser testing, SEO audit, performance check, DNS cutover.',             status: 'todo',        priority: 'urgent', assignee_ids: [TM1, TM2], due_date: '2026-04-28', tags: ['qa','web'],
    subtasks: [
      { id: 'f6f6f6f6-0036-4000-8000-000000000036', task_id: 'e5e5e5e5-0007-4000-8000-000000000007', title: 'Cross-browser testing (Chrome, Safari, Firefox, Edge)', completed: false, sort_order: 0 },
      { id: 'f6f6f6f6-0037-4000-8000-000000000037', task_id: 'e5e5e5e5-0007-4000-8000-000000000007', title: 'Mobile responsiveness audit',          completed: false, sort_order: 1 },
      { id: 'f6f6f6f6-0038-4000-8000-000000000038', task_id: 'e5e5e5e5-0007-4000-8000-000000000007', title: 'Lighthouse performance pass (>90)',     completed: false, sort_order: 2 },
      { id: 'f6f6f6f6-0039-4000-8000-000000000039', task_id: 'e5e5e5e5-0007-4000-8000-000000000007', title: 'SEO meta tags & Open Graph',           completed: false, sort_order: 3 },
      { id: 'f6f6f6f6-0040-4000-8000-000000000040', task_id: 'e5e5e5e5-0007-4000-8000-000000000007', title: 'DNS cutover & go-live',                completed: false, sort_order: 4 },
    ],
    comments: [],
    created_at: daysAgo(15), updated_at: daysAgo(15),
  },

  // === Bloomwell Health App (6 tasks) ===
  { id: 'e5e5e5e5-0008-4000-8000-000000000008', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', title: 'User flow & IA mapping',           description: 'Map patient flows: sign-up, book appointment, view records, message doctor.',   status: 'done',        priority: 'high',   assignee_ids: [TM1], due_date: '2026-02-14', tags: ['research','ux'], subtasks: [], comments: [], created_at: daysAgo(18), updated_at: daysAgo(7) },
  {
    id: 'e5e5e5e5-0009-4000-8000-000000000009', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', title: 'UI kit & design system',           description: 'Component library in Figma — buttons, inputs, cards, navigation, etc.',        status: 'in_review',   priority: 'high',   assignee_ids: [TM3], due_date: '2026-02-28', tags: ['design','mobile'],
    subtasks: [
      { id: 'f6f6f6f6-0011-4000-8000-000000000011', task_id: 'e5e5e5e5-0009-4000-8000-000000000009', title: 'Button & input components',              completed: true,  sort_order: 0 },
      { id: 'f6f6f6f6-0012-4000-8000-000000000012', task_id: 'e5e5e5e5-0009-4000-8000-000000000009', title: 'Card & list components',                 completed: true,  sort_order: 1 },
      { id: 'f6f6f6f6-0013-4000-8000-000000000013', task_id: 'e5e5e5e5-0009-4000-8000-000000000009', title: 'Navigation patterns (tab bar, drawer)',   completed: true,  sort_order: 2 },
      { id: 'f6f6f6f6-0014-4000-8000-000000000014', task_id: 'e5e5e5e5-0009-4000-8000-000000000009', title: 'Dark mode variants',                     completed: false, sort_order: 3 },
    ],
    comments: [
      { id: 'aabbccdd-0006-4000-8000-000000000006', task_id: 'e5e5e5e5-0009-4000-8000-000000000009', user_id: TM3, text: 'All core components done. Just need dark mode variants before handoff.',                     created_at: daysAgo(1) },
      { id: 'aabbccdd-0007-4000-8000-000000000007', task_id: 'e5e5e5e5-0009-4000-8000-000000000009', user_id: TM1, text: 'Samantha from Bloomwell wants to review before we finalize. Scheduling for Thursday.',       created_at: hoursAgo(12) },
    ],
    created_at: daysAgo(18), updated_at: daysAgo(1),
  },
  {
    id: 'e5e5e5e5-0010-4000-8000-000000000010', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', title: 'Auth & onboarding screens',        description: 'Email/password + SSO login, HIPAA consent, profile setup.',                     status: 'in_progress', priority: 'urgent', assignee_ids: [TM4, TM1], due_date: '2026-03-15', tags: ['development','mobile'],
    subtasks: [
      { id: 'f6f6f6f6-0015-4000-8000-000000000015', task_id: 'e5e5e5e5-0010-4000-8000-000000000010', title: 'Email/password login flow',   completed: true,  sort_order: 0 },
      { id: 'f6f6f6f6-0016-4000-8000-000000000016', task_id: 'e5e5e5e5-0010-4000-8000-000000000010', title: 'Google SSO integration',      completed: false, sort_order: 1 },
      { id: 'f6f6f6f6-0017-4000-8000-000000000017', task_id: 'e5e5e5e5-0010-4000-8000-000000000010', title: 'HIPAA consent screen',        completed: false, sort_order: 2 },
      { id: 'f6f6f6f6-0018-4000-8000-000000000018', task_id: 'e5e5e5e5-0010-4000-8000-000000000010', title: 'Profile setup wizard',        completed: false, sort_order: 3 },
    ],
    comments: [
      { id: 'aabbccdd-0008-4000-8000-000000000008', task_id: 'e5e5e5e5-0010-4000-8000-000000000010', user_id: TM4, text: 'Email/password flow is done and tested. Starting on Google SSO tomorrow.',   created_at: daysAgo(2) },
      { id: 'aabbccdd-0009-4000-8000-000000000009', task_id: 'e5e5e5e5-0010-4000-8000-000000000010', user_id: TM1, text: 'Make sure the HIPAA consent copy gets legal review before we ship.',         created_at: daysAgo(1) },
    ],
    created_at: daysAgo(10), updated_at: daysAgo(1),
  },
  {
    id: 'e5e5e5e5-0011-4000-8000-000000000011', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', title: 'Appointment booking module',       description: 'Calendar picker, provider search, confirmation & reminders.',                   status: 'todo',        priority: 'high',   assignee_ids: [TM4], due_date: '2026-04-01', tags: ['development','mobile'],
    subtasks: [
      { id: 'f6f6f6f6-0041-4000-8000-000000000041', task_id: 'e5e5e5e5-0011-4000-8000-000000000011', title: 'Calendar date picker component',     completed: false, sort_order: 0 },
      { id: 'f6f6f6f6-0042-4000-8000-000000000042', task_id: 'e5e5e5e5-0011-4000-8000-000000000011', title: 'Provider search & filtering',        completed: false, sort_order: 1 },
      { id: 'f6f6f6f6-0043-4000-8000-000000000043', task_id: 'e5e5e5e5-0011-4000-8000-000000000011', title: 'Booking confirmation screen',        completed: false, sort_order: 2 },
      { id: 'f6f6f6f6-0044-4000-8000-000000000044', task_id: 'e5e5e5e5-0011-4000-8000-000000000011', title: 'Push notification reminders',        completed: false, sort_order: 3 },
    ],
    comments: [
      { id: 'aabbccdd-0019-4000-8000-000000000019', task_id: 'e5e5e5e5-0011-4000-8000-000000000011', user_id: TM4, text: 'Going to use react-native-calendars for the picker. Checking if it supports custom themes.', created_at: daysAgo(8) },
      { id: 'aabbccdd-0020-4000-8000-000000000020', task_id: 'e5e5e5e5-0011-4000-8000-000000000011', user_id: TM1, text: 'Monica wants the confirmation to include an "Add to Calendar" button (Google + Apple).',       created_at: daysAgo(6) },
    ],
    created_at: daysAgo(10), updated_at: daysAgo(6),
  },
  {
    id: 'e5e5e5e5-0012-4000-8000-000000000012', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', title: 'Secure messaging implementation',  description: 'HIPAA-compliant chat between patient and care team.',                           status: 'todo',        priority: 'medium', assignee_ids: [TM4], due_date: '2026-04-30', tags: ['development','mobile'],
    subtasks: [
      { id: 'f6f6f6f6-0045-4000-8000-000000000045', task_id: 'e5e5e5e5-0012-4000-8000-000000000012', title: 'Evaluate HIPAA-compliant messaging SDKs', completed: false, sort_order: 0 },
      { id: 'f6f6f6f6-0046-4000-8000-000000000046', task_id: 'e5e5e5e5-0012-4000-8000-000000000012', title: 'Chat UI with message threads',           completed: false, sort_order: 1 },
      { id: 'f6f6f6f6-0047-4000-8000-000000000047', task_id: 'e5e5e5e5-0012-4000-8000-000000000012', title: 'End-to-end encryption integration',      completed: false, sort_order: 2 },
    ],
    comments: [
      { id: 'aabbccdd-0021-4000-8000-000000000021', task_id: 'e5e5e5e5-0012-4000-8000-000000000012', user_id: TM1, text: 'Samantha flagged that Twilio has a HIPAA-eligible option. Jake, can you look into pricing?', created_at: daysAgo(7) },
    ],
    created_at: daysAgo(10), updated_at: daysAgo(7),
  },
  {
    id: 'e5e5e5e5-0013-4000-8000-000000000013', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', title: 'Beta testing & feedback',          description: 'Distribute TestFlight build to 20 pilot users, collect feedback.',              status: 'todo',        priority: 'medium', assignee_ids: [TM1, TM3], due_date: '2026-05-30', tags: ['qa','mobile'],
    subtasks: [
      { id: 'f6f6f6f6-0048-4000-8000-000000000048', task_id: 'e5e5e5e5-0013-4000-8000-000000000013', title: 'Recruit 20 pilot users from Bloomwell',  completed: false, sort_order: 0 },
      { id: 'f6f6f6f6-0049-4000-8000-000000000049', task_id: 'e5e5e5e5-0013-4000-8000-000000000013', title: 'Set up TestFlight distribution',         completed: false, sort_order: 1 },
      { id: 'f6f6f6f6-0050-4000-8000-000000000050', task_id: 'e5e5e5e5-0013-4000-8000-000000000013', title: 'Create feedback survey (Typeform)',      completed: false, sort_order: 2 },
      { id: 'f6f6f6f6-0051-4000-8000-000000000051', task_id: 'e5e5e5e5-0013-4000-8000-000000000013', title: 'Compile feedback report & triage bugs',  completed: false, sort_order: 3 },
    ],
    comments: [],
    created_at: daysAgo(10), updated_at: daysAgo(10),
  },

  // === NeoForge Website (5 tasks) ===
  { id: 'e5e5e5e5-0014-4000-8000-000000000014', project_id: 'c3c3c3c3-0003-4000-8000-000000000003', title: 'Content strategy & copywriting',   description: 'Messaging framework, hero copy, feature descriptions, about page.',             status: 'done',        priority: 'medium', assignee_ids: [TM2], due_date: '2026-02-07', tags: ['content','web'], subtasks: [], comments: [], created_at: daysAgo(30), updated_at: daysAgo(12) },
  {
    id: 'e5e5e5e5-0015-4000-8000-000000000015', project_id: 'c3c3c3c3-0003-4000-8000-000000000003', title: 'Homepage & landing page design',   description: 'High-fi designs with scroll animations and 3D product renders.',                status: 'in_review',   priority: 'high',   assignee_ids: [TM2, TM4], due_date: '2026-02-21', tags: ['design','web'],
    subtasks: [],
    comments: [
      { id: 'aabbccdd-0010-4000-8000-000000000010', task_id: 'e5e5e5e5-0015-4000-8000-000000000015', user_id: TM2, text: 'Andre loved the 3D render concept. Wants us to push the animations further.',            created_at: daysAgo(3) },
      { id: 'aabbccdd-0011-4000-8000-000000000011', task_id: 'e5e5e5e5-0015-4000-8000-000000000015', user_id: TM4, text: 'Built a quick Framer Motion prototype for the hero section. Will share the link today.', created_at: daysAgo(2) },
    ],
    created_at: daysAgo(25), updated_at: daysAgo(2),
  },
  {
    id: 'e5e5e5e5-0016-4000-8000-000000000016', project_id: 'c3c3c3c3-0003-4000-8000-000000000003', title: 'Inner pages design',               description: 'About, pricing, blog, docs, and contact pages.',                               status: 'in_progress', priority: 'medium', assignee_ids: [TM2], due_date: '2026-03-07', tags: ['design','web'],
    subtasks: [
      { id: 'f6f6f6f6-0052-4000-8000-000000000052', task_id: 'e5e5e5e5-0016-4000-8000-000000000016', title: 'About / Team page',        completed: true,  sort_order: 0 },
      { id: 'f6f6f6f6-0053-4000-8000-000000000053', task_id: 'e5e5e5e5-0016-4000-8000-000000000016', title: 'Pricing page with tiers',  completed: true,  sort_order: 1 },
      { id: 'f6f6f6f6-0054-4000-8000-000000000054', task_id: 'e5e5e5e5-0016-4000-8000-000000000016', title: 'Blog index + post layout', completed: false, sort_order: 2 },
      { id: 'f6f6f6f6-0055-4000-8000-000000000055', task_id: 'e5e5e5e5-0016-4000-8000-000000000016', title: 'Docs / changelog page',    completed: false, sort_order: 3 },
      { id: 'f6f6f6f6-0056-4000-8000-000000000056', task_id: 'e5e5e5e5-0016-4000-8000-000000000016', title: 'Contact / demo request',   completed: false, sort_order: 4 },
    ],
    comments: [
      { id: 'aabbccdd-0022-4000-8000-000000000022', task_id: 'e5e5e5e5-0016-4000-8000-000000000016', user_id: TM2, text: 'About and pricing pages are done. Andre wants the pricing page to highlight their Enterprise tier more.', created_at: daysAgo(4) },
      { id: 'aabbccdd-0023-4000-8000-000000000023', task_id: 'e5e5e5e5-0016-4000-8000-000000000016', user_id: TM4, text: 'The blog layout should support code syntax highlighting — their audience is developers.', created_at: daysAgo(3) },
    ],
    created_at: daysAgo(20), updated_at: daysAgo(3),
  },
  {
    id: 'e5e5e5e5-0017-4000-8000-000000000017', project_id: 'c3c3c3c3-0003-4000-8000-000000000003', title: 'Frontend development — Next.js',   description: 'Build with Framer Motion animations, MDX blog, and Sanity CMS.',               status: 'todo',        priority: 'high',   assignee_ids: [TM4], due_date: '2026-03-21', tags: ['development','web'],
    subtasks: [
      { id: 'f6f6f6f6-0057-4000-8000-000000000057', task_id: 'e5e5e5e5-0017-4000-8000-000000000017', title: 'Next.js project setup + Vercel deploy', completed: false, sort_order: 0 },
      { id: 'f6f6f6f6-0058-4000-8000-000000000058', task_id: 'e5e5e5e5-0017-4000-8000-000000000017', title: 'Framer Motion hero animations',         completed: false, sort_order: 1 },
      { id: 'f6f6f6f6-0059-4000-8000-000000000059', task_id: 'e5e5e5e5-0017-4000-8000-000000000017', title: 'MDX blog engine',                       completed: false, sort_order: 2 },
      { id: 'f6f6f6f6-0060-4000-8000-000000000060', task_id: 'e5e5e5e5-0017-4000-8000-000000000017', title: 'Sanity CMS schema + studio',            completed: false, sort_order: 3 },
    ],
    comments: [],
    created_at: daysAgo(15), updated_at: daysAgo(15),
  },
  {
    id: 'e5e5e5e5-0018-4000-8000-000000000018', project_id: 'c3c3c3c3-0003-4000-8000-000000000003', title: 'SEO & analytics setup',            description: 'Structured data, sitemap, GA4, Search Console, and Hotjar.',                   status: 'todo',        priority: 'low',    assignee_ids: [TM2], due_date: '2026-03-28', tags: ['seo','web'],
    subtasks: [
      { id: 'f6f6f6f6-0061-4000-8000-000000000061', task_id: 'e5e5e5e5-0018-4000-8000-000000000018', title: 'JSON-LD structured data',      completed: false, sort_order: 0 },
      { id: 'f6f6f6f6-0062-4000-8000-000000000062', task_id: 'e5e5e5e5-0018-4000-8000-000000000018', title: 'Auto-generated sitemap.xml',   completed: false, sort_order: 1 },
      { id: 'f6f6f6f6-0063-4000-8000-000000000063', task_id: 'e5e5e5e5-0018-4000-8000-000000000018', title: 'GA4 + Search Console setup',   completed: false, sort_order: 2 },
      { id: 'f6f6f6f6-0064-4000-8000-000000000064', task_id: 'e5e5e5e5-0018-4000-8000-000000000018', title: 'Hotjar heatmap integration',   completed: false, sort_order: 3 },
    ],
    comments: [],
    created_at: daysAgo(15), updated_at: daysAgo(15),
  },

  // === Solstice Realty Platform (5 tasks) ===
  {
    id: 'e5e5e5e5-0019-4000-8000-000000000019', project_id: 'c3c3c3c3-0004-4000-8000-000000000004', title: 'IDX/MLS integration research',     description: 'Evaluate IDX providers (iHomeFinder, Showcase IDX) for React compatibility.',   status: 'in_progress', priority: 'urgent', assignee_ids: [TM4, TM1], due_date: '2026-02-21', tags: ['research','development'],
    subtasks: [
      { id: 'f6f6f6f6-0019-4000-8000-000000000019', task_id: 'e5e5e5e5-0019-4000-8000-000000000019', title: 'Evaluate iHomeFinder API',       completed: true,  sort_order: 0 },
      { id: 'f6f6f6f6-0020-4000-8000-000000000020', task_id: 'e5e5e5e5-0019-4000-8000-000000000019', title: 'Evaluate Showcase IDX',          completed: true,  sort_order: 1 },
      { id: 'f6f6f6f6-0021-4000-8000-000000000021', task_id: 'e5e5e5e5-0019-4000-8000-000000000019', title: 'Cost comparison spreadsheet',    completed: false, sort_order: 2 },
      { id: 'f6f6f6f6-0022-4000-8000-000000000022', task_id: 'e5e5e5e5-0019-4000-8000-000000000019', title: 'Prototype with chosen provider', completed: false, sort_order: 3 },
    ],
    comments: [
      { id: 'aabbccdd-0012-4000-8000-000000000012', task_id: 'e5e5e5e5-0019-4000-8000-000000000019', user_id: TM4, text: 'iHomeFinder has the better API but Showcase IDX is way cheaper. Writing up the comparison.', created_at: daysAgo(1) },
      { id: 'aabbccdd-0013-4000-8000-000000000013', task_id: 'e5e5e5e5-0019-4000-8000-000000000019', user_id: TM1, text: 'Let\'s go with iHomeFinder — Rachel\'s budget can handle it and the DX is miles better.',    created_at: hoursAgo(6) },
    ],
    created_at: daysAgo(9), updated_at: hoursAgo(6),
  },
  {
    id: 'e5e5e5e5-0020-4000-8000-000000000020', project_id: 'c3c3c3c3-0004-4000-8000-000000000004', title: 'Property search UI',               description: 'Map view, filters (price, beds, baths, type), saved searches.',                 status: 'todo',        priority: 'high',   assignee_ids: [TM2, TM4], due_date: '2026-03-15', tags: ['design','development'],
    subtasks: [
      { id: 'f6f6f6f6-0065-4000-8000-000000000065', task_id: 'e5e5e5e5-0020-4000-8000-000000000020', title: 'Map view with Mapbox GL',           completed: false, sort_order: 0 },
      { id: 'f6f6f6f6-0066-4000-8000-000000000066', task_id: 'e5e5e5e5-0020-4000-8000-000000000020', title: 'Filter panel (price/beds/baths)',   completed: false, sort_order: 1 },
      { id: 'f6f6f6f6-0067-4000-8000-000000000067', task_id: 'e5e5e5e5-0020-4000-8000-000000000020', title: 'Property cards with image carousel', completed: false, sort_order: 2 },
      { id: 'f6f6f6f6-0068-4000-8000-000000000068', task_id: 'e5e5e5e5-0020-4000-8000-000000000020', title: 'Saved searches / favorites',       completed: false, sort_order: 3 },
    ],
    comments: [
      { id: 'aabbccdd-0024-4000-8000-000000000024', task_id: 'e5e5e5e5-0020-4000-8000-000000000020', user_id: TM2, text: 'Rachel wants the map to default to the Greater LA area. I\'ll set that as the initial viewport.', created_at: daysAgo(7) },
    ],
    created_at: daysAgo(9), updated_at: daysAgo(7),
  },
  {
    id: 'e5e5e5e5-0021-4000-8000-000000000021', project_id: 'c3c3c3c3-0004-4000-8000-000000000004', title: 'Agent profile pages',              description: 'Bio, listings, reviews, contact form per agent.',                               status: 'todo',        priority: 'medium', assignee_ids: [TM2], due_date: '2026-03-30', tags: ['design','web'],
    subtasks: [
      { id: 'f6f6f6f6-0069-4000-8000-000000000069', task_id: 'e5e5e5e5-0021-4000-8000-000000000021', title: 'Agent bio + headshot layout',      completed: false, sort_order: 0 },
      { id: 'f6f6f6f6-0070-4000-8000-000000000070', task_id: 'e5e5e5e5-0021-4000-8000-000000000021', title: 'Active listings feed per agent',   completed: false, sort_order: 1 },
      { id: 'f6f6f6f6-0071-4000-8000-000000000071', task_id: 'e5e5e5e5-0021-4000-8000-000000000021', title: 'Client reviews / testimonials',    completed: false, sort_order: 2 },
    ],
    comments: [],
    created_at: daysAgo(9), updated_at: daysAgo(9),
  },
  {
    id: 'e5e5e5e5-0022-4000-8000-000000000022', project_id: 'c3c3c3c3-0004-4000-8000-000000000004', title: 'Lead capture & CRM integration',   description: 'Contact forms, property inquiry, Zapier to HubSpot.',                           status: 'todo',        priority: 'high',   assignee_ids: [TM1, TM4], due_date: '2026-04-15', tags: ['development','integration'],
    subtasks: [
      { id: 'f6f6f6f6-0072-4000-8000-000000000072', task_id: 'e5e5e5e5-0022-4000-8000-000000000022', title: 'General contact form',                   completed: false, sort_order: 0 },
      { id: 'f6f6f6f6-0073-4000-8000-000000000073', task_id: 'e5e5e5e5-0022-4000-8000-000000000022', title: 'Property-specific inquiry form',          completed: false, sort_order: 1 },
      { id: 'f6f6f6f6-0074-4000-8000-000000000074', task_id: 'e5e5e5e5-0022-4000-8000-000000000022', title: 'Zapier → HubSpot automation',             completed: false, sort_order: 2 },
      { id: 'f6f6f6f6-0075-4000-8000-000000000075', task_id: 'e5e5e5e5-0022-4000-8000-000000000022', title: 'Email notification to assigned agent',    completed: false, sort_order: 3 },
    ],
    comments: [
      { id: 'aabbccdd-0025-4000-8000-000000000025', task_id: 'e5e5e5e5-0022-4000-8000-000000000022', user_id: TM1, text: 'Rachel already has HubSpot set up. We just need to wire the Zap and map the fields.', created_at: daysAgo(5) },
    ],
    created_at: daysAgo(9), updated_at: daysAgo(5),
  },
  { id: 'e5e5e5e5-0023-4000-8000-000000000023', project_id: 'c3c3c3c3-0004-4000-8000-000000000004', title: 'Staging deploy & client review',   description: 'Deploy to Vercel preview, walk Rachel through the full site.',                  status: 'todo',        priority: 'medium', assignee_ids: [TM1], due_date: '2026-05-01', tags: ['qa','web'], subtasks: [], comments: [], created_at: daysAgo(9), updated_at: daysAgo(9) },

  // === Peak Outdoor (completed — all done) ===
  {
    id: 'e5e5e5e5-0024-4000-8000-000000000024', project_id: 'c3c3c3c3-0005-4000-8000-000000000005', title: 'Shopify Plus theme development',   description: 'Custom Liquid theme with mega-menu, product filtering, and quick-view.',        status: 'done',        priority: 'high',   assignee_ids: [TM4], due_date: '2025-12-01', tags: ['development','shopify'],
    subtasks: [
      { id: 'f6f6f6f6-0023-4000-8000-000000000023', task_id: 'e5e5e5e5-0024-4000-8000-000000000024', title: 'Mega-menu with collections',    completed: true, sort_order: 0 },
      { id: 'f6f6f6f6-0024-4000-8000-000000000024', task_id: 'e5e5e5e5-0024-4000-8000-000000000024', title: 'Product filtering & sorting',   completed: true, sort_order: 1 },
      { id: 'f6f6f6f6-0025-4000-8000-000000000025', task_id: 'e5e5e5e5-0024-4000-8000-000000000024', title: 'Quick-view modal',              completed: true, sort_order: 2 },
      { id: 'f6f6f6f6-0026-4000-8000-000000000026', task_id: 'e5e5e5e5-0024-4000-8000-000000000024', title: 'Mobile responsive pass',        completed: true, sort_order: 3 },
    ],
    comments: [
      { id: 'aabbccdd-0014-4000-8000-000000000014', task_id: 'e5e5e5e5-0024-4000-8000-000000000024', user_id: TM4, text: 'Theme is live! Tom is really happy with the mega-menu.', created_at: daysAgo(35) },
    ],
    created_at: daysAgo(140), updated_at: daysAgo(35),
  },
  { id: 'e5e5e5e5-0025-4000-8000-000000000025', project_id: 'c3c3c3c3-0005-4000-8000-000000000005', title: 'Product data migration',           description: 'Migrate 2,400 SKUs from WooCommerce with images and variants.',                 status: 'done',        priority: 'urgent', assignee_ids: [TM3], due_date: '2025-12-15', tags: ['data','shopify'], subtasks: [], comments: [], created_at: daysAgo(140), updated_at: daysAgo(40) },
  {
    id: 'e5e5e5e5-0026-4000-8000-000000000026', project_id: 'c3c3c3c3-0005-4000-8000-000000000005', title: 'Checkout & payments testing',      description: 'Stripe, PayPal, Apple Pay. Test all discount code scenarios.',                  status: 'done',        priority: 'high',   assignee_ids: [TM3, TM4], due_date: '2026-01-05', tags: ['qa','shopify'],
    subtasks: [],
    comments: [
      { id: 'aabbccdd-0015-4000-8000-000000000015', task_id: 'e5e5e5e5-0026-4000-8000-000000000026', user_id: TM3, text: 'All payment methods verified. Discount codes working across all scenarios.', created_at: daysAgo(30) },
    ],
    created_at: daysAgo(120), updated_at: daysAgo(30),
  },

  // === An agent's own work (Atlas is blocked on it: Agents > Needs you) ===
  { id: 'e5e5e5e5-0099-4000-8000-000000000099', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', title: 'Add CSV export to reports', description: 'Stream report rows to a CSV file and email a download link.', status: 'in_progress', priority: 'medium', assignee_ids: ['a1a1a1a1-0006-4000-8000-000000000006'], claimed_by: 'a1a1a1a1-0006-4000-8000-000000000006', ai_readiness: 'ai_ready', due_date: null, tags: ['development'], comments: [], created_at: daysAgo(2), updated_at: hoursAgo(1) },
  // === Quill says it is stuck only in a comment (AI > Needs you lists it until agents report blocks themselves) ===
  { id: 'e5e5e5e5-0098-4000-8000-000000000098', project_id: 'c3c3c3c3-0001-4000-8000-000000000001', title: 'Write the launch announcement', description: 'A short post for the Crest rebrand launch, in the client\'s voice.', status: 'in_progress', priority: 'medium', assignee_ids: ['a1a1a1a1-0008-4000-8000-000000000008', TM1], claimed_by: 'a1a1a1a1-0008-4000-8000-000000000008', ai_readiness: 'ai_ready', due_date: null, tags: ['copy'],
    comments: [
      { id: 'aabbccdd-0098-4000-8000-000000000098', task_id: 'e5e5e5e5-0098-4000-8000-000000000098', user_id: 'a1a1a1a1-0008-4000-8000-000000000008', text: 'Drafted the outline from the brand guide.', created_at: hoursAgo(7) },
      { id: 'aabbccdd-0099-4000-8000-000000000099', task_id: 'e5e5e5e5-0098-4000-8000-000000000098', user_id: 'a1a1a1a1-0008-4000-8000-000000000008', text: '[BLOCKED] Which launch date should the post use: May 12 or May 19?\nThe brief says May 12, the client email from Tuesday says May 19.', created_at: hoursAgo(6) },
    ],
    created_at: daysAgo(1), updated_at: hoursAgo(6) },
];

// The demo sections (below) and the tasks on their boards.
const DEMO_PROJECT_SECTION_BRAND = '1d1d1d1d-0001-4000-8000-000000000001';
const DEMO_PROJECT_SECTION_WEB = '1d1d1d1d-0002-4000-8000-000000000002';
const DEMO_PROJECT_SECTION_PRINT = '1d1d1d1d-0003-4000-8000-000000000003';
const DEMO_PROJECT_SECTION_LAUNCH = '1d1d1d1d-0004-4000-8000-000000000004';
const DEMO_TASK_PROJECT_SECTION: Record<string, string> = {
  'e5e5e5e5-0001-4000-8000-000000000001': DEMO_PROJECT_SECTION_BRAND,
  'e5e5e5e5-0002-4000-8000-000000000002': DEMO_PROJECT_SECTION_BRAND,
  'e5e5e5e5-0003-4000-8000-000000000003': DEMO_PROJECT_SECTION_BRAND,
  'e5e5e5e5-0004-4000-8000-000000000004': DEMO_PROJECT_SECTION_PRINT,
  'e5e5e5e5-0005-4000-8000-000000000005': DEMO_PROJECT_SECTION_WEB,
  'e5e5e5e5-0006-4000-8000-000000000006': DEMO_PROJECT_SECTION_WEB,
  'e5e5e5e5-0007-4000-8000-000000000007': DEMO_PROJECT_SECTION_WEB,
};

// Subtasks are tasks: each inline one becomes a task under its parent (and in its section).
export const demoTasks: DemoTask[] = demoTaskRows.flatMap(({ subtasks = [], ...task }) => [
  { ...task, initiative_id: DEMO_TASK_PROJECT_SECTION[task.id] ?? null },
  ...subtasks.map((subtask): DemoTask => ({
    id: subtask.id,
    project_id: task.project_id,
    parent_task_id: task.id,
    initiative_id: DEMO_TASK_PROJECT_SECTION[task.id] ?? null,
    title: subtask.title,
    description: '',
    status: subtask.completed ? 'done' : 'todo',
    priority: 'medium',
    assignee_ids: [],
    due_date: null,
    tags: [],
    comments: [],
    sort_order: subtask.sort_order,
    completed_at: subtask.completed ? task.updated_at : null,
    created_at: task.created_at,
    updated_at: task.updated_at,
  })),
]);

// ---------------------------------------------------------------------------
// 6. LEADS
// ---------------------------------------------------------------------------
export const demoLeads: Lead[] = [
  { id: '77770001-0001-4000-8000-000000000001', name: 'Nathan Cross',     email: 'nathan@crosslegalbr.com',     phone: '(202) 555-0177', company: 'Cross Legal Group',      source: 'referral',       status: 'qualified',  notes: 'Referred by David Lawson. Wants a clean, professional site redesign. Budget ~$18K.',                assigned_to: TM1, member_ids: [TM1],      contact_id: 'b2b2b2b2-0009-4000-8000-000000000009', created_at: daysAgo(25), updated_at: daysAgo(3) },
  { id: '77770001-0002-4000-8000-000000000002', name: 'Yuki Tanaka',      email: 'yuki@kaizenfit.com',          phone: '(808) 555-0233', company: 'Kaizen Fitness',         source: 'website',        status: 'proposal',  notes: 'Filled out the website form. Building a fitness app — needs branding + landing page. Sent proposal.', assigned_to: TM3, member_ids: [TM3],      contact_id: 'b2b2b2b2-0010-4000-8000-000000000010', created_at: daysAgo(20), updated_at: daysAgo(4) },
  { id: '77770001-0003-4000-8000-000000000003', name: 'Olivia Grant',     email: 'olivia@sunnysidecafe.com',    phone: '(541) 555-0198', company: 'Sunnyside Cafe',         source: 'social',         status: 'contacted',  notes: 'Reached out via Instagram DM. Looking for a simple website + online ordering.',                      assigned_to: TM2, member_ids: [TM2],      contact_id: 'b2b2b2b2-0011-4000-8000-000000000011', created_at: daysAgo(15), updated_at: daysAgo(8) },
  { id: '77770001-0004-4000-8000-000000000004', name: 'Marcus Lee',       email: 'mlee@velocityauto.com',       phone: '(469) 555-0411', company: 'Velocity Auto Group',    source: 'cold_outreach',  status: 'new',  notes: 'Multi-location dealership. Could be a big account — website + inventory system.',                    assigned_to: null, member_ids: [],         contact_id: 'b2b2b2b2-0012-4000-8000-000000000012', created_at: daysAgo(5),  updated_at: daysAgo(5) },
  { id: '77770001-0005-4000-8000-000000000005', name: 'Diana Frost',      email: 'diana@frostinteriors.com',    phone: '(917) 555-0266', company: 'Frost Interiors',        source: 'event',          status: 'new',  notes: 'Met at the NYC Design Week mixer. Portfolio website for her interior design firm.',                  assigned_to: null, member_ids: [],         contact_id: 'b2b2b2b2-0013-4000-8000-000000000013', created_at: daysAgo(3),  updated_at: daysAgo(3) },
  { id: '77770001-0006-4000-8000-000000000006', name: 'Kevin Park',       email: 'kevin@greenleafnursery.com',  phone: '(360) 555-0344', company: 'Greenleaf Nursery',      source: 'referral',       status: 'contacted',  notes: 'Referred by Tom at Peak Outdoor. E-commerce site for plants and garden supplies.',                   assigned_to: TM4, member_ids: [TM4],      contact_id: 'b2b2b2b2-0014-4000-8000-000000000014', created_at: daysAgo(12), updated_at: daysAgo(6) },
  { id: '77770001-0007-4000-8000-000000000007', name: 'Amanda Chen',      email: 'achen@brightwaveai.com',      phone: '(650) 555-0122', company: 'BrightWave AI',          source: 'website',        status: 'qualified',  notes: 'AI startup. Needs full brand + website before their demo day in May.',                               assigned_to: TM1, member_ids: [TM1],      contact_id: 'b2b2b2b2-0015-4000-8000-000000000015', created_at: daysAgo(10), updated_at: daysAgo(2) },
  { id: '77770001-0008-4000-8000-000000000008', name: 'Robert Simmons',   email: 'rob@heartlandbrewing.com',    phone: '(614) 555-0289', company: 'Heartland Brewing Co.',  source: 'social',         status: 'lost',  notes: 'Was interested in a website redesign but went with a cheaper local agency.',                         assigned_to: TM2, member_ids: [TM2],      contact_id: 'b2b2b2b2-0016-4000-8000-000000000016', created_at: daysAgo(30), updated_at: daysAgo(15) },
  { id: '77770001-0009-4000-8000-000000000009', name: 'Patricia Vega',    email: 'patricia@vegadental.com',     phone: '(305) 555-0399', company: 'Vega Dental Group',      source: 'referral',       status: 'contacted',  notes: 'Referred by Nathan Cross. Dental practice needing patient-facing website + online booking system.',  assigned_to: TM3, member_ids: [TM3, TM1], contact_id: 'b2b2b2b2-0017-4000-8000-000000000017', created_at: daysAgo(8),  updated_at: daysAgo(2) },
  { id: '77770001-0010-4000-8000-000000000010', name: 'Derek Holt',       email: 'derek@holtconstruction.com',  phone: '(404) 555-0512', company: 'Holt Construction',      source: 'website',        status: 'qualified',  notes: 'Filled out inquiry form. Wants project showcase site with before/after galleries + lead gen forms.', assigned_to: TM2, member_ids: [TM2, TM4], contact_id: 'b2b2b2b2-0018-4000-8000-000000000018', created_at: daysAgo(6),  updated_at: daysAgo(1) },
  { id: '77770001-0011-4000-8000-000000000011', name: 'Mei-Lin Chang',    email: 'meiling@savorstreet.co',      phone: '(212) 555-0678', company: 'Savor Street Food Hall',  source: 'event',          status: 'new',     notes: 'Met at NYC food & bev networking event. Multi-vendor food hall opening in Tribeca. Needs full digital presence — website, vendor portal, social launch.', assigned_to: null, member_ids: [], contact_id: 'b2b2b2b2-0019-4000-8000-000000000019', created_at: daysAgo(2), updated_at: daysAgo(1) },
  { id: '77770001-0012-4000-8000-000000000012', name: 'Tom Nguyen',       email: 'tom.nguyen@peakoutdoors.com', phone: '(503) 555-0219', company: 'Peak Outdoor Co.',        source: 'referral',       status: 'won',  notes: 'Follow-up from the completed Shopify project. Wants ongoing SEO + content retainer.',                assigned_to: TM2, member_ids: [TM2],      contact_id: 'b2b2b2b2-0005-4000-8000-000000000005', created_at: daysAgo(28), updated_at: daysAgo(20) },
];

// ---------------------------------------------------------------------------
// 7. TEAM ACTIVITY (what people did; agents log to demoAgentActivity)
// ---------------------------------------------------------------------------
const P_CREST = 'c3c3c3c3-0001-4000-8000-000000000001';
const P_BLOOM = 'c3c3c3c3-0002-4000-8000-000000000002';
const P_NEO = 'c3c3c3c3-0003-4000-8000-000000000003';
const P_SOLSTICE = 'c3c3c3c3-0004-4000-8000-000000000004';
const P_PEAK = 'c3c3c3c3-0005-4000-8000-000000000005';
const P_URBAN = 'c3c3c3c3-0006-4000-8000-000000000006';

const teamActivity = (
  n: number, type: string, entityType: string, entityId: string, projectId: string | null,
  userId: string, description: string, metadata: Record<string, unknown>, createdAt: string,
): TeamActivity => ({
  id: `99990001-${String(n).padStart(4, '0')}-4000-8000-${String(n).padStart(12, '0')}`,
  type, entity_type: entityType, entity_id: entityId, project_id: projectId, user_id: userId,
  description, metadata, source: 'app', created_at: createdAt, updated_at: createdAt,
});

const task = (id: number, title: string) => ({ task_id: `e5e5e5e5-${String(id).padStart(4, '0')}-4000-8000-${String(id).padStart(12, '0')}`, task_title: title });
const taskId = (id: number) => task(id, '').task_id;

export const demoActivities: TeamActivity[] = [
  teamActivity(1, 'task.completed', 'task', taskId(1), P_CREST, TM1, 'Completed task "Discovery & brand audit"', task(1, 'Discovery & brand audit'), daysAgo(20)),
  teamActivity(2, 'task.completed', 'task', taskId(2), P_CREST, TM3, 'Completed task "Logo concepts — round 1"', task(2, 'Logo concepts — round 1'), daysAgo(14)),
  teamActivity(3, 'project.status', 'project', P_PEAK, P_PEAK, TM3, 'Marked project "Peak Outdoor Shopify Migration" completed', { project_name: 'Peak Outdoor Shopify Migration' }, daysAgo(34)),
  teamActivity(4, 'task.created', 'task', taskId(10), P_BLOOM, TM1, 'Created task "Auth & onboarding screens"', task(10, 'Auth & onboarding screens'), daysAgo(10)),
  teamActivity(5, 'comment.added', 'comment', 'aabbccdd-0010-4000-8000-000000000010', P_NEO, TM2, 'Commented on "Homepage & landing page design"', { ...task(15, 'Homepage & landing page design'), preview: 'Hero copy is in, waiting on the client photo shoot.' }, daysAgo(3)),
  teamActivity(6, 'task.moved', 'task', taskId(9), P_BLOOM, TM3, 'Moved task "UI kit & design system" to In review', task(9, 'UI kit & design system'), daysAgo(1)),
  teamActivity(7, 'task.completed', 'task', taskId(8), P_BLOOM, TM1, 'Completed task "User flow & IA mapping"', task(8, 'User flow & IA mapping'), daysAgo(7)),
  teamActivity(8, 'task.completed', 'task', taskId(14), P_NEO, TM2, 'Completed task "Content strategy & copywriting"', task(14, 'Content strategy & copywriting'), daysAgo(12)),
  teamActivity(9, 'member.added', 'member', TM4, P_SOLSTICE, TM1, 'Added Jake Thompson to project "Solstice Realty Platform"', { member_id: TM4, project_name: 'Solstice Realty Platform' }, daysAgo(45)),
  teamActivity(10, 'task.created', 'task', taskId(19), P_SOLSTICE, TM1, 'Created task "IDX/MLS integration research"', task(19, 'IDX/MLS integration research'), daysAgo(5)),
  teamActivity(11, 'comment.added', 'comment', 'aabbccdd-0013-4000-8000-000000000013', P_SOLSTICE, TM1, 'Commented on "IDX/MLS integration research"', { ...task(19, 'IDX/MLS integration research'), preview: 'Spark API looks like the cleanest fit.' }, hoursAgo(6)),
  teamActivity(12, 'task.completed', 'task', taskId(24), P_PEAK, TM4, 'Completed task "Shopify Plus theme development"', task(24, 'Shopify Plus theme development'), daysAgo(50)),
  teamActivity(13, 'time.logged', 'time_entry', 'f7f7f7f7-0001-4000-8000-000000000001', P_CREST, TM3, 'Logged 2h 30m', { member_id: TM3, hours: 2.5, note: 'Typography pairing options', project_name: 'Crest Financial Rebrand' }, hoursAgo(20)),
  teamActivity(14, 'invoice.sent', 'invoice', 'f8f8f8f8-0002-4000-8000-000000000002', P_CREST, TM1, 'Sent invoice INV-008', { invoice_number: 'INV-008' }, daysAgo(20)),
  teamActivity(15, 'task.assigned', 'task', taskId(3), P_CREST, TM1, 'Assigned Emily Rodriguez to task "Brand guidelines document"', { ...task(3, 'Brand guidelines document'), member_id: TM3 }, daysAgo(9)),
  teamActivity(16, 'subtask.completed', 'subtask', 'abab0003-0002-4000-8000-000000000002', P_CREST, TM3, 'Checked off "Select brand typefaces (heading + body)" on "Brand guidelines document"', task(3, 'Brand guidelines document'), daysAgo(2)),
  teamActivity(17, 'comment.added', 'comment', 'aabbccdd-0003-4000-8000-000000000003', P_CREST, TM1, 'Commented on "Brand guidelines document"', { ...task(3, 'Brand guidelines document'), preview: 'Love the Fraunces pairing.' }, daysAgo(1)),
  teamActivity(18, 'file.uploaded', 'file', 'f9f9f9f9-0001-4000-8000-000000000001', P_CREST, TM3, 'Uploaded "crest-logo-v3.pdf"', { file_name: 'crest-logo-v3.pdf', entity_type: 'project', entity_id: P_CREST }, daysAgo(4)),
  teamActivity(19, 'task.created', 'task', taskId(20), P_SOLSTICE, TM1, 'Created task "Property search UI"', task(20, 'Property search UI'), daysAgo(9)),
  teamActivity(20, 'project.status', 'project', P_URBAN, P_URBAN, TM1, 'Archived project "UrbanPulse Brand Package"', { project_name: 'UrbanPulse Brand Package' }, daysAgo(80)),
  teamActivity(21, 'comment.added', 'comment', 'aabbccdd-0007-4000-8000-000000000007', P_BLOOM, TM1, 'Commented on "UI kit & design system"', { ...task(9, 'UI kit & design system'), preview: 'Tokens look good, ship it.' }, hoursAgo(12)),
  teamActivity(22, 'portal_update.posted', 'portal_update', 'fafafafa-0001-4000-8000-000000000001', P_CREST, TM1, 'Posted portal update "Logo direction locked"', {}, daysAgo(8)),
];

// ---------------------------------------------------------------------------
// 8. Empty arrays for lead sub-entities (no seed data for these)
// ---------------------------------------------------------------------------
export const demoLeadInteractions: LeadInteraction[] = [
  // Nathan Cross (qualified)
  { id: 'li-0001-4000-8000-000000000001', lead_id: '77770001-0001-4000-8000-000000000001', type: 'call',      title: 'Intro call with Nathan',                description: 'David Lawson connected us. Nathan wants a modern, professional website for his law firm. Current site is 8 years old. He values clean design and fast load times.',  occurred_at: daysAgo(24), scheduled_at: null, completed: true, created_at: daysAgo(24), updated_at: daysAgo(24) },
  { id: 'li-0002-4000-8000-000000000002', lead_id: '77770001-0001-4000-8000-000000000001', type: 'email',     title: 'Sent portfolio & case studies',          description: 'Shared our legal/professional services portfolio — Crest Financial as a reference. Nathan replied saying he\'s impressed.',                                          occurred_at: daysAgo(22), scheduled_at: null, completed: true, created_at: daysAgo(22), updated_at: daysAgo(22) },
  { id: 'li-0003-4000-8000-000000000003', lead_id: '77770001-0001-4000-8000-000000000001', type: 'meeting',   title: 'Discovery meeting — scope review',       description: 'Walked through his current site, discussed pain points. He wants 8 pages, blog, attorney profiles, and a client portal. Budget is $18K.',                           occurred_at: daysAgo(18), scheduled_at: null, completed: true, created_at: daysAgo(18), updated_at: daysAgo(18) },
  { id: 'li-0004-4000-8000-000000000004', lead_id: '77770001-0001-4000-8000-000000000001', type: 'note',      title: 'Internal: proposal prep notes',          description: 'Nathan is a strong lead — clear budget, quick decision maker, and David vouched for us. Let\'s prioritize this one.',                                               occurred_at: daysAgo(10), scheduled_at: null, completed: true, created_at: daysAgo(10), updated_at: daysAgo(10) },
  { id: 'li-0005-4000-8000-000000000005', lead_id: '77770001-0001-4000-8000-000000000001', type: 'follow_up', title: 'Follow up on proposal',                  description: 'Need to send the proposal and check in early next week.',                                                                                                          occurred_at: daysAgo(3),  scheduled_at: daysAgo(-3), completed: false, created_at: daysAgo(3), updated_at: daysAgo(3) },

  // Yuki Tanaka (proposal)
  { id: 'li-0006-4000-8000-000000000006', lead_id: '77770001-0002-4000-8000-000000000002', type: 'email',     title: 'Inbound form submission',                description: 'Yuki filled out our website contact form. She\'s building a fitness app and needs branding + landing page. Sounds excited about the project.',                       occurred_at: daysAgo(19), scheduled_at: null, completed: true, created_at: daysAgo(19), updated_at: daysAgo(19) },
  { id: 'li-0007-4000-8000-000000000007', lead_id: '77770001-0002-4000-8000-000000000002', type: 'call',      title: 'Discovery call',                         description: 'Great call with Yuki. She\'s a former personal trainer launching Kaizen Fitness — an app for personalized workout plans. Needs logo, brand identity, and a landing page to launch with. Budget ~$25K.', occurred_at: daysAgo(17), scheduled_at: null, completed: true, created_at: daysAgo(17), updated_at: daysAgo(17) },
  { id: 'li-0008-4000-8000-000000000008', lead_id: '77770001-0002-4000-8000-000000000002', type: 'meeting',   title: 'Brand vision workshop',                  description: 'Ran a mini brand workshop over Zoom. Yuki wants a bold, energetic brand — think neon green + dark backgrounds. She shared a mood board with references from Nike Training and Calm.', occurred_at: daysAgo(12), scheduled_at: null, completed: true, created_at: daysAgo(12), updated_at: daysAgo(12) },
  { id: 'li-0009-4000-8000-000000000009', lead_id: '77770001-0002-4000-8000-000000000002', type: 'email',     title: 'Proposal sent',                          description: 'Sent the full proposal — Brand Identity ($12K) + Landing Page ($13K). Total $25K with 50% upfront. Timeline: 8 weeks.',                                             occurred_at: daysAgo(7),  scheduled_at: null, completed: true, created_at: daysAgo(7), updated_at: daysAgo(7) },
  { id: 'li-0010-4000-8000-000000000010', lead_id: '77770001-0002-4000-8000-000000000002', type: 'follow_up', title: 'Check in on proposal decision',           description: 'Yuki said she\'d review over the weekend. Follow up Monday.',                                                                                                      occurred_at: daysAgo(4),  scheduled_at: daysAgo(-1), completed: false, created_at: daysAgo(4), updated_at: daysAgo(4) },

  // Olivia Grant (contacted)
  { id: 'li-0011-4000-8000-000000000011', lead_id: '77770001-0003-4000-8000-000000000003', type: 'note',      title: 'Instagram DM conversation',              description: 'Olivia reached out via our Instagram. She owns Sunnyside Cafe in Portland and wants a simple site with menu, hours, and online ordering through Square.',            occurred_at: daysAgo(14), scheduled_at: null, completed: true, created_at: daysAgo(14), updated_at: daysAgo(14) },
  { id: 'li-0012-4000-8000-000000000012', lead_id: '77770001-0003-4000-8000-000000000003', type: 'call',      title: 'Quick intro call',                       description: 'Short 15-minute call. She has a $5K budget and needs it done in 4 weeks for their spring menu launch. Straightforward project.',                                    occurred_at: daysAgo(10), scheduled_at: null, completed: true, created_at: daysAgo(10), updated_at: daysAgo(10) },
  { id: 'li-0013-4000-8000-000000000013', lead_id: '77770001-0003-4000-8000-000000000003', type: 'follow_up', title: 'Send quote for simple site',              description: 'Put together a quick quote for the 4-page site + Square integration.',                                                                                             occurred_at: daysAgo(8),  scheduled_at: daysAgo(-2), completed: false, created_at: daysAgo(8), updated_at: daysAgo(8) },

  // Kevin Park (contacted)
  { id: 'li-0014-4000-8000-000000000014', lead_id: '77770001-0006-4000-8000-000000000006', type: 'call',      title: 'Intro call — referred by Tom Nguyen',    description: 'Tom from Peak Outdoor connected us. Kevin wants to sell plants + garden supplies online. Currently no web presence at all.',                                         occurred_at: daysAgo(11), scheduled_at: null, completed: true, created_at: daysAgo(11), updated_at: daysAgo(11) },
  { id: 'li-0015-4000-8000-000000000015', lead_id: '77770001-0006-4000-8000-000000000006', type: 'email',     title: 'Sent Shopify examples',                  description: 'Shared three Shopify e-commerce examples similar to his niche. He liked the clean greenhouse nursery one.',                                                          occurred_at: daysAgo(8),  scheduled_at: null, completed: true, created_at: daysAgo(8), updated_at: daysAgo(8) },
  { id: 'li-0016-4000-8000-000000000016', lead_id: '77770001-0006-4000-8000-000000000006', type: 'follow_up', title: 'Schedule scope call',                     description: 'Kevin wants to chat more about inventory management. Need to set up a deeper scope call this week.',                                                                occurred_at: daysAgo(6),  scheduled_at: daysAgo(-1), completed: false, created_at: daysAgo(6), updated_at: daysAgo(6) },

  // Amanda Chen (qualified)
  { id: 'li-0017-4000-8000-000000000017', lead_id: '77770001-0007-4000-8000-000000000007', type: 'email',     title: 'Inbound — website form',                 description: 'Amanda filled out our form requesting branding + website for BrightWave AI. They\'re pre-Series A and have a demo day in May.',                                     occurred_at: daysAgo(9),  scheduled_at: null, completed: true, created_at: daysAgo(9), updated_at: daysAgo(9) },
  { id: 'li-0018-4000-8000-000000000018', lead_id: '77770001-0007-4000-8000-000000000007', type: 'call',      title: 'Discovery call with Amanda',              description: 'Impressive founder. BrightWave does AI-powered customer insights for e-commerce. They need brand identity, website, and pitch deck design before their May 15 demo day. Budget is $45K — very serious.', occurred_at: daysAgo(7), scheduled_at: null, completed: true, created_at: daysAgo(7), updated_at: daysAgo(7) },
  { id: 'li-0019-4000-8000-000000000019', lead_id: '77770001-0007-4000-8000-000000000007', type: 'meeting',   title: 'Team intro + scope workshop',            description: 'Brought Sarah and Jake into a workshop with Amanda\'s team. Mapped out deliverables: logo + brand guide, 6-page website, investor pitch deck. Timeline is tight — 10 weeks.', occurred_at: daysAgo(4), scheduled_at: null, completed: true, created_at: daysAgo(4), updated_at: daysAgo(4) },
  { id: 'li-0020-4000-8000-000000000020', lead_id: '77770001-0007-4000-8000-000000000007', type: 'note',      title: 'Internal: high-priority prospect',        description: 'This is our biggest pipeline opportunity right now. Amanda is decisive and well-funded. Let\'s fast-track the proposal.',                                            occurred_at: daysAgo(2),  scheduled_at: null, completed: true, created_at: daysAgo(2), updated_at: daysAgo(2) },
  { id: 'li-0021-4000-8000-000000000021', lead_id: '77770001-0007-4000-8000-000000000007', type: 'follow_up', title: 'Send proposal by end of week',            description: 'Proposal is 90% done. Need to finalize the timeline and send by Friday.',                                                                                          occurred_at: daysAgo(1),  scheduled_at: daysAgo(-2), completed: false, created_at: daysAgo(1), updated_at: daysAgo(1) },

  // Robert Simmons (lost)
  { id: 'li-0022-4000-8000-000000000022', lead_id: '77770001-0008-4000-8000-000000000008', type: 'email',     title: 'Initial outreach',                       description: 'Robert DM\'d us on Twitter about a taproom website redesign. Sent him our craft beverage portfolio.',                                                               occurred_at: daysAgo(28), scheduled_at: null, completed: true, created_at: daysAgo(28), updated_at: daysAgo(28) },
  { id: 'li-0023-4000-8000-000000000023', lead_id: '77770001-0008-4000-8000-000000000008', type: 'call',      title: 'Scope call',                              description: 'Nice guy but very price-sensitive. Wants a full site with events calendar, taproom menu, and online merch. Budget is only $15K.',                                    occurred_at: daysAgo(25), scheduled_at: null, completed: true, created_at: daysAgo(25), updated_at: daysAgo(25) },
  { id: 'li-0024-4000-8000-000000000024', lead_id: '77770001-0008-4000-8000-000000000008', type: 'email',     title: 'Sent proposal',                           description: 'Sent a scaled-back proposal at $15K. We made it work but margins are tight.',                                                                                      occurred_at: daysAgo(22), scheduled_at: null, completed: true, created_at: daysAgo(22), updated_at: daysAgo(22) },
  { id: 'li-0025-4000-8000-000000000025', lead_id: '77770001-0008-4000-8000-000000000008', type: 'email',     title: 'Robert chose another agency',             description: 'Robert emailed saying he found a local Columbus agency that can do it for $8K. Wished us well. No hard feelings — we were out of his range.',                        occurred_at: daysAgo(15), scheduled_at: null, completed: true, created_at: daysAgo(15), updated_at: daysAgo(15) },

  // Patricia Vega (contacted)
  { id: 'li-0026-4000-8000-000000000026', lead_id: '77770001-0009-4000-8000-000000000009', type: 'call',      title: 'Intro call — referred by Nathan Cross',  description: 'Nathan connected us with Patricia. She runs a dental group in Miami and needs a patient-facing website with online booking. She\'s comparing 3 agencies.',           occurred_at: daysAgo(7),  scheduled_at: null, completed: true, created_at: daysAgo(7), updated_at: daysAgo(7) },
  { id: 'li-0027-4000-8000-000000000027', lead_id: '77770001-0009-4000-8000-000000000009', type: 'email',     title: 'Sent healthcare portfolio',               description: 'Shared our Bloomwell case study and two other healthcare projects. Patricia was impressed with the HIPAA-awareness.',                                                occurred_at: daysAgo(5),  scheduled_at: null, completed: true, created_at: daysAgo(5), updated_at: daysAgo(5) },
  { id: 'li-0028-4000-8000-000000000028', lead_id: '77770001-0009-4000-8000-000000000009', type: 'follow_up', title: 'Schedule discovery meeting',               description: 'Patricia wants to loop in her office manager for a deeper requirements discussion.',                                                                                occurred_at: daysAgo(2),  scheduled_at: daysAgo(-4), completed: false, created_at: daysAgo(2), updated_at: daysAgo(2) },

  // Derek Holt (qualified)
  { id: 'li-0029-4000-8000-000000000029', lead_id: '77770001-0010-4000-8000-000000000010', type: 'email',     title: 'Inbound inquiry — website form',          description: 'Derek found us through Google. He runs a construction company in Atlanta and wants a project showcase site with before/after galleries.',                            occurred_at: daysAgo(5),  scheduled_at: null, completed: true, created_at: daysAgo(5), updated_at: daysAgo(5) },
  { id: 'li-0030-4000-8000-000000000030', lead_id: '77770001-0010-4000-8000-000000000010', type: 'call',      title: 'Discovery call with Derek',               description: 'Great call. Holt Construction does residential and commercial builds. He wants a 10-page site with project galleries, team page, and lead gen forms. Budget is $22K, timeline 6-8 weeks.', occurred_at: daysAgo(3), scheduled_at: null, completed: true, created_at: daysAgo(3), updated_at: daysAgo(3) },
  { id: 'li-0031-4000-8000-000000000031', lead_id: '77770001-0010-4000-8000-000000000010', type: 'note',      title: 'Internal: solid mid-range prospect',      description: 'Derek is practical and knows what he wants. Not flashy but a clean project with good margins. Marcus is taking point.',                                              occurred_at: daysAgo(1),  scheduled_at: null, completed: true, created_at: daysAgo(1), updated_at: daysAgo(1) },

  // Tom Nguyen retainer (won)
  { id: 'li-0032-4000-8000-000000000032', lead_id: '77770001-0012-4000-8000-000000000012', type: 'call',      title: 'Retainer discussion',                     description: 'Tom reached out about ongoing SEO + content work after the Shopify project. He\'s happy with our work and wants to keep the momentum.',                              occurred_at: daysAgo(27), scheduled_at: null, completed: true, created_at: daysAgo(27), updated_at: daysAgo(27) },
  { id: 'li-0033-4000-8000-000000000033', lead_id: '77770001-0012-4000-8000-000000000012', type: 'email',     title: 'Retainer proposal sent',                  description: 'Sent a monthly retainer proposal: $2,500/mo for SEO audits, 4 blog posts, and monthly reporting.',                                                                  occurred_at: daysAgo(24), scheduled_at: null, completed: true, created_at: daysAgo(24), updated_at: daysAgo(24) },
  { id: 'li-0034-4000-8000-000000000034', lead_id: '77770001-0012-4000-8000-000000000012', type: 'email',     title: 'Retainer accepted!',                      description: 'Tom signed the retainer. Starting March 1. This is a great recurring revenue add.',                                                                                  occurred_at: daysAgo(20), scheduled_at: null, completed: true, created_at: daysAgo(20), updated_at: daysAgo(20) },
];

export const demoLeadProposals: LeadProposal[] = [
  // Nathan Cross — proposal in draft
  { id: 'lp-0001-4000-8000-000000000001', lead_id: '77770001-0001-4000-8000-000000000001', title: 'Cross Legal Group — Website Redesign',             description: '8-page professional website with attorney profiles, blog, client portal, and contact forms. Built on Next.js with Sanity CMS.',                                 estimated_value: 18000, status: 'draft',    sent_at: null,       created_at: daysAgo(8),  updated_at: daysAgo(3) },

  // Yuki Tanaka — proposal sent
  { id: 'lp-0002-4000-8000-000000000002', lead_id: '77770001-0002-4000-8000-000000000002', title: 'Kaizen Fitness — Brand Identity + Landing Page',    description: 'Full brand identity package (logo, colors, typography, brand guide) plus a high-converting landing page with app waitlist signup. Phase 1 of 2.',                    estimated_value: 25000, status: 'sent',     sent_at: daysAgo(7), created_at: daysAgo(9),  updated_at: daysAgo(7) },

  // Amanda Chen — drafting
  { id: 'lp-0003-4000-8000-000000000003', lead_id: '77770001-0007-4000-8000-000000000007', title: 'BrightWave AI — Brand + Website + Pitch Deck',      description: 'Complete brand identity, 6-page marketing website, and investor pitch deck. Tight timeline — must be ready for May 15 demo day.',                                   estimated_value: 45000, status: 'draft',    sent_at: null,       created_at: daysAgo(2),  updated_at: daysAgo(1) },

  // Robert Simmons — rejected
  { id: 'lp-0004-4000-8000-000000000004', lead_id: '77770001-0008-4000-8000-000000000008', title: 'Heartland Brewing — Website Redesign',              description: 'Scaled-back redesign with events calendar, taproom menu, and merch shop. Built on WordPress for easier self-management.',                                           estimated_value: 15000, status: 'rejected', sent_at: daysAgo(22), created_at: daysAgo(23), updated_at: daysAgo(15) },

  // Tom Nguyen retainer — accepted
  { id: 'lp-0005-4000-8000-000000000005', lead_id: '77770001-0012-4000-8000-000000000012', title: 'Peak Outdoor — Monthly SEO + Content Retainer',     description: 'Ongoing monthly retainer: technical SEO audits, 4 blog posts per month, keyword research, and monthly analytics reporting.',                                        estimated_value: 8500,  status: 'accepted', sent_at: daysAgo(24), created_at: daysAgo(25), updated_at: daysAgo(20) },

  // Olivia Grant — small proposal draft
  { id: 'lp-0006-4000-8000-000000000006', lead_id: '77770001-0003-4000-8000-000000000003', title: 'Sunnyside Cafe — Simple Website + Online Ordering', description: '4-page cafe website with menu, hours/location, about story, and Square Online ordering integration.',                                                                estimated_value: 5000,  status: 'draft',    sent_at: null,       created_at: daysAgo(6),  updated_at: daysAgo(6) },
];

export const demoLeadFields: LeadField[] = [
  // Nathan Cross fields
  { id: 'lf-0001-4000-8000-000000000001', lead_id: '77770001-0001-4000-8000-000000000001', field_key: 'website',             value: 'https://crosslegalgroup.com',                                  created_at: daysAgo(24), updated_at: daysAgo(24) },
  { id: 'lf-0002-4000-8000-000000000002', lead_id: '77770001-0001-4000-8000-000000000001', field_key: 'industry',            value: 'Legal',                                                        created_at: daysAgo(24), updated_at: daysAgo(24) },
  { id: 'lf-0003-4000-8000-000000000003', lead_id: '77770001-0001-4000-8000-000000000001', field_key: 'product_service',     value: 'Corporate law & estate planning',                               created_at: daysAgo(24), updated_at: daysAgo(24) },
  { id: 'lf-0004-4000-8000-000000000004', lead_id: '77770001-0001-4000-8000-000000000001', field_key: 'location',            value: 'Washington, DC',                                               created_at: daysAgo(24), updated_at: daysAgo(24) },
  { id: 'lf-0005-4000-8000-000000000005', lead_id: '77770001-0001-4000-8000-000000000001', field_key: 'services_interested', value: 'Web Design,Web Dev',                                           created_at: daysAgo(18), updated_at: daysAgo(18) },
  { id: 'lf-0006-4000-8000-000000000006', lead_id: '77770001-0001-4000-8000-000000000001', field_key: 'budget_range',        value: '$15K-$50K',                                                    created_at: daysAgo(18), updated_at: daysAgo(18) },
  { id: 'lf-0007-4000-8000-000000000007', lead_id: '77770001-0001-4000-8000-000000000001', field_key: 'timeline',            value: '1-3 Months',                                                   created_at: daysAgo(18), updated_at: daysAgo(18) },
  { id: 'lf-0008-4000-8000-000000000008', lead_id: '77770001-0001-4000-8000-000000000001', field_key: 'referred_by',         value: 'David Lawson (Crest Financial)',                                created_at: daysAgo(24), updated_at: daysAgo(24) },
  { id: 'lf-0009-4000-8000-000000000009', lead_id: '77770001-0001-4000-8000-000000000001', field_key: 'priority',            value: 'Hot',                                                          created_at: daysAgo(10), updated_at: daysAgo(10) },
  { id: 'lf-0010-4000-8000-000000000010', lead_id: '77770001-0001-4000-8000-000000000001', field_key: 'pros',                value: 'Clear Vision,Good Budget,Quick Decision Maker',                created_at: daysAgo(10), updated_at: daysAgo(10) },
  { id: 'lf-0011-4000-8000-000000000011', lead_id: '77770001-0001-4000-8000-000000000001', field_key: 'goals',               value: 'Modernize their online presence to attract younger corporate clients and improve attorney recruitment.', created_at: daysAgo(18), updated_at: daysAgo(18) },

  // Yuki Tanaka fields
  { id: 'lf-0012-4000-8000-000000000012', lead_id: '77770001-0002-4000-8000-000000000002', field_key: 'website',             value: 'https://kaizenfit.com (placeholder)',                           created_at: daysAgo(17), updated_at: daysAgo(17) },
  { id: 'lf-0013-4000-8000-000000000013', lead_id: '77770001-0002-4000-8000-000000000002', field_key: 'industry',            value: 'Fitness/Wellness',                                             created_at: daysAgo(17), updated_at: daysAgo(17) },
  { id: 'lf-0014-4000-8000-000000000014', lead_id: '77770001-0002-4000-8000-000000000002', field_key: 'product_service',     value: 'Personalized AI workout plans',                                created_at: daysAgo(17), updated_at: daysAgo(17) },
  { id: 'lf-0015-4000-8000-000000000015', lead_id: '77770001-0002-4000-8000-000000000002', field_key: 'location',            value: 'Honolulu, HI',                                                 created_at: daysAgo(17), updated_at: daysAgo(17) },
  { id: 'lf-0016-4000-8000-000000000016', lead_id: '77770001-0002-4000-8000-000000000002', field_key: 'services_interested', value: 'Branding,Web Design,Web Dev',                                  created_at: daysAgo(12), updated_at: daysAgo(12) },
  { id: 'lf-0017-4000-8000-000000000017', lead_id: '77770001-0002-4000-8000-000000000002', field_key: 'budget_range',        value: '$15K-$50K',                                                    created_at: daysAgo(12), updated_at: daysAgo(12) },
  { id: 'lf-0018-4000-8000-000000000018', lead_id: '77770001-0002-4000-8000-000000000002', field_key: 'timeline',            value: '1-3 Months',                                                   created_at: daysAgo(12), updated_at: daysAgo(12) },
  { id: 'lf-0019-4000-8000-000000000019', lead_id: '77770001-0002-4000-8000-000000000002', field_key: 'priority',            value: 'Hot',                                                          created_at: daysAgo(7),  updated_at: daysAgo(7) },
  { id: 'lf-0020-4000-8000-000000000020', lead_id: '77770001-0002-4000-8000-000000000002', field_key: 'pros',                value: 'Exciting Brand,Clear Vision,Good Budget,Growth Trajectory',    created_at: daysAgo(7),  updated_at: daysAgo(7) },
  { id: 'lf-0021-4000-8000-000000000021', lead_id: '77770001-0002-4000-8000-000000000002', field_key: 'goals',               value: 'Launch the Kaizen Fitness brand with a strong visual identity. Build a landing page to capture early signups before the app goes live in Q3.', created_at: daysAgo(12), updated_at: daysAgo(12) },
  { id: 'lf-0022-4000-8000-000000000022', lead_id: '77770001-0002-4000-8000-000000000002', field_key: 'pain_points',         value: 'No brand identity yet — just a name. Needs everything from scratch. Tight timeline for app store launch.', created_at: daysAgo(12), updated_at: daysAgo(12) },

  // Amanda Chen fields
  { id: 'lf-0023-4000-8000-000000000023', lead_id: '77770001-0007-4000-8000-000000000007', field_key: 'website',             value: 'https://brightwaveai.com (coming soon)',                       created_at: daysAgo(7),  updated_at: daysAgo(7) },
  { id: 'lf-0024-4000-8000-000000000024', lead_id: '77770001-0007-4000-8000-000000000007', field_key: 'industry',            value: 'Tech',                                                         created_at: daysAgo(7),  updated_at: daysAgo(7) },
  { id: 'lf-0025-4000-8000-000000000025', lead_id: '77770001-0007-4000-8000-000000000007', field_key: 'product_service',     value: 'AI-powered customer insights for e-commerce',                  created_at: daysAgo(7),  updated_at: daysAgo(7) },
  { id: 'lf-0026-4000-8000-000000000026', lead_id: '77770001-0007-4000-8000-000000000007', field_key: 'location',            value: 'San Francisco, CA',                                            created_at: daysAgo(7),  updated_at: daysAgo(7) },
  { id: 'lf-0027-4000-8000-000000000027', lead_id: '77770001-0007-4000-8000-000000000007', field_key: 'services_interested', value: 'Branding,Web Design,Web Dev,Print Design',                    created_at: daysAgo(4),  updated_at: daysAgo(4) },
  { id: 'lf-0028-4000-8000-000000000028', lead_id: '77770001-0007-4000-8000-000000000007', field_key: 'budget_range',        value: '$15K-$50K',                                                    created_at: daysAgo(4),  updated_at: daysAgo(4) },
  { id: 'lf-0029-4000-8000-000000000029', lead_id: '77770001-0007-4000-8000-000000000007', field_key: 'timeline',            value: 'Immediate',                                                    created_at: daysAgo(4),  updated_at: daysAgo(4) },
  { id: 'lf-0030-4000-8000-000000000030', lead_id: '77770001-0007-4000-8000-000000000007', field_key: 'priority',            value: 'Hot',                                                          created_at: daysAgo(2),  updated_at: daysAgo(2) },
  { id: 'lf-0031-4000-8000-000000000031', lead_id: '77770001-0007-4000-8000-000000000007', field_key: 'pros',                value: 'Good Budget,Quick Decision Maker,Exciting Brand,Growth Trajectory', created_at: daysAgo(2), updated_at: daysAgo(2) },
  { id: 'lf-0032-4000-8000-000000000032', lead_id: '77770001-0007-4000-8000-000000000007', field_key: 'cons',                value: 'Difficult Timeline',                                           created_at: daysAgo(2),  updated_at: daysAgo(2) },
  { id: 'lf-0033-4000-8000-000000000033', lead_id: '77770001-0007-4000-8000-000000000007', field_key: 'goals',               value: 'Launch brand and website before May 15 demo day. Need to impress VCs and early adopters with a polished, credible web presence.', created_at: daysAgo(4), updated_at: daysAgo(4) },
  { id: 'lf-0034-4000-8000-000000000034', lead_id: '77770001-0007-4000-8000-000000000007', field_key: 'first_analysis',      value: 'Biggest pipeline opportunity right now. $45K budget, decisive founder, strong product. Only risk is the aggressive timeline — 10 weeks for brand + site + pitch deck. Will need all hands on deck.', created_at: daysAgo(2), updated_at: daysAgo(2) },

  // Derek Holt fields
  { id: 'lf-0035-4000-8000-000000000035', lead_id: '77770001-0010-4000-8000-000000000010', field_key: 'website',             value: 'https://holtconstruction.com (outdated)',                      created_at: daysAgo(3),  updated_at: daysAgo(3) },
  { id: 'lf-0036-4000-8000-000000000036', lead_id: '77770001-0010-4000-8000-000000000010', field_key: 'industry',            value: 'Construction',                                                 created_at: daysAgo(3),  updated_at: daysAgo(3) },
  { id: 'lf-0037-4000-8000-000000000037', lead_id: '77770001-0010-4000-8000-000000000010', field_key: 'product_service',     value: 'Residential & commercial construction',                        created_at: daysAgo(3),  updated_at: daysAgo(3) },
  { id: 'lf-0038-4000-8000-000000000038', lead_id: '77770001-0010-4000-8000-000000000010', field_key: 'location',            value: 'Atlanta, GA',                                                  created_at: daysAgo(3),  updated_at: daysAgo(3) },
  { id: 'lf-0039-4000-8000-000000000039', lead_id: '77770001-0010-4000-8000-000000000010', field_key: 'services_interested', value: 'Web Design,Web Dev,Photography',                               created_at: daysAgo(3),  updated_at: daysAgo(3) },
  { id: 'lf-0040-4000-8000-000000000040', lead_id: '77770001-0010-4000-8000-000000000010', field_key: 'budget_range',        value: '$15K-$50K',                                                    created_at: daysAgo(3),  updated_at: daysAgo(3) },
  { id: 'lf-0041-4000-8000-000000000041', lead_id: '77770001-0010-4000-8000-000000000010', field_key: 'timeline',            value: '1-3 Months',                                                   created_at: daysAgo(3),  updated_at: daysAgo(3) },
  { id: 'lf-0042-4000-8000-000000000042', lead_id: '77770001-0010-4000-8000-000000000010', field_key: 'priority',            value: 'Warm',                                                         created_at: daysAgo(1),  updated_at: daysAgo(1) },
  { id: 'lf-0043-4000-8000-000000000043', lead_id: '77770001-0010-4000-8000-000000000010', field_key: 'pros',                value: 'Clear Vision,Easy to Work With',                               created_at: daysAgo(1),  updated_at: daysAgo(1) },

  // Olivia Grant fields
  { id: 'lf-0044-4000-8000-000000000044', lead_id: '77770001-0003-4000-8000-000000000003', field_key: 'industry',            value: 'F&B',                                                          created_at: daysAgo(10), updated_at: daysAgo(10) },
  { id: 'lf-0045-4000-8000-000000000045', lead_id: '77770001-0003-4000-8000-000000000003', field_key: 'location',            value: 'Portland, OR',                                                 created_at: daysAgo(10), updated_at: daysAgo(10) },
  { id: 'lf-0046-4000-8000-000000000046', lead_id: '77770001-0003-4000-8000-000000000003', field_key: 'services_interested', value: 'Web Design,Web Dev',                                           created_at: daysAgo(10), updated_at: daysAgo(10) },
  { id: 'lf-0047-4000-8000-000000000047', lead_id: '77770001-0003-4000-8000-000000000003', field_key: 'budget_range',        value: '$1K-$5K',                                                      created_at: daysAgo(10), updated_at: daysAgo(10) },
  { id: 'lf-0048-4000-8000-000000000048', lead_id: '77770001-0003-4000-8000-000000000003', field_key: 'timeline',            value: 'Immediate',                                                    created_at: daysAgo(10), updated_at: daysAgo(10) },
  { id: 'lf-0049-4000-8000-000000000049', lead_id: '77770001-0003-4000-8000-000000000003', field_key: 'priority',            value: 'Warm',                                                         created_at: daysAgo(8),  updated_at: daysAgo(8) },

  // Kevin Park fields
  { id: 'lf-0050-4000-8000-000000000050', lead_id: '77770001-0006-4000-8000-000000000006', field_key: 'industry',            value: 'Retail',                                                       created_at: daysAgo(11), updated_at: daysAgo(11) },
  { id: 'lf-0051-4000-8000-000000000051', lead_id: '77770001-0006-4000-8000-000000000006', field_key: 'location',            value: 'Vancouver, WA',                                                created_at: daysAgo(11), updated_at: daysAgo(11) },
  { id: 'lf-0052-4000-8000-000000000052', lead_id: '77770001-0006-4000-8000-000000000006', field_key: 'services_interested', value: 'Web Design,Web Dev',                                           created_at: daysAgo(11), updated_at: daysAgo(11) },
  { id: 'lf-0053-4000-8000-000000000053', lead_id: '77770001-0006-4000-8000-000000000006', field_key: 'budget_range',        value: '$5K-$15K',                                                     created_at: daysAgo(11), updated_at: daysAgo(11) },
  { id: 'lf-0054-4000-8000-000000000054', lead_id: '77770001-0006-4000-8000-000000000006', field_key: 'referred_by',         value: 'Tom Nguyen (Peak Outdoor)',                                    created_at: daysAgo(11), updated_at: daysAgo(11) },
  { id: 'lf-0055-4000-8000-000000000055', lead_id: '77770001-0006-4000-8000-000000000006', field_key: 'priority',            value: 'Warm',                                                         created_at: daysAgo(6),  updated_at: daysAgo(6) },
];

export const demoLeadContacts: LeadContact[] = [
  // Nathan Cross → his contact record
  { id: 'lc-0001-4000-8000-000000000001', lead_id: '77770001-0001-4000-8000-000000000001', contact_id: 'b2b2b2b2-0009-4000-8000-000000000009', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(25), contact: contactRef('b2b2b2b2-0009-4000-8000-000000000009') },
  // Yuki Tanaka → her contact record
  { id: 'lc-0002-4000-8000-000000000002', lead_id: '77770001-0002-4000-8000-000000000002', contact_id: 'b2b2b2b2-0010-4000-8000-000000000010', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(20), contact: contactRef('b2b2b2b2-0010-4000-8000-000000000010') },
  // Olivia Grant
  { id: 'lc-0003-4000-8000-000000000003', lead_id: '77770001-0003-4000-8000-000000000003', contact_id: 'b2b2b2b2-0011-4000-8000-000000000011', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(15), contact: contactRef('b2b2b2b2-0011-4000-8000-000000000011') },
  // Marcus Lee
  { id: 'lc-0004-4000-8000-000000000004', lead_id: '77770001-0004-4000-8000-000000000004', contact_id: 'b2b2b2b2-0012-4000-8000-000000000012', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(5),  contact: contactRef('b2b2b2b2-0012-4000-8000-000000000012') },
  // Diana Frost
  { id: 'lc-0005-4000-8000-000000000005', lead_id: '77770001-0005-4000-8000-000000000005', contact_id: 'b2b2b2b2-0013-4000-8000-000000000013', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(3),  contact: contactRef('b2b2b2b2-0013-4000-8000-000000000013') },
  // Kevin Park
  { id: 'lc-0006-4000-8000-000000000006', lead_id: '77770001-0006-4000-8000-000000000006', contact_id: 'b2b2b2b2-0014-4000-8000-000000000014', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(12), contact: contactRef('b2b2b2b2-0014-4000-8000-000000000014') },
  // Amanda Chen
  { id: 'lc-0007-4000-8000-000000000007', lead_id: '77770001-0007-4000-8000-000000000007', contact_id: 'b2b2b2b2-0015-4000-8000-000000000015', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(10), contact: contactRef('b2b2b2b2-0015-4000-8000-000000000015') },
  // Robert Simmons
  { id: 'lc-0008-4000-8000-000000000008', lead_id: '77770001-0008-4000-8000-000000000008', contact_id: 'b2b2b2b2-0016-4000-8000-000000000016', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(30), contact: contactRef('b2b2b2b2-0016-4000-8000-000000000016') },
  // Patricia Vega
  { id: 'lc-0009-4000-8000-000000000009', lead_id: '77770001-0009-4000-8000-000000000009', contact_id: 'b2b2b2b2-0017-4000-8000-000000000017', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(8),  contact: contactRef('b2b2b2b2-0017-4000-8000-000000000017') },
  // Derek Holt
  { id: 'lc-0010-4000-8000-000000000010', lead_id: '77770001-0010-4000-8000-000000000010', contact_id: 'b2b2b2b2-0018-4000-8000-000000000018', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(6),  contact: contactRef('b2b2b2b2-0018-4000-8000-000000000018') },
  // Mei-Lin Chang
  { id: 'lc-0011-4000-8000-000000000011', lead_id: '77770001-0011-4000-8000-000000000011', contact_id: 'b2b2b2b2-0019-4000-8000-000000000019', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(2),  contact: contactRef('b2b2b2b2-0019-4000-8000-000000000019') },
  // Tom Nguyen retainer
  { id: 'lc-0012-4000-8000-000000000012', lead_id: '77770001-0012-4000-8000-000000000012', contact_id: 'b2b2b2b2-0005-4000-8000-000000000005', role: 'Client',            custom_role: null, is_primary_client: true,  created_at: daysAgo(28), contact: contactRef('b2b2b2b2-0005-4000-8000-000000000005') },
];

// ---------------------------------------------------------------------------
// PORTAL SETTINGS
// ---------------------------------------------------------------------------
export const demoPortalSettings: PortalSettings[] = [
  {
    id: 'ps-0001-4000-8000-000000000001',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    enabled: true,
    token: 'crest-financial-rebrand',
    pin: null,
    welcome_message: 'Welcome to the Crest Financial project portal! Here you can track our progress and download shared files.',
    logo_url: '',
    accent_color: DEFAULT_ITEM_COLOR,
    show_progress: true,
    show_files: true,
    show_hours: true,
    show_updates: true,
    show_credentials: false,
    show_invoices: true,
    section_order: [...DEFAULT_SECTION_ORDER],
    notification_thresholds: [50, 75, 90, 100],
    alert_mode: 'percentage',
    dollar_interval: null,
    require_alert_approval: true,
    rearm_thresholds_on_budget_change: false,
    created_at: daysAgo(10),
    updated_at: daysAgo(1),
  },
  {
    id: 'ps-0002-4000-8000-000000000002',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    enabled: true,
    token: 'bloomwell-health-app',
    pin: '1234',
    welcome_message: 'Welcome to the Bloomwell project hub! Track app development progress below.',
    logo_url: '',
    accent_color: '#EC4899',
    show_progress: true,
    show_files: true,
    show_hours: true,
    show_updates: true,
    show_credentials: false,
    show_invoices: true,
    section_order: [...DEFAULT_SECTION_ORDER],
    notification_thresholds: [50, 75, 90, 100],
    alert_mode: 'percentage',
    dollar_interval: null,
    require_alert_approval: true,
    rearm_thresholds_on_budget_change: false,
    created_at: daysAgo(8),
    updated_at: daysAgo(1),
  },
];

// ---------------------------------------------------------------------------
// PORTAL UPDATES
// ---------------------------------------------------------------------------
export const demoPortalUpdates: PortalUpdate[] = [
  {
    id: 'pu-0001-4000-8000-000000000001',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    title: 'Brand strategy finalized',
    content: 'We\'ve completed the brand strategy phase. The positioning statement, tone of voice, and audience personas are locked in. Moving on to visual identity exploration.',
    update_type: 'milestone',
    author_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    pinned: false,
    created_at: daysAgo(14),
    updated_at: daysAgo(14),
  },
  {
    id: 'pu-0002-4000-8000-000000000002',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    title: 'Logo concepts ready for review',
    content: 'Three logo directions have been uploaded to the portal files section. Please review and share your feedback by end of week.',
    update_type: 'deliverable',
    author_id: 'a1a1a1a1-0002-4000-8000-000000000002',
    pinned: false,
    created_at: daysAgo(7),
    updated_at: daysAgo(7),
  },
  {
    id: 'pu-0003-4000-8000-000000000003',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    title: 'Website wireframes in progress',
    content: 'The team has started on homepage and key landing page wireframes. Expect a first draft next week.',
    update_type: 'general',
    author_id: 'a1a1a1a1-0003-4000-8000-000000000003',
    pinned: false,
    created_at: daysAgo(3),
    updated_at: daysAgo(3),
  },
  {
    id: 'pu-0004-4000-8000-000000000004',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    title: 'Client feedback incorporated',
    content: 'We\'ve incorporated your feedback on the color palette. The revised brand guidelines PDF has been uploaded.',
    update_type: 'note',
    author_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    pinned: false,
    created_at: daysAgo(1),
    updated_at: daysAgo(1),
  },
];

// ---------------------------------------------------------------------------
// PORTAL UPDATE ATTACHMENTS
// ---------------------------------------------------------------------------
export const demoPortalUpdateAttachments: PortalUpdateAttachment[] = [
  {
    id: 'pua-0001-4000-8000-000000000001',
    update_id: 'pu-0002-4000-8000-000000000002', // Logo concepts
    name: 'logo-concept-A.png',
    file_url: '#',
    file_size: 540000,
    mime_type: 'image/png',
    uploaded_by: 'a1a1a1a1-0002-4000-8000-000000000002',
    created_at: daysAgo(7),
    updated_at: daysAgo(7),
  },
  {
    id: 'pua-0002-4000-8000-000000000002',
    update_id: 'pu-0002-4000-8000-000000000002', // Logo concepts
    name: 'logo-concept-B.png',
    file_url: '#',
    file_size: 620000,
    mime_type: 'image/png',
    uploaded_by: 'a1a1a1a1-0002-4000-8000-000000000002',
    created_at: daysAgo(7),
    updated_at: daysAgo(7),
  },
  {
    id: 'pua-0003-4000-8000-000000000003',
    update_id: 'pu-0004-4000-8000-000000000004', // Client feedback
    name: 'Revised-Brand-Guidelines.pdf',
    file_url: '#',
    file_size: 2100000,
    mime_type: 'application/pdf',
    uploaded_by: 'a1a1a1a1-0001-4000-8000-000000000001',
    created_at: daysAgo(1),
    updated_at: daysAgo(1),
  },
];

// ---------------------------------------------------------------------------
// CLIENT COMMUNICATIONS (email log)
// ---------------------------------------------------------------------------
const david = demoContacts.find(c => c.id === 'b2b2b2b2-0001-4000-8000-000000000001')!;
const monica = demoContacts.find(c => c.id === 'b2b2b2b2-0002-4000-8000-000000000002')!;

export const demoClientCommunications: ClientCommunication[] = [
  // Crest Financial (project 0001) — primary client: David Lawson
  {
    id: 'cc-0001-4000-8000-000000000001',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    contact_id: david.id,
    notification_type: 'portal_welcome',
    status: 'sent',
    subject: 'Welcome to the Crest Financial project portal',
    rendered_html: null,
    slot_overrides: {},
    metadata: {},
    triggered_by: DEMO_ADMIN_TEAM_MEMBER_ID,
    sent_at: daysAgo(10),
    dismissed_at: null,
    created_at: daysAgo(10),
    recipients: { to: [david.email], cc: [], bcc: [] },
    contact: { id: david.id, name: david.name, email: david.email },
  },
  {
    id: 'cc-0002-4000-8000-000000000002',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    contact_id: david.id,
    notification_type: 'budget_threshold',
    status: 'sent',
    subject: 'Crest Financial Rebrand has reached 50% of its budget',
    rendered_html: null,
    slot_overrides: {},
    metadata: { threshold: 50 },
    triggered_by: null,
    sent_at: daysAgo(6),
    dismissed_at: null,
    created_at: daysAgo(6),
    recipients: { to: [david.email], cc: [], bcc: [] },
    contact: { id: david.id, name: david.name, email: david.email },
  },
  {
    id: 'cc-0003-4000-8000-000000000003',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    contact_id: david.id,
    notification_type: 'project_summary',
    status: 'sent',
    subject: 'Project update: where things stand with Crest Financial Rebrand',
    rendered_html: null,
    slot_overrides: {},
    metadata: {},
    triggered_by: DEMO_ADMIN_TEAM_MEMBER_ID,
    sent_at: daysAgo(3),
    dismissed_at: null,
    created_at: daysAgo(3),
    recipients: { to: [david.email], cc: [], bcc: [] },
    contact: { id: david.id, name: david.name, email: david.email },
  },
  {
    id: 'cc-0004-4000-8000-000000000004',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    contact_id: david.id,
    notification_type: 'budget_threshold',
    status: 'pending',
    subject: 'Crest Financial Rebrand has reached 75% of its budget',
    rendered_html: null,
    slot_overrides: {},
    metadata: { threshold: 75 },
    triggered_by: null,
    sent_at: null,
    dismissed_at: null,
    created_at: hoursAgo(4),
    recipients: { to: [david.email], cc: [], bcc: [] },
    contact: { id: david.id, name: david.name, email: david.email },
  },
  {
    id: 'cc-0005-4000-8000-000000000005',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    contact_id: david.id,
    notification_type: 'dollar_interval',
    status: 'dismissed',
    subject: 'Milestone reached on Crest Financial Rebrand',
    rendered_html: null,
    slot_overrides: {},
    metadata: { milestone: 2000 },
    triggered_by: null,
    sent_at: null,
    dismissed_at: daysAgo(8),
    created_at: daysAgo(8),
    recipients: { to: [david.email], cc: [], bcc: [] },
    contact: { id: david.id, name: david.name, email: david.email },
  },

  // Bloomwell Health (project 0002) — primary client: Monica Reeves
  {
    id: 'cc-0006-4000-8000-000000000006',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    contact_id: monica.id,
    notification_type: 'portal_welcome',
    status: 'sent',
    subject: 'Welcome to the Bloomwell project hub',
    rendered_html: null,
    slot_overrides: {},
    metadata: {},
    triggered_by: DEMO_ADMIN_TEAM_MEMBER_ID,
    sent_at: daysAgo(7),
    dismissed_at: null,
    created_at: daysAgo(7),
    recipients: { to: [monica.email], cc: [], bcc: [] },
    contact: { id: monica.id, name: monica.name, email: monica.email },
  },
  {
    id: 'cc-0007-4000-8000-000000000007',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    contact_id: monica.id,
    notification_type: 'budget_extended',
    status: 'sent',
    subject: 'Bloomwell Health App budget updated',
    rendered_html: null,
    slot_overrides: {},
    metadata: {},
    triggered_by: DEMO_ADMIN_TEAM_MEMBER_ID,
    sent_at: daysAgo(2),
    dismissed_at: null,
    created_at: daysAgo(2),
    recipients: { to: [monica.email], cc: [], bcc: [] },
    contact: { id: monica.id, name: monica.name, email: monica.email },
  },
  {
    id: 'cc-0008-4000-8000-000000000008',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    contact_id: monica.id,
    notification_type: 'budget_threshold',
    status: 'pending',
    subject: 'Bloomwell Health App has reached 90% of its budget',
    rendered_html: null,
    slot_overrides: {},
    metadata: { threshold: 90 },
    triggered_by: null,
    sent_at: null,
    dismissed_at: null,
    created_at: hoursAgo(1),
    recipients: { to: [monica.email], cc: [], bcc: [] },
    contact: { id: monica.id, name: monica.name, email: monica.email },
  },
];

// ---------------------------------------------------------------------------
// PORTAL FILES
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// ENTITY FILES (attachments for leads, projects, contacts)
// visibility: 'internal' = admin only, 'external' = shared on client portal
// ---------------------------------------------------------------------------
export const demoEntityFiles: EntityFile[] = [
  // Lead files
  {
    id: 'ef-0001-4000-8000-000000000001',
    entity_type: 'lead',
    entity_id: '77770001-0001-4000-8000-000000000001', // Nathan Cross lead
    name: 'Cross-Legal-NDA.pdf',
    file_url: '#',
    file_size: 145000,
    mime_type: 'application/pdf',
    visibility: 'internal',
    uploaded_by: 'a1a1a1a1-0001-4000-8000-000000000001',
    created_at: daysAgo(8),
    updated_at: daysAgo(8),
  },
  {
    id: 'ef-0002-4000-8000-000000000002',
    entity_type: 'lead',
    entity_id: '77770001-0002-4000-8000-000000000002', // Yuki Tanaka lead
    name: 'Kaizen-Brand-Brief.docx',
    file_url: '#',
    file_size: 320000,
    mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    visibility: 'internal',
    uploaded_by: 'a1a1a1a1-0003-4000-8000-000000000003',
    created_at: daysAgo(6),
    updated_at: daysAgo(6),
  },
  // Project files (internal)
  {
    id: 'ef-0003-4000-8000-000000000003',
    entity_type: 'project',
    entity_id: 'c3c3c3c3-0001-4000-8000-000000000001', // Crest Financial Rebrand
    name: 'Meeting-Notes-Kickoff.pdf',
    file_url: '#',
    file_size: 89000,
    mime_type: 'application/pdf',
    visibility: 'internal',
    uploaded_by: 'a1a1a1a1-0001-4000-8000-000000000001',
    created_at: daysAgo(30),
    updated_at: daysAgo(30),
  },
  {
    id: 'ef-0004-4000-8000-000000000004',
    entity_type: 'project',
    entity_id: 'c3c3c3c3-0002-4000-8000-000000000002', // Bloomwell Health App
    name: 'HIPAA-Compliance-Checklist.xlsx',
    file_url: '#',
    file_size: 52000,
    mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    visibility: 'internal',
    uploaded_by: 'a1a1a1a1-0004-4000-8000-000000000004',
    created_at: daysAgo(12),
    updated_at: daysAgo(12),
  },
  // Project files (external / shared on portal)
  {
    id: 'ef-0007-4000-8000-000000000007',
    entity_type: 'project',
    entity_id: 'c3c3c3c3-0001-4000-8000-000000000001', // Crest Financial Rebrand
    name: 'Brand-Guidelines-v2.pdf',
    file_url: '#',
    file_size: 2400000,
    mime_type: 'application/pdf',
    visibility: 'external',
    uploaded_by: 'a1a1a1a1-0001-4000-8000-000000000001',
    created_at: daysAgo(5),
    updated_at: daysAgo(5),
  },
  {
    id: 'ef-0008-4000-8000-000000000008',
    entity_type: 'project',
    entity_id: 'c3c3c3c3-0001-4000-8000-000000000001', // Crest Financial Rebrand
    name: 'Logo-Finals.zip',
    file_url: '#',
    file_size: 8500000,
    mime_type: 'application/zip',
    visibility: 'external',
    uploaded_by: 'a1a1a1a1-0002-4000-8000-000000000002',
    created_at: daysAgo(3),
    updated_at: daysAgo(3),
  },
  {
    id: 'ef-0009-4000-8000-000000000009',
    entity_type: 'project',
    entity_id: 'c3c3c3c3-0002-4000-8000-000000000002', // Bloomwell Health App
    name: 'App-Wireframes.fig',
    file_url: '#',
    file_size: 3200000,
    mime_type: 'application/octet-stream',
    visibility: 'external',
    uploaded_by: 'a1a1a1a1-0004-4000-8000-000000000004',
    created_at: daysAgo(7),
    updated_at: daysAgo(7),
  },
  // Contact files
  {
    id: 'ef-0005-4000-8000-000000000005',
    entity_type: 'contact',
    entity_id: 'b2b2b2b2-0001-4000-8000-000000000001', // David Lawson
    name: 'Crest-MSA-Signed.pdf',
    file_url: '#',
    file_size: 210000,
    mime_type: 'application/pdf',
    visibility: 'internal',
    uploaded_by: 'a1a1a1a1-0001-4000-8000-000000000001',
    created_at: daysAgo(25),
    updated_at: daysAgo(25),
  },
  {
    id: 'ef-0006-4000-8000-000000000006',
    entity_type: 'contact',
    entity_id: 'b2b2b2b2-0003-4000-8000-000000000003', // Andre Williams
    name: 'NeoForge-Brand-Moodboard.png',
    file_url: '#',
    file_size: 4800000,
    mime_type: 'image/png',
    visibility: 'internal',
    uploaded_by: 'a1a1a1a1-0002-4000-8000-000000000002',
    created_at: daysAgo(20),
    updated_at: daysAgo(20),
  },
];

// ---------------------------------------------------------------------------
// TIME ENTRIES (start/stop pairs)
// ---------------------------------------------------------------------------
function dayAtTime(daysBack: number, hours: number, minutes = 0): string {
  const d = new Date(Date.now() - daysBack * 86_400_000);
  d.setHours(hours, minutes, 0, 0);
  return d.toISOString();
}

// Helper for demo rows: wraps a single [start, end] pair into the segments array shape.
function oneSegment(start: string, end: string) {
  return [{ start, end }];
}

/** Pay per hour. The owner and the AI agent have no rate. */
const DEMO_RATE_BY_MEMBER: Record<string, number> = {
  'a1a1a1a1-0002-4000-8000-000000000002': 45,
  'a1a1a1a1-0003-4000-8000-000000000003': 50,
  'a1a1a1a1-0004-4000-8000-000000000004': 40,
};

const DEMO_CREST = 'c3c3c3c3-0001-4000-8000-000000000001';
const DEMO_BLOOMWELL = 'c3c3c3c3-0002-4000-8000-000000000002';
const DEMO_NEOFORGE = 'c3c3c3c3-0003-4000-8000-000000000003';
const DEMO_SOLSTICE = 'c3c3c3c3-0004-4000-8000-000000000004';
const DEMO_PEAK = 'c3c3c3c3-0005-4000-8000-000000000005';

/** One finished session by the owner, starting at 9 am. */
function ownerSession(n: number, projectId: string, daysBack: number, hours: number, description: string, rest: Partial<TimeEntry> = {}): TimeEntry {
  const start = dayAtTime(daysBack, 9);
  const end = dayAtTime(daysBack, 9 + hours);
  return {
    id: `te-01${String(n).padStart(2, '0')}-4000-8000-0000000001${String(n).padStart(2, '0')}`,
    project_id: projectId, member_id: DEMO_ADMIN_TEAM_MEMBER_ID, start_time: start, end_time: end,
    segments: oneSegment(start, end), description, work_type: 'client', created_at: end, updated_at: end, ...rest,
  };
}

/** The sessions each hourly demo invoice bills. */
const demoBilledSessions = {
  crestStrategy: [
    ownerSession(1, DEMO_CREST, 62, 6, 'Kickoff and stakeholder interviews', { hourly_rate: 150 }),
    ownerSession(2, DEMO_CREST, 60, 6, 'Competitive audit', { hourly_rate: 150 }),
    ownerSession(3, DEMO_CREST, 57, 6, 'Positioning workshop', { hourly_rate: 150 }),
    ownerSession(4, DEMO_CREST, 54, 6, 'Audience research', { hourly_rate: 150 }),
    ownerSession(5, DEMO_CREST, 50, 6, 'Brand strategy deck', { hourly_rate: 150 }),
  ],
  crestIdentity: [
    ownerSession(6, DEMO_CREST, 34, 6, 'Logo directions', { hourly_rate: 150 }),
    ownerSession(7, DEMO_CREST, 30, 6, 'Logo refinement', { hourly_rate: 150 }),
    ownerSession(8, DEMO_CREST, 26, 6, 'Color and type exploration', { hourly_rate: 150 }),
    ownerSession(9, DEMO_CREST, 22, 6, 'Identity presentation', { hourly_rate: 150 }),
  ],
  bloomwellSprint1: [
    ownerSession(10, DEMO_BLOOMWELL, 66, 8, 'Project setup and data model', { hourly_rate: 175 }),
    ownerSession(11, DEMO_BLOOMWELL, 64, 8, 'Sign-in and roles', { hourly_rate: 175 }),
    ownerSession(12, DEMO_BLOOMWELL, 61, 8, 'Patient profile', { hourly_rate: 175 }),
    ownerSession(13, DEMO_BLOOMWELL, 58, 8, 'Appointments data', { hourly_rate: 175 }),
    ownerSession(14, DEMO_BLOOMWELL, 55, 8, 'Sprint 1 testing and handover', { hourly_rate: 175 }),
  ],
  bloomwellSprint2: [
    ownerSession(15, DEMO_BLOOMWELL, 36, 8, 'Patient dashboard', { hourly_rate: 175 }),
    ownerSession(16, DEMO_BLOOMWELL, 33, 8, 'Appointment booking', { hourly_rate: 175 }),
    ownerSession(17, DEMO_BLOOMWELL, 30, 8, 'Messaging', { hourly_rate: 175 }),
  ],
};

const demoTimeRows: TimeEntry[] = [
  // Crest Financial Rebrand
  { id: 'te-0001-4000-8000-000000000001', project_id: 'c3c3c3c3-0001-4000-8000-000000000001', member_id: 'a1a1a1a1-0001-4000-8000-000000000001', start_time: dayAtTime(2, 9, 0),  end_time: dayAtTime(2, 12, 30), segments: oneSegment(dayAtTime(2, 9, 0),  dayAtTime(2, 12, 30)), description: 'Brand strategy workshop',        created_at: daysAgo(2), updated_at: daysAgo(2) },
  { id: 'te-0002-4000-8000-000000000002', project_id: 'c3c3c3c3-0001-4000-8000-000000000001', member_id: 'a1a1a1a1-0002-4000-8000-000000000002', start_time: dayAtTime(3, 10, 0), end_time: dayAtTime(3, 15, 0),  segments: oneSegment(dayAtTime(3, 10, 0), dayAtTime(3, 15, 0)),  description: 'Logo concept exploration',       created_at: daysAgo(3), updated_at: daysAgo(3) },
  { id: 'te-0003-4000-8000-000000000003', project_id: 'c3c3c3c3-0001-4000-8000-000000000001', member_id: 'a1a1a1a1-0003-4000-8000-000000000003', start_time: dayAtTime(5, 13, 0), end_time: dayAtTime(5, 15, 30), segments: oneSegment(dayAtTime(5, 13, 0), dayAtTime(5, 15, 30)), description: 'Typography and color system',    created_at: daysAgo(5), updated_at: daysAgo(5) },
  { id: 'te-0004-4000-8000-000000000004', project_id: 'c3c3c3c3-0001-4000-8000-000000000001', member_id: 'a1a1a1a1-0001-4000-8000-000000000001', start_time: dayAtTime(6, 14, 0), end_time: dayAtTime(6, 15, 30), segments: oneSegment(dayAtTime(6, 14, 0), dayAtTime(6, 15, 30)), description: 'Client feedback review',         created_at: daysAgo(6), updated_at: daysAgo(6) },
  // Bloomwell Health App
  { id: 'te-0005-4000-8000-000000000005', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', member_id: 'a1a1a1a1-0004-4000-8000-000000000004', start_time: dayAtTime(1, 9, 0),  end_time: dayAtTime(1, 15, 0),  segments: oneSegment(dayAtTime(1, 9, 0),  dayAtTime(1, 15, 0)),  description: 'Homepage wireframes',            created_at: daysAgo(1), updated_at: daysAgo(1) },
  { id: 'te-0006-4000-8000-000000000006', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', member_id: 'a1a1a1a1-0003-4000-8000-000000000003', start_time: dayAtTime(2, 10, 0), end_time: dayAtTime(2, 14, 0),  segments: oneSegment(dayAtTime(2, 10, 0), dayAtTime(2, 14, 0)),  description: 'Design review meeting',          created_at: daysAgo(2), updated_at: daysAgo(2) },
  { id: 'te-0007-4000-8000-000000000007', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', member_id: 'a1a1a1a1-0001-4000-8000-000000000001', start_time: dayAtTime(4, 11, 0), end_time: dayAtTime(4, 13, 0),  segments: oneSegment(dayAtTime(4, 11, 0), dayAtTime(4, 13, 0)),  description: 'Sprint planning and task setup', created_at: daysAgo(4), updated_at: daysAgo(4) },
  { id: 'te-0008-4000-8000-000000000008', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', member_id: 'a1a1a1a1-0004-4000-8000-000000000004', start_time: dayAtTime(7, 8, 30), end_time: dayAtTime(7, 16, 0),  segments: oneSegment(dayAtTime(7, 8, 30), dayAtTime(7, 16, 0)),  description: 'Auth flow implementation',       created_at: daysAgo(7), updated_at: daysAgo(7) },
  // Awaiting review: one human session and one RAW agent session (real
  // segments with a pause, multiplier snapshot unapplied) so the approval
  // queue, the agent session review modal, and the billing conversion
  // preview are all demoable end to end.
  { id: 'te-0009-4000-8000-000000000009', project_id: 'c3c3c3c3-0001-4000-8000-000000000001', member_id: 'a1a1a1a1-0002-4000-8000-000000000002', start_time: dayAtTime(1, 13, 0), end_time: dayAtTime(1, 16, 0), segments: oneSegment(dayAtTime(1, 13, 0), dayAtTime(1, 16, 0)), description: 'Stationery and collateral design', approval_status: 'pending', submitted_at: dayAtTime(1, 16, 5), compensation_rate: 45, created_at: daysAgo(1), updated_at: daysAgo(1) },
  { id: 'te-0010-4000-8000-000000000010', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', member_id: 'a1a1a1a1-0006-4000-8000-000000000006', start_time: dayAtTime(1, 9, 0), end_time: dayAtTime(1, 10, 41),
    segments: [
      { start: dayAtTime(1, 9, 0), end: dayAtTime(1, 9, 47) },
      { start: dayAtTime(1, 9, 53), end: dayAtTime(1, 10, 41) },
    ],
    description: 'Implemented CSV export for reports with tests', approval_status: 'pending', submitted_at: dayAtTime(1, 10, 42), billing_multiplier: 1.5, created_at: daysAgo(1), updated_at: daysAgo(1) },
  // Recently rejected: recoverable from the review modal in one click.
  { id: 'te-0011-4000-8000-000000000011', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', member_id: 'a1a1a1a1-0004-4000-8000-000000000004', start_time: dayAtTime(3, 9, 0), end_time: dayAtTime(3, 11, 0), segments: oneSegment(dayAtTime(3, 9, 0), dayAtTime(3, 11, 0)), description: 'Component library audit', approval_status: 'rejected', rejection_reason: 'Logged against the wrong project', submitted_at: dayAtTime(3, 11, 2), compensation_rate: 40, created_at: daysAgo(3), updated_at: daysAgo(3) },
  // Already on an invoice, or on a project that does not bill by the hour.
  ...Object.values(demoBilledSessions).flat(),
  ownerSession(18, DEMO_CREST, 8, 1, 'Internal planning', { work_type: 'internal' }),
  ownerSession(19, DEMO_NEOFORGE, 9, 4, 'CMS integration'),
  ownerSession(20, DEMO_SOLSTICE, 5, 3, 'Listing feed upkeep'),
];

/** Everything not waiting for review is approved, at its member's pay rate. */
export const demoTimeEntries: TimeEntry[] = demoTimeRows.map((entry) => entry.approval_status ? entry : {
  ...entry, approval_status: 'approved', approved_at: entry.updated_at, compensation_rate: DEMO_RATE_BY_MEMBER[entry.member_id],
});

// ---------------------------------------------------------------------------
// PAYROLL / COMPENSATION LEDGER (Team compensation panel in demo mode)
// ---------------------------------------------------------------------------
export const demoPayrollData: EmployeeEarningsData = {
  entries: demoTimeEntries,
  rates: [
    { id: 'rate-0001-4000-8000-000000000001', member_id: 'a1a1a1a1-0002-4000-8000-000000000002', hourly_rate: 45, effective_at: daysAgo(90), created_by: DEMO_ADMIN_TEAM_MEMBER_ID, created_at: daysAgo(90), updated_at: daysAgo(90) },
    { id: 'rate-0002-4000-8000-000000000002', member_id: 'a1a1a1a1-0003-4000-8000-000000000003', hourly_rate: 50, effective_at: daysAgo(90), created_by: DEMO_ADMIN_TEAM_MEMBER_ID, created_at: daysAgo(90), updated_at: daysAgo(90) },
    { id: 'rate-0003-4000-8000-000000000003', member_id: 'a1a1a1a1-0004-4000-8000-000000000004', hourly_rate: 40, effective_at: daysAgo(90), created_by: DEMO_ADMIN_TEAM_MEMBER_ID, created_at: daysAgo(90), updated_at: daysAgo(90) },
  ],
  adjustments: [
    { id: 'adj-0001-4000-8000-000000000001', member_id: 'a1a1a1a1-0003-4000-8000-000000000003', adjustment_type: 'bonus', amount: 250, effective_date: daysAgo(10).slice(0, 10), project_id: null, description: 'Client praise bonus: Bloomwell design review', created_by: DEMO_ADMIN_TEAM_MEMBER_ID, voided_at: null, voided_by: null, created_at: daysAgo(10), updated_at: daysAgo(10) },
  ],
  payouts: [
    { id: 'pay-0001-4000-8000-000000000001', member_id: 'a1a1a1a1-0002-4000-8000-000000000002', payment_date: daysAgo(5).slice(0, 10), amount: 225, payment_method: 'ACH transfer', reference: 'PAY-1042', notes: '', created_by: DEMO_ADMIN_TEAM_MEMBER_ID, voided_at: null, voided_by: null, created_at: daysAgo(5), updated_at: daysAgo(5) },
  ],
  allocations: [
    { id: 'alloc-0001-4000-8000-000000000001', payout_id: 'pay-0001-4000-8000-000000000001', time_entry_id: 'te-0002-4000-8000-000000000002', adjustment_id: null, allocated_amount: 225, created_at: daysAgo(5) },
  ],
};

// ---------------------------------------------------------------------------
// PROJECT INVOICES
// ---------------------------------------------------------------------------
type DemoInvoiceLine = Omit<InvoiceLineItem, 'id' | 'position' | 'recurrence_frequency'> & { sessions?: TimeEntry[] };

const day = (daysBack: number) => daysAgo(daysBack).slice(0, 10);

/** An invoice that adds up: its amount is its lines, and its hours are the sessions it bills. */
function demoInvoice(n: number, projectId: string, status: InvoiceStatus, dates: { issued: number; due: number; paid?: number }, description: string, lines: DemoInvoiceLine[], partPaid?: { amount: number; daysBack: number }): ProjectInvoice {
  const suffix = String(n).padStart(4, '0');
  const id = `inv-${suffix}-4000-8000-00000000${suffix}`;
  const amount = lines.reduce((sum, line) => sum + line.amount, 0);
  const received = dates.paid != null ? { amount, daysBack: dates.paid } : partPaid;
  const line_items = lines.map((line, position): InvoiceLineItem => ({
    id: `li-${suffix}-${position}`, position, item_type: line.item_type, amount: line.amount, description: line.description,
    service_start_date: line.service_start_date, service_end_date: line.service_end_date,
    recurrence_frequency: line.item_type === 'recurring' ? 'monthly' : null,
  }));
  return {
    id, project_id: projectId, invoice_number: `INV-${String(n).padStart(3, '0')}`, amount, status,
    invoice_type: dominantInvoiceType(line_items), line_items,
    time_allocations: lines.flatMap((line, position) => (line.sessions ?? []).map((entry) => {
      const hours = getWorkedHours(entry);
      return {
        line_item_id: `li-${suffix}-${position}`, time_entry_id: entry.id, start_offset_hours: 0,
        allocated_hours: hours, allocated_amount: Math.round(hours * (entry.hourly_rate ?? 0) * 100) / 100,
      };
    })),
    payments: received ? [{
      id: `pmt-${suffix}-4000-8000-00000000${suffix}`, invoice_id: id, amount: received.amount, paid_date: day(received.daysBack),
      method: 'ach', reference: null, external_id: null, recorded_via: 'app', api_key_id: null,
      created_by: DEMO_ADMIN_TEAM_MEMBER_ID, created_at: daysAgo(received.daysBack), updated_at: daysAgo(received.daysBack),
    }] : [],
    date: day(dates.issued), due_date: day(dates.due), paid_date: dates.paid != null ? day(dates.paid) : null, description,
    file_url: null, file_name: null, file_size: null, mime_type: null,
    auto_generated: status === 'draft', created_by: DEMO_ADMIN_TEAM_MEMBER_ID,
    created_at: daysAgo(dates.issued), updated_at: daysAgo(received?.daysBack ?? dates.issued),
  };
}

const hoursLine = (sessions: TimeEntry[], description: string): DemoInvoiceLine => ({
  item_type: 'hourly', description, sessions,
  amount: sessions.reduce((sum, entry) => sum + getWorkedHours(entry) * (entry.hourly_rate ?? 0), 0),
  service_start_date: sessions[0].start_time.slice(0, 10), service_end_date: sessions[sessions.length - 1].start_time.slice(0, 10),
});

const line = (item_type: InvoiceLineItem['item_type'], amount: number, description: string, from?: number, to?: number): DemoInvoiceLine => ({
  item_type, amount, description, service_start_date: from == null ? null : day(from), service_end_date: to == null ? null : day(to),
});

/** Days are counted back from today, so a negative one is still to come. */
export const demoProjectInvoices: ProjectInvoice[] = [
  // Crest: by the hour. One paid, one part paid, and this month's hours still to invoice.
  demoInvoice(4, DEMO_CREST, 'paid', { issued: 47, due: 32, paid: 34 }, 'Brand strategy phase: discovery workshops and competitive audit.',
    [hoursLine(demoBilledSessions.crestStrategy, 'Brand strategy, 30 hours')]),
  demoInvoice(8, DEMO_CREST, 'sent', { issued: 20, due: -10 }, 'Visual identity: logo directions, color and type.',
    [hoursLine(demoBilledSessions.crestIdentity, 'Visual identity, 24 hours')], { amount: 1600, daysBack: 6 }),

  // Bloomwell: by the hour plus a monthly fee. One invoice is overdue.
  demoInvoice(3, DEMO_BLOOMWELL, 'paid', { issued: 52, due: 37, paid: 38 }, 'Sprint 1: project setup, sign-in and patient profile.',
    [hoursLine(demoBilledSessions.bloomwellSprint1, 'Sprint 1, 40 hours')]),
  demoInvoice(7, DEMO_BLOOMWELL, 'overdue', { issued: 25, due: 10 }, 'Sprint 2: patient dashboard, appointment booking and messaging.',
    [hoursLine(demoBilledSessions.bloomwellSprint2, 'Sprint 2, 24 hours')]),
  demoInvoice(10, DEMO_BLOOMWELL, 'sent', { issued: 8, due: -7 }, 'Monthly maintenance and travel.', [
    line('recurring', 3000, 'Monthly maintenance', 8, -21),
    line('reimbursement', 450, 'Travel, approved by the client'),
  ]),

  // NeoForge: a fixed price of $18,000, two thirds invoiced.
  demoInvoice(2, DEMO_NEOFORGE, 'paid', { issued: 60, due: 45, paid: 47 }, 'Deposit: discovery, sitemap and wireframes.',
    [line('fixed', 6000, 'Website, deposit', 60, 40)]),
  demoInvoice(9, DEMO_NEOFORGE, 'sent', { issued: 12, due: -18 }, 'Development: page builds, CMS and animation.',
    [line('fixed', 6000, 'Website, development', 39, 12)]),

  // Solstice: a monthly fee. Last month is paid, this month is a draft.
  demoInvoice(6, DEMO_SOLSTICE, 'paid', { issued: 31, due: 16, paid: 18 }, 'Monthly listing feed and support.',
    [line('recurring', 1500, 'Listing feed and support', 31, 2)]),
  demoInvoice(11, DEMO_SOLSTICE, 'draft', { issued: 1, due: -14 }, 'Monthly listing feed and support.',
    [line('recurring', 1500, 'Listing feed and support', 1, -28)]),

  // Peak: a fixed price of $24,000, finished and paid in full.
  demoInvoice(1, DEMO_PEAK, 'paid', { issued: 110, due: 95, paid: 97 }, 'Store migration, first half.',
    [line('fixed', 12000, 'Shopify migration, first half', 130, 80)]),
  demoInvoice(5, DEMO_PEAK, 'paid', { issued: 45, due: 30, paid: 36 }, 'Store migration, second half.',
    [line('fixed', 12000, 'Shopify migration, second half', 79, 36)]),
];

// ---------------------------------------------------------------------------
// NOTIFICATIONS
// ---------------------------------------------------------------------------
export const demoNotifications: Notification[] = [
  // Unread
  {
    id: 'notif-0001-4000-8000-000000000001',
    user_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    title: 'You were assigned to "Design homepage hero"',
    message: 'Marcus Johnson assigned you to a task in Crest Financial Rebrand.',
    link: '/projects/c3c3c3c3-0001-4000-8000-000000000001',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    is_read: false,
    entity_type: 'task',
    entity_id: 'd4d4d4d4-0001-4000-8000-000000000001',
    actor_id: 'a1a1a1a1-0002-4000-8000-000000000002',
    created_at: hoursAgo(1),
  },
  {
    id: 'notif-0002-4000-8000-000000000002',
    user_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    title: 'New comment on "Set up CI/CD pipeline"',
    message: 'Jake Thompson: "Deployed to staging, can you review?"',
    link: '/projects/c3c3c3c3-0002-4000-8000-000000000002',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    is_read: false,
    entity_type: 'comment',
    entity_id: 'd4d4d4d4-0005-4000-8000-000000000005',
    actor_id: 'a1a1a1a1-0004-4000-8000-000000000004',
    created_at: hoursAgo(3),
  },
  {
    id: 'notif-0009-4000-8000-000000000009',
    user_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    title: 'Atlas finished "Migrate the Crest Financial marketing site from the old WordPress install to the new headless setup with redirects for every legacy URL"',
    message: 'Pull request opened with 214 redirects and a checklist of the pages that need a second look before launch.',
    link: '/projects/c3c3c3c3-0001-4000-8000-000000000001',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    is_read: false,
    entity_type: 'task',
    entity_id: 'd4d4d4d4-0009-4000-8000-000000000009',
    category: 'agent_message',
    actor_id: 'a1a1a1a1-0006-4000-8000-000000000006',
    created_at: hoursAgo(4),
  },
  {
    id: 'notif-0010-4000-8000-000000000010',
    user_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    title: '2 invoices are ready to review and send',
    message: 'Ledger drafted April invoices for Crest Financial and Bloomwell Health.',
    link: '/finances',
    is_read: true,
    entity_type: 'invoice',
    entity_id: 'f6f6f6f6-0010-4000-8000-000000000010',
    actor_id: 'a1a1a1a1-0009-4000-8000-000000000009',
    created_at: hoursAgo(6),
  },
  // Three updates on one task: grouped as "Website wireframes: 3 updates".
  {
    id: 'notif-0012-4000-8000-000000000012',
    user_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    title: 'New comment on "Website wireframes"',
    message: 'Marcus Johnson: "Client wants the blog link in the main nav."',
    link: '/tasks/e5e5e5e5-0005-4000-8000-000000000005',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    is_read: false,
    entity_type: 'task',
    entity_id: 'e5e5e5e5-0005-4000-8000-000000000005',
    category: 'task_comments',
    actor_id: 'a1a1a1a1-0002-4000-8000-000000000002',
    created_at: hoursAgo(2),
  },
  {
    id: 'notif-0013-4000-8000-000000000013',
    user_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    title: '"Website wireframes" moved to In review',
    message: 'Atlas finished the low-fi pass and asked for a review.',
    link: '/tasks/e5e5e5e5-0005-4000-8000-000000000005',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    is_read: false,
    entity_type: 'task',
    entity_id: 'e5e5e5e5-0005-4000-8000-000000000005',
    category: 'task_status',
    actor_id: 'a1a1a1a1-0006-4000-8000-000000000006',
    created_at: hoursAgo(5),
  },
  {
    id: 'notif-0014-4000-8000-000000000014',
    user_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    title: 'File added to "Website wireframes"',
    message: 'Atlas attached wireframes-v1.pdf.',
    link: '/tasks/e5e5e5e5-0005-4000-8000-000000000005',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    is_read: true,
    entity_type: 'task',
    entity_id: 'e5e5e5e5-0005-4000-8000-000000000005',
    category: 'entity_files',
    actor_id: 'a1a1a1a1-0006-4000-8000-000000000006',
    created_at: hoursAgo(9),
  },
  // Read
  {
    id: 'notif-0003-4000-8000-000000000003',
    user_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    title: 'Lead "BrightWave AI" moved to Qualified',
    message: 'Emily Rodriguez updated the lead status.',
    link: '/leads/e5e5e5e5-0003-4000-8000-000000000003',
    is_read: true,
    entity_type: 'lead',
    entity_id: 'e5e5e5e5-0003-4000-8000-000000000003',
    actor_id: 'a1a1a1a1-0003-4000-8000-000000000003',
    created_at: hoursAgo(8),
  },
  {
    id: 'notif-0004-4000-8000-000000000004',
    user_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    title: '"Create brand color palette" completed',
    message: 'Emily Rodriguez marked the task as done.',
    link: '/projects/c3c3c3c3-0001-4000-8000-000000000001',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    is_read: true,
    entity_type: 'task',
    entity_id: 'd4d4d4d4-0002-4000-8000-000000000002',
    actor_id: 'a1a1a1a1-0003-4000-8000-000000000003',
    created_at: hoursAgo(12),
  },
  {
    id: 'notif-0005-4000-8000-000000000005',
    user_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    title: 'New team member joined',
    message: 'Priya Patel was added to the team as a guest.',
    link: '/team',
    is_read: true,
    entity_type: 'member',
    entity_id: 'a1a1a1a1-0005-4000-8000-000000000005',
    created_at: daysAgo(1),
  },
  {
    id: 'notif-0006-4000-8000-000000000006',
    user_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    title: 'Lead "Kaizen Fitness" moved to Proposal',
    message: 'You updated the lead status.',
    link: '/leads/e5e5e5e5-0004-4000-8000-000000000004',
    is_read: true,
    entity_type: 'lead',
    entity_id: 'e5e5e5e5-0004-4000-8000-000000000004',
    actor_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    created_at: daysAgo(2),
  },
  {
    id: 'notif-0007-4000-8000-000000000007',
    user_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    title: '"Write API documentation" moved to In review',
    message: 'Jake Thompson updated the task status.',
    link: '/projects/c3c3c3c3-0002-4000-8000-000000000002',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    is_read: true,
    entity_type: 'task',
    entity_id: 'd4d4d4d4-0007-4000-8000-000000000007',
    actor_id: 'a1a1a1a1-0004-4000-8000-000000000004',
    created_at: daysAgo(3),
  },
  {
    id: 'notif-0008-4000-8000-000000000008',
    user_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    title: 'Bloomwell Health App project created',
    message: 'A new project was created from lead conversion.',
    link: '/projects/c3c3c3c3-0002-4000-8000-000000000002',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    is_read: true,
    entity_type: 'project',
    entity_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    created_at: daysAgo(5),
  },
  // Done
  {
    id: 'notif-0011-4000-8000-000000000011',
    user_id: 'a1a1a1a1-0001-4000-8000-000000000001',
    title: 'Reminder: send the Kaizen Fitness proposal',
    message: 'You asked to be reminded on Monday.',
    link: '/leads/e5e5e5e5-0004-4000-8000-000000000004',
    is_read: true,
    entity_type: 'reminder',
    entity_id: 'f7f7f7f7-0011-4000-8000-000000000011',
    done_at: daysAgo(1),
    created_at: daysAgo(4),
  },
];

// ---------------------------------------------------------------------------
// REMINDERS (dated relative to today, so every group has something in it)
// ---------------------------------------------------------------------------
function dayFromToday(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function demoReminders(): Reminder[] {
  const P1 = 'c3c3c3c3-0001-4000-8000-000000000001';
  const reminder = (r: Partial<Reminder> & Pick<Reminder, 'id' | 'title'>): Reminder => ({
    notes: '', remind_on: null, remind_at: null, owner_id: TM1, project_id: null, task_id: null,
    status: 'open', completed_at: null, completed_by: null, closed_by_task: false, notified_at: null,
    source: 'manual', created_by: TM1, created_at: daysAgo(2), updated_at: daysAgo(2), ...r,
  });
  return [
    reminder({ id: 'd7d7d7d7-0001-4000-8000-000000000001', title: 'Confirm the photography licensing budget with David',
      remind_on: dayFromToday(-1), project_id: P1, task_id: 'e5e5e5e5-0003-4000-8000-000000000003' }),
    reminder({ id: 'd7d7d7d7-0002-4000-8000-000000000002', title: 'Ask David to sign off on the Fraunces pairing',
      remind_on: dayFromToday(0), remind_at: '14:00:00', project_id: P1, task_id: 'e5e5e5e5-0003-4000-8000-000000000003' }),
    reminder({ id: 'd7d7d7d7-0003-4000-8000-000000000003', title: 'Get the paper stock list from the printer',
      project_id: P1, task_id: 'e5e5e5e5-0004-4000-8000-000000000004', owner_id: TM3, created_by: TM3 }),
    reminder({ id: 'd7d7d7d7-0004-4000-8000-000000000004', title: 'Send Crest the round 2 invoice',
      remind_on: dayFromToday(1), project_id: P1 }),
    reminder({ id: 'd7d7d7d7-0005-4000-8000-000000000005', title: 'Renew the example.com domain',
      remind_on: dayFromToday(5) }),
    reminder({ id: 'd7d7d7d7-0006-4000-8000-000000000006', title: 'Share the brand audit deck with the client',
      project_id: P1, task_id: 'e5e5e5e5-0001-4000-8000-000000000001', status: 'done',
      completed_at: daysAgo(20), completed_by: TM1, closed_by_task: true }),
  ];
}

// ---------------------------------------------------------------------------
// PROJECT GOALS
// ---------------------------------------------------------------------------
export const demoProjectGoals: ProjectGoal[] = [
  // Crest Financial Rebrand — 3 goals
  {
    id: 'goal-0001-4000-8000-000000000001',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    title: 'Finalize brand guidelines document',
    description: 'Complete the brand guide including logo usage, color palette, typography, and tone of voice.',
    target_date: '2026-03-15',
    status: 'active',
    created_by: 'a1a1a1a1-0001-4000-8000-000000000001',
    archived_at: null,
    created_at: daysAgo(30),
    updated_at: daysAgo(2),
  },
  {
    id: 'goal-0002-4000-8000-000000000002',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    title: 'Launch redesigned website',
    description: 'Deploy the new crestfinancial.com with updated branding, responsive layout, and CMS.',
    target_date: '2026-04-30',
    status: 'active',
    created_by: 'a1a1a1a1-0001-4000-8000-000000000001',
    archived_at: null,
    created_at: daysAgo(28),
    updated_at: daysAgo(5),
  },
  {
    id: 'goal-0003-4000-8000-000000000003',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    title: 'Competitor brand audit',
    description: 'Analyze top 5 competing financial advisory firms for design trends and positioning gaps.',
    target_date: '2026-02-28',
    status: 'achieved',
    created_by: 'a1a1a1a1-0006-4000-8000-000000000006',
    archived_at: null,
    created_at: daysAgo(25),
    updated_at: daysAgo(8),
  },

  // Bloomwell Health App — 2 goals
  {
    id: 'goal-0004-4000-8000-000000000004',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    title: 'Ship MVP of patient portal',
    description: 'Auth, appointment scheduling, and secure messaging between patients and providers.',
    target_date: '2026-04-15',
    status: 'active',
    created_by: 'a1a1a1a1-0001-4000-8000-000000000001',
    archived_at: null,
    created_at: daysAgo(15),
    updated_at: daysAgo(1),
  },
  {
    id: 'goal-0005-4000-8000-000000000005',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    title: 'HIPAA compliance review',
    description: 'Ensure all data handling, storage, and transmission meets HIPAA requirements.',
    target_date: '2026-03-30',
    status: 'active',
    created_by: 'a1a1a1a1-0007-4000-8000-000000000007',
    archived_at: null,
    created_at: daysAgo(12),
    updated_at: daysAgo(3),
  },

  // NeoForge Website — 1 goal (no autonomous, but still has a goal)
  {
    id: 'goal-0006-4000-8000-000000000006',
    project_id: 'c3c3c3c3-0003-4000-8000-000000000003',
    title: 'Go live before Series B demo day',
    description: 'Website must be fully deployed and polished for investor presentations.',
    target_date: '2026-03-31',
    status: 'active',
    created_by: 'a1a1a1a1-0001-4000-8000-000000000001',
    archived_at: null,
    created_at: daysAgo(20),
    updated_at: daysAgo(4),
  },
];

// ---------------------------------------------------------------------------
// TASK SUGGESTIONS
// ---------------------------------------------------------------------------
export const demoTaskSuggestions: TaskSuggestion[] = [
  // Pending suggestions
  {
    id: 'sug-0001-4000-8000-000000000001',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    goal_id: 'goal-0001-4000-8000-000000000001',
    proposed_by: 'a1a1a1a1-0006-4000-8000-000000000006',
    assigned_to: null,
    title: 'Create color palette usage examples for dark backgrounds',
    description: 'The current brand guide only shows the palette on white. We need examples of how the primary and accent colors work on dark navy and charcoal backgrounds common in financial dashboards.',
    reasoning: 'The web team flagged that they\'re guessing at color combos for the dark-themed dashboard sections. Having explicit guidance will prevent inconsistencies.',
    priority: 'medium',
    effort_estimate: 'small',
    task_type: 'marketing',
    status: 'pending',
    reviewed_by: null,
    reviewed_at: null,
    rejection_reason: null,
    info_request: null,
    converted_task_id: null,
    metadata: {},
    created_at: hoursAgo(3),
    updated_at: hoursAgo(3),
  },
  {
    id: 'sug-0002-4000-8000-000000000002',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    goal_id: 'goal-0004-4000-8000-000000000004',
    proposed_by: 'a1a1a1a1-0007-4000-8000-000000000007',
    assigned_to: null,
    title: 'Add session timeout handling for patient portal',
    description: 'Implement a 15-minute idle timeout with a warning modal at 12 minutes. On timeout, clear sensitive data from memory and redirect to login.',
    reasoning: 'HIPAA security rule §164.312(a)(2)(iii) requires automatic logoff. This is a compliance blocker for the MVP launch.',
    priority: 'high',
    effort_estimate: 'medium',
    task_type: 'engineering',
    status: 'pending',
    reviewed_by: null,
    reviewed_at: null,
    rejection_reason: null,
    info_request: null,
    converted_task_id: null,
    metadata: {},
    created_at: hoursAgo(5),
    updated_at: hoursAgo(5),
  },
  {
    id: 'sug-0003-4000-8000-000000000003',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    goal_id: 'goal-0002-4000-8000-000000000002',
    proposed_by: 'a1a1a1a1-0006-4000-8000-000000000006',
    assigned_to: null,
    title: 'Set up staging environment with CMS preview mode',
    description: 'Deploy a staging branch to Vercel with draft content preview so the Crest team can review pages before they go live.',
    reasoning: 'The client has requested a way to preview content changes. This also unblocks the content team from waiting on dev deploys.',
    priority: 'medium',
    effort_estimate: 'medium',
    task_type: 'engineering',
    status: 'pending',
    reviewed_by: null,
    reviewed_at: null,
    rejection_reason: null,
    info_request: null,
    converted_task_id: null,
    metadata: {},
    created_at: hoursAgo(8),
    updated_at: hoursAgo(8),
  },
  {
    id: 'sug-0004-4000-8000-000000000004',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    goal_id: 'goal-0005-4000-8000-000000000005',
    proposed_by: 'a1a1a1a1-0007-4000-8000-000000000007',
    assigned_to: null,
    title: 'Audit third-party dependencies for HIPAA BAA coverage',
    description: 'Review every third-party service (Supabase, Twilio, SendGrid, etc.) and verify a signed Business Associate Agreement is in place or an alternative is available.',
    reasoning: 'We currently use 4 third-party services that handle PHI. Without signed BAAs we cannot pass a compliance audit.',
    priority: 'urgent',
    effort_estimate: 'large',
    task_type: 'audit',
    status: 'pending',
    reviewed_by: null,
    reviewed_at: null,
    rejection_reason: null,
    info_request: null,
    converted_task_id: null,
    metadata: {},
    created_at: hoursAgo(12),
    updated_at: hoursAgo(12),
  },

  // Needs info
  {
    id: 'sug-0005-4000-8000-000000000005',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    goal_id: 'goal-0001-4000-8000-000000000001',
    proposed_by: 'a1a1a1a1-0006-4000-8000-000000000006',
    assigned_to: null,
    title: 'Add motion design guidelines to brand document',
    // The agent answered the info request: it is back with the person to decide.
    description: 'Define easing curves, animation durations, and transition patterns for interactive elements on the website.\n\n--- Answer to info request ---\nAsked: Should we match Crest\'s existing motion patterns from their current mobile app, or start fresh with our own system?\nAnswer: Match the app. Its easing and durations are already documented, so the website will feel like the same brand.',
    reasoning: 'The dev team is using inconsistent animation timings across components. A standard set of motion tokens would fix this.',
    priority: 'low',
    effort_estimate: 'small',
    task_type: 'marketing',
    status: 'needs_info',
    reviewed_by: 'a1a1a1a1-0001-4000-8000-000000000001',
    reviewed_at: daysAgo(1),
    rejection_reason: null,
    info_request: 'Should we match Crest\'s existing motion patterns from their current mobile app, or start fresh with our own system?',
    converted_task_id: null,
    metadata: {},
    created_at: daysAgo(2),
    updated_at: daysAgo(1),
  },

  // Approved
  {
    id: 'sug-0006-4000-8000-000000000006',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    goal_id: 'goal-0004-4000-8000-000000000004',
    proposed_by: 'a1a1a1a1-0007-4000-8000-000000000007',
    assigned_to: 'a1a1a1a1-0004-4000-8000-000000000004',
    title: 'Build appointment booking flow with calendar integration',
    description: 'Create a multi-step booking form: select provider → pick date/time → confirm. Integrate with Google Calendar API for availability.',
    reasoning: 'Appointment scheduling is the #1 requested feature in patient surveys. It\'s core to the MVP scope.',
    priority: 'high',
    effort_estimate: 'large',
    task_type: 'engineering',
    status: 'approved',
    reviewed_by: 'a1a1a1a1-0001-4000-8000-000000000001',
    reviewed_at: daysAgo(2),
    rejection_reason: null,
    info_request: null,
    converted_task_id: 'd4d4d4d4-0003-4000-8000-000000000003',
    metadata: {},
    created_at: daysAgo(5),
    updated_at: daysAgo(2),
  },

  // Rejected
  {
    id: 'sug-0007-4000-8000-000000000007',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    goal_id: 'goal-0002-4000-8000-000000000002',
    proposed_by: 'a1a1a1a1-0006-4000-8000-000000000006',
    assigned_to: null,
    title: 'Migrate from Next.js to Astro for better performance',
    description: 'Rewrite the Crest website using Astro for faster page loads and smaller bundle sizes.',
    reasoning: 'Astro ships zero JS by default which would improve Core Web Vitals scores significantly.',
    priority: 'medium',
    effort_estimate: 'large',
    task_type: 'engineering',
    status: 'rejected',
    reviewed_by: 'a1a1a1a1-0001-4000-8000-000000000001',
    reviewed_at: daysAgo(3),
    rejection_reason: 'We\'re too far along with Next.js and the team is already trained on it. The performance gain doesn\'t justify the rewrite cost at this stage.',
    info_request: null,
    converted_task_id: null,
    metadata: {},
    created_at: daysAgo(6),
    updated_at: daysAgo(3),
  },
  {
    id: 'sug-0008-4000-8000-000000000008',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    goal_id: 'goal-0005-4000-8000-000000000005',
    proposed_by: 'a1a1a1a1-0007-4000-8000-000000000007',
    assigned_to: null,
    title: 'Implement end-to-end encryption for all patient messages',
    description: 'Add E2EE using Signal Protocol for the in-app messaging feature between patients and providers.',
    reasoning: 'E2EE would provide the highest level of data protection for PHI in transit.',
    priority: 'high',
    effort_estimate: 'large',
    task_type: 'engineering',
    status: 'rejected',
    reviewed_by: 'a1a1a1a1-0001-4000-8000-000000000001',
    reviewed_at: daysAgo(4),
    rejection_reason: 'TLS encryption in transit + AES-256 at rest meets HIPAA requirements. E2EE adds significant complexity (key management, no server-side search) for minimal compliance benefit at this stage.',
    info_request: null,
    converted_task_id: null,
    metadata: {},
    created_at: daysAgo(7),
    updated_at: daysAgo(4),
  },
];

// ---------------------------------------------------------------------------
// AGENT TELEMETRY (host-published, docs/12-telemetry.md): two weeks of turns
// with outcomes, failures, attention, wakes, a billing gap and eval runs, so
// Agent Analytics demos every card. Deterministic: same rows every load.
// ---------------------------------------------------------------------------
function demoTelemetry(): AgentActivity[] {
  const ATLAS = 'a1a1a1a1-0006-4000-8000-000000000006';
  const SCOUT = 'a1a1a1a1-0007-4000-8000-000000000007';
  const TASK = 'e5e5e5e5-0001-4000-8000-000000000001';
  const rows: AgentActivity[] = [];
  let n = 0;
  const row = (agent: string, type: string, metadata: Record<string, unknown>, at: string): AgentActivity => {
    n += 1;
    return {
      id: `demo-tel-${String(n).padStart(4, '0')}`, agent_id: agent, project_id: null, activity_type: type,
      title: type, description: '', reference_type: null, reference_id: null, metadata, created_at: at,
    };
  };
  const outcomes = ['idle', 'idle', 'work', 'idle', 'waiting', 'idle', 'work', 'skipped', 'idle', 'blocked'] as const;
  for (let day = 13; day >= 0; day--) {
    for (let slot = 0; slot < 10; slot++) {
      const agent = slot % 2 ? SCOUT : ATLAS;
      const outcome = outcomes[(slot + day) % outcomes.length];
      const minutes = outcome === 'work' ? 18 + ((slot * 7 + day) % 25) : outcome === 'skipped' ? 0.2 : 2 + ((slot + day) % 3);
      const start = dayAtTime(day, 8 + slot, (day * 7) % 50);
      const ms = Math.round(minutes * 60_000);
      const finished = new Date(Date.parse(start) + ms).toISOString();
      // The oldest week predates outcomes: those turns read as unlabelled.
      const labelled = day < 9;
      rows.push(row(agent, 'turn.completed', {
        source_turn_id: `cron:demo-${day}-${slot}`, origin: 'scheduled', duration_ms: ms, started_at: start, finished_at: finished,
        job_name: slot % 3 === 0 ? 'Review' : 'Work', session_id: `cron_demo_${day}_${slot}`,
        ...(labelled ? {
          outcome, trigger: slot % 4 === 0 ? 'direct' : 'schedule', model: day < 4 ? 'gpt-5.5-codex' : 'gpt-5.4-codex',
          tokens_scope: 'turn', tokens: { input: outcome === 'work' ? 61_000 : 23_000, output: outcome === 'work' ? 4_200 : 300, cache_read: 41_000, cache_write: 0, reasoning: 900 },
        } : {}),
      }, finished));
    }
    if (day % 3 === 0) {
      const start = dayAtTime(day, 15, 10);
      rows.push(row(ATLAS, 'turn.completed', {
        source_turn_id: `msg:demo-${day}:1`, origin: 'directed', duration_ms: 25 * 60_000, started_at: start,
        finished_at: new Date(Date.parse(start) + 25 * 60_000).toISOString(), outcome: 'work', session_id: 'tg_demo', model: 'gpt-5.5-codex', tokens_scope: 'session_usage',
      }, start));
      rows.push(row(ATLAS, 'attention.message', { kind: 'telegram_reply', at: dayAtTime(day, 15, 30), solicited: true, session_id: 'tg_demo' }, dayAtTime(day, 15, 33)));
    }
    rows.push(row(SCOUT, 'attention.message', { kind: 'cron_delivery', at: dayAtTime(day, 9, 5), solicited: false, job_name: 'Morning digest' }, dayAtTime(day, 9, 8)));
    rows.push(row(SCOUT, 'dispatch.wake', { kind: 'state_change', at: dayAtTime(day, 11, 2), waited_seconds: (day * 13) % 50 }, dayAtTime(day, 11, 3)));
  }
  rows.push(row(ATLAS, 'attention.message', { kind: 'blocking_question', at: dayAtTime(4, 13, 0), solicited: false, task_id: TASK }, dayAtTime(4, 13, 2)));
  rows.push(row(ATLAS, 'blocked', { task_id: TASK, reason: 'Needs the brand fonts licence' }, dayAtTime(4, 13, 0)));
  rows.push(row(ATLAS, 'billing.resumed', { task_id: TASK }, dayAtTime(4, 16, 40)));
  rows.push(row(ATLAS, 'turn.failed', { source_turn_id: 'cron:demo-f1', failure: 'dead', has_completed_turn: false, started_at: dayAtTime(6, 14, 0), finished_at: dayAtTime(6, 14, 11), duration_ms: 11 * 60_000, job_name: 'Work', trigger: 'schedule', error: 'Process exited while running tools' }, dayAtTime(6, 14, 25)));
  rows.push(row(SCOUT, 'turn.failed', { source_turn_id: 'cron:demo-f2', failure: 'unknown', has_completed_turn: false, started_at: dayAtTime(3, 10, 0), job_name: 'Review', trigger: 'schedule', error: 'Scheduler restarted under the turn' }, dayAtTime(3, 10, 30)));
  rows.push(row(SCOUT, 'agent.restarted', { kind: 'container', started_at: dayAtTime(3, 10, 1), deploy_commit: '6d7b1b2' }, dayAtTime(3, 10, 2)));
  rows.push(row(ATLAS, 'billing.gap', { start: dayAtTime(2, 14, 3), end: dayAtTime(2, 14, 12), minutes: 9, phase: 'mid_turn', origin: 'scheduled', source_turn_id: 'cron:demo-2-2', task_id: TASK }, dayAtTime(1, 9, 0)));
  rows.push(row(ATLAS, 'billing.gap', { start: dayAtTime(5, 10, 0), end: dayAtTime(5, 10, 4), minutes: 4, phase: 'before_timer', origin: 'scheduled', source_turn_id: 'cron:demo-5-4' }, dayAtTime(1, 9, 0)));
  for (const [day, score, model, complete] of [[12, 17, 'gpt-5.4-codex', true], [8, 18, 'gpt-5.4-codex', true], [5, 6, 'gpt-5.5-codex', false], [3, 19, 'gpt-5.5-codex', true]] as const) {
    rows.push(row(SCOUT, 'eval.result', { suite: 'finance', score, total: complete ? 20 : 7, complete, model, started_at: dayAtTime(day, 20, 0) }, dayAtTime(day, 20, 30)));
  }
  return rows;
}

// ---------------------------------------------------------------------------
// AGENT ACTIVITY
// ---------------------------------------------------------------------------
export const demoAgentActivity: AgentActivity[] = [
  ...demoTelemetry(),
  // Atlas stops on the CSV export: a typed blocked event, so it shows as Blocked in Needs you.
  { id: 'aact-0199-4000-8000-000000000199', agent_id: 'a1a1a1a1-0006-4000-8000-000000000006', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', activity_type: 'blocked', title: 'Blocked: Which storage bucket should the exports go to?', description: '', reference_type: 'task', reference_id: 'e5e5e5e5-0099-4000-8000-000000000099', metadata: { task_id: 'e5e5e5e5-0099-4000-8000-000000000099', task_title: 'Add CSV export to reports', reason: 'Which storage bucket should the exports go to? Production has two and I do not want to guess.' }, created_at: hoursAgo(1) },
  // Atlas's pending billed session (te-0010): narration landing inside the
  // session window so the agent session review modal shows a real timeline.
  { id: 'aact-0101-4000-8000-000000000101', agent_id: 'a1a1a1a1-0006-4000-8000-000000000006', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', activity_type: 'task_started', title: 'Starting: Add CSV export to reports', description: '', reference_type: null, reference_id: null, metadata: {}, created_at: dayAtTime(1, 9, 2) },
  { id: 'aact-0102-4000-8000-000000000102', agent_id: 'a1a1a1a1-0006-4000-8000-000000000006', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', activity_type: 'custom', title: 'Workspace ready: cloned bloomwell-app on branch atlas/csv-export', description: 'Verified', reference_type: null, reference_id: null, metadata: {}, created_at: dayAtTime(1, 9, 8) },
  { id: 'aact-0103-4000-8000-000000000103', agent_id: 'a1a1a1a1-0006-4000-8000-000000000006', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', activity_type: 'custom', title: 'Implementation started: stream rows through a worker to keep exports under memory limits', description: 'Verified', reference_type: null, reference_id: null, metadata: {}, created_at: dayAtTime(1, 9, 26) },
  { id: 'aact-0104-4000-8000-000000000104', agent_id: 'a1a1a1a1-0006-4000-8000-000000000006', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', activity_type: 'custom', title: 'Checkpoint audit passed: 3 of 4 criteria underway, continuing', description: 'Verified', reference_type: null, reference_id: null, metadata: {}, created_at: dayAtTime(1, 10, 5) },
  { id: 'aact-0105-4000-8000-000000000105', agent_id: 'a1a1a1a1-0006-4000-8000-000000000006', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', activity_type: 'custom', title: 'Verification started: lint, typecheck, tests, build', description: 'Verified', reference_type: null, reference_id: null, metadata: {}, created_at: dayAtTime(1, 10, 22) },
  { id: 'aact-0106-4000-8000-000000000106', agent_id: 'a1a1a1a1-0006-4000-8000-000000000006', project_id: 'c3c3c3c3-0002-4000-8000-000000000002', activity_type: 'task_completed', title: 'PR opened: bloomwell-app#214 CSV export for reports', description: '', reference_type: null, reference_id: null, metadata: {}, created_at: dayAtTime(1, 10, 40) },
  {
    id: 'aact-0001-4000-8000-000000000001',
    agent_id: 'a1a1a1a1-0006-4000-8000-000000000006',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    activity_type: 'suggestion_created',
    title: 'Proposed: Color palette usage examples for dark backgrounds',
    description: 'Atlas analyzed the brand guide and identified a gap in dark-background color usage documentation.',
    reference_type: 'suggestion',
    reference_id: 'sug-0001-4000-8000-000000000001',
    metadata: {},
    created_at: hoursAgo(3),
  },
  {
    id: 'aact-0002-4000-8000-000000000002',
    agent_id: 'a1a1a1a1-0007-4000-8000-000000000007',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    activity_type: 'suggestion_created',
    title: 'Proposed: Session timeout handling for patient portal',
    description: 'Scout identified a HIPAA compliance gap in the current authentication flow.',
    reference_type: 'suggestion',
    reference_id: 'sug-0002-4000-8000-000000000002',
    metadata: {},
    created_at: hoursAgo(5),
  },
  {
    id: 'aact-0003-4000-8000-000000000003',
    agent_id: 'a1a1a1a1-0007-4000-8000-000000000007',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    activity_type: 'research_completed',
    title: 'Completed HIPAA technical safeguards research',
    description: 'Scout reviewed HIPAA §164.312 technical safeguards and compiled a checklist of requirements relevant to the patient portal architecture.',
    reference_type: null,
    reference_id: null,
    metadata: { findings_count: 12 },
    created_at: hoursAgo(8),
  },
  {
    id: 'aact-0004-4000-8000-000000000004',
    agent_id: 'a1a1a1a1-0006-4000-8000-000000000006',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    activity_type: 'research_completed',
    title: 'Completed competitor brand analysis',
    description: 'Atlas analyzed 5 competing financial advisory firms for visual identity trends, color usage, and digital presence quality.',
    reference_type: 'goal',
    reference_id: 'goal-0003-4000-8000-000000000003',
    metadata: { competitors_analyzed: 5 },
    created_at: daysAgo(1),
  },
  {
    id: 'aact-0005-4000-8000-000000000005',
    agent_id: 'a1a1a1a1-0006-4000-8000-000000000006',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    activity_type: 'suggestion_created',
    title: 'Proposed: Staging environment with CMS preview',
    description: 'Atlas identified that content reviewers are blocked waiting on developer deploys.',
    reference_type: 'suggestion',
    reference_id: 'sug-0003-4000-8000-000000000003',
    metadata: {},
    created_at: hoursAgo(8),
  },
  {
    id: 'aact-0006-4000-8000-000000000006',
    agent_id: 'a1a1a1a1-0007-4000-8000-000000000007',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    activity_type: 'suggestion_created',
    title: 'Proposed: Audit third-party dependencies for BAA coverage',
    description: 'Scout flagged 4 third-party services that handle PHI without confirmed Business Associate Agreements.',
    reference_type: 'suggestion',
    reference_id: 'sug-0004-4000-8000-000000000004',
    metadata: {},
    created_at: hoursAgo(12),
  },
  {
    id: 'aact-0007-4000-8000-000000000007',
    agent_id: 'a1a1a1a1-0007-4000-8000-000000000007',
    project_id: 'c3c3c3c3-0002-4000-8000-000000000002',
    activity_type: 'task_started',
    title: 'Started working on appointment booking flow',
    description: 'Scout began implementing the multi-step appointment booking form after the suggestion was approved.',
    reference_type: 'task',
    reference_id: 'd4d4d4d4-0003-4000-8000-000000000003',
    metadata: {},
    created_at: daysAgo(1),
  },
  {
    id: 'aact-0008-4000-8000-000000000008',
    agent_id: 'a1a1a1a1-0006-4000-8000-000000000006',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    activity_type: 'status_changed',
    title: 'Marked "Competitor brand audit" goal as achieved',
    description: 'Atlas completed the analysis and the goal has been marked as achieved.',
    reference_type: 'goal',
    reference_id: 'goal-0003-4000-8000-000000000003',
    metadata: {},
    created_at: daysAgo(8),
  },
];

// ---------------------------------------------------------------------------
// PORTAL ANALYTICS (demo)
// ---------------------------------------------------------------------------
//
// The real analytics modal hits /api/projects/[id]/portal-analytics. Demo mode
// short-circuits that and synthesizes a plausible rollup so the UI is never
// empty in demos.

function minutesAgo(n: number): string {
  return new Date(Date.now() - n * 60_000).toISOString();
}

interface DemoSessionSeed extends Partial<PortalSessionSummary> {
  session_id: string;
  portal_settings_id: string;
  project_id: string;
  started_at: string;
  last_seen_at: string;
}

function buildDemoSession(seed: DemoSessionSeed): PortalSessionSummary {
  const start = new Date(seed.started_at).getTime();
  const end = new Date(seed.last_seen_at).getTime();
  return {
    session_id: seed.session_id,
    portal_settings_id: seed.portal_settings_id,
    project_id: seed.project_id,
    started_at: seed.started_at,
    last_seen_at: seed.last_seen_at,
    duration_seconds: Math.max(0, Math.round((end - start) / 1000)),
    event_count: seed.event_count ?? 6,
    views: seed.views ?? 1,
    files_downloaded: seed.files_downloaded ?? 0,
    files_previewed: seed.files_previewed ?? 0,
    invoices_viewed: seed.invoices_viewed ?? 0,
    invoice_pdfs_downloaded: seed.invoice_pdfs_downloaded ?? 0,
    sections_viewed: seed.sections_viewed ?? 3,
    credentials_submitted: seed.credentials_submitted ?? 0,
    pin_failures: seed.pin_failures ?? 0,
    had_failed_pin: seed.had_failed_pin ?? false,
    ip_address: seed.ip_address ?? null,
    ip_hash: seed.ip_hash ?? null,
    user_agent: seed.user_agent ?? null,
    referrer: seed.referrer ?? null,
    device_type: seed.device_type ?? 'desktop',
    browser: seed.browser ?? 'Chrome 138',
    os: seed.os ?? 'macOS 15',
    accept_language: seed.accept_language ?? 'en-US,en;q=0.9',
    timezone: seed.timezone ?? 'America/Denver',
    language: seed.language ?? 'en-US',
    screen_width: seed.screen_width ?? 1920,
    screen_height: seed.screen_height ?? 1080,
    viewport_width: seed.viewport_width ?? 1440,
    viewport_height: seed.viewport_height ?? 900,
    connection_type: seed.connection_type ?? '4g',
    color_scheme: seed.color_scheme ?? 'light',
    reduced_motion: seed.reduced_motion ?? false,
  };
}

const DEMO_SESSION_SEEDS: DemoSessionSeed[] = [
  {
    session_id: '11111111-1111-4111-8111-000000000001',
    portal_settings_id: 'ps-0001-4000-8000-000000000001',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    started_at: minutesAgo(45),
    last_seen_at: minutesAgo(38),
    event_count: 12, views: 1, files_previewed: 2, files_downloaded: 1, invoices_viewed: 1, invoice_pdfs_downloaded: 1, sections_viewed: 5,
    ip_address: '174.62.83.41', ip_hash: 'a1b2c3d4e5f60718',
    user_agent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    browser: 'Safari 18', os: 'macOS 15', device_type: 'desktop',
    timezone: 'America/New_York', language: 'en-US',
    viewport_width: 1680, viewport_height: 1050,
  },
  {
    session_id: '11111111-1111-4111-8111-000000000002',
    portal_settings_id: 'ps-0001-4000-8000-000000000001',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    started_at: hoursAgo(6),
    last_seen_at: new Date(Date.now() - 6 * 3_600_000 + 4 * 60_000).toISOString(),
    event_count: 8, views: 1, files_previewed: 1, sections_viewed: 4,
    ip_address: '174.62.83.41', ip_hash: 'a1b2c3d4e5f60718',
    user_agent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    browser: 'Safari iOS 18', os: 'iOS 18.0', device_type: 'mobile',
    timezone: 'America/New_York', language: 'en-US',
    screen_width: 393, screen_height: 852, viewport_width: 393, viewport_height: 660,
    connection_type: '4g',
  },
  {
    session_id: '11111111-1111-4111-8111-000000000003',
    portal_settings_id: 'ps-0001-4000-8000-000000000001',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    started_at: daysAgo(2),
    last_seen_at: new Date(Date.now() - 2 * 86_400_000 + 11 * 60_000).toISOString(),
    event_count: 16, views: 2, files_previewed: 4, files_downloaded: 3, invoices_viewed: 2, invoice_pdfs_downloaded: 1, sections_viewed: 6,
    ip_address: '174.62.83.41', ip_hash: 'a1b2c3d4e5f60718',
    browser: 'Chrome 138', os: 'Windows 10/11', device_type: 'desktop',
    timezone: 'America/New_York', language: 'en-US',
    viewport_width: 1920, viewport_height: 1080,
  },
  {
    session_id: '11111111-1111-4111-8111-000000000004',
    portal_settings_id: 'ps-0001-4000-8000-000000000001',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    started_at: daysAgo(5),
    last_seen_at: new Date(Date.now() - 5 * 86_400_000 + 2 * 60_000).toISOString(),
    event_count: 5, views: 1, sections_viewed: 2,
    ip_address: '45.92.176.11', ip_hash: '7f8e9d0c1b2a3344',
    browser: 'Firefox 130', os: 'Linux', device_type: 'desktop',
    timezone: 'Europe/London', language: 'en-GB',
    color_scheme: 'dark',
  },
  {
    session_id: '11111111-1111-4111-8111-000000000005',
    portal_settings_id: 'ps-0001-4000-8000-000000000001',
    project_id: 'c3c3c3c3-0001-4000-8000-000000000001',
    started_at: daysAgo(8),
    last_seen_at: new Date(Date.now() - 8 * 86_400_000 + 30_000).toISOString(),
    event_count: 3, views: 0, pin_failures: 3, had_failed_pin: true,
    ip_address: '203.0.113.99', ip_hash: '0000deadbeef0001',
    browser: 'Chrome 138', os: 'Windows 10/11', device_type: 'desktop',
    timezone: 'Asia/Shanghai', language: 'zh-CN',
  },
];

/** Synthesize a 30-day analytics rollup for one demo portal. The session ids
 *  are stable so expanding a row twice shows the same timeline. */
export function buildDemoPortalAnalytics(
  portalSettingsId: string,
  projectId: string,
): PortalAnalyticsResponse {
  const sessions = DEMO_SESSION_SEEDS
    .filter(s => s.portal_settings_id === portalSettingsId)
    .map(buildDemoSession);

  const totals = {
    total_events: sessions.reduce((s, x) => s + x.event_count, 0),
    total_sessions: sessions.length,
    unique_ip_hashes: new Set(sessions.map(s => s.ip_hash).filter(Boolean)).size,
    last_seen_at: sessions[0]?.last_seen_at ?? null,
    avg_duration_seconds: sessions.length === 0
      ? 0
      : Math.round(sessions.reduce((s, x) => s + x.duration_seconds, 0) / sessions.length),
    total_pin_failures: sessions.reduce((s, x) => s + x.pin_failures, 0),
  };

  return {
    range_days: 30,
    totals,
    // Left empty so the dashboard derives day buckets in the admin's local
    // timezone from the sessions array (matches the real API contract).
    views_by_day: [],
    sessions,
    top_sections: [
      { section: 'show_progress',    views: 5 },
      { section: 'show_files',       views: 4 },
      { section: 'show_invoices',    views: 3 },
      { section: 'show_hours',       views: 2 },
    ],
    top_files: [
      { file_id: 'demo-file-brand-guide',  name: 'Brand Guidelines v3.pdf',  mime_type: 'application/pdf', previews: 4, downloads: 2 },
      { file_id: 'demo-file-design-mocks', name: 'Homepage Mockups.zip',     mime_type: 'application/zip', previews: 3, downloads: 1 },
      { file_id: 'demo-file-final-assets', name: 'Final Logo Assets.zip',    mime_type: 'application/zip', previews: 1, downloads: 1 },
    ],
    top_invoices: demoProjectInvoices
      .filter((invoice) => invoice.project_id === projectId && invoice.status !== 'draft')
      .slice(0, 2)
      .map((invoice, i) => ({ invoice_id: invoice.id, invoice_number: invoice.invoice_number, amount: invoice.amount, views: 3 - i, pdf_downloads: 2 - i * 2 })),
    pin_failures: sessions
      .filter(s => s.had_failed_pin)
      .map(s => ({
        created_at: s.started_at,
        ip_address: s.ip_address,
        ip_hash: s.ip_hash,
        user_agent: s.user_agent,
        country_hint: null,
      })),
  };
}

// ---------------------------------------------------------------------------
// TASK TEMPLATES
// ---------------------------------------------------------------------------
// Repeat work set up once: one task, a launch playbook planned back from its
// launch date with roles and dependencies, and two project templates, so
// The Templates page, the picker and the run flow have something real to
// open in the demo.
const demoTemplate = (template: Omit<TaskTemplateView, 'item_count' | 'task_count' | 'project_name' | 'created_by_name' | 'scope'>): TaskTemplateView => {
  const items = assignTemplateKeys(template.items);
  return {
    ...template,
    items,
    scope: template.project_id ? 'project' : 'workspace',
    key_dates: template.key_dates ?? [{ key: 'start', label: 'Start date' }],
    roles: template.roles ?? [],
    guidance: template.guidance ?? '',
    item_count: items.length,
    task_count: items.reduce((sum, task) => sum + 1 + task.subtasks.length, 0),
    project_name: demoProjects.find(p => p.id === template.project_id)?.name ?? null,
    created_by_name: demoTeam.find(m => m.id === template.created_by)?.name ?? null,
  };
};

export const DEMO_TEMPLATE_PRINT = 'e7e7e7e7-0004-4000-8000-000000000004';
export const DEMO_TEMPLATE_WEBSITE = 'e7e7e7e7-0005-4000-8000-000000000005';

const websiteStep = (step: Pick<TemplateTask, 'title' | 'role' | 'date_rule'> & Partial<TemplateTask> & { key: string }): TemplateTask => ({
  description: '', priority: 'medium', tags: ['website'], assignee: null, due_in_days: null, subtasks: [], ...step,
});

export const demoTaskTemplates: TaskTemplateView[] = [
  demoTemplate({
    id: DEMO_TEMPLATE_WEBSITE,
    name: 'Website build',
    description: 'From kickoff to handover. Design, content and hosting run side by side.',
    project_id: null,
    guidance: 'Agree the client review time before you start. Everything counts from the kickoff.',
    key_dates: [{ key: 'kickoff', label: 'Kickoff' }],
    inputs: [{ key: 'review_time', label: 'Client review', unit: 'days', default: 5 }],
    day_off: 'next',
    roles: [
      { key: 'lead', label: 'Project lead', required: true, owner: true, default_member_id: TM1 },
      { key: 'designer', label: 'Designer', default_member_id: TM3 },
      { key: 'writer', label: 'Writer', default_member_id: TM2 },
      { key: 'developer', label: 'Developer', default_member_id: TM4 },
    ],
    fields: [{ key: 'site', label: 'Site' }],
    items: [
      websiteStep({ key: 'discovery', title: 'Run discovery for {site}', role: 'lead', priority: 'high', date_rule: { from: 'kickoff', days: 5, work_days: 5 } }),
      websiteStep({ key: 'wireframes', title: 'Draw the wireframes', role: 'designer', date_rule: { from: 'discovery', weeks: 1 }, depends_on: ['discovery'] }),
      websiteStep({
        key: 'design', title: 'Design the pages', role: 'designer', date_rule: { from: 'wireframes', weeks: 2 }, depends_on: ['wireframes'],
        subtasks: [
          websiteStep({ key: 'design_home', title: 'Design the home page', role: 'designer', date_rule: { from: 'wireframes', weeks: 1 } }),
          websiteStep({ key: 'design_inner', title: 'Design the inner pages', role: 'designer', date_rule: { from: 'wireframes', weeks: 2 } }),
        ],
      }),
      websiteStep({ key: 'content', title: 'Collect the content', role: 'writer', date_rule: { from: 'discovery', weeks: 1 }, depends_on: ['discovery'] }),
      websiteStep({ key: 'writing', title: 'Write the pages', role: 'writer', date_rule: { from: 'content', weeks: 2 }, depends_on: ['content'] }),
      websiteStep({ key: 'hosting', title: 'Set up hosting', role: 'developer', date_rule: { from: 'discovery', days: 3 }, depends_on: ['discovery'] }),
      websiteStep({ key: 'build', title: 'Build {site}', role: 'developer', priority: 'high', date_rule: { from: 'design', weeks: 3, not_before: [{ from: 'writing', days: 2 }], work_days: 15 }, depends_on: ['design', 'writing', 'hosting'] }),
      websiteStep({ key: 'review', title: 'Review {site} with the client', role: 'lead', date_rule: { from: 'build', input: { key: 'review_time', sign: 1 } }, depends_on: ['build'] }),
      websiteStep({ key: 'go_live', title: 'Go live', role: 'developer', priority: 'urgent', milestone: true, date_rule: { from: 'review', days: 2 }, depends_on: ['review'] }),
      websiteStep({ key: 'handover', title: 'Hand over and train the client', role: 'lead', date_rule: { from: 'go_live', weeks: 1 }, depends_on: ['go_live'] }),
    ],
    version: 2, run_count: 5, last_run_at: daysAgo(7), created_by: TM1, created_at: daysAgo(120), updated_at: daysAgo(100),
  }),
  demoTemplate({
    id: 'e7e7e7e7-0001-4000-8000-000000000001',
    name: 'Monthly payroll upload',
    description: 'Use it on the first working day of each month.',
    project_id: null,
    fields: [{ key: 'month', label: 'Month' }],
    items: [
      { title: 'Upload the {month} payroll sheet', description: 'Export hours from the timesheet, check them, then upload the sheet to the payroll provider.', priority: 'high', tags: ['payroll'], assignee: 'runner', due_in_days: 3, subtasks: [] },
    ],
    version: 2, run_count: 4, last_run_at: daysAgo(24), created_by: TM1, created_at: daysAgo(130), updated_at: daysAgo(60),
  }),
  demoTemplate({
    id: 'e7e7e7e7-0002-4000-8000-000000000002',
    name: 'Product launch',
    description: 'Everything a new product launch needs, planned back from the launch date.',
    project_id: null,
    guidance: 'Set the launch date from the release plan. The copywriter writes the announcement; the reviewer checks it before it goes out.',
    key_dates: [{ key: 'kickoff', label: 'Kickoff' }, { key: 'launch', label: 'Launch date', main: true }],
    roles: [
      { key: 'designer', label: 'Designer', required: true, default_member_id: TM3 },
      { key: 'copywriter', label: 'Copywriter', default_member_id: TM2 },
      { key: 'reviewer', label: 'Reviewer', default_member_id: null },
    ],
    fields: [{ key: 'product', label: 'Product' }, { key: 'tier', label: 'Launch tier', type: 'choice', options: ['Small', 'Major'] }],
    items: [
      {
        key: 'brief', title: 'Write the {product} launch brief', description: 'Who {product} is for, what is new, and the launch date.', priority: 'high', tags: ['launch'], assignee: 'runner', anchor: 'kickoff', due_in_days: 2,
        subtasks: [
          { title: 'Agree the {product} launch date', description: '', priority: 'medium', tags: [], assignee: 'runner', anchor: 'kickoff', due_in_days: 1 },
          { title: 'List who needs to know', description: '', priority: 'medium', tags: [], assignee: 'runner', anchor: 'kickoff', due_in_days: 2 },
        ],
      },
      { key: 'assets', title: 'Design the {product} launch assets', description: 'Hero image, social cards and an email header.', priority: 'medium', tags: ['launch', 'design'], assignee: null, role: 'designer', anchor: 'launch', due_in_days: -14, depends_on: ['brief'], subtasks: [] },
      { key: 'copy', title: 'Write the {product} announcement ({tier} launch)', description: '', priority: 'medium', tags: ['launch'], assignee: null, role: 'copywriter', anchor: 'launch', due_in_days: -7, depends_on: ['brief'], subtasks: [] },
      { key: 'review', title: 'Review the {product} announcement', description: '', priority: 'medium', tags: ['launch'], assignee: null, role: 'reviewer', anchor: 'launch', due_in_days: -3, depends_on: ['copy', 'assets'], subtasks: [] },
      { key: 'ship', title: 'Launch {product}', description: '', priority: 'urgent', tags: ['launch'], assignee: 'runner', anchor: 'launch', due_in_days: 0, depends_on: ['review'], subtasks: [] },
      { key: 'retro', title: 'Review how the {product} launch went', description: 'What worked, what to change next time.', priority: 'low', tags: ['launch'], assignee: 'runner', anchor: 'launch', due_in_days: 14, depends_on: ['ship'], subtasks: [] },
    ],
    version: 3, run_count: 2, last_run_at: daysAgo(9), created_by: TM1, created_at: daysAgo(90), updated_at: daysAgo(12),
  }),
  demoTemplate({
    id: 'e7e7e7e7-0003-4000-8000-000000000003',
    name: 'Bloomwell sprint review',
    description: 'At the end of every two-week sprint with the Bloomwell team.',
    project_id: P_BLOOM,
    fields: [{ key: 'sprint', label: 'Sprint' }],
    items: [
      {
        title: 'Run the sprint {sprint} review with Bloomwell', description: 'Demo what shipped and agree what comes next.', priority: 'medium', tags: ['sprint'], assignee: 'runner', due_in_days: 0,
        subtasks: [
          { title: 'Record the sprint {sprint} demo', description: '', priority: 'medium', tags: [], assignee: TM3, due_in_days: 0 },
          { title: 'Send the sprint {sprint} notes to the client', description: '', priority: 'medium', tags: [], assignee: 'runner', due_in_days: 1 },
        ],
      },
      { title: 'Plan sprint {sprint} retro actions', description: '', priority: 'low', tags: ['sprint'], assignee: null, due_in_days: 2, subtasks: [] },
    ],
    version: 1, run_count: 6, last_run_at: daysAgo(3), created_by: TM1, created_at: daysAgo(17), updated_at: daysAgo(17),
  }),
  demoTemplate({
    id: DEMO_TEMPLATE_PRINT,
    name: 'Print run for an event',
    description: 'Cards, letterhead and anything printed, ready before an event.',
    project_id: P_CREST,
    guidance: 'Ask the printer for their deadline first; the event date comes from the client.',
    key_dates: [{ key: 'print_deadline', label: 'Print deadline' }, { key: 'event', label: 'Event date', main: true }],
    roles: [{ key: 'designer', label: 'Designer', required: true, default_member_id: TM3 }],
    fields: [{ key: 'event_name', label: 'Event name' }],
    items: [
      { key: 'files', title: 'Prepare print files for {event_name}', description: 'CMYK PDFs with bleed.', priority: 'high', tags: ['print'], assignee: null, role: 'designer', anchor: 'print_deadline', due_in_days: -5, subtasks: [] },
      { key: 'proof', title: 'Approve the printer proof', description: '', priority: 'high', tags: ['print'], assignee: 'runner', anchor: 'print_deadline', due_in_days: -1, depends_on: ['files'], subtasks: [] },
      { key: 'deliver', title: 'Get the prints delivered for {event_name}', description: '', priority: 'medium', tags: ['print'], assignee: 'runner', anchor: 'event', due_in_days: -3, depends_on: ['proof'], subtasks: [] },
    ],
    version: 1, run_count: 1, last_run_at: daysAgo(20), created_by: TM1, created_at: daysAgo(40), updated_at: daysAgo(40),
  }),
];

/** Who used the demo templates last, for each one's Recent uses. */
export function demoTaskTemplateRuns(templateId: string): TaskTemplateRunView[] {
  const template = demoTaskTemplates.find(t => t.id === templateId);
  if (!template) return [];
  const project = template.project_id ?? P_CREST;
  const projectName = demoProjects.find(p => p.id === project)?.name ?? null;
  const people = [TM1, TM2, TM3];
  const previous: TaskTemplateRunView[] = Array.from({ length: Math.min(template.run_count, 3) }, (_, i) => ({
    id: templateId.slice(0, 32) + String(i).padStart(4, '0'),
    template_id: templateId,
    template_version: template.version,
    template_name: template.name,
    project_id: project,
    project_name: projectName,
    run_by: people[i % people.length],
    run_by_name: demoTeam.find(m => m.id === people[i % people.length])?.name ?? null,
    via: 'app' as const,
    schedule_id: null,
    start_date: daysAgo(3 + i * 14).slice(0, 10),
    values: {},
    task_ids: [],
    created_at: daysAgo(3 + i * 14),
    key_dates: {},
    role_members: Object.fromEntries((template.roles ?? []).filter(r => r.default_member_id).map(r => [r.key, r.default_member_id as string])),
    initiative_id: templateId === DEMO_TEMPLATE_PRINT && i === 0 ? DEMO_PROJECT_SECTION_PRINT
      : templateId === DEMO_TEMPLATE_LAUNCH && i === 0 ? DEMO_PROJECT_SECTION_LAUNCH : null,
  }));
  const linked = demoProjectSectionTemplateRuns.filter(entry => entry.run.template_id === templateId);
  const rows = linked.map(({ run, template_version, tasks, project_id, initiative_id, run_name, values, role_members, dates: started }): TaskTemplateRunView => {
    const dates = Object.fromEntries(run.key_dates.map(k => [k.key, k.date]));
    return {
      id: run.run_id, template_id: templateId, template_version: template_version ?? template.version, template_name: run.template_name,
      run_name: run_name ?? demoProjectSections.find(section => section.id === initiative_id)?.name ?? run.template_name,
      project_id, project_name: demoProjects.find(p => p.id === project_id)?.name ?? null, run_by_name: run.run_by_name,
      run_by: null, via: 'app', schedule_id: null, start_date: dates.start ?? run.key_dates[0]?.date ?? '',
      created_at: run.created_at, values: values ?? {}, task_ids: tasks.map(task => task.task_id),
      key_dates: dates, inputs: { ...started?.inputValues }, schedule_dates: run.key_dates, initiative_id, role_members: role_members ?? previous[0]?.role_members,
    };
  });
  return [...rows, ...previous.filter(row => !linked.some(entry => entry.run.run_id === row.id))]
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
}

// ---------------------------------------------------------------------------
// A live template run (NeoForge's launch, made from Product launch) to change
// dates on, and a run an agent drafted for a person to approve.
// ---------------------------------------------------------------------------
const DEMO_TEMPLATE_LAUNCH = 'e7e7e7e7-0002-4000-8000-000000000002';
const DEMO_ATLAS = 'a1a1a1a1-0006-4000-8000-000000000006';
const dayFromNow = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const shiftDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const LAUNCH_KEY_DATES = { kickoff: dayFromNow(-6), launch: dayFromNow(24) };
const LAUNCH_VALUES = { product: 'NeoForge site', tier: 'Major' };
const launchTemplate = demoTaskTemplates.find(t => t.id === DEMO_TEMPLATE_LAUNCH)!;
const launchPlan = planRun(assignTemplateKeys(launchTemplate.items), {
  keyDates: LAUNCH_KEY_DATES, defaultAnchor: 'kickoff', values: LAUNCH_VALUES, runnerId: TM1,
  roleMembers: { designer: TM3, copywriter: TM2, reviewer: DEMO_ATLAS },
});
const launchTaskId = (n: number) => `e5e5e5e5-0101-4000-8000-${String(100 + n).padStart(12, '0')}`;
/** The brief is done; the launch day was moved by hand (two days later than planned), so changing dates keeps it unless opted in. */
const LAUNCH_STATUS: Record<string, Task['status']> = { brief: 'done', assets: 'in_progress' };
const demoLaunchLinks: RunTaskLink[] = [];
let launchCount = 0;
const launchTask = (task: (typeof launchPlan)[number] | (typeof launchPlan)[number]['subtasks'][number], order: number, parent: { id: string; status: Task['status'] } | null): DemoTask => {
  const id = launchTaskId(++launchCount);
  const status = parent ? (parent.status === 'done' ? 'done' : 'todo') : LAUNCH_STATUS[task.key ?? ''] ?? 'todo';
  const due = task.key === 'ship' && task.due_date ? shiftDay(task.due_date, 2) : task.due_date;
  demoLaunchLinks.push({ task_id: id, item_key: task.key as string, planned_due_date: task.due_date, planned_start_date: task.start_date ?? null });
  return {
    id, project_id: 'c3c3c3c3-0003-4000-8000-000000000003', parent_task_id: parent?.id ?? null, initiative_id: DEMO_PROJECT_SECTION_LAUNCH,
    title: task.title, description: task.description, status, priority: task.priority, assignee_ids: task.assignee_id ? [task.assignee_id] : [],
    due_date: due, tags: task.tags, comments: [], sort_order: order, completed_at: status === 'done' ? daysAgo(3) : null,
    template_run_id: DEMO_TEMPLATE_LAUNCH.slice(0, 32) + '0000', ...(status === 'done' ? { finished_on: daysAgo(3).slice(0, 10) } : {}),
    created_by: TM1, created_at: daysAgo(8), updated_at: daysAgo(1),
  };
};
// Appended to the task list (it is built above, before the templates it is planned from).
demoTasks.push(...launchPlan.flatMap((task, order) => {
  const parent = launchTask(task, order, null);
  return [parent, ...task.subtasks.map((subtask, j) => launchTask(subtask, j, parent))];
}));

/**
 * Template runs drafted for a person to approve. Atlas drafted the pricing
 * page launch from Product launch (version 2; the template is at 3 now): one
 * step added, the retro left out.
 */
export const demoTemplateDrafts: TemplateDraftView[] = [
  {
    id: 'd7d7d7d7-0001-4000-8000-000000000001',
    template_id: DEMO_TEMPLATE_LAUNCH,
    template_name: 'Product launch',
    template_version: 2,
    current_template_version: 3,
    template_changed: true,
    project_id: 'c3c3c3c3-0003-4000-8000-000000000003',
    project_name: 'NeoForge Website',
    status: 'pending',
    note: 'The pricing page ships with the Series B announcement, so the launch date comes from the press calendar. A small launch: I left out the retro and added a sales briefing.',
    key_dates: { kickoff: dayFromNow(3), launch: dayFromNow(31) },
    key_date_labels: { kickoff: 'Kickoff', launch: 'Launch date' },
    roles: { designer: TM3, copywriter: TM2, reviewer: TM1 },
    values: { product: 'NeoForge pricing page', tier: 'Small' },
    create_initiative: true,
    initiative: null,
    extra_steps: [
      { key: 't7', title: 'Brief the sales team on the {product}', description: 'Walk sales through the new tiers before launch day.', priority: 'medium', tags: ['launch'], assignee: null, role: 'copywriter', anchor: 'launch', due_in_days: -2, subtasks: [] },
    ],
    removed_steps: ['retro'],
    proposed_by: DEMO_ATLAS,
    proposed_by_name: 'Atlas',
    principal_id: null,
    question_id: 'a9a9a9a9-0001-4000-8000-000000000001',
    decided_by: null,
    decided_by_name: null,
    decided_at: null,
    run_id: null,
    created_at: hoursAgo(2),
    updated_at: hoursAgo(2),
  },
];

/**
 * Demo runs own only the sections they create. All runs retain their own links.
 */
export const demoProjectSectionTemplateRuns: {
  initiative_id: string | null;
  project_id: string;
  /** The template's version it started with. Left out: the one the demo comes with. */
  template_version?: number;
  run: ProjectSectionTemplateRun;
  tasks: RunTaskLink[];
  run_name?: string;
  values?: Record<string, string>;
  role_members?: Record<string, string>;
  /** What its dates depend on besides its key dates, as it started. */
  dates?: RunDates;
  /** The key dates it was made with, once they changed. */
  original?: Record<string, string>;
  /** Its own copy of the steps, once a change made one. */
  items?: TemplateTask[];
  original_finish?: string | null;
  /** Steps left out, newest state. */
  trashed?: Task[];
  changes?: DemoRunChange[];
  revision?: string;
}[] = [
  {
    initiative_id: DEMO_PROJECT_SECTION_LAUNCH,
    project_id: 'c3c3c3c3-0003-4000-8000-000000000003',
    run: {
      run_id: DEMO_TEMPLATE_LAUNCH.slice(0, 32) + '0000',
      template_id: DEMO_TEMPLATE_LAUNCH,
      template_name: 'Product launch',
      key_dates: [
        { key: 'kickoff', label: 'Kickoff', date: LAUNCH_KEY_DATES.kickoff, main: false },
        { key: 'launch', label: 'Launch date', date: LAUNCH_KEY_DATES.launch, main: true },
      ],
      run_by_name: 'Sarah Chen',
      created_at: daysAgo(8),
    },
    tasks: demoLaunchLinks,
  },
  {
    initiative_id: DEMO_PROJECT_SECTION_PRINT,
    project_id: P_CREST,
    run: {
      run_id: DEMO_TEMPLATE_PRINT.slice(0, 32) + '0000',
      template_id: DEMO_TEMPLATE_PRINT,
      template_name: 'Print run for an event',
      key_dates: [
        { key: 'print_deadline', label: 'Print deadline', date: '2026-03-25', main: false },
        { key: 'event', label: 'Event date', date: '2026-04-01', main: true },
      ],
      run_by_name: 'Sarah Chen',
      created_at: daysAgo(20),
    },
    // Planned for five days before the print deadline; moved a day by hand.
    tasks: [{ task_id: 'e5e5e5e5-0004-4000-8000-000000000004', item_key: 'files', planned_due_date: '2026-03-20' }],
  },
];

// ---------------------------------------------------------------------------
// Work under way from the Website build template: discovery took three days
// longer, the content came early, and the review date was agreed by hand.
// ---------------------------------------------------------------------------
interface DemoSite {
  project: string;
  name: string;
  description: string;
  /** The careers site, say: what its steps call it. */
  site: string;
  /** Days ago it kicked off. */
  ago: number;
  status?: ProjectSection['status'];
  health?: ProjectSection['health'];
  sort_order: number;
}
interface DemoSiteWork {
  work: ReturnType<typeof workCalendar>;
  /** Done this many working days after (or before) it was due. Late, someone said why. */
  finished: (key: string, days?: number, delay?: ChangeTemplateRunInput['delay']) => void;
  /** Given a new date this many working days later, and why. */
  later: (key: string, days: number, delay?: ChangeTemplateRunInput['delay']) => void;
  started: (...keys: string[]) => void;
  /** Someone else is on it too. */
  shared: (key: string, people: string[]) => void;
}
const demoSites: ProjectSection[] = [];
const REASON = (n: number) => `de1a7000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function demoSite({ project, name, description, site, ago, status = 'active', health = 'on_track', sort_order }: DemoSite, play: (work: DemoSiteWork) => void) {
  const n = demoSites.length;
  const section: ProjectSection = {
    id: `1d1d1d1d-${String(5 + n).padStart(4, '0')}-4000-8000-${String(5 + n).padStart(12, '0')}`, project_id: project, name, description, owner_member_id: TM1, owner_group_id: null, status, health,
    start_date: null, target_date: null, sort_order, created_by: TM1, created_at: daysAgo(ago), updated_at: daysAgo(1),
  };
  demoSites.push(section);
  const template = demoTaskTemplates.find(t => t.id === DEMO_TEMPLATE_WEBSITE)!;
  const work = workCalendar(MONDAY_TO_FRIDAY);
  const kickoff = work.isWorkday(dayFromNow(-ago)) ? dayFromNow(-ago) : work.after(dayFromNow(-ago), 1)!;
  const roleMembers = { lead: TM1, designer: TM3, writer: TM2, developer: TM4 };
  const { dates } = runDatesOf(template, {}, MONDAY_TO_FRIDAY);
  const { plan, finish, target } = planStart(template.items, template.key_dates!, { keyDates: { kickoff }, values: { site }, runnerId: TM1, roleMembers, ...dates });
  Object.assign(section, { start_date: kickoff, target_date: target });
  const runId = DEMO_TEMPLATE_WEBSITE.slice(0, 32) + String(n).padStart(4, '0');
  const ids = new Map(plan.flatMap(task => [task, ...task.subtasks]).map((task, i) => [task.key as string, `e5e5e5e5-0102-4000-8000-${String(100 + n * 20 + i).padStart(12, '0')}`]));
  const task = (step: (typeof plan)[number] | (typeof plan)[number]['subtasks'][number], order: number, parent: string | null): Task => ({
    id: ids.get(step.key as string)!, project_id: project, parent_task_id: parent, initiative_id: section.id, template_run_id: runId,
    title: step.title, description: step.description, status: 'todo', priority: step.priority, assignee_ids: step.assignee_id ? [step.assignee_id] : [],
    due_date: step.due_date, start_date: step.start_date ?? null, buffer_days: 0, milestone: step.milestone ?? false, tags: step.tags, comments: [], acceptance_criteria: [],
    blocked_by_ids: ('depends_on' in step ? step.depends_on ?? [] : []).flatMap(key => ids.get(key) ?? []), sort_order: order, completed_at: null, finished_on: null,
    created_by: TM1, created_at: daysAgo(ago), updated_at: daysAgo(1),
  } as unknown as Task);
  let tasks = plan.flatMap((step, order) => [task(step, order, null), ...step.subtasks.map((subtask, i) => task(subtask, i, ids.get(step.key as string)!))]);
  const entry: (typeof demoProjectSectionTemplateRuns)[number] = {
    initiative_id: section.id, project_id: project, run_name: name, values: { site }, role_members: roleMembers, dates, original_finish: finish,
    run: {
      run_id: runId, template_id: DEMO_TEMPLATE_WEBSITE, template_name: template.name, run_by_name: 'Sarah Chen', created_at: daysAgo(ago),
      key_dates: [{ key: 'kickoff', label: 'Kickoff', date: kickoff, main: true }],
    },
    tasks: plan.flatMap(step => [step, ...step.subtasks]).map(step => ({ task_id: ids.get(step.key as string)!, item_key: step.key as string, planned_due_date: step.due_date, planned_start_date: step.start_date ?? null })),
  };
  const context = () => ({
    tasks, template, section, projectName: demoProjects.find(p => p.id === project)?.name ?? null, nameOf: (id: string) => demoTeam.find(m => m.id === id)?.name ?? null, me: TM1, today: dayFromNow(0),
  });
  const change = (input: ChangeTemplateRunInput, kind: 'change' | 'finished', at: string) => {
    const before = entry.changes?.length ?? 0;
    const written = demoChangeRun(entry, context(), input, kind);
    if (written.apply) tasks = written.apply(tasks);
    if (written.section) Object.assign(section, written.section);
    if ((entry.changes?.length ?? 0) > before) {
      const made = entry.changes![0].entry;
      if (made.delay) made.delay.created_at = at;
      entry.changes![0].entry = { ...made, created_at: at };
    }
  };
  const dueOf = (key: string) => tasks.find(t => t.id === ids.get(key))!.due_date!;
  const edit = (key: string, patch: Partial<Task>) => { tasks = tasks.map(t => (t.id === ids.get(key) ? { ...t, ...patch } : t)); };
  play({
    work,
    finished: (key, days = 0, delay = { reason_id: REASON(2) }) => {
      const due = dueOf(key);
      const on = days ? (days > 0 ? work.after(due, days) : work.before(due, -days))! : due;
      edit(key, { status: 'done', finished_on: on, completed_at: `${on}T15:00:00Z` });
      change({ steps: [{ step: key, finished_on: on }], ...(days > 0 ? { delay } : {}) }, 'finished', `${on}T15:00:00Z`);
    },
    later: (key, days, delay) => change({ steps: [{ step: key, due_date: work.after(dueOf(key), days)! }], ...(delay ? { delay } : {}) }, 'change', daysAgo(1)),
    started: (...keys) => keys.forEach(key => edit(key, { status: 'in_progress' })),
    shared: (key, people) => edit(key, { assignee_ids: people }),
  });
  demoTasks.push(...(tasks as unknown as DemoTask[]));
  demoProjectSectionTemplateRuns.push(entry);
}

demoSite({ project: P_CREST, name: 'Website build: careers site', description: 'A careers site for Crest, with design, content and hosting side by side.', site: 'the careers site', ago: 28, sort_order: 3 }, ({ finished, later, started, shared }) => {
  finished('discovery', 3, { reason_id: REASON(3), details: 'The board met a week later than planned.' });
  finished('hosting');
  finished('content', -2);
  finished('wireframes');
  later('review', 2, { reason_id: REASON(2), waiting_on: { name: 'The client' }, details: 'Away until then.' });
  started('design', 'writing');
  // The home page is late, and Sarah is helping with it: My Tasks asks for its new date.
  shared('design_home', [TM3, TM1]);
});
demoSite({ project: P_BLOOM, name: 'Website build: help center', description: 'Answers for Bloomwell patients, in one place.', site: 'the help center', ago: 7, sort_order: 10 }, ({ finished, started }) => {
  finished('discovery', -1);
  started('wireframes', 'content');
});
demoSite({ project: 'c3c3c3c3-0003-4000-8000-000000000003', name: 'Website build: developer docs', description: 'Guides and reference for people building on NeoForge.', site: 'the developer docs', ago: 21, health: 'at_risk', sort_order: 10 }, ({ finished, later, started }) => {
  finished('discovery');
  finished('hosting', 2, { reason_id: REASON(1), waiting_on: { name: 'The hosting company' } });
  finished('wireframes');
  finished('content');
  later('design_home', 6, { reason_id: REASON(4), waiting_on: { member_id: TM2 } });
  later('design', 4, { reason_id: REASON(7), waiting_on: { name: 'NeoForge product team' } });
  later('writing', 4, { reason_id: REASON(2), waiting_on: { name: 'The client' } });
  started('design', 'writing');
});
demoSite({ project: P_CREST, name: 'Website build: investor site', description: 'On hold until the annual report is out.', site: 'the investor site', ago: 35, status: 'paused', health: null, sort_order: 4 }, ({ finished }) => {
  finished('discovery', 1);
  finished('hosting');
});
demoSite({ project: P_BLOOM, name: 'Website build: landing page', description: 'One page for the spring campaign.', site: 'the landing page', ago: 95, status: 'done', health: null, sort_order: 11 }, ({ finished }) => {
  finished('discovery');
  finished('hosting');
  finished('content', 4, { reason_id: REASON(10) });
  finished('wireframes');
  finished('design_home');
  finished('design_inner', 2);
  finished('design', 2);
  finished('writing');
  finished('build', -3);
  finished('review');
  finished('go_live');
  finished('handover');
});

// ---------------------------------------------------------------------------
// PROJECT_SECTIONS (Crest Financial Rebrand): bodies of work with their own board and log
// ---------------------------------------------------------------------------
export const demoProjectSections: ProjectSection[] = [
  {
    id: DEMO_PROJECT_SECTION_BRAND, project_id: P_CREST, name: 'Brand identity',
    description: 'A logo, palette and type system Crest can use everywhere, signed off by David before print and web start.',
    owner_member_id: TM3, owner_group_id: null, status: 'active', health: 'on_track',
    start_date: '2026-01-15', target_date: '2026-03-14', sort_order: 0, created_by: TM1, created_at: daysAgo(34), updated_at: daysAgo(2),
  },
  {
    id: DEMO_PROJECT_SECTION_WEB, project_id: P_CREST, name: 'Website relaunch',
    description: 'The new crestfinancial.com on Next.js: wireframes, build and launch, with the old URLs redirected.',
    owner_member_id: TM2, owner_group_id: null, status: 'active', health: 'at_risk',
    start_date: '2026-02-20', target_date: '2026-04-30', sort_order: 1, created_by: TM1, created_at: daysAgo(22), updated_at: daysAgo(1),
  },
  {
    id: DEMO_PROJECT_SECTION_PRINT, project_id: P_CREST, name: 'Print collateral',
    description: 'Business cards, letterhead and envelopes in the new identity, in time for the April 5 conference.',
    owner_member_id: TM1, owner_group_id: null, status: 'planned', health: null,
    start_date: '2026-03-15', target_date: '2026-04-01', sort_order: 2, created_by: TM1, created_at: daysAgo(20), updated_at: daysAgo(10),
  },
  {
    id: DEMO_PROJECT_SECTION_LAUNCH, project_id: 'c3c3c3c3-0003-4000-8000-000000000003', name: 'Product launch: NeoForge site, Major',
    description: 'Everything a new product launch needs, planned back from the launch date.',
    owner_member_id: TM1, owner_group_id: null, status: 'active', health: 'on_track',
    start_date: LAUNCH_KEY_DATES.kickoff, target_date: LAUNCH_KEY_DATES.launch, sort_order: 0, created_by: TM1, created_at: daysAgo(8), updated_at: daysAgo(1),
  },
  ...demoSites,
];

const demoEntry = (entry: Omit<ProjectSectionEntry, 'project_id' | 'updated_at' | 'resolved_at' | 'resolved_by' | 'task_id' | 'status'>
  & Partial<Pick<ProjectSectionEntry, 'resolved_at' | 'resolved_by' | 'task_id' | 'status'>>): ProjectSectionEntry => ({
  project_id: P_CREST, task_id: null, status: entry.kind === 'issue' ? 'open' : null, resolved_at: null, resolved_by: null,
  ...entry, updated_at: entry.created_at,
});

export const demoProjectSectionEntries: ProjectSectionEntry[] = [
  demoEntry({ id: '1e1e1e1e-0001-4000-8000-000000000001', initiative_id: DEMO_PROJECT_SECTION_BRAND, kind: 'decision', title: 'Fraunces for headings, Inter for body',
    body: 'David approved the pairing on the call. Fraunces carries the warmth the old wordmark lacked; Inter keeps forms readable.', task_id: 'e5e5e5e5-0003-4000-8000-000000000003', created_by: TM1, created_at: daysAgo(1) }),
  demoEntry({ id: '1e1e1e1e-0002-4000-8000-000000000002', initiative_id: DEMO_PROJECT_SECTION_BRAND, kind: 'update', title: 'Palette signed off',
    body: 'Primary navy and the two accent greens are final. Contrast checked for AA on every pairing we use.', created_by: TM3, created_at: daysAgo(3) }),
  demoEntry({ id: '1e1e1e1e-0003-4000-8000-000000000003', initiative_id: DEMO_PROJECT_SECTION_BRAND, kind: 'issue', title: 'Logo files only exist as PNG',
    body: 'We need vector masters before the guidelines can show clear space accurately.', status: 'resolved', resolved_at: daysAgo(6), resolved_by: TM3, created_by: TM3, created_at: daysAgo(9) }),
  demoEntry({ id: '1e1e1e1e-0004-4000-8000-000000000004', initiative_id: DEMO_PROJECT_SECTION_WEB, kind: 'issue', title: 'CMS choice still open',
    body: 'Lisa wants to edit service pages herself. Waiting on Crest IT to confirm whether a hosted CMS is allowed.', created_by: TM2, created_at: daysAgo(2) }),
  demoEntry({ id: '1e1e1e1e-0005-4000-8000-000000000005', initiative_id: DEMO_PROJECT_SECTION_WEB, kind: 'update', title: 'Homepage and About wireframes done',
    body: 'Hero moved above the fold after Lisa\'s notes. Services, Blog and Contact are next.', task_id: 'e5e5e5e5-0005-4000-8000-000000000005', created_by: TM2, created_at: daysAgo(4) }),
  demoEntry({ id: '1e1e1e1e-0006-4000-8000-000000000006', initiative_id: DEMO_PROJECT_SECTION_WEB, kind: 'note', title: 'Old URLs to redirect',
    body: 'Atlas crawled the current site: 46 pages, 12 with inbound links worth keeping. List attached to the build task.', created_by: 'a1a1a1a1-0006-4000-8000-000000000006', created_at: daysAgo(5) }),
  demoEntry({ id: '1e1e1e1e-0007-4000-8000-000000000007', initiative_id: DEMO_PROJECT_SECTION_PRINT, kind: 'note', title: '500 cards for the April 5 conference',
    body: 'Print-ready files must reach the printer by March 28.', created_by: TM1, created_at: daysAgo(10) }),
];

const demoName = (id: string | null) => (id ? demoTeam.find(m => m.id === id)?.name ?? null : null);

/** A demo section as the server presents it: owner, progress from the demo tasks, the log's counts. */
export function demoProjectSectionView(initiative: ProjectSection): ProjectSectionView {
  const entries = demoProjectSectionEntries.filter(e => e.initiative_id === initiative.id);
  const tops = demoTasks.filter(t => t.initiative_id === initiative.id && !t.parent_task_id);
  const owner = demoTeam.find(m => m.id === initiative.owner_member_id);
  return {
    ...initiative,
    owner: owner ? { kind: 'member', id: owner.id, name: owner.name } : null,
    progress: { done: tops.filter(t => t.status === 'done').length, total: tops.length },
    open_issue_count: entries.filter(e => e.kind === 'issue' && e.status === 'open').length,
    last_entry_at: entries.reduce<string | null>((latest, e) => (!latest || e.created_at > latest ? e.created_at : latest), null),
  };
}

export function demoProjectSectionEntryViews(initiativeId: string): ProjectSectionEntryView[] {
  return demoProjectSectionEntries
    .filter(e => e.initiative_id === initiativeId)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map(e => ({ ...e, created_by_name: demoName(e.created_by), resolved_by_name: demoName(e.resolved_by) }));
}

/** A demo section's page read, bounded as the server bounds it. */
export function demoProjectSectionDetail(initiativeId: string): ProjectSectionDetail | null {
  const initiative = demoProjectSections.find(i => i.id === initiativeId);
  if (!initiative) return null;
  const entries = demoProjectSectionEntryViews(initiativeId);
  const open = entries.filter(e => e.kind === 'issue' && e.status === 'open');
  return {
    initiative: demoProjectSectionView(initiative),
    template_run: demoProjectSectionTemplateRuns.find(r => r.initiative_id === initiativeId)?.run ?? null,
    open_issues: { rows: open.slice(0, 20), more: Math.max(0, open.length - 20) },
    recent_entries: { rows: entries.slice(0, 10), more: Math.max(0, entries.length - 10) },
    brief: { rows: [], more: 0 },
    can: { edit: true, trash: true, log: true, read_brief: true, edit_brief: true },
  };
}

// ---------------------------------------------------------------------------
// Schedules: Monthly payroll upload runs on the 1st of every month in Crest,
// and Solstice's client review repeats every Monday.
// ---------------------------------------------------------------------------
const DEMO_ZONE = 'America/Phoenix';
const scheduleToday = dateInZone(Date.now(), DEMO_ZONE);
// A small connected plan stays near today as the sample workspace ages.
const sampleDates = [
  { number: '0003', start: -5, end: -1 },
  { number: '0004', start: 1, end: 4 },
  { number: '0005', start: -2, end: 2 },
  { number: '0006', start: 3, end: 6, after: '0005' },
  { number: '0007', start: null, end: 10, after: '0006', milestone: true },
];
const sampleTaskId = (n: string) => `e5e5e5e5-${n}-4000-8000-00000000${n}`;
for (const item of sampleDates) {
  const task = demoTasks.find(t => t.id === sampleTaskId(item.number));
  if (!task) continue;
  task.start_date = item.start === null ? null : addDays(scheduleToday, item.start);
  task.due_date = addDays(scheduleToday, item.end);
  task.baseline_start = task.start_date;
  task.baseline_due = item.number === '0005' ? scheduleToday : task.due_date;
  task.blocked_by_ids = item.after ? [sampleTaskId(item.after)] : [];
  task.milestone = !!item.milestone;
}
{
  // The print run around its one task above: planned a day sooner, five days before the printer's deadline.
  const print = demoProjectSectionTemplateRuns.find(entry => entry.run.template_id === DEMO_TEMPLATE_PRINT)!;
  print.tasks = print.tasks.map(link => ({ ...link, planned_due_date: addDays(scheduleToday, 3) }));
  print.run.key_dates = print.run.key_dates.map(keyDate => ({ ...keyDate, date: addDays(scheduleToday, keyDate.main ? 15 : 8) }));
}
const PAYROLL_RULE: Recurrence = { freq: 'monthly', interval: 1, month_day: 1 };
const PAYROLL_START = `${addDays(scheduleToday, -100).slice(0, 8)}01`;
const payrollLast = lastOnOrBefore(PAYROLL_RULE, PAYROLL_START, addDays(scheduleToday, -1));
const payrollNext = nextOnOrAfter(PAYROLL_RULE, PAYROLL_START, scheduleToday);
const REVIEW_RULE: Recurrence = { freq: 'weekly', interval: 1, weekdays: [1] };
const REVIEW_TASK = 'e5e5e5e5-0023-4000-8000-000000000023';
const reviewDue = nextOnOrAfter(REVIEW_RULE, scheduleToday, scheduleToday);
// The repeating task is due on the coming Monday, so its next copy reads true.
const reviewTask = demoTasks.find(t => t.id === REVIEW_TASK);
if (reviewTask) reviewTask.due_date = reviewDue;

const demoSchedule = (s: Pick<ScheduleView, 'id' | 'kind' | 'project_id' | 'recurrence' | 'start_date' | 'next_on'> & Partial<ScheduleView>): ScheduleView => ({
  template_id: null, template_name: null, task_id: null, task_title: null,
  project_name: demoProjects.find(p => p.id === s.project_id)?.name ?? null,
  recurrence_label: describeRecurrence(s.recurrence),
  timezone: DEMO_ZONE, end_date: null, mode: 'schedule', roles: {}, values: {}, key_date_offsets: {},
  create_initiative: false, skip_if_open: true, status: 'active', paused_reason: null,
  next_run_at: s.next_on ? `${s.next_on}T07:00:00.000Z` : null,
  upcoming: s.next_on ? upcomingDates(s.recurrence, s.start_date, s.next_on, 5) : [],
  last_run_at: null, last_outcome: null, last_reason: null,
  run_as: TM1, run_as_name: demoTeam.find(m => m.id === TM1)?.name ?? null, created_by: TM1,
  created_at: daysAgo(100), updated_at: daysAgo(30), can_edit: true,
  ...s,
});

export const demoSchedules: ScheduleView[] = [
  demoSchedule({
    id: 'e8e8e8e8-0001-4000-8000-000000000001',
    kind: 'template',
    template_id: 'e7e7e7e7-0001-4000-8000-000000000001',
    template_name: 'Monthly payroll upload',
    project_id: P_CREST,
    recurrence: PAYROLL_RULE,
    start_date: PAYROLL_START,
    next_on: payrollNext,
    roles: {},
    last_run_at: payrollLast ? `${payrollLast}T07:00:12.000Z` : null,
    last_outcome: payrollLast ? 'created' : null,
  }),
  demoSchedule({
    id: 'e8e8e8e8-0002-4000-8000-000000000002',
    kind: 'task',
    task_id: REVIEW_TASK,
    task_title: reviewTask?.title ?? 'Staging deploy & client review',
    project_id: P_SOLSTICE,
    recurrence: REVIEW_RULE,
    start_date: reviewDue,
    next_on: nextAfter(REVIEW_RULE, reviewDue, reviewDue),
    upcoming: upcomingDates(REVIEW_RULE, reviewDue, addDays(reviewDue, 1), 5),
    created_at: daysAgo(21), updated_at: daysAgo(21),
  }),
];

/** What the payroll schedule did on its last four dates: three made, one skipped while the last run was open. */
export function demoScheduleOccurrences(scheduleId: string): ScheduleOccurrenceView[] {
  const schedule = demoSchedules.find(s => s.id === scheduleId);
  if (!schedule || schedule.kind !== 'template') return [];
  const out: ScheduleOccurrenceView[] = [];
  let day = lastOnOrBefore(schedule.recurrence, schedule.start_date, addDays(scheduleToday, -1));
  while (day && out.length < 4) {
    const skipped = out.length === 2;
    out.push({
      id: `${scheduleId.slice(0, 24)}${String(out.length).padStart(12, '0')}`,
      schedule_id: scheduleId,
      scheduled_for: day,
      status: skipped ? 'skipped' : 'created',
      reason: skipped ? 'previous_run_open' : null,
      error: null,
      attempts: 1,
      run_id: null,
      task_id: null,
      started_at: `${day}T07:00:05.000Z`,
      finished_at: `${day}T07:00:12.000Z`,
    });
    day = lastOnOrBefore(schedule.recurrence, schedule.start_date, addDays(day, -1));
  }
  return out;
}
