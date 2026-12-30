'use client';

import { useEffect, useMemo, useState } from 'react';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { BookOpen, Calendar, CircleAlert, Edit, Layers, LayoutTemplate, Trash2, Users } from 'lucide-react';
import { useApp, defaultFilters } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { projectSectionRead } from '@/lib/reads';
import { PROJECT_SECTION_LABEL, inProjectSection, projectSectionProgress } from '@/lib/project-sections';
import { isDateOverdue } from '@/lib/date-utils';
import { useTaskUrlParam } from '@/lib/use-task-url';
import { EmptyState } from '@/components/ui/EmptyState';
import { Header, HeaderBack } from '@/components/layout/Header';
import { Avatar } from '@/components/ui/Avatar';
import { useTrashTask } from '@/components/tasks/useTrashTask';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import { toast } from '@/components/ui/Toast';
import { LinkedText } from '@/components/ui/LinkedText';
import { Bone, Skeleton, useKeptViews } from '@/components/projects/TabLayout';
import { Tabs, tabId, tabPanelId } from '@/components/ui/Tabs';
import { Card } from '@/components/ui/Card';
import { ProjectTaskViews } from '@/components/projects/ProjectTaskViews';
import { useProjectExperience, useRememberedView } from '@/components/projects/useProjectExperience';
import { emptyExperience, resolveExperience } from '@/lib/project-experience';
import { ContextBrief } from '@/components/projects/BriefTab';
import { ProjectSectionPanel } from '@/components/project-sections/ProjectSectionPanel';
import { ProjectSectionLog } from '@/components/project-sections/ProjectSectionLog';
import { RunCard } from '@/components/templates/run/RunCard';
import { fromSectionHref } from '@/components/templates/FromSectionDialog';
import { canWriteTemplateIn } from '@/lib/template-ui';
import { ProjectSectionProgressBar, ProjectSectionStatusPill, projectSectionDatesLabel } from '@/components/project-sections/ProjectSectionBits';
import { leaveTrashNotice, trashProjectSection, writeError } from '@/components/project-sections/project-section-actions';

type Segment = 'board' | 'log' | 'brief';

const SUBTITLES: Record<Segment, string> = {
  board: 'Track tasks and deadlines for this part of the project.',
  log: 'Follow decisions, updates and issues as work progresses.',
  brief: 'Review what the team needs to know about this work.',
};

const CHIP = 'inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full bg-white/[0.04] px-2.5 py-1 text-xs text-zinc-300';

/**
 * One section: its header (status and health, owner, dates, progress,
 * open issues), then Board (the project's task views kept to its tasks; a
 * new task starts in it), Log (the dated record) and Brief (standing
 * knowledge, with the agents module). Guests read the board, not the log.
 */
