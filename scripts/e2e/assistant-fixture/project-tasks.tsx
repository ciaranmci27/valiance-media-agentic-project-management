import { Suspense, use, useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ProjectTaskViews } from '@/components/projects/ProjectTaskViews';
import { AskHost } from '@/components/chat/AskPanel';
import { RecordPeekHost } from '@/components/tasks/RecordPeekHost';
import TaskPage from '@/app/(protected)/tasks/[id]/page';
import { TaskDetailPanel } from '@/components/tasks/TaskDetailPanel';
import { PanelRoot } from '@/components/ui/panel-stack';
import { openingAssignees, presets, type SavedView } from '@/lib/project-experience';
import type { FilterState, Task } from '@/lib/types';
import { ProjectTasksContext, defaultFilters, useAuth, useSearchParams } from './providers';

const firstId = '0044b36b-597f-474c-81fe-50d502b22590';
const project = { id: 'sample', name: 'Design', created_at: '2026-01-01T00:00:00Z' };
const team = [{ id: 'owner', name: 'Casey', status: 'active', role: 'owner' }, { id: 'member', name: 'Pat', status: 'active', role: 'member' }];
const tasks = [
  'Refresh the home page', 'Check the release', 'Confirm the launch date', 'Check copy',
  'Explore a landing page test for new subscriptions across all supported languages',
  'Prepare final artwork',
].map((title, i) => ({
  id: i === 0 ? firstId : String(i), title, project_id: project.id, initiative_id: 'design', parent_task_id: i >= 3 ? firstId : null,
  status: i === 2 ? 'done' : 'todo', priority: 'medium', description: '', assignee_ids: i === 1 ? ['member'] : ['owner'],
  comments: [], tags: [], blocked_by_ids: [], acceptance_criteria: [], sort_order: i,
  start_date: i === 5 ? '2098-05-17' : null, due_date: i === 4 ? '2023-08-14' : null, created_by: 'member',
  created_at: project.created_at, updated_at: project.created_at,
})) as Task[];
const view: SavedView = {
  id: 'abda6917-5892-43a7-b07f-cf2d3c41c2ac', name: 'Upcoming work for this project',
  start: { layout: 'list', group: 'section', scope: 'mine' },
  filters: { status: [], priority: [], assigneeIds: [], tags: [] },
};

export function ProjectTasksFixture() {
  const { teamMemberId } = useAuth();
  const params = new URLSearchParams(location.search);
  const [handoff] = useState(params.has('handoff'));
  const scoped = params.has('section');
  const [saved, setSaved] = useState(params.has('saved'));
  const [filters, setFilters] = useState<FilterState>(() => ({
    ...defaultFilters, assigneeIds: openingAssignees(teamMemberId, null, saved || params.has('mine') ? 'mine' : 'everyone', []),
    ...(params.has('unavailable') ? { assigneeIds: ['former'], initiativeIds: ['removed'], tags: ['old tag'] } : {}),
  }));
  const [allTasks, setTasks] = useState(tasks);
  const [news, setNews] = useState(params.has('news'));
  const [open, setOpen] = useState<string | null>(params.has('panel') ? firstId : null);
  const top = allTasks.filter(task => !task.parent_task_id);
  const services = {
    team, filters, setFilters, allTasks, tasks: allTasks, projects: [project], visibleProjects: [project],
    reminders: [], businessSettings: {}, loadErrors: [], timeEntries: [], taskSuggestions: [], agentActivity: [],
    getProject: () => project, getTasksByProject: () => top, getTeamMember: (id: string) => team.find(m => m.id === id),
    getSubtasks: (id: string) => allTasks.filter(task => task.parent_task_id === id),
    taskUnread: (task: Task) => task.id === firstId && news ? 'new' : null, getTaskUpdate: () => null,
    markTasksSeen: async () => setNews(false), markTaskSeen: async () => {},
    updateTask: async (id: string, patch: Partial<Task>) => {
      setTasks(rows => rows.map(row => row.id === id ? { ...row, ...patch } : row));
      return true;
    },
  };
  return (
    <ProjectTasksContext.Provider value={services}>
      {handoff ? <Suspense><Handoff /></Suspense> : <ProjectTaskViews projectId="sample" defaults={params.has('board') ? presets.board : presets.list}
        saved={saved ? view : undefined} newTaskProjectSectionId={scoped ? 'design' : undefined}
        onSections={scoped ? undefined : () => {}} onOpenView={scoped ? undefined : () => { setSaved(false); setFilters(defaultFilters); }}
        onOpenTask={setOpen} onDeleteTask={() => {}} />}
      {open && <TaskDetailPanel task={allTasks.find(task => task.id === open)!} onClose={() => setOpen(null)} onDelete={() => {}} />}
      {createPortal(<PanelRoot />, document.body)}
    </ProjectTasksContext.Provider>
  );
}


// Hold a route transition so the browser can observe the old task before
// the full page is ready. The task peek and chat hosts stay mounted.
function Handoff() {
  const [route, setRoute] = useState<string | null>(null);
  const [ready] = useState(() => new Promise<void>(resolve => {
    window.addEventListener('fixture-release-route', () => resolve(), { once: true });
  }));
  const full = !useSearchParams().has('task');
  useEffect(() => {
    const replace = (event: Event) => {
      const href = (event as CustomEvent<string>).detail;
      document.body.dataset.destination = href;
      setRoute(href);
    };
    window.addEventListener('fixture-replace-task', replace);
    return () => window.removeEventListener('fixture-replace-task', replace);
  }, []);
  useLayoutEffect(() => {
    if (!route) return;
    history.replaceState(null, '', route);
  }, [route]);
  if (route) use(ready);
  return <>
    {full && <TaskPage />}
    <RecordPeekHost />
    <AskHost />
  </>;
}
