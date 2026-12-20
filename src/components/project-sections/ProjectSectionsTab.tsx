'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Calendar, CircleAlert, Eye, EyeOff, History, Layers, Plus, RefreshCw, Users } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission } from '@/lib/access-control';
import { useRead, warmRead } from '@/lib/query-cache';
import { projectSectionRead, projectSectionsRead } from '@/lib/reads';
import {
  PROJECT_SECTION_LABEL, isOpenProjectSection, progressByProjectSection, sortProjectSections, type ProjectSectionView,
} from '@/lib/project-sections';
import { isDateOverdue } from '@/lib/date-utils';
import { timeAgo } from '@/lib/task-times';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Tooltip } from '@/components/ui/Tooltip';
import { toast } from '@/components/ui/Toast';
import { Bone, EmptyCard, Skeleton, TabToolbar, ToolbarButton } from '@/components/projects/TabLayout';
import { NeedsApprovalDrafts } from '@/components/templates/TemplateDraftCards';
import { ProjectSectionPanel } from './ProjectSectionPanel';
import { ProjectSectionProgressBar, ProjectSectionStatusPill, shortDay } from './ProjectSectionBits';
import { clearTrashNotice, peekTrashNotice, restoreProjectSection, writeError } from './project-section-actions';
import { previewText } from '@/lib/link-text';

export const projectSectionHref = (projectId: string, sectionId: string) =>
  `/projects/${encodeURIComponent(projectId)}/initiatives/${encodeURIComponent(sectionId)}`;

/**
 * A project's sections as cards: name, description, owner, status (and
 * health while active), target date, progress from the tasks on screen and
 * the log's last update. Done ones wait behind "Show done". Anyone who may
 * manage sections starts a new one in the side panel. Template runs an
 * agent drafted here wait above them, under "Needs approval".
 */
export function ProjectSectionsTab({ projectId }: { projectId: string }) {
  const router = useRouter();
  const { isDemoMode } = useDemo();
  const { access } = useAuth();
  const { tasks } = useApp();
  const canCreate = hasPermission(access, 'initiatives.manage');
  const read = useRead(projectSectionsRead(projectId, isDemoMode));
  const [showDone, setShowDone] = useState(false);
  const [creating, setCreating] = useState(false);
  // A section just moved to Trash from its page: one line with Undo.
  const [trashed, setTrashed] = useState(() => peekTrashNotice(projectId));
  const [undoing, setUndoing] = useState(false);
  useEffect(() => { if (trashed) clearTrashNotice(trashed.id); }, [trashed]);

  // Progress counts the project's top-level tasks the store holds (what this person can see).
  const progress = useMemo(() => progressByProjectSection(tasks.filter((task) => task.project_id === projectId)), [tasks, projectId]);
  const all = useMemo(() => sortProjectSections(read.data ?? []), [read.data]);
  const open = all.filter(isOpenProjectSection);
  const done = all.filter((section) => !isOpenProjectSection(section));
  const shown = showDone ? [...open, ...done] : open;

  const undo = async () => {
    if (!trashed) return;
    setUndoing(true);
    try {
      await restoreProjectSection(projectId, trashed.id, isDemoMode);
      setTrashed(null);
    } catch (error) {
      toast('error', writeError(error, `Couldn't restore the ${PROJECT_SECTION_LABEL.lower}`));
    } finally {
      setUndoing(false);
    }
  };

  const panel = canCreate && creating && (
    <ProjectSectionPanel
      projectId={projectId}
      onClose={() => setCreating(false)}
      onSaved={(id) => router.push(projectSectionHref(projectId, id))}
    />
  );

  const notice = trashed && (
    <p role="status" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-white/[0.04] px-4 py-2.5 text-sm text-zinc-300">
      <span className="min-w-0 break-words">Moved {trashed.name} to Trash.</span>
      <button
        type="button"
        onClick={() => void undo()}
        disabled={undoing}
        className="font-medium text-brand-300 hover:text-brand-200 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 rounded"
      >
        {undoing ? 'Restoring' : 'Undo'}
      </button>
    </p>
  );

  if (read.loading) {
    return (
      <>
        {/* Only the tab's view switch, when there is one, so it is already in its place. */}
        <TabToolbar />
        <Skeleton label={`Loading ${PROJECT_SECTION_LABEL.lowerPlural}`} className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="glass-card rounded-xl p-5 space-y-3">
              <Bone className="h-4 w-2/3" />
              <Bone className="h-3 w-full" />
              <Bone className="h-3 w-4/5" />
              <Bone className="h-1.5 w-full mt-4" />
            </div>
          ))}
        </Skeleton>
      </>
    );
  }

  if (read.failed) {
    return (
      <EmptyCard
        icon={<Layers />}
        title={`Couldn't load ${PROJECT_SECTION_LABEL.lowerPlural}`}
        description="Check your connection and try again."
        action={<Button size="sm" variant="secondary" icon={<RefreshCw size={14} aria-hidden="true" />} onClick={read.reload}>Try again</Button>}
      />
    );
  }

  if (all.length === 0) {
    return (
      <>
        {notice}
        <NeedsApprovalDrafts projectId={projectId} />
        <EmptyCard
          icon={<Layers />}
          title={`No ${PROJECT_SECTION_LABEL.lowerPlural} yet`}
          description={`A ${PROJECT_SECTION_LABEL.lower} is a body of work inside this project, with an owner, its own board of tasks and a log of updates and decisions.`}
          action={canCreate ? (
            <Button size="sm" icon={<Plus size={14} aria-hidden="true" />} onClick={() => setCreating(true)}>
              New {PROJECT_SECTION_LABEL.lower}
            </Button>
          ) : undefined}
        />
        {panel}
      </>
    );
  }

  return (
    <>
      <TabToolbar
        extra={(
          <p className="text-sm text-zinc-400">
            {open.length} open
            {done.length > 0 && <span className="text-zinc-500">, {done.length} done</span>}
          </p>
        )}
        actions={done.length > 0 && (
          <ToolbarButton
            variant="secondary"
            icon={showDone ? <EyeOff /> : <Eye />}
            label={showDone ? 'Hide done' : `Show done (${done.length})`}
            onClick={() => setShowDone((v) => !v)}
            aria-pressed={showDone}
          />
        )}
        primary={canCreate && (
          <ToolbarButton icon={<Plus />} label={`New ${PROJECT_SECTION_LABEL.lower}`} onClick={() => setCreating(true)} />
        )}
      />

      {notice}

      <NeedsApprovalDrafts projectId={projectId} />

      {shown.length === 0 ? (
        <EmptyCard
          icon={<Layers />}
          title={`Every ${PROJECT_SECTION_LABEL.lower} is done`}
          description={canCreate ? `Show done to see them, or start a new ${PROJECT_SECTION_LABEL.lower}.` : 'Choose Show done to see them.'}
        />
      ) : (
        // Never more columns than cards, so one or two never sit in a third of the row (DESIGN.md Rule 19).
        <ul
          className={`grid gap-6 ${shown.length === 1 ? '' : shown.length === 2 ? 'sm:grid-cols-2' : 'sm:grid-cols-2 xl:grid-cols-3'}`}
          aria-label={PROJECT_SECTION_LABEL.plural}
        >
          {shown.map((section) => (
            <li key={section.id} className="min-w-0">
              <ProjectSectionCard
                section={section}
                progress={progress.get(section.id) ?? { done: 0, total: 0 }}
                onWarm={() => void warmRead(projectSectionRead(projectId, section.id, isDemoMode))}
              />
            </li>
          ))}
        </ul>
      )}

      {panel}
    </>
  );
}

