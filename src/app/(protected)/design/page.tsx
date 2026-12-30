'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Activity, ArrowUpRight, Bell, Copy, FileText, FolderKanban, KeyRound, LayoutGrid, List, CalendarDays, Moon, PanelRight, Pencil,
  Settings as SettingsIcon, Sun, Trash2, CheckCircle2, Clock, AlertTriangle, X,
} from 'lucide-react';
import { Header } from '@/components/layout/Header';
import { MessageFiles } from '@/components/chat/Attachments';
import { Button } from '@/components/ui/Button';
import { Card, CardRow } from '@/components/ui/Card';
import Modal, { ModalAdvanced } from '@/components/ui/Modal';
import { ICONS, ICON_MEANINGS, type IconMeaning } from '@/lib/icons';
import { CardLink } from '@/components/projects/TabLayout';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { Tabs, SubNav, tabId, tabPanelId } from '@/components/ui/Tabs';
import { FilterButton, FilterOption, FilterSection } from '@/components/ui/FilterButton';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import { ShowMore } from '@/components/ui/ShowMore';
import { EmptyState } from '@/components/ui/EmptyState';
import { UnavailableBar, UnavailableState } from '@/components/chat/ThreadPieces';
import { ChatHeaderMenu } from '@/components/chat/AgentChooser';
import type { AppChatAgent } from '@/lib/chat/app-chat';
import { openAsk } from '@/lib/chat/app-chat-client';
import { UndoLine } from '@/components/ui/UndoLine';
import { toast } from '@/components/ui/Toast';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Pill, PILL_TONES, type PillTone } from '@/components/ui/Pill';
import { PriorityBadge, StatusBadge } from '@/components/ui/Badge';
import { SaveBar } from '@/components/ui/SaveBar';
import { AutoSave } from '@/components/ui/AutoSave';
import { StatStrip } from '@/components/ui/StatStrip';
import { LineChart } from '@/components/ui/LineChart';
import { BarChart, type BarSeries } from '@/components/ui/BarChart';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { IconButton } from '@/components/ui/IconButton';
import { Avatar } from '@/components/ui/Avatar';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { PermissionGrid } from '@/components/access/PermissionGrid';
import { GRID_LEVELS, GRID_LEVEL_LABELS, scopesToGrid } from '@/lib/permission-grid';
import { StepFooter, StepPanel, Stepper, type FlowStep } from '@/components/ui/Stepper';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { Select } from '@/components/ui/inputs/Select';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { Tooltip } from '@/components/ui/Tooltip';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { ProviderPicker } from '@/components/ui/ProviderPicker';
import { AI_PROVIDER_CHOICES, LOGO_IDS, LOGOS, LOGO_BADGES, LOGO_BADGE_WORDS } from '@/lib/logos';
import { formatAgo, formatDay, formatElapsed, formatFull } from '@/lib/time-format';
import { ActionSheet, HoverActions, messageActions } from '@/components/chat/MessageActions';
import { RefChip, SuggestedChip } from '@/components/chat/RefPicker';
import { RefCard } from '@/components/chat/RefCard';

/**
 * The live pattern page: every pattern DESIGN.md's Rules (binding) name, drawn
 * with the real components and sample data. Signed-in members and the demo;
 * no sidebar entry. The switch at the top flips only the preview area between
 * dark and light (a scoped data-theme), so both themes can be checked side by
 * side with the app's own. Dialogs, menus and tooltips open over the whole
 * app, so they follow the app's theme.
 */

type Theme = 'dark' | 'light';

const PILL_SAMPLES: Record<PillTone, { label: string; icon: ReactNode }> = {
  neutral: { label: 'Backlog', icon: <FileText /> },
  good: { label: 'Done', icon: <CheckCircle2 /> },
  waiting: { label: 'Waiting on you', icon: <Clock /> },
  problem: { label: 'Blocked', icon: <AlertTriangle /> },
  info: { label: 'In progress', icon: <Activity /> },
};

interface Person {
  id: string;
  name: string;
  role: string;
  kind: 'person' | 'agent';
  status: { tone: PillTone; label: string };
  lastActive: number;
}

const HOUR = 3_600_000;

function samplePeople(now: number): Person[] {
  return [
    { id: 'p-maya', name: 'Maya Chen', role: 'Owner', kind: 'person', status: { tone: 'good', label: 'Active' }, lastActive: now - 4 * 60_000 },
    { id: 'p-atlas', name: 'Atlas', role: 'Builder agent', kind: 'agent', status: { tone: 'info', label: 'Working' }, lastActive: now - 30_000 },
    { id: 'p-scout', name: 'Scout', role: 'Research agent', kind: 'agent', status: { tone: 'waiting', label: 'Waiting on you' }, lastActive: now - 2 * HOUR },
    { id: 'p-jordan', name: 'Jordan Ellis', role: 'Member', kind: 'person', status: { tone: 'neutral', label: 'Invited' }, lastActive: now - 30 * HOUR },
    { id: 'p-nova', name: 'Nova', role: 'Review agent', kind: 'agent', status: { tone: 'problem', label: 'Blocked' }, lastActive: now - 12 * 24 * HOUR },
  ];
}

const TASK_WORDS = ['Draft launch email', 'Review pricing page', 'Fix login redirect', 'Update brand colors', 'Write onboarding guide', 'Plan Q1 roadmap'];

const STEPS: FlowStep[] = [
  { key: 'role', label: 'Role' },
  { key: 'details', label: 'Details' },
  { key: 'powers', label: 'Powers' },
  { key: 'review', label: 'Review' },
];

const START_SCOPES = ['tasks.read_assigned', 'tasks.read', 'tasks.create', 'projects.read', 'contacts.read', 'agents.act_for'];
const EDITOR_HOLDS = [
  'tasks.read_assigned', 'tasks.read', 'tasks.create', 'tasks.manage_assigned', 'tasks.manage_all',
  'projects.read', 'projects.read_all', 'projects.manage', 'contacts.read', 'contacts.read_all',
  'leads.read', 'leads.read_all', 'team.read', 'templates.manage', 'files.read', 'files.upload',
  'project_context.read', 'project_context.manage', 'reminders.manage_own', 'agents.act_for', 'approvals.decide', 'questions.ask',
];

export default function DesignPatternsPage() {
  const [theme, setTheme] = useState<Theme>('dark');
  // A fixed "now" at 2 pm today, so the time samples read the same whenever the page opens.
  const now = useMemo(() => { const d = new Date(); d.setHours(14, 0, 0, 0); return d.getTime(); }, []);

  return (
    <div className="animate-fadeIn min-h-screen">
      <Header
        title="Design patterns"
        subtitle="Explore the components and patterns used across the app."
        actions={(
          <SubNav<Theme>
            label="Preview theme"
            active={theme}
            onChange={setTheme}
            items={[{ key: 'dark', label: 'Dark', icon: Moon }, { key: 'light', label: 'Light', icon: Sun }]}
          />
        )}
      />

      <div className="p-4 lg:p-6">
        <div data-theme={theme} className="space-y-6 rounded-2xl bg-surface p-3 text-white ring-1 ring-inset ring-white/[0.06] sm:p-5 lg:p-6">
          <p className="text-xs text-zinc-400">
            Preview in {theme} theme. Each block names its component and the DESIGN.md rule it follows. Dialogs, menus and tooltips open over the whole app, so they follow the app&apos;s own theme.
          </p>
          <HeadersBlock />
          <PanelBlock />
          <TabsBlock />
          <ListsBlock now={now} />
          <DataBlock now={now} />
          <BarsBlock now={now} />
          <RhythmBlock />
          <CardRowBlock />
          <DialogBlock />
          <IconBlock />
          <EmptyBlock />
          <UndoBlock />
          <PillBlock />
          <SaveBlock />
          <ButtonsBlock />
          <AvatarBlock />
          <LogoBlock />
          <PermissionBlock />
          <FlowBlock />
          <TimeBlock now={now} />
          <FormBlock />
          <ChatBlock />
          <ChatFilesBlock />
        </div>
      </div>
    </div>
  );
}