export default function ProjectSectionPage() {
  const params = useParams();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const projectId = params.id as string;
  const sectionId = params.initiativeId as string;
  const { isDemoMode } = useDemo();
  const { access } = useAuth();
  const { getProject, tasks, team, setFilters } = useApp();
  const read = useRead(projectSectionRead(projectId, sectionId, isDemoMode));
  const [editing, setEditing] = useState(false);
  const trashTask = useTrashTask();

  useEffect(() => { setFilters(defaultFilters); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const project = getProject(projectId);
  // The same view as the project's own Tasks tab, always with everyone's work.
  const preferences = useProjectExperience(project ? projectId : null);
  const created = project?.created_at ?? '';
  const start = resolveExperience(preferences.data ?? emptyExperience(), created);
  const remember = useRememberedView(projectId, created);
  const viewReady = !!preferences.data || preferences.failed;
  const detail = read.data;
  const section = detail?.initiative;
  const backHref = `/projects/${encodeURIComponent(projectId)}?tab=tasks`;

  // A task opens over the page (the shell's peek).
  const { openTask } = useTaskUrlParam();

  const board = useMemo(() => inProjectSection(sectionId), [sectionId]);
  const linkableTasks = useMemo(() => tasks.filter(t => t.project_id === projectId && t.initiative_id === sectionId), [tasks, projectId, sectionId]);
  const progress = projectSectionProgress(linkableTasks, sectionId);

  // Guests read no log; the brief is the agents module's and needs its own grant (as the project's Context view).
  const canReadLog = !!detail && detail.recent_entries !== null;
  const canReadBrief = !!detail && isModuleEnabled(access, 'agents') && hasPermission(access, 'project_context.read')
    && detail.can.read_brief && !isDemoMode;
  const segments: { key: Segment; label: string }[] = [
    { key: 'board', label: 'Tasks' },
    ...(canReadLog ? [{ key: 'log' as const, label: 'Log' }] : []),
    ...(canReadBrief ? [{ key: 'brief' as const, label: 'Context' }] : []),
  ];
  const requested = searchParams.get('view');
  const segment: Segment = segments.find((s) => s.key === requested)?.key ?? 'board';
  const kept = useKeptViews(segment);
  const setSegment = (key: Segment) => {
    const next = new URLSearchParams(searchParams.toString());
    if (key === 'board') next.delete('view');
    else next.set('view', key);
    const query = next.toString();
    window.history.pushState(null, '', query ? `${pathname}?${query}` : pathname);
  };

  // Each section is a tab panel when there are tabs to label it.
  const panelProps = (key: Segment) => (segments.length > 1
    ? { role: 'tabpanel' as const, id: tabPanelId('initiative', key), 'aria-labelledby': tabId('initiative', key) }
    : {});

  const back = <HeaderBack href={backHref}>{project ? project.name : 'Project'}</HeaderBack>;

  if (!detail) {
    return (
      <div className="animate-fadeIn min-h-screen">
        <Header
          title={read.failed ? `${PROJECT_SECTION_LABEL.singular} unavailable` : (
            <span className="inline-block h-7 w-56 max-w-full rounded bg-white/[0.06] motion-safe:animate-pulse align-middle">
              <span className="sr-only">Loading</span>
            </span>
          )}
          back={back}
          subtitle={read.failed ? 'Check the link or ask a teammate for project access.' : SUBTITLES.board}
        />
        <div className="px-4 lg:px-6 pt-5 pb-6">
          {read.failed ? (
            <EmptyState framed variant="error" icon={<Layers />}
              title={`Couldn’t load this ${PROJECT_SECTION_LABEL.lower}`}
              description="Check your connection and try again. The section may have moved to Trash or you may need access."
              onRetry={read.reload}
            />
          ) : (
            <Skeleton label={`Loading the ${PROJECT_SECTION_LABEL.lower}`} className="glass-card rounded-xl p-5 space-y-3">
              <Bone className="h-4 w-1/3" />
              <Bone className="h-3 w-2/3" />
              <Bone className="h-1.5 w-1/2 mt-4" />
            </Skeleton>
          )}
        </div>
      </div>
    );
  }

  const live = section!;
  const ownerMember = live.owner?.kind === 'member' ? team.find((m) => m.id === live.owner?.id) : undefined;
  const dates = projectSectionDatesLabel(live);
  const overdue = !!live.target_date && live.status !== 'done' && isDateOverdue(live.target_date);
  const openIssues = live.open_issue_count;

  // Acts at once: the Tasks tab it lands on offers Undo in place.
  const doTrash = async () => {
    try {
      await trashProjectSection(projectId, live.id, isDemoMode);
      leaveTrashNotice({ projectId, id: live.id, name: live.name });
      router.push(backHref);
    } catch (error) {
      toast('error', writeError(error, `Couldn't move the ${PROJECT_SECTION_LABEL.lower} to Trash`));
    }
  };

  const menu = [
    ...(detail.can.edit ? [{ label: `Edit ${PROJECT_SECTION_LABEL.lower}`, icon: <Edit size={14} />, onClick: () => setEditing(true) }] : []),
    ...(isDemoMode || (canWriteTemplateIn(access, projectId) && hasPermission(access, 'tasks.read'))
      ? [{ label: 'Save as template', icon: <LayoutTemplate size={14} />, onClick: () => router.push(fromSectionHref(projectId, live.id)) }] : []),
    ...(detail.can.trash ? [{ label: 'Move to Trash', icon: <Trash2 size={14} />, variant: 'danger' as const, divider: detail.can.edit, onClick: () => void doTrash() }] : []),
  ];

  return (
    <div className="animate-fadeIn min-h-screen">
      <Header
        title={live.name}
        wrapTitle
        back={back}
        subtitle={SUBTITLES[segment]}
        subtitleOptions={segments.map(({ key }) => SUBTITLES[key])}
        titleAction={menu.length > 0 && (
          <div className="flex items-center gap-2">
            <RowActionsMenu
              label={`${PROJECT_SECTION_LABEL.singular} actions`}
              triggerClassName="liquid-glass !p-0 w-9 h-9 flex items-center justify-center !text-zinc-300"
              actions={menu}
            />
          </div>
        )}
      />

      <div className="px-4 lg:px-6 pt-4 space-y-6 pb-4 lg:pb-6">
        {/* What it is and where it stands. */}
        <section className="glass-card rounded-xl px-4 py-4 sm:px-5" aria-label={`About this ${PROJECT_SECTION_LABEL.lower}`}>
          <div className="flex flex-wrap items-center gap-2">
            <ProjectSectionStatusPill section={live} size="md" />
            <span className={CHIP}>
              {live.owner ? (
                <>
                  {live.owner.kind === 'member'
                    ? <Avatar name={live.owner.name} src={ownerMember?.avatar || undefined} size="xs" />
                    : <Users size={13} className="flex-shrink-0 text-zinc-400" aria-hidden="true" />}
                  <span className="sr-only">Owner: </span>
                  <span className="truncate">{live.owner.name}</span>
                </>
              ) : <span className="text-zinc-400">No owner</span>}
            </span>
            {dates && (
              <span className={`${CHIP} ${overdue ? '!text-red-300' : ''}`}>
                <Calendar size={13} className="flex-shrink-0" aria-hidden="true" />
                <span className="truncate">{dates}{overdue ? ', past target' : ''}</span>
              </span>
            )}
            {openIssues !== null && (
              <span className={CHIP}>
                <CircleAlert size={13} aria-hidden="true" />
                {openIssues} open {openIssues === 1 ? 'issue' : 'issues'}
              </span>
            )}
          </div>
          {live.description ? (
            <div className="mt-3 max-w-3xl text-sm leading-relaxed text-zinc-300 whitespace-pre-wrap break-words">
              <LinkedText text={live.description} />
            </div>
          ) : detail.can.edit ? (
            <button type="button" onClick={() => setEditing(true)} className="mt-3 text-sm text-zinc-500 hover:text-zinc-300 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
              Add a description
            </button>
          ) : null}
          <ProjectSectionProgressBar progress={progress} done={live.status === 'done'} className="mt-4 max-w-md" />
        </section>

        {/* A template started it: where that work stands, and changing it. */}
        {detail.template_run && <RunCard runId={detail.template_run.run_id} onOpenTask={openTask} />}

        {segments.length > 1 && (
          <Tabs
            label={`${PROJECT_SECTION_LABEL.singular} views`}
            idPrefix="initiative"
            active={segment}
            onChange={setSegment}
            tabs={segments.map((s) => ({ key: s.key, label: s.label }))}
          />
        )}

        {kept.has('board') && (
          <div hidden={segment !== 'board'} {...panelProps('board')}>
            {!viewReady ? (
              <Skeleton label="Loading tasks" className="space-y-3"><Bone className="h-9 w-full" /><Bone className="h-40 w-full" /></Skeleton>
            ) : <ProjectTaskViews
              projectId={projectId}
              active={segment === 'board'}
              defaults={start}
              onRemember={remember}
              mineNote
              taskFilter={board}
              newTaskProjectSectionId={sectionId}
              emptyTitle={`No tasks in this ${PROJECT_SECTION_LABEL.lower} yet`}
              emptyDescription={{
                canCreate: `Use Add task, or pick this ${PROJECT_SECTION_LABEL.lower} on any task in the project.`,
                cannot: `Tasks in this ${PROJECT_SECTION_LABEL.lower} will show here.`,
              }}
              onOpenTask={openTask}
              onDeleteTask={(id) => void trashTask(id)}
            />}
          </div>
        )}

        {canReadLog && kept.has('log') && (
          <div hidden={segment !== 'log'} {...panelProps('log')}>
            <ProjectSectionLog
              projectId={projectId}
              sectionId={sectionId}
              canLog={detail.can.log}
              openIssueCount={openIssues}
              linkableTasks={linkableTasks}
              onOpenTask={openTask}
            />
          </div>
        )}

        {canReadBrief && kept.has('brief') && (
          <div hidden={segment !== 'brief'} {...panelProps('brief')}>
            <Card
              title={`${PROJECT_SECTION_LABEL.singular} context`}
              icon={<BookOpen size={16} aria-hidden="true" />}
              description="What every agent and person working on it should know. Pinned entries go into the context of agents on its tasks."
            >
              <ContextBrief
                scope={{ scope_type: 'initiative', scope_id: sectionId }}
                label={`${PROJECT_SECTION_LABEL.lower} context`}
                emptyText={`Nothing here yet. Add what someone joining this ${PROJECT_SECTION_LABEL.lower} should know.`}
              />
            </Card>
          </div>
        )}
      </div>

      {editing && detail.can.edit && (
        <ProjectSectionPanel key={live.id} projectId={projectId} section={live} onClose={() => setEditing(false)} />
      )}

    </div>
  );
}