function ProjectSectionCard({ section, progress, onWarm }: {
  section: ProjectSectionView;
  progress: { done: number; total: number };
  onWarm: () => void;
}) {
  const { team } = useApp();
  const ownerMember = section.owner?.kind === 'member' ? team.find((member) => member.id === section.owner?.id) : undefined;
  const isDone = section.status === 'done';
  const overdue = !!section.target_date && !isDone && isDateOverdue(section.target_date);
  const openIssues = section.open_issue_count ?? 0;

  return (
    <Link
      href={projectSectionHref(section.project_id, section.id)}
      onMouseEnter={onWarm}
      onFocus={onWarm}
      className="group flex h-full flex-col rounded-xl p-4 lg:p-5 glass-card-interactive focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 text-sm lg:text-base font-semibold leading-snug text-white transition-colors group-hover:text-brand-300 line-clamp-2 break-words">
          {section.name}
        </h3>
        <ProjectSectionStatusPill section={section} />
      </div>

      <p className="mt-1.5 text-xs lg:text-sm leading-relaxed text-zinc-400 line-clamp-2 break-words">
        {previewText(section.description) || <span className="text-zinc-500">No description</span>}
      </p>

      <ProjectSectionProgressBar progress={progress} done={isDone} className="mt-4" />

      <div className="mt-auto pt-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-white/[0.06] pt-3 text-xs text-zinc-400">
          <span className="flex min-w-0 max-w-full items-center gap-1.5">
            {section.owner ? (
              <>
                {section.owner.kind === 'member'
                  ? <Avatar name={section.owner.name} src={ownerMember?.avatar || undefined} size="xs" />
                  : <Users size={14} aria-hidden="true" />}
                <span className="sr-only">Owner: </span>
                <span className="truncate text-zinc-300">{section.owner.name}</span>
              </>
            ) : (
              <span className="text-zinc-500">No owner</span>
            )}
          </span>
          {section.target_date && (
            <Tooltip content={overdue ? 'Past its target date' : 'Target date'}>
              <span className={`flex items-center gap-1 whitespace-nowrap ${overdue ? 'text-red-300' : ''}`}>
                <Calendar size={14} aria-hidden="true" />
                <span className="sr-only">Target date: </span>
                {shortDay(section.target_date)}
              </span>
            </Tooltip>
          )}
          {openIssues > 0 && (
            <span className="flex items-center gap-1 whitespace-nowrap text-amber-300">
              <CircleAlert size={14} aria-hidden="true" />
              {openIssues} open {openIssues === 1 ? 'issue' : 'issues'}
            </span>
          )}
          {section.last_entry_at && (
            <span className="ml-auto flex items-center gap-1 whitespace-nowrap">
              <History size={14} aria-hidden="true" />
              <span className="sr-only">Last update </span>
              <time dateTime={section.last_entry_at}>{timeAgo(section.last_entry_at)}</time>
            </span>
          )}
        </div>
      </div>
    </Link>
  );
}