/** One pattern: its name, the components it is built from and the rule it follows, then the live sample. */
function Block({ title, components, rule, children }: { title: string; components: string; rule: string; children: ReactNode }) {
  const id = `pattern-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return (
    <section aria-labelledby={id} className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-white/[0.06] pb-2">
        <h2 id={id} className="text-base font-semibold text-white">{title}</h2>
        <p className="text-[11px] text-zinc-400">
          <span className="font-mono text-zinc-300">{components}</span>
          <span aria-hidden="true"> · </span>
          <span>{rule}</span>
        </p>
      </div>
      {children}
    </section>
  );
}

function HeadersBlock() {
  return (
    <Block title="Headers" components="Header, CardHeader, SettingsSectionHeader" rule="Rule 2">
      <p className="text-xs text-zinc-400">The title at the top of this page is a <span className="font-mono">Header</span>. Inside the app a card uses the calm header; Settings pages use their own.</p>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Recent activity" icon={<Activity />} action={<CardLink onClick={() => toast('info', 'Opens the activity feed')}>Open</CardLink>}>
          <ul className="divide-y divide-white/[0.05] text-sm">
            <li className="flex items-center justify-between gap-3 py-2"><span className="text-zinc-200">Atlas finished Fix login redirect</span><span className="text-[11px] text-zinc-500">5 min ago</span></li>
            <li className="flex items-center justify-between gap-3 py-2"><span className="text-zinc-200">Maya added 3 tasks</span><span className="text-[11px] text-zinc-500">2 h ago</span></li>
          </ul>
        </Card>
        <div className="glass-card rounded-xl p-4 lg:p-5">
          <SettingsSectionHeader
            icon={SettingsIcon}
            title="Workspace"
            description="Your company's name and how the app looks for everyone."
            action={<Button size="sm" variant="secondary">Edit</Button>}
          />
          <p className="text-sm text-zinc-400">Settings pages only.</p>
        </div>
      </div>
    </Block>
  );
}

/** How panels title themselves (Rule 2): what the panel is, or the record itself. */
const PANEL_TITLES = [
  { title: 'Edit project', detail: 'Website relaunch' },
  { title: 'Project members', detail: 'Website relaunch' },
  { title: 'Use template', detail: 'Client onboarding, 12 tasks' },
  { title: 'Fix login redirect', detail: 'In Website relaunch' },
];

function PanelBlock() {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState('Website relaunch');
  const [name, setName] = useState('Website relaunch');
  const [saving, setSaving] = useState(false);
  const dirty = name !== saved;
  const close = () => { setOpen(false); setName(saved); };
  const { requestClose, dialog } = useDiscardGuard(dirty, close);
  const save = () => {
    setSaving(true);
    setTimeout(() => { setSaved(name); setSaving(false); toast('success', 'Project saved'); }, 600);
  };

  return (
    <Block title="Side panel" components="TaskPanelShell, PanelHeader, SaveBar" rule="Rules 1, 2 and 8">
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="flex flex-col overflow-hidden rounded-xl bg-surface-raised ring-1 ring-inset ring-white/[0.06]">
          <PanelHeader id="design-panel-static" title="Edit project" detail={saved} onClose={() => toast('info', 'Closes the panel')} />
          <section className="flex-1 space-y-4 border-t border-white/[0.06] px-5 py-4">
            <h3 className="text-sm font-semibold text-white">Basics</h3>
            <TextInput label="Name" value={saved} onChange={() => {}} readOnly />
            <p className="text-xs text-zinc-400">Hairline sections, one column, the save bar pinned at the bottom.</p>
          </section>
          <SaveBar placement="panel" dirty saving={false} onDiscard={() => toast('info', 'Discards the changes')} onSave={() => toast('info', 'Saves the project')} />
        </div>
        <Card
          title="Panel titles"
          icon={<PanelRight />}
          action={<Button size="sm" variant="secondary" icon={<ArrowUpRight size={13} aria-hidden="true" />} onClick={() => setOpen(true)}>Open the side panel</Button>}
          description="The title says what the panel is, the record goes in the quiet line under it. A record opened as itself takes its own name."
          bodyClassName="pb-1"
        >
          <ul className="divide-y divide-white/[0.05] border-t border-white/[0.05]">
            {PANEL_TITLES.map((t) => (
              <li key={t.title + t.detail} className="px-4 py-2.5 lg:px-5">
                <p className="text-sm font-medium text-zinc-100">{t.title}</p>
                <p className="text-xs text-zinc-400">{t.detail}</p>
              </li>
            ))}
          </ul>
        </Card>
      </div>
      {open && (
        <TaskPanelShell
          labelledBy="design-panel-title"
          onClose={requestClose}
          after={dialog}
          header={<PanelHeader id="design-panel-title" title="Edit project" detail={saved} onClose={requestClose} />}
          footer={<SaveBar placement="panel" dirty={dirty} saving={saving} onDiscard={() => setName(saved)} onSave={save} />}
        >
          <section className="space-y-4 border-t border-white/[0.06] px-5 py-4">
            <h3 className="text-sm font-semibold text-white">Basics</h3>
            <TextInput label="Name" value={name} onChange={setName} description="Change it to see the save bar." />
            <Textarea label="Description" value="The new marketing site, live before the spring launch." onChange={() => {}} />
          </section>
        </TaskPanelShell>
      )}
    </Block>
  );
}

type TabKey = 'tasks' | 'overview' | 'files';
type ViewKey = 'board' | 'list' | 'calendar';

function TabsBlock() {
  const [tab, setTab] = useState<TabKey>('tasks');
  const [view, setView] = useState<ViewKey>('board');
  const [status, setStatus] = useState<string[]>(['in_progress']);
  const [owner, setOwner] = useState<string[]>([]);
  const flip = (list: string[], set: (v: string[]) => void, value: string) => set(list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
  return (
    <Block title="Tabs and filters" components="Tabs, SubNav, FilterButton" rule="Rule 3">
      <Tabs<TabKey>
        inset
        label="Project sections"
        idPrefix="design"
        active={tab}
        onChange={setTab}
        tabs={[{ key: 'tasks', label: 'Tasks', count: 12 }, { key: 'overview', label: 'Overview' }, { key: 'files', label: 'Files', badge: { count: 2, label: '2 new files' } }]}
      />
      <div role="tabpanel" id={tabPanelId('design', tab)} aria-labelledby={tabId('design', tab)} className="flex flex-wrap items-center gap-3">
        <SubNav<ViewKey>
          label="Task view"
          active={view}
          onChange={setView}
          items={[
            { key: 'board', label: 'Board', icon: LayoutGrid, hideLabelOnMobile: true },
            { key: 'list', label: 'List', icon: List, hideLabelOnMobile: true },
            { key: 'calendar', label: 'Calendar', icon: CalendarDays, hideLabelOnMobile: true },
          ]}
        />
        <FilterButton activeCount={status.length + owner.length} onClear={() => { setStatus([]); setOwner([]); }}>
          <FilterSection label="Status">
            {['todo', 'in_progress', 'done'].map((s) => (
              <FilterOption key={s} selected={status.includes(s)} onToggle={() => flip(status, setStatus, s)}>{s === 'todo' ? 'To do' : s === 'in_progress' ? 'In progress' : 'Done'}</FilterOption>
            ))}
          </FilterSection>
          <FilterSection label="Assignee">
            {['Maya', 'Atlas', 'Scout'].map((n) => (
              <FilterOption key={n} selected={owner.includes(n)} onToggle={() => flip(owner, setOwner, n)}>
                <Avatar name={n} size="xs" />{n}
              </FilterOption>
            ))}
          </FilterSection>
        </FilterButton>
        <span className="text-xs text-zinc-400">Two to four views: SubNav. More: one FilterButton with a count.</span>
      </div>
    </Block>
  );
}

function ListsBlock({ now }: { now: number }) {
  const people = useMemo(() => samplePeople(now), [now]);
  const rows = useMemo(() => Array.from({ length: 76 }, (_, i) => ({ id: `t${i}`, title: `${TASK_WORDS[i % TASK_WORDS.length]} ${Math.floor(i / TASK_WORDS.length) + 1}`, due: now + (i - 10) * 24 * HOUR })), [now]);
  const [shown, setShown] = useState(5);
  const columns: Column<Person>[] = [
    {
      key: 'name', header: 'Name', sortValue: (p) => p.name,
      render: (p) => (
        <span className="flex items-center gap-2.5">
          {p.kind === 'agent' ? <AgentAvatar id={p.id} name={p.name} size="sm" /> : <Avatar id={p.id} name={p.name} size="sm" />}
          <span className="font-medium text-zinc-100">{p.name}</span>
        </span>
      ),
    },
    { key: 'role', header: 'Role', render: (p) => <span className="text-zinc-300">{p.role}</span> },
    { key: 'status', header: 'Status', render: (p) => <Pill tone={p.status.tone} dot>{p.status.label}</Pill> },
    {
      key: 'active', header: 'Last active', align: 'right', sortValue: (p) => p.lastActive,
      render: (p) => <Tooltip content={formatFull(p.lastActive)}><span className="text-xs tabular-nums text-zinc-400">{formatAgo(p.lastActive, { now: new Date(now) })}</span></Tooltip>,
    },
  ];
  return (
    <Block title="Lists" components="DataTable, row list, RowActionsMenu, ShowMore" rule="Rule 4">
      <DataTable
        columns={columns}
        data={people}
        keyExtractor={(p) => p.id}
        mobileCard={(p) => (
          <div className="flex items-center gap-3">
            {p.kind === 'agent' ? <AgentAvatar id={p.id} name={p.name} size="sm" /> : <Avatar id={p.id} name={p.name} size="sm" />}
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-zinc-100">{p.name}</p>
              <p className="truncate text-xs text-zinc-400">{p.role} · {formatAgo(p.lastActive, { now: new Date(now), midSentence: false })}</p>
            </div>
            <Pill tone={p.status.tone} dot>{p.status.label}</Pill>
          </div>
        )}
      />
      <Card title="Open tasks" icon={<FolderKanban />} afterTitle={<span className="text-xs font-normal tabular-nums text-zinc-500">{rows.length}</span>} bodyClassName="pb-1">
        <ul className="divide-y divide-white/[0.05] border-t border-white/[0.05]">
          {rows.slice(0, shown).map((row, i) => (
            <li key={row.id} className="flex items-center gap-3 px-4 py-2.5 lg:px-5">
              <FileText size={16} className="flex-shrink-0 text-zinc-500" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-zinc-100">{row.title}</p>
                <p className="text-[11px] text-zinc-500">Due {formatDay(row.due, new Date(now))}</p>
              </div>
              <PriorityBadge priority={i % 5 === 0 ? 'urgent' : i % 3 === 0 ? 'high' : 'medium'} />
              <RowActionsMenu
                label={`Actions for ${row.title}`}
                actions={[
                  { label: 'Edit', icon: <Pencil size={14} aria-hidden="true" />, onClick: () => toast('info', 'Opens the task') },
                  { label: 'Move to Trash', icon: <Trash2 size={14} aria-hidden="true" />, variant: 'danger', onClick: () => toast('success', 'Moved to Trash', { action: { label: 'Undo', onClick: () => toast('success', 'Restored') } }) },
                ]}
              />
            </li>
          ))}
        </ul>
        <ShowMore shown={shown} total={rows.length} step={24} onMore={() => setShown((n) => n + 24)} noun="tasks" />
      </Card>
    </Block>
  );
}

type MetricKey = 'runs' | 'done' | 'spend' | 'saved';

interface Metric {
  key: MetricKey;
  label: string;
  /** The chart's question, in plain words. */
  question: string;
  unit: string;
  format: (v: number) => string;
  total: (series: number[]) => string;
  change: { value: string; direction: 'up' | 'down' | 'flat'; good?: 'up' | 'down' };
  series: number[];
}

/** A steady, made-up 30 days: a base, a weekly rhythm and a gentle trend, so the samples look like real use. */
function sampleSeries(base: number, trend: number, weekly: number, seed: number): number[] {
  return Array.from({ length: 30 }, (_, i) => {
    const wiggle = Math.sin((i + seed) * 1.7) * 0.5 + Math.cos((i + seed) * 0.9) * 0.5;
    const weekend = (i + seed) % 7 >= 5 ? -weekly : 0;
    return Math.max(0, Math.round(base + trend * i + weekend + wiggle * base * 0.15));
  });
}

const sum = (series: number[]) => series.reduce((a, b) => a + b, 0);

const METRICS: Metric[] = [
  {
    key: 'runs', label: 'Agent runs', question: 'Runs per day, last 30 days', unit: 'runs',
    format: (v) => `${v} ${v === 1 ? 'run' : 'runs'}`, total: (s) => sum(s).toLocaleString(),
    change: { value: '12%', direction: 'up' }, series: sampleSeries(40, 0.6, 14, 1),
  },
  {
    key: 'done', label: 'Tasks done', question: 'Tasks done per day, last 30 days', unit: 'tasks',
    format: (v) => `${v} ${v === 1 ? 'task' : 'tasks'}`, total: (s) => sum(s).toLocaleString(),
    change: { value: '8%', direction: 'up', good: 'up' }, series: sampleSeries(9, 0.15, 5, 3),
  },
  {
    key: 'spend', label: 'Agent spend', question: 'Agent spend per day, last 30 days', unit: 'dollars',
    format: (v) => `$${v.toLocaleString()}`, total: (s) => `$${sum(s).toLocaleString()}`,
    change: { value: '5%', direction: 'up', good: 'down' }, series: sampleSeries(18, 0.2, 6, 5),
  },
  {
    key: 'saved', label: 'Hours saved', question: 'Hours saved per day, last 30 days', unit: 'hours',
    format: (v) => `${v} h`, total: (s) => `${sum(s).toLocaleString()} h`,
    change: { value: '0%', direction: 'flat' }, series: sampleSeries(6, 0, 3, 2),
  },
];

function DataBlock({ now }: { now: number }) {
  const [picked, setPicked] = useState<MetricKey>('runs');
  // The chart mounts loading and gets its data a moment later, as on a real screen.
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setLoading(false), 900);
    return () => clearTimeout(timer);
  }, []);
  const metric = METRICS.find((m) => m.key === picked)!;
  const points = useMemo(() => metric.series.map((value, i) => {
    const day = new Date(now - (29 - i) * 24 * HOUR);
    return {
      value,
      label: day.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
      title: day.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
    };
  }), [metric, now]);

  return (
    <Block title="Data anyone can read" components="StatStrip, LineChart" rule="Rule 16">
      <StatStrip
        label="Last 30 days"
        stats={METRICS.map((m) => ({
          id: m.key,
          label: m.label,
          value: m.total(m.series),
          change: { ...m.change, against: 'vs last 30 days' },
          spark: m.series,
          onSelect: () => setPicked(m.key),
          selected: picked === m.key,
        }))}
      />
      <Card title={metric.question} icon={<Activity />}>
        <LineChart points={points} format={metric.format} unit={metric.unit} label={metric.question} empty="Runs show here once an agent has worked" loading={loading} />
      </Card>
      <p className="text-xs text-zinc-400">Pick a number to chart it. Spend going up is red; runs going up has no good or bad side, so it stays neutral. On a phone the strip becomes a list.</p>
    </Block>
  );
}

type SampleBar = { key: string; label: string; title: string; hourly: number; fixed: number; payments: number };

const SAMPLE_BAR_SERIES: BarSeries[] = [
  { key: 'hourly', label: 'Hourly', fill: 'bg-sky-400', hoverFill: 'group-hover:bg-sky-500', chip: 'bg-sky-500/15' },
  { key: 'fixed', label: 'Fixed', fill: 'bg-violet-500', hoverFill: 'group-hover:bg-violet-600', chip: 'bg-violet-500/15' },
  { key: 'payments', label: 'Payments', fill: 'bg-emerald-500', hoverFill: 'group-hover:bg-emerald-600', chip: 'bg-emerald-500/15' },
];

const sampleMoney = (v: number) => '$' + v.toLocaleString();

function BarsBlock({ now }: { now: number }) {
  const [visible, setVisible] = useState<Record<string, boolean>>({ hourly: true, fixed: true, payments: true });
  const [day, setDay] = useState<SampleBar | null>(null);
  const days = useMemo<SampleBar[]>(() => {
    const hourly = sampleSeries(900, 10, 700, 3);
    const fixed = sampleSeries(300, 0, 100, 6);
    return hourly.map((h, i) => {
      const date = new Date(now - (29 - i) * 24 * HOUR);
      return {
        key: 'd' + i,
        label: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
        title: date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
        hourly: h,
        fixed: fixed[i],
        payments: i % 9 === 4 ? 4000 : 0,
      };
    });
  }, [now]);
  // A day opens as its 24 hours: the day's hourly work spread over the working day.
  const hours = useMemo<SampleBar[] | null>(() => day && Array.from({ length: 24 }, (_, h) => {
    const working = h >= 9 && h < 17;
    const label = new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: 'numeric' });
    return { key: day.key + 'h' + h, label, title: day.title + ', ' + label, hourly: working ? Math.round(day.hourly / 8) : 0, fixed: Math.round(day.fixed / 24), payments: 0 };
  }), [day]);
  const title = day ? 'Hourly earnings, ' + day.title : 'Daily earnings, last 30 days';
  return (
    <Block title="Bars that stack and drill" components="BarChart" rule="Rule 16">
      <Card
        title={title}
        icon={<Activity />}
        action={day ? <Button size="sm" variant="ghost" onClick={() => setDay(null)}>Back</Button> : undefined}
      >
        <BarChart
          label={title}
          icon={<Activity />}
          empty={{ title: 'No earnings in this range', description: 'Logged time and invoices show here.' }}
          bars={hours ?? days}
          barKey={(b) => b.key}
          barLabel={(b) => b.label}
          series={SAMPLE_BAR_SERIES}
          stackOrder={['fixed', 'hourly', 'payments']}
          value={(b, key) => b[key as 'hourly' | 'fixed' | 'payments']}
          visible={visible}
          onToggle={(key) => setVisible((v) => ({ ...v, [key]: !v[key] }))}
          formatTick={(v) => (v >= 1000 ? sampleMoney(v / 1000) + 'K' : sampleMoney(v))}
          labelEvery={hours ? 6 : undefined}
          sheen
          canDrill={() => !hours}
          onDrill={setDay}
          renderTooltip={(b, v) => (
            <>
              <p className="mb-1 font-semibold text-zinc-200">{b.title}</p>
              {SAMPLE_BAR_SERIES.filter((s) => v[s.key] > 0).map((s) => (
                <p key={s.key} className="flex justify-between gap-3"><span className="text-zinc-400">{s.label}</span><span className="font-semibold">{sampleMoney(v[s.key])}</span></p>
              ))}
            </>
          )}
        />
      </Card>
      <p className="text-xs text-zinc-400">Hover a bar for its numbers, tap to pin them, click a day to open its hours. The legend switches a series off. On a phone the bars scroll sideways.</p>
    </Block>
  );
}

function RhythmBlock() {
  const [range, setRange] = useState('30');
  const [agents, setAgents] = useState<string[]>([]);
  const flip = (name: string) => setAgents((list) => (list.includes(name) ? list.filter((n) => n !== name) : [...list, name]));
  return (
    <Block title="One rhythm, no stray rows" components="Card action slot, FilterButton, Select, CardLink" rule="Rule 17">
      <Card
        title="Agent runs"
        icon={<Activity />}
        action={(
          <>
            <FilterButton activeCount={agents.length} onClear={() => setAgents([])} label="Agents" title="Show runs by">
              <FilterSection label="Agent">
                {['Atlas', 'Scout', 'Nova'].map((n) => (
                  <FilterOption key={n} selected={agents.includes(n)} onToggle={() => flip(n)}><Avatar name={n} size="xs" />{n}</FilterOption>
                ))}
              </FilterSection>
            </FilterButton>
            <Select
              ariaLabel="Date range"
              value={range}
              onChange={setRange}
              options={[{ value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }, { value: '90', label: 'Last 90 days' }]}
              className="w-36"
            />
            <CardLink onClick={() => toast('info', 'Opens the runs list, filtered the same way')}>See runs</CardLink>
          </>
        )}
      >
        <StatStrip
          bare
          label={`Runs, last ${range} days`}
          stats={[
            { label: 'Runs', value: range === '7' ? '312' : range === '30' ? '1,352' : '3,980' },
            { label: 'Finished', value: range === '7' ? '298' : range === '30' ? '1,301' : '3,811' },
            { label: 'Waiting on a person', value: range === '7' ? '6' : range === '30' ? '19' : '44' },
          ]}
        />
      </Card>
      <p className="text-xs text-zinc-400">
        The filter, the date range and See runs sit in the header of the card they act on and wrap together on a phone; never a row of their own under it. 24px between cards, 16px inside (20px from lg on wide cards), 12px between rows of controls.
      </p>
    </Block>
  );
}

function CardRowBlock() {
  const [many, setMany] = useState(true);
  const rows = (many ? TASK_WORDS.concat(TASK_WORDS) : TASK_WORDS.slice(0, 2)).map((t, i) => ({ id: i, title: t, hours: 1 + (i % 4) * 0.5 }));
  const total = rows.reduce((sum, r) => sum + r.hours, 0);
  return (
    <Block title="Cards side by side" components="CardRow, Card fill, .card-scroll, .card-foot" rule="Rule 14">
      <div className="flex items-center gap-3">
        <Toggle checked={many} onChange={setMany} label="Long list" />
      </div>
      <CardRow className="lg:grid-cols-2">
        <Card fill title="This week" icon={<Clock />} bodyClassName="px-0 pb-0">
          <ul className="card-scroll divide-y divide-white/[0.06]">
            {rows.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 px-4 py-2.5 lg:px-5">
                <span className="min-w-0 truncate text-sm text-zinc-200">{r.title}</span>
                <span className="text-xs tabular-nums text-zinc-400">{r.hours} h</span>
              </li>
            ))}
          </ul>
          <div className="card-foot flex items-center justify-between px-4 py-3 lg:px-5">
            <span className="text-xs text-zinc-400">Total</span>
            <span className="text-sm font-semibold tabular-nums text-white">{total} h</span>
          </div>
        </Card>
        <Card fill title="Project" icon={<FolderKanban />}>
          <dl className="space-y-3 text-sm">
            {[['Client', 'Northwind'], ['Owner', 'Maya Chen'], ['Due', 'Dec 12'], ['Budget', '40 h'], ['Status', 'In progress'], ['Started', 'Nov 3']].map(([k, v]) => (
              <div key={k} className="flex justify-between gap-3"><dt className="text-zinc-400">{k}</dt><dd className="text-zinc-200">{v}</dd></div>
            ))}
          </dl>
        </Card>
      </CardRow>
      <p className="text-xs text-zinc-400">Both cards share the row&apos;s height. The list keeps normal row height and scrolls in its own area, with the total pinned at its bottom; rows never spread out to fill the card.</p>
    </Block>
  );
}

function DialogBlock() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  return (
    <Block title="Dialogs" components="Modal primaryAction, ModalAdvanced" rule="Rule 15">
      <Card title="A short dialog" icon={<Pencil />} action={<Button size="sm" variant="secondary" onClick={() => setOpen(true)}>Open dialog</Button>}>
        <p className="text-sm text-zinc-400">Two to four words in the title, no subtitle, only the fields the action needs (the rest under Advanced), and one primary button that names the action beside Cancel.</p>
      </Card>
      <Modal
        isOpen={open}
        onClose={() => setOpen(false)}
        title="New contact"
        size="sm"
        primaryAction={{ label: 'Add contact', disabled: !name.trim(), onClick: () => { setOpen(false); toast('success', `Added ${name.trim()}`); } }}
      >
        <div className="space-y-4">
          <TextInput label="Name" placeholder="Maya Chen" value={name} onChange={setName} />
          <ModalAdvanced>
            <Textarea label="Note" placeholder="Met at the Q4 review" value={note} onChange={setNote} />
          </ModalAdvanced>
        </div>
      </Modal>
    </Block>
  );
}

function IconBlock() {
  const meanings = Object.entries(ICONS) as [IconMeaning, (typeof ICONS)[IconMeaning]][];
  return (
    <Block title="Icons" components="src/lib/icons.ts" rule="Rule 11">
      <Card title="One icon, one meaning" icon={<LayoutGrid />}>
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {meanings.map(([meaning, Icon]) => (
            <li key={meaning} className="flex items-center gap-2 text-sm text-zinc-300">
              <Icon size={16} className="flex-shrink-0 text-zinc-400" aria-hidden="true" />
              <span className="min-w-0 truncate">{ICON_MEANINGS[meaning]}</span>
            </li>
          ))}
        </ul>
      </Card>
    </Block>
  );
}

/** A sample assistant for the chat's can't-connect state. */
const DESIGN_CHAT_AGENT: AppChatAgent = {
  id: 'design-agent', name: 'Ashley', avatar: null, avatar_tone: null, kind: 'assistant', role: 'Your assistant', state: 'offline', state_words: "Can't answer right now", budget: null,
};

function EmptyBlock() {
  const [retrying, setRetrying] = useState(false);
  return (
    <Block title="Empty states" components="EmptyState, UnavailableState (chat)" rule="Rule 5">
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="glass-card rounded-xl">
          <EmptyState icon={<FileText />} title="No templates yet" description="Templates you save show up here." action={<Button size="sm">New template</Button>} />
        </div>
        <div className="glass-card rounded-xl">
          <EmptyState variant="filtered" title="Nothing matches" description="No task matches these filters." onClearFilters={() => toast('info', 'Filters cleared')} />
        </div>
        <div className="glass-card rounded-xl">
          <EmptyState
            variant="error"
            title="Could not load runs"
            description="The server did not answer."
            retrying={retrying}
            onRetry={() => { setRetrying(true); setTimeout(() => setRetrying(false), 900); }}
          />
        </div>
      </div>
      {/* Chat with an agent that cannot answer until reconnected: in place of the conversation, no message box. */}
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <div className="glass-card rounded-xl">
          <UnavailableState agent={{ ...DESIGN_CHAT_AGENT, unavailable: { reason: 'not_connected', fixer: 'you', fix_href: '/design' } }} hasHistory={false} onShowPast={() => {}} />
        </div>
        <div className="glass-card rounded-xl">
          <UnavailableState agent={{ ...DESIGN_CHAT_AGENT, unavailable: { reason: 'key_lapsed', fixer: 'admin', fix_href: null } }} hasHistory onShowPast={() => toast('info', 'Past messages show, read only')} />
        </div>
      </div>
      {/* The same state with past messages open (read only): folded to one row where the message box was. Still the only place it is said. */}
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <div className="glass-card overflow-hidden rounded-xl">
          <UnavailableBar agent={{ ...DESIGN_CHAT_AGENT, unavailable: { reason: 'not_connected', fixer: 'you', fix_href: '/design' } }} onHide={() => toast('info', 'Back to the centered state')} />
        </div>
        <DesignChatHeader />
      </div>
    </Block>
  );
}

/** A conversation header: at most two buttons, More (Search, Open full screen, then the away setting as a check item) and Close. */
function DesignChatHeader() {
  const [away, setAway] = useState(true);
  return (
    <div className="glass-card flex items-center gap-3 rounded-xl px-4 py-3">
      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-white">Conversation header</span>
      <ChatHeaderMenu actions={[
        { label: 'Search', onClick: () => toast('info', 'Search opens') },
        { label: 'Open full screen', onClick: () => toast('info', 'Opens AI > Chats') },
        {
          label: 'Answers to Telegram when away',
          description: 'After a minute away. Only the answer, never your message.',
          icon: <ProviderLogo provider="telegram" size="sm" decorative />,
          divider: true,
          checked: away,
          onClick: () => setAway((value) => !value),
        },
      ]} />
      <IconButton icon={<X />} label="Close" tooltipPosition="bottom" onClick={() => {}} />
    </div>
  );
}

function UndoBlock() {
  const [trashed, setTrashed] = useState(false);
  const [confirm, setConfirm] = useState(false);
  return (
    <Block title="Undo, not confirm" components="UndoLine, toast action, ConfirmDialog" rule="Rule 6">
      <Card title="Moving to Trash" icon={<Trash2 />}>
        <div className="space-y-4">
          {trashed ? (
            <UndoLine onUndo={() => setTrashed(false)}>Moved Draft launch email to Trash</UndoLine>
          ) : (
            <div className="flex items-center justify-between gap-3 rounded-lg bg-white/[0.03] px-3 py-2.5">
              <span className="text-sm text-zinc-200">Draft launch email</span>
              <Button size="sm" variant="ghost" icon={<Trash2 size={13} aria-hidden="true" />} onClick={() => setTrashed(true)}>Move to Trash</Button>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => toast('success', 'Moved to Trash', { action: { label: 'Undo', onClick: () => toast('success', 'Restored') } })}>
              Show a toast with Undo
            </Button>
            <Button size="sm" variant="danger" icon={<KeyRound size={13} aria-hidden="true" />} onClick={() => setConfirm(true)}>Revoke key</Button>
          </div>
          <p className="text-xs text-zinc-400">Only what cannot be undone asks first, with a sentence-case question. A time entry asks too.</p>
        </div>
      </Card>
      <ConfirmDialog
        isOpen={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => { setConfirm(false); toast('success', 'Key revoked'); }}
        title="Revoke this key?"
        message="Anything using it stops working at once. This cannot be undone."
        confirmLabel="Revoke key"
      />
    </Block>
  );
}

function PillBlock() {
  return (
    <Block title="Status labels" components="Pill (Badge, StatusBadge, PriorityBadge)" rule="Rule 7">
      <div className="glass-card space-y-3 rounded-xl p-4 lg:p-5">
        <div className="flex flex-wrap items-center gap-2">
          {PILL_TONES.map((tone) => <Pill key={tone} tone={tone}>{PILL_SAMPLES[tone].label}</Pill>)}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {PILL_TONES.map((tone) => <Pill key={tone} tone={tone} dot>{PILL_SAMPLES[tone].label}</Pill>)}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {PILL_TONES.map((tone) => <Pill key={tone} tone={tone} icon={PILL_SAMPLES[tone].icon}>{PILL_SAMPLES[tone].label}</Pill>)}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status="todo" /><StatusBadge status="in_progress" /><StatusBadge status="in_review" /><StatusBadge status="done" />
          <PriorityBadge priority="medium" /><PriorityBadge priority="high" /><PriorityBadge priority="urgent" />
        </div>
        <p className="text-xs text-zinc-400">Money and counts are plain text, never a pill: $4,200 billed, 12 tasks.</p>
      </div>
    </Block>
  );
}

function SaveBlock() {
  const [saved, setSaved] = useState('Valiance Media');
  const [value, setValue] = useState(saved);
  const [saving, setSaving] = useState(false);
  const [weekly, setWeekly] = useState(true);
  const [mentions, setMentions] = useState(false);
  const flip = (set: (v: boolean) => void, label: string) => (on: boolean) => {
    set(on);
    toast('success', `${label} ${on ? 'on' : 'off'}`, { action: { label: 'Undo', onClick: () => set(!on) } });
  };
  return (
    <Block title="Saving settings" components="AutoSave, Toggle" rule="Rule 8">
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="glass-card flex flex-col overflow-hidden rounded-xl">
          <div className="flex-1 space-y-4 p-4 lg:p-5">
            <SettingsSectionHeader icon={SettingsIcon} title="Workspace name" description="Changes save automatically when you stop typing." />
            <TextInput label="Name" value={value} onChange={setValue} />
          </div>
          <AutoSave
            value={value} dirty={value !== saved} saving={saving}
            disabled={!value.trim()} message={!value.trim() ? 'Enter a name.' : undefined}
            onDiscard={() => setValue(saved)}
            onSave={async () => {
              setSaving(true);
              await new Promise(resolve => setTimeout(resolve, 300));
              setSaved(value);
              setSaving(false);
            }}
          />
        </div>
        <div className="glass-card space-y-4 rounded-xl p-4 lg:p-5">
          <SettingsSectionHeader icon={Bell} title="Notifications" description="Switches save at once, with Undo." />
          <Toggle label="Weekly summary" description="A Monday email with last week's work." checked={weekly} onChange={flip(setWeekly, 'Weekly summary')} />
          <Toggle label="Mentions" description="An email when someone mentions you." checked={mentions} onChange={flip(setMentions, 'Mentions')} />
        </div>
      </div>
    </Block>
  );
}

function ButtonsBlock() {
  return (
    <Block title="Buttons" components="Button, IconButton, RowActionsMenu" rule="Rule 11">
      <div className="glass-card flex flex-wrap items-center gap-3 rounded-xl p-4 lg:p-5">
        <Button>Add task</Button>
        <Button variant="secondary">From a template</Button>
        <Button variant="ghost">Cancel</Button>
        <span className="h-6 w-px bg-white/[0.08]" aria-hidden="true" />
        <IconButton icon={<Copy />} label="Copy link" size="sm" onClick={() => toast('success', 'Copied to clipboard')} />
        <IconButton icon={<Bell />} label="Notifications" onClick={() => {}} />
        <IconButton icon={<Trash2 />} label="Move to Trash" tone="danger" onClick={() => {}} />
        <RowActionsMenu label="More actions" actions={[{ label: 'Duplicate', onClick: () => {} }, { label: 'Move to Trash', variant: 'danger', onClick: () => {} }]} />
      </div>
    </Block>
  );
}

function AvatarBlock() {
  const names = ['Atlas', 'Scout', 'Nova', 'Maya Chen', 'Jordan Ellis', 'Priya Patel'];
  return (
    <Block title="Avatars" components="Avatar, AgentAvatar" rule="Rule 11">
      <div className="glass-card space-y-4 rounded-xl p-4 lg:p-5">
        <div className="flex flex-wrap items-end gap-6">
          {names.map((name) => (
            <div key={name} className="flex flex-col items-center gap-2">
              <div className="flex items-center gap-2">
                <Avatar name={name} size="md" />
                <AgentAvatar id={name} name={name} size="md" presence={name === 'Atlas' ? 'working' : name === 'Scout' ? 'idle' : undefined} />
              </div>
              <span className="text-[11px] text-zinc-400">{name}</span>
            </div>
          ))}
        </div>
        <p className="text-xs text-zinc-400">Left: Avatar, as on Team and Overview. Right: AgentAvatar, as on Agents. Same tone and initials for the same name.</p>
      </div>
    </Block>
  );
}

/** The logo bank (Rule 20): every provider mark, the state badges, the initials fallback and the picker. */
function LogoBlock() {
  const [provider, setProvider] = useState('');
  return (
    <Block title="Provider logos" components="ProviderLogo, ProviderPicker" rule="Rule 20">
      <div className="glass-card space-y-5 rounded-xl p-4 lg:p-5">
        <ul aria-label="Logo bank" className="grid grid-cols-2 gap-2 min-[420px]:grid-cols-3 sm:grid-cols-4 lg:grid-cols-6">
          {LOGO_IDS.map((id) => (
            <li key={id} className="flex min-w-0 items-center gap-2.5 rounded-lg bg-white/[0.03] px-3 py-2.5">
              <ProviderLogo provider={id} size="md" tile decorative />
              <span className="min-w-0 truncate text-xs text-zinc-300">{LOGOS[id].label}</span>
            </li>
          ))}
          <li className="flex min-w-0 items-center gap-2.5 rounded-lg bg-white/[0.03] px-3 py-2.5">
            <ProviderLogo provider="custom.mattermost" size="md" tile decorative />
            <span className="min-w-0 truncate text-xs text-zinc-300">Unknown (initials)</span>
          </li>
        </ul>
        <div className="flex flex-wrap items-end gap-6">
          {LOGO_BADGES.map((badge) => (
            <div key={badge} className="flex flex-col items-center gap-2">
              <ProviderLogo provider="telegram" size="xl" badge={badge} />
              <span className="text-[11px] text-zinc-400">{LOGO_BADGE_WORDS[badge]}</span>
            </div>
          ))}
          <div className="flex flex-col items-center gap-2">
            <ProviderLogo provider="github" size="lg" tile badge="done" />
            <span className="text-[11px] text-zinc-400">tile, connected</span>
          </div>
        </div>
        <ProviderPicker
          label="AI provider"
          choices={AI_PROVIDER_CHOICES}
          value={provider}
          onChange={setProvider}
          other={{ description: 'Any other provider', name: { label: 'Provider name', placeholder: 'Like mistral' } }}
        />
        <p className="text-xs text-zinc-400">The real mark, never a generic icon. Black or white marks sit on a quiet tile so they read in both themes; a provider the bank lacks gets its initials. A state is the small badge in the bottom right. Choosing a provider is ProviderPicker, never a text box.</p>
      </div>
    </Block>
  );
}

/** What a set of scopes adds up to: one plain line per column, then the special powers. */
function accessSummary(scopes: readonly string[]): { label: string; value: string }[] {
  const grid = scopesToGrid(scopes);
  const list = (names: string[]) => (names.length ? names.join(', ') : 'Nothing');
  return [
    ...GRID_LEVELS.map((level) => ({
      label: GRID_LEVEL_LABELS[level],
      value: list(grid.areas.filter((area) => (area.cells[level]?.state ?? 'off') !== 'off').map((area) => area.label)),
    })),
    { label: 'Special powers', value: list(grid.powers.filter((power) => power.held).map((power) => power.label)) },
  ];
}

const sameScopes = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

function PermissionBlock() {
  const [saved, setSaved] = useState<string[]>(START_SCOPES);
  const [scopes, setScopes] = useState<string[]>(START_SCOPES);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const dirty = !sameScopes(scopes, saved);
  const close = () => { setOpen(false); setScopes(saved); };
  const { requestClose, dialog } = useDiscardGuard(dirty, close);
  const summary = useMemo(() => accessSummary(saved), [saved]);
  const save = () => {
    setSaving(true);
    setTimeout(() => { setSaved(scopes); setSaving(false); setOpen(false); toast('success', 'Access saved'); }, 600);
  };

  return (
    <Block title="Permissions" components="PermissionGrid in TaskPanelShell" rule="Rules 1, 10 and 19">
      <Card
        title="Access"
        icon={<KeyRound />}
        afterTitle={<span className="flex items-center gap-1.5 text-xs font-normal text-zinc-400"><AgentAvatar id="p-nova" name="Nova" size="xs" />Nova</span>}
        action={<Button size="sm" variant="secondary" icon={<Pencil size={13} aria-hidden="true" />} onClick={() => setOpen(true)}>Edit what Nova may do</Button>}
        bodyClassName="pb-1"
      >
        <dl className="divide-y divide-white/[0.05] border-t border-white/[0.05] text-sm">
          {summary.map((row) => (
            <div key={row.label} className="grid gap-1 px-4 py-2.5 sm:grid-cols-[8rem_minmax(0,1fr)] sm:gap-4 lg:px-5">
              <dt className="text-zinc-400">{row.label}</dt>
              <dd className="text-zinc-100">{row.value}</dd>
            </div>
          ))}
        </dl>
      </Card>
      {open && (
        <TaskPanelShell
          labelledBy="design-access-title"
          onClose={requestClose}
          after={dialog}
          header={<PanelHeader id="design-access-title" title="Edit access" detail="Nova, Review agent" onClose={requestClose} />}
          footer={<SaveBar placement="panel" dirty={dirty} saving={saving} onDiscard={() => setScopes(saved)} onSave={save} />}
        >
          <div className="border-t border-white/[0.06] px-5 py-4">
            <PermissionGrid
              label="What Nova may do"
              value={scopes}
              onChange={setScopes}
              limits={{ channel: 'api', holderIsAgent: true, holderName: 'Nova', editorHolds: EDITOR_HOLDS }}
            />
          </div>
        </TaskPanelShell>
      )}
    </Block>
  );
}

function FlowBlock() {
  const [step, setStep] = useState(1);
  const [reached, setReached] = useState(1);
  const go = (next: number) => { setStep(next); setReached((r) => Math.max(r, next)); };
  return (
    <Block title="Guided flows" components="Stepper, StepPanel, StepFooter" rule="Rule 11">
      <div className="glass-card space-y-6 rounded-xl p-4 lg:p-5">
        <Stepper steps={STEPS} current={step} reached={reached} onJump={go} label="Agent setup steps" />
        <StepPanel stepKey={STEPS[step].key} title={step === 3 ? 'Review and create' : `Step: ${STEPS[step].label}`} description="One step at a time, each checked before Next.">
          <div className="max-w-md">
            <TextInput label="Agent name" value="Nova" onChange={() => {}} />
          </div>
        </StepPanel>
        <StepFooter
          onBack={step > 0 ? () => go(step - 1) : undefined}
          onNext={() => (step < STEPS.length - 1 ? go(step + 1) : toast('success', 'Agent created'))}
          nextLabel={step === STEPS.length - 1 ? 'Create agent' : 'Next'}
          error={step === 2 ? 'Pick at least one area Nova may view.' : null}
        />
      </div>
    </Block>
  );
}

function TimeBlock({ now }: { now: number }) {
  const at = new Date(now);
  const lastYear = new Date(at.getFullYear() - 1, 10, 26, 9, 0).getTime();
  const samples = [
    { label: 'Seconds ago', value: now - 30_000 },
    { label: 'Minutes ago', value: now - 5 * 60_000 },
    { label: 'Earlier today', value: now - 2 * HOUR },
    { label: 'Yesterday', value: now - 26 * HOUR },
    { label: 'This year', value: now - 40 * 24 * HOUR },
    { label: 'Another year', value: lastYear },
  ];
  return (
    <Block title="Time" components="lib/time-format" rule="Rule 11">
      <div className="glass-card overflow-hidden rounded-xl">
        <ul className="divide-y divide-white/[0.05]">
          {samples.map((s) => (
            <li key={s.label} className="grid grid-cols-[8rem_minmax(0,1fr)] items-center gap-4 px-4 py-2.5 text-sm lg:px-5">
              <span className="text-zinc-400">{s.label}</span>
              <Tooltip content={formatFull(s.value)}>
                <span className="justify-self-start tabular-nums text-zinc-100">{formatAgo(s.value, { now: at })}</span>
              </Tooltip>
            </li>
          ))}
          <li className="grid grid-cols-[8rem_minmax(0,1fr)] items-center gap-4 px-4 py-2.5 text-sm lg:px-5">
            <span className="text-zinc-400">Durations</span>
            <span className="tabular-nums text-zinc-100">Idle for {formatElapsed(20_000)}, {formatElapsed(16 * 60_000)}, {formatElapsed(65 * 60_000)}</span>
          </li>
        </ul>
      </div>
    </Block>
  );
}

function FormBlock() {
  const [email, setEmail] = useState('maya@');
  const [role, setRole] = useState('member');
  return (
    <Block title="Form fields" components="TextInput, Select, Textarea, Checkbox, Toggle" rule="Rules 12 and 19">
      <div className="glass-card space-y-5 rounded-xl p-4 lg:p-5">
        <h3 className="text-sm font-semibold text-white">Invite someone</h3>
        <div className="grid gap-5 lg:grid-cols-2">
          <TextInput label="Email" type="email" value={email} onChange={setEmail} placeholder="name@company.com" error={email.includes('.') ? undefined : 'Enter a full email address, like name@company.com.'} />
          <Select
            label="Role"
            value={role}
            onChange={setRole}
            options={[{ value: 'owner', label: 'Owner' }, { value: 'member', label: 'Member' }, { value: 'viewer', label: 'Viewer' }]}
          />
          <TextInput label="Title" value="" onChange={() => {}} placeholder="Designer" description="Shown under their name on Team." />
          <div className="flex flex-col gap-3 lg:pt-6">
            <Checkbox label="Send a welcome email" description="They get a link to sign in." checked={false} onChange={() => {}} />
            <Checkbox label="Add to every project" checked onChange={() => {}} />
          </div>
        </div>
      </div>
    </Block>
  );
}

/** The chat patterns: the hover action bar, the long-press action sheet, the drag-to-close sheet, the chat docked beside the page, and what a message points at. */
function ChatBlock() {
  const [sheet, setSheet] = useState(false);
  const [panel, setPanel] = useState(false);
  const actions = messageActions({ onCopy: () => toast('success', 'Message copied'), onQuote: () => toast('info', 'Quoted in the message box') });
  const text = 'The redirects are fixed on staging. Want me to open a task for the production switch?';
  return (
    <Block title="Chat" components="HoverActions, ActionSheet, TaskPanelShell sheet, AskDock, RefChip, RefCard" rule="Rules 21 to 24">
      <CardRow>
        <Card fill title="A message and its actions" icon={<ICONS.chats />}>
          <div className="space-y-4">
            <div className="group/msg flex flex-col">
              <div tabIndex={0} className="rounded-md text-sm leading-relaxed text-zinc-200 outline-none focus-visible:ring-2 focus-visible:ring-brand-500">{text}</div>
              <div className="flex h-7 items-center gap-1.5 text-[11px] text-zinc-500 opacity-0 transition-opacity duration-150 group-hover/msg:opacity-100 group-focus-within/msg:opacity-100">
                <span className="font-medium text-zinc-400">Nova</span>
                <span className="tabular-nums">2:14 PM</span>
                <HoverActions actions={actions} />
              </div>
            </div>
            <p className="text-xs text-zinc-400">Hover or tab to the message for who, when, Copy and Quote. On a phone, tap it, or press and hold for the sheet.</p>
            <p className="text-xs text-zinc-400">From 1280px the chat docks beside the page: the page makes room, drag its left edge to resize. Narrower it opens over the page.</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => setSheet(true)}>Open the action sheet</Button>
              <Button size="sm" variant="secondary" onClick={() => setPanel(true)}>Open a sheet</Button>
              <Button size="sm" variant="secondary" onClick={() => openAsk()}>Open the chat</Button>
            </div>
          </div>
        </Card>
        <Card fill title="What a message points at" icon={<ICONS.task />}>
          <div className="space-y-4">
            <div className="flex flex-wrap gap-1.5">
              <RefChip item={{ kind: 'task', id: 't1', name: 'Fix the redirects', path: '', agent_can_open: true }} agentName="Nova" onRemove={() => toast('info', 'Removed')} />
              <RefChip item={{ kind: 'project', id: 'p1', name: 'Board pack', path: '', agent_can_open: false }} agentName="Nova" onRemove={() => toast('info', 'Removed')} />
              <SuggestedChip item={{ kind: 'project', id: 'p2', name: 'Website relaunch', path: '', agent_can_open: true }} onAdd={() => toast('info', 'Added')} />
            </div>
            <RefCard item={{ kind: 'task', id: 't1', name: 'Fix the redirects', path: '/design', meta: 'Website relaunch', status: 'in_progress', assignee: { id: 'p-ana', name: 'Ana Silva', avatar: null }, due_date: '2026-12-09', avatar: null, agent_can_open: true }} />
          </div>
        </Card>
      </CardRow>
      {sheet && <ActionSheet text={text} actions={actions} onClose={() => setSheet(false)} />}
      {panel && (
        <TaskPanelShell
          sheet
          labelledBy="design-sheet-title"
          onClose={() => setPanel(false)}
          header={<PanelHeader id="design-sheet-title" title="Ask" onClose={() => setPanel(false)} />}
        >
          <p className="p-5 text-sm text-zinc-400">Under 640px this is a full-height sheet: drag the handle down past 120px to close it.</p>
        </TaskPanelShell>
      )}
    </Block>
  );
}

/** Three small gradient PNGs, as photos in the sample. */
const SAMPLE_SHOTS = [
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAIElEQVR4nGOI7uryL690Ts40D4hggLO0bTwY4Cx5TXMA/DMLlay7VYEAAAAASUVORK5CYII=',
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAIElEQVR4nGPYUWw8PdGw1F8vxEaHAc4y0tJkgLMEJdQB5tsKFRvwIAQAAAAASUVORK5CYII=',
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAIElEQVR4nGMwdgy1Dkhwjsvyzi1lgLOCq+sZ4Kzori4A7qENUR0qRyAAAAAASUVORK5CYII=',
];

/** Files in chat: a message's photos as a grid that opens the preview (previous and next), other files one row each. */
function ChatFilesBlock() {
  const files = [
    ...SAMPLE_SHOTS.map((url, index) => ({ index, kind: 'photo', name: `Screen ${index + 1}.png`, mime_type: 'image/png', size: 180_000, url })),
    { index: 3, kind: 'document', name: 'quarterly-hours-report-final.csv', mime_type: 'text/csv', size: 2048, url: null },
  ];
  return (
    <Block title="Files in chat" components="AttachInput, AttachTray, ChatDropZone, MessageFiles, FilePreviewModal" rule="Rules 11 and 13">
      <div className="glass-card space-y-3 rounded-xl p-4 lg:p-5">
        <MessageFiles messageId={null} files={files} mine />
        <p className="text-xs text-zinc-400">
          Attach a file from the message box&apos;s + menu, paste an image, or drop files on the conversation (it says &quot;Drop to attach to Nova&quot;). Each file uploads as it is added, in a tray above the message box with Remove, and Retry when it failed; Send waits for them. SVG, HTML and HEIC are always downloads.
        </p>
      </div>
    </Block>
  );
}
