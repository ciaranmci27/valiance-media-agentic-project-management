'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import { openLink } from '@/lib/panels';
import { taskPath } from '@/lib/task-path';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { TaskSuggestion } from '@/lib/types';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterButton, FilterOption, FilterSection } from '@/components/ui/FilterButton';
import { CountBadge } from '@/components/ui/CountBadge';
import { ShowMore } from '@/components/ui/ShowMore';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { useNeedsYouActions } from '@/lib/needs-you-actions';
import { SNOOZE_CHOICES, snoozeUntil, type SnoozeChoice } from '@/lib/notifications';
import { formatAgo, formatDateTime } from '@/lib/time-format';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { Pill, sentenceCase, type PillTone } from '@/components/ui/Pill';
import { PriorityBadge } from '@/components/ui/Badge';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import Modal from '@/components/ui/Modal';
import { Textarea } from '@/components/ui/inputs/Textarea';
import {
  Check, Layers, X, HelpCircle, Lightbulb, ChevronDown, ChevronRight, Clock, MoreHorizontal, RotateCcw, ExternalLink, Ban,
} from 'lucide-react';
import { toast } from '@/components/ui/Toast';
import { BundleApproveModal } from '@/components/agent/BundleApproveModal';
import { awaitsReviewer, reviewProjectOptions, reviewSelection, reviewSuggestions, splitInfoAnswer, suggestionsInReach, type ReviewStatus } from '@/lib/suggestion-reach';
import { SelectionBar, SelectCheckbox } from '@/components/ui/SelectionBar';
import { PendingFailure, PendingMark } from '@/components/ui/PendingMark';
import { pendingFor, useOutboxEntries, useOutboxOnline } from '@/lib/action-outbox';

const PAGE = 24;
const STATUSES: ReviewStatus[] = ['pending', 'waiting', 'approved', 'rejected', 'declined'];

interface ReviewQueueProps {
  hiddenIds: ReadonlySet<string>;
  onApprove: (id: string) => void;
  onEdit?: (id: string) => void;
  /** Opens the one Decline dialog (an optional reason rejects it with a lesson for the agent). */
  onDecline: (id: string) => void;
}

export function ReviewQueue({ hiddenIds, onApprove, onEdit, onDecline }: ReviewQueueProps) {
  const {
    taskSuggestions, projects, projectGoals, team,
    requestInfoOnSuggestion, updateSuggestion, undoSuggestionReview,
    bulkApproveSuggestions, bulkRejectSuggestions, bulkDeclineSuggestions,
    approveSuggestionBundle, bundleSuggestions, unbundleSuggestion,
  } = useApp();
  const { teamMemberId } = useAuth();

  const actions = useNeedsYouActions();
  const [statuses, setStatuses] = useState<ReviewStatus[]>(['pending']);
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [shown, setShown] = useState(PAGE);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // Only the members reviewed together can be approved in the dialog.
  const [bundle, setBundle] = useState<{ key: string; projectId: string; ids: Set<string> } | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [infoInputId, setInfoInputId] = useState<string | null>(null);
  const [infoText, setInfoText] = useState('');
  const [collapsedProjects, setCollapsedProjects] = useState<Set<string>>(new Set());
  const [showBulkModal, setShowBulkModal] = useState(false);

  // Every suggestion in a project the viewer reaches, from any agent.
  const activeSuggestions = useMemo(
    () => suggestionsInReach(taskSuggestions, projects),
    [taskSuggestions, projects],
  );

  const filtered = useMemo(
    () => reviewSuggestions(activeSuggestions, hiddenIds, statuses, projectIds),
    [activeSuggestions, hiddenIds, statuses, projectIds],
  );
  const projectOptions = useMemo(
    () => reviewProjectOptions(projects, activeSuggestions, hiddenIds, projectIds),
    [projects, activeSuggestions, hiddenIds, projectIds],
  );
  const filterCount = statuses.length + projectIds.length;

  const groupedByProject = useMemo(() => {
    const groups: { projectId: string; projectName: string; projectColor: string | null; suggestions: typeof filtered }[] = [];
    const map = new Map<string, typeof filtered>();

    for (const s of filtered) {
      if (!map.has(s.project_id)) map.set(s.project_id, []);
      map.get(s.project_id)!.push(s);
    }

    for (const [projectId, suggestions] of map) {
      const project = projects.find(p => p.id === projectId);
      // Bundle members render adjacently: stable-sort by first appearance of
      // each bundle key, keeping unbundled rows in their original order.
      const firstSeen = new Map<string, number>();
      suggestions.forEach((s, i) => {
        if (s.bundle_key && !firstSeen.has(s.bundle_key)) firstSeen.set(s.bundle_key, i);
      });
      const clustered = suggestions
        .map((s, i) => ({ s, order: s.bundle_key ? firstSeen.get(s.bundle_key)! : i, i }))
        .sort((a, b) => a.order - b.order || a.i - b.i)
        .map(x => x.s);
      groups.push({
        projectId,
        projectName: project?.name || 'Unknown',
        projectColor: project?.color || null,
        suggestions: clustered,
      });
    }

    // Sort groups by most pending suggestions first, then alphabetically
    groups.sort((a, b) => {
      const aPending = a.suggestions.filter(awaitsReviewer).length;
      const bPending = b.suggestions.filter(awaitsReviewer).length;
      if (aPending !== bPending) return bPending - aPending;
      return a.projectName.localeCompare(b.projectName);
    });

    return groups;
  }, [filtered, projects]);

  // Page whole rows so a bundle never splits across two windows.
  const { visibleGroups, rowCount } = useMemo(() => {
    let rowCount = 0;
    const visibleGroups = groupedByProject.map((group) => {
      const suggestions = group.suggestions.filter((s, index, all) => {
        if (!s.bundle_key || s.bundle_key !== all[index - 1]?.bundle_key) rowCount++;
        return rowCount <= shown;
      });
      return { ...group, suggestions };
    }).filter((group) => group.suggestions.length);
    return { visibleGroups, rowCount };
  }, [groupedByProject, shown]);

  const priorityDots: Record<string, string> = {
    low: 'bg-zinc-400',
    medium: 'bg-blue-500',
    high: 'bg-orange-500',
    urgent: 'bg-red-500',
  };

  // The tier is what the Owner actually triages by: a bug risk and a feature idea
  // with the same priority are different decisions. Priority alone made every
  // row read as identical urgency.
  const tierConfig: Record<string, { label: string; tone: PillTone }> = {
    bug_critical: { label: 'Critical bug', tone: 'problem' },
    bug_risk: { label: 'Bug risk', tone: 'waiting' },
    improvement: { label: 'Improvement', tone: 'info' },
    feature: { label: 'Feature', tone: 'neutral' },
    business: { label: 'Business', tone: 'neutral' },
  };

  // A suggestion an agent sent in place of a task may have no goal.
  const getGoalTitle = (id: string | null) => (id ? projectGoals.find(g => g.id === id)?.title || 'Unknown' : 'No goal');
  const getAgentName = (id: string) => team.find(m => m.id === id)?.name || 'Unknown';
  const proposer = (s: TaskSuggestion) => {
    const agent = team.find((member) => member.id === s.proposed_by);
    const name = agent?.name || 'Agent';
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-zinc-300">
        <AgentAvatar id={s.proposed_by} name={name} src={agent?.avatar} size="xs" />
        <span className="sr-only">Proposed by</span><span className="truncate">{name}</span>
      </span>
    );
  };

  // Pending rows in the order they show: Shift+click selects the range from the last click.
  const pendingOrder = useMemo(
    () => visibleGroups.flatMap(g => collapsedProjects.has(g.projectId) ? [] : g.suggestions.filter(awaitsReviewer).map(s => s.id)),
    [visibleGroups, collapsedProjects],
  );
  const anchor = useRef<string | null>(null);
  const toggleSelect = (id: string, range = false) => {
    // Read now: the updater runs later, after the anchor has moved to this row.
    const from = range && anchor.current ? pendingOrder.indexOf(anchor.current) : -1;
    const to = pendingOrder.indexOf(id);
    const ids = from >= 0 && to >= 0 ? pendingOrder.slice(Math.min(from, to), Math.max(from, to) + 1) : [id];
    setSelectedIds(prev => {
      const next = new Set(prev);
      const on = !prev.has(id);
      for (const each of ids) {
        if (on) next.add(each);
        else next.delete(each);
      }
      return next;
    });
    anchor.current = id;
  };
  // Every pending row of the list, folded projects included: what the bar
  // counts, Select all picks and the actions act on are this one set.
  const allPending = useMemo(
    () => groupedByProject.flatMap(g => g.suggestions.filter(awaitsReviewer).map(s => s.id)),
    [groupedByProject],
  );
  // Handled meanwhile (approved here, or by someone else): it leaves the selection.
  const { selected, bundleGroups, singles } = useMemo(() => reviewSelection(filtered, selectedIds), [filtered, selectedIds]);
  const hasSelection = selected.length > 0;
  if (selected.length !== selectedIds.size) {
    setSelectedIds(new Set(selected.map((s) => s.id)));
    if (!hasSelection) setShowBulkModal(false);
  }
  const bundleMembers = bundle ? filtered.filter((s) => bundle.ids.has(s.id) && s.project_id === bundle.projectId && s.bundle_key === bundle.key && awaitsReviewer(s)) : [];
  if (bundle && bundleMembers.length !== bundle.ids.size) setBundle(null);
  const changeFilters = (next: ReviewStatus[], nextProjects: string[]) => {
    setStatuses(next);
    setProjectIds(nextProjects);
    setSelectedIds(new Set());
    setShowBulkModal(false);
    anchor.current = null;
    setExpandedId(null);
    setCollapsedProjects(new Set());
    setShown(PAGE);
  };
  useEffect(() => {
    if (!hasSelection) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      setSelectedIds(new Set());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hasSelection]);
  // Each row's Saving mark while its approval or decline is on its way.
  const outbox = useOutboxEntries();
  const online = useOutboxOnline();


  // The row moves to Waiting while saving. On failure the store restores it.
  const handleRequestInfo = (id: string) => {
    const before = filtered.find(s => s.id === id && s.status === 'pending');
    if (!infoText.trim() || !before) return;
    void requestInfoOnSuggestion(id, infoText.trim(), teamMemberId || '');
    setInfoInputId(null);
    setInfoText('');
    toast('success', 'Asked the agent for more info', {
      action: { label: 'Undo', onClick: () => void undoSuggestionReview(before) },
    });
  };

  // Rejected or declined: back to pending, to decide again (the server allows either).
  const handleReopen = async (id: string) => {
    if (await updateSuggestion(id, { status: 'pending', rejection_reason: null, reviewed_by: null, reviewed_at: null } as unknown as Partial<TaskSuggestion>)) {
      toast('success', 'Suggestion reopened');
    }
  };

  /** "by Sarah Chen, 2h ago": who reviewed a suggestion and when. */
  const reviewedLine = (s: TaskSuggestion) => {
    const who = s.reviewed_by ? (s.reviewed_by === teamMemberId ? 'by you' : `by ${getAgentName(s.reviewed_by)}`) : '';
    const when = s.reviewed_at ? formatAgo(s.reviewed_at, { midSentence: true }) : '';
    return [who, when].filter(Boolean).join(', ');
  };

  // Bulk approve honors bundles: members sharing a bundle_key compose ONE
  // task, exactly as the session's "Approve N as one task" button does.
  // Selecting a bundle's row and approving from the Manage modal must never
  // explode it into separate tasks; the grouping is the point of the bundle.
  const handleBulkApprove = async () => {
    setSelectedIds(new Set());
    const soloIds = singles.map((s) => s.id);

    // Every bundle shows approved at once and saves side by side with the rest.
    const bundleWrites = bundleGroups.map(group => {
      // the proposing agent's stated reason is the composed task's best default name,
      // matching the BundleApproveModal's prefill.
      let reason: string | undefined;
      for (const m of group) {
        const r = (m.metadata as Record<string, unknown> | null)?.bundle_reason;
        if (typeof r === 'string' && r.trim()) { reason = r.trim(); break; }
      }
      // The composer inherits AI readiness from the members' unanimous
      // recommendation; assignment is a UI concern, so mirror the
      // BundleApproveModal's default here: unanimously ai_ready work goes to
      // the dev agent instead of landing unassigned.
      const unanimouslyAiReady = group.every(
        m => (m.metadata as Record<string, unknown> | null)?.ai_readiness_recommendation === 'ai_ready'
      );
      const agents = team.filter(m => m.role === 'agent');
      const devAgent = agents.find(m => /develop|engineer/i.test(m.title || ''))
        ?? (agents.length === 1 ? agents[0] : undefined);
      const overrides = unanimouslyAiReady && devAgent
        ? { title: reason, assigned_to: devAgent.id }
        : { title: reason };
      return approveSuggestionBundle(group.map(s => s.id), overrides, teamMemberId || '');
    });
    // Singles enter the outbox. A bundle only succeeds once its task exists.
    const queued = soloIds.length > 0 ? await bulkApproveSuggestions(soloIds) : 0;
    if (queued) toast('success', `Submitted ${queued} suggestion${queued === 1 ? '' : 's'} for approval`);
    const created = (await Promise.all(bundleWrites)).filter(Boolean).length;
    if (created) toast('success', `Created ${created} task${created === 1 ? '' : 's'} from bundles`);
  };

  const toggleProjectCollapse = (projectId: string) => {
    setCollapsedProjects(prev => {
      const next = new Set(prev);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  const isActionable = (s: TaskSuggestion) => s.status === 'pending' || s.status === 'needs_info';

  const infoTarget = infoInputId ? filtered.find(s => s.id === infoInputId && s.status === 'pending') : null;
  if (infoInputId && !infoTarget) setInfoInputId(null);
  const snooze = async (id: string, choice: SnoozeChoice) => {
    const until = snoozeUntil(choice);
    const outcome = await actions.snooze('suggestion', id, until);
    if (outcome.status !== 'done') {
      toast('error', outcome.status === 'failed' ? outcome.message : 'Could not snooze it');
      return;
    }
    toast('success', `Snoozed until ${formatDateTime(until)}`, {
      action: { label: 'Undo', onClick: async () => {
        const restored = await actions.unsnooze('suggestion', id);
        if (restored.status !== 'done') toast('error', restored.status === 'failed' ? restored.message : 'Could not undo snooze');
      } },
    });
  };

  const rowActions = (s: TaskSuggestion, bundled: boolean) => {
    if (s.status === 'approved') return s.converted_task_id && (
      <Button size="sm" variant="secondary" icon={<ExternalLink size={14} />} onClick={() => openLink(taskPath(s.converted_task_id!))}>View task</Button>
    );
    if (!isActionable(s)) return (
      <Button size="sm" variant="secondary" icon={<RotateCcw size={14} />} onClick={() => void handleReopen(s.id)}>Reopen</Button>
    );
    const menu: RowAction[] = [];
    if (s.status === 'pending') {
      menu.push({ label: 'Request info', icon: <HelpCircle size={14} />, onClick: () => { setInfoInputId(s.id); setInfoText(''); } });
      if (s.bundle_key) menu.push({ label: 'Unbundle', icon: <Layers size={14} />, onClick: async () => {
        if (await unbundleSuggestion(s.id)) toast('success', 'Removed from bundle');
      } });
    }
    if (awaitsReviewer(s)) {
      SNOOZE_CHOICES.forEach((choice, index) => menu.push({
        label: `Snooze: ${choice.label.toLowerCase()}`,
        icon: <Clock size={14} aria-hidden="true" />,
        divider: index === 0 && menu.length > 0,
        onClick: () => void snooze(s.id, choice.key),
      }));
    }
    return (
      <div className="flex flex-wrap items-center justify-end gap-1">
        {onEdit && <Button size="sm" variant="ghost" onClick={() => onEdit(s.id)}>Edit</Button>}
        <Button size="sm" variant="ghost" onClick={() => onDecline(s.id)}>Decline</Button>
        <Button size="sm" variant="secondary" onClick={() => onApprove(s.id)}>{bundled ? 'Approve solo' : 'Approve'}</Button>
        {!!menu.length && <RowActionsMenu label={`More actions for ${s.title}`} icon={<MoreHorizontal size={16} />} actions={menu} />}
      </div>
    );
  };

  const details = (suggestion: TaskSuggestion) => {
    const { description, answer } = splitInfoAnswer(suggestion);
    const readiness = suggestion.metadata?.ai_readiness_recommendation;
    return (
      <div className="space-y-3">
        {(suggestion.info_request || answer) && (
          <div className="space-y-1 rounded-lg bg-white/[0.04] p-3 text-sm text-zinc-300">
            {suggestion.info_request && <p><span className="text-zinc-400">You asked </span>{suggestion.info_request}</p>}
            {answer && <p className="whitespace-pre-line text-zinc-100">{answer}</p>}
          </div>
        )}
        {suggestion.rejection_reason && (
          <div className="rounded-lg bg-red-500/15 p-3 text-sm text-red-300">
            <p className="mb-1 text-xs font-semibold">Why it was rejected</p>
            {suggestion.rejection_reason}
          </div>
        )}
        {typeof suggestion.metadata?.billing_case === 'string' && suggestion.metadata.billing_case.trim() && (
          <div className="bg-brand-500/10 rounded-lg p-3 border border-brand-500/25">
            <div className="flex items-center gap-2 mb-1.5">
              <p className="text-xs font-semibold text-brand-300">Billing case</p>
              {typeof suggestion.metadata?.value_category === 'string' && suggestion.metadata.value_category && (
                <Pill>{sentenceCase(suggestion.metadata.value_category)}</Pill>
              )}
            </div>
            <p className="text-sm text-zinc-100 leading-relaxed">{suggestion.metadata.billing_case}</p>
          </div>
        )}

        {description && (
          <div className="bg-surface-raised rounded-lg p-3 border border-white/[0.08]">
            <p className="text-xs font-semibold text-zinc-400 mb-1.5">The finding</p>
            <p className="text-sm text-zinc-100 leading-relaxed whitespace-pre-line">{description}</p>
          </div>
        )}

        {suggestion.reasoning && <div className="bg-surface-raised rounded-lg p-3 border border-white/[0.08]">
          <p className="text-xs font-semibold text-zinc-400 mb-1.5">Why it matters</p>
          <p className="text-sm text-zinc-300 leading-relaxed">{suggestion.reasoning}</p>
        </div>}

        {Array.isArray(suggestion.metadata?.evidence) && suggestion.metadata.evidence.length > 0 && (
          <div className="bg-surface-raised rounded-lg p-3 border border-white/[0.08]">
            <p className="text-xs font-semibold text-zinc-400 mb-1.5">
              Evidence ({suggestion.metadata.evidence.length})
            </p>
            <div className="space-y-1.5">
              {suggestion.metadata.evidence.map((ev: { file?: string; line?: number; quote?: string }, i: number) => (
                <div key={i} className="bg-surface rounded-md border border-white/[0.06] px-3 py-2">
                  <p className="text-[11px] font-mono text-brand-300 break-all">
                    {ev.file}{ev.line ? `:${ev.line}` : ''}
                  </p>
                  {ev.quote && (
                    <pre className="mt-1 text-[11px] font-mono text-zinc-300 whitespace-pre-wrap break-all leading-relaxed">{ev.quote}</pre>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {typeof suggestion.metadata?.proposed_fix === 'string' && suggestion.metadata.proposed_fix.trim() && (
          <div className="bg-brand-500/10 rounded-lg p-3 border border-brand-500/25">
            <p className="text-xs font-semibold text-brand-300 mb-1.5">Proposed fix</p>
            <p className="text-sm text-zinc-100 leading-relaxed">{suggestion.metadata.proposed_fix}</p>
          </div>
        )}

        {Array.isArray(suggestion.metadata?.acceptance_criteria) && suggestion.metadata.acceptance_criteria.length > 0 && (
          <div className="bg-surface-raised rounded-lg p-3 border border-white/[0.08]">
            <p className="text-xs font-semibold text-zinc-400 mb-1.5">
              Acceptance criteria ({suggestion.metadata.acceptance_criteria.length})
            </p>
            <ul className="space-y-1.5">
              {suggestion.metadata.acceptance_criteria.map((criterion: string, i: number) => (
                <li key={i} className="flex items-start gap-2 text-sm text-zinc-300 leading-relaxed">
                  <Check size={14} className="text-brand-300 mt-0.5 flex-shrink-0" aria-hidden="true" />
                  <span>{criterion}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {typeof suggestion.metadata?.existing_check === 'string' && suggestion.metadata.existing_check.trim() && (
          <div className="bg-surface-raised rounded-lg p-3 border border-white/[0.08]">
            <p className="text-xs font-semibold text-zinc-400 mb-1.5">Already exists check</p>
            <p className="text-sm text-zinc-300 leading-relaxed">{suggestion.metadata.existing_check}</p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {readiness && <Pill>{readiness === 'ai_ready' ? 'AI ready' : readiness === 'human_only' ? 'Human only' : 'Hybrid'}</Pill>}
          {suggestion.effort_estimate && <Pill>{sentenceCase(suggestion.effort_estimate)} effort</Pill>}
          {suggestion.task_type && <Pill>{sentenceCase(suggestion.task_type)}</Pill>}
        </div>
      </div>
    );
  };

  const row = (s: TaskSuggestion, bundled = false) => {
    const expanded = bundled || expandedId === s.id;
    const saving = pendingFor(outbox, s.id, online);
    const ready = awaitsReviewer(s);
    return (
      <div key={s.id} className={`space-y-3 px-4 py-3 lg:px-5 ${expanded ? 'bg-white/[0.03]' : ''}`}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <div className="flex min-w-0 flex-1 basis-72 items-start gap-3">
            {ready && <SelectCheckbox className="mt-0.5" checked={selectedIds.has(s.id)} label={s.title} onToggle={(range) => toggleSelect(s.id, range)} />}
            <div className="min-w-0 flex-1 space-y-1.5">
              <h3 className="text-sm font-semibold text-white">
                {bundled ? s.title : (
                  <button type="button" className="flex w-full items-start justify-between gap-2 rounded text-left hover:underline focus-visible:ring-2 focus-visible:ring-brand-500"
                    aria-expanded={expanded} onClick={() => setExpandedId(expanded ? null : s.id)}>
                    {s.title}
                    <ChevronDown size={15} aria-hidden="true" className={`mt-0.5 shrink-0 text-zinc-400 ${expanded ? 'rotate-180' : ''}`} />
                  </button>
                )}
              </h3>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-400">
                {proposer(s)}
                <span>{formatAgo(s.created_at)}</span>
                <PriorityBadge priority={s.priority} />
                {s.metadata?.tier && tierConfig[s.metadata.tier] && (
                  <Pill tone={tierConfig[s.metadata.tier].tone}>{tierConfig[s.metadata.tier].label}</Pill>
                )}
                {s.status === 'needs_info' && <Pill dot tone={ready ? 'good' : 'waiting'}>{ready ? 'Agent answered' : 'Waiting on agent'}</Pill>}
                {!isActionable(s) && (
                  <>
                    <Pill dot tone={s.status === 'approved' ? 'good' : s.status === 'rejected' ? 'problem' : 'neutral'}>{sentenceCase(s.status)}</Pill>
                    {reviewedLine(s)}
                  </>
                )}
                {saving && saving.state !== 'failed' && <PendingMark pending={saving} />}
              </div>
              {s.goal_id && <p className="truncate text-xs text-zinc-400">Goal: {getGoalTitle(s.goal_id)}</p>}
            </div>
          </div>
          <div className="ml-auto max-w-full">{rowActions(s, bundled)}</div>
        </div>
        <PendingFailure pending={saving} />
        {expanded && details(s)}
      </div>
    );
  };

  const selectGroup = (ids: string[], label: string) => {
    if (!ids.length) return null;
    const all = ids.every((id) => selectedIds.has(id));
    return (
      <Checkbox size="sm" checked={all} indeterminate={!all && ids.some((id) => selectedIds.has(id))}
        ariaLabel={`Select pending suggestions in ${label}`} onChange={() => {
          setSelectedIds((prev) => {
            const next = new Set(prev);
            for (const id of ids) {
              if (all) next.delete(id);
              else next.add(id);
            }
            return next;
          });
        }} />
    );
  };

  const clear = () => changeFilters([], []);
  const singleStatus = !projectIds.length && statuses.length === 1 ? statuses[0] : null;
  return (
    <>
    <Card id="suggestions-title" title="Suggestions" icon={<Lightbulb />} toolbar
      afterTitle={<CountBadge tone="neutral" showZero count={filtered.length} label={`${filtered.length} suggestion${filtered.length === 1 ? '' : 's'}`} />}
      bodyClassName="border-t border-white/[0.06] wrap-anywhere" action={(
        <FilterButton size="sm" activeCount={filterCount} onClear={clear} focusPanel>
          <FilterSection label="Status">
            <FilterOption selected={!statuses.length} onToggle={() => changeFilters([], projectIds)}>All</FilterOption>
            {STATUSES.map((status) => (
              <FilterOption key={status} selected={statuses.includes(status)} onToggle={() => {
                const next = statuses.includes(status) ? statuses.filter(s => s !== status) : [...statuses, status];
                changeFilters(next.length === STATUSES.length ? [] : next, projectIds);
              }}>
                {sentenceCase(status)}
              </FilterOption>
            ))}
          </FilterSection>
          <FilterSection label="Project">
            <div className="flex max-h-60 w-full flex-wrap gap-1.5 overflow-y-auto">
              <FilterOption selected={!projectIds.length} onToggle={() => changeFilters(statuses, [])}>All projects</FilterOption>
              {projectOptions.map((p) => (
                <FilterOption key={p.id} selected={projectIds.includes(p.id)}
                  onToggle={() => changeFilters(statuses, projectIds.includes(p.id) ? projectIds.filter(id => id !== p.id) : [...projectIds, p.id])}>{p.name}</FilterOption>
              ))}
            </div>
          </FilterSection>
        </FilterButton>
    )}>
      {visibleGroups.map((group) => {
        const open = !collapsedProjects.has(group.projectId);
        const bundles = new Map<string, TaskSuggestion[]>();
        for (const s of group.suggestions) {
          if (!s.bundle_key) continue;
          const members = bundles.get(s.bundle_key) ?? [];
          members.push(s);
          bundles.set(s.bundle_key, members);
        }
        return (
          <div key={group.projectId}>
            <div className="flex items-center gap-3 bg-white/[0.04] px-4 py-2 lg:px-5">
              {selectGroup(group.suggestions.filter(awaitsReviewer).map((s) => s.id), group.projectName)}
              <button type="button" onClick={() => toggleProjectCollapse(group.projectId)} aria-expanded={open}
                className="flex min-w-0 flex-1 items-center gap-2 rounded text-left text-xs font-semibold text-zinc-300 focus-visible:ring-2 focus-visible:ring-brand-500">
                <ChevronRight size={14} aria-hidden="true" className={`shrink-0 text-zinc-400 ${open ? 'rotate-90' : ''}`} />
                {group.projectColor && <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: group.projectColor }} />}
                {group.projectName}
              </button>
            </div>
            {open && (
              <div className="divide-y divide-white/[0.06]">
                {group.suggestions.map((s) => {
                  const key = s.bundle_key;
                  const members = key && bundles.get(key);
                  if (!key || !members || members.length === 1) return row(s);
                  if (members[0] !== s) return null;
                  const pending = members.filter(awaitsReviewer);
                  const proposers = new Set(members.map((m) => m.proposed_by));
                  const tiers = new Set(members.map((m) => m.metadata?.tier));
                  const tier = tiers.size === 1 && s.metadata?.tier ? tierConfig[s.metadata.tier] : null;
                  const id = `bundle:${group.projectId}:${key}`;
                  const expanded = expandedId === id;
                  const reason = members.map((m) => m.metadata?.bundle_reason).find((r) => typeof r === 'string' && r.trim());
                  return (
                    <div key={id}>
                      <div className="flex items-start gap-3 px-4 py-3 lg:px-5">
                        {selectGroup(pending.map((m) => m.id), reason || s.title)}
                        <button type="button" aria-expanded={expanded} onClick={() => setExpandedId(expanded ? null : id)}
                          className="flex min-w-0 flex-1 items-start gap-2 rounded text-left focus-visible:ring-2 focus-visible:ring-brand-500">
                          <Layers size={16} className="mt-0.5 shrink-0 text-brand-300" aria-hidden="true" />
                          <span className="min-w-0 flex-1 space-y-1">
                            <span className="block text-sm font-semibold text-white">{reason || s.title}</span>
                            <span className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                              {proposers.size === 1 ? proposer(s) : `${proposers.size} agents`}
                              {members.length} bundled suggestions
                              {tier && <Pill tone={tier.tone}>{tier.label}</Pill>}
                              <PriorityBadge priority={['urgent', 'high', 'medium', 'low'].find((pr) => members.some((m) => m.priority === pr)) || 'medium'} tooltip={false} />
                            </span>
                          </span>
                          <ChevronDown size={15} className={`shrink-0 text-zinc-400 ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
                        </button>
                      </div>
                      {expanded && (
                        <div className="divide-y divide-white/[0.06]">
                          {members.map((m) => row(m, true))}
                          {pending.length >= 2 && (
                            <div className="flex justify-end p-4">
                              <Button size="sm" onClick={() => setBundle({ key, projectId: group.projectId, ids: new Set(pending.map((m) => m.id)) })}>Approve {pending.length} as one task</Button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      {!filtered.length && (filterCount ? (
        <EmptyState variant="filtered" onClearFilters={clear}
          title={singleStatus === 'waiting' ? 'No requests waiting on agents' : singleStatus === 'pending' ? 'No pending suggestions' : 'No matching suggestions'}
          description={singleStatus === 'waiting' ? 'Requests for more information appear here until the agent answers.' : undefined} />
      ) : (
        <EmptyState icon={<Lightbulb />} title="No suggestions yet" description="When agents suggest tasks, you can review them here." />
      ))}
      <ShowMore shown={Math.min(rowCount, shown)} total={rowCount} step={PAGE} onMore={() => setShown((n) => n + PAGE)} noun="rows" />
    </Card>

      {/* Select mode's bar: the count, Select all, and the bulk actions */}
      {hasSelection && (
        <SelectionBar
            count={selected.length}
            total={allPending.length}
            onSelectAll={() => setSelectedIds(prev => allPending.length > 0 && allPending.every(id => prev.has(id)) ? new Set() : new Set(allPending))}
            onExit={() => setSelectedIds(new Set())}
            offline={!online}
            label="Selected suggestions"
          >
            {(() => {
              const chosen = selected;
              // Bundle membership can only change on a fresh pending proposal.
              if (chosen.some(x => x.status !== 'pending')) return null;
              const oneProject = new Set(chosen.map(x => x.project_id)).size === 1;
              if (chosen.length < 2 || !oneProject) return null;

              // When every selected row already shares one bundle, bundling is
              // a no-op; the meaningful action is the inverse. The moment the
              // selection includes anything outside that bundle, Bundle comes
              // back (it would grow the bundle to cover the selection).
              const keys = [...new Set(chosen.map(x => x.bundle_key || null))];
              const sharedKey = keys.length === 1 ? keys[0] : null;
              if (sharedKey) {
                return (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      // A one-member bundle is meaningless: if unbundling the
                      // selection strands exactly one member, release it too.
                      const leftovers = taskSuggestions.filter(
                        x => x.project_id === chosen[0].project_id && x.bundle_key === sharedKey && !selectedIds.has(x.id) && awaitsReviewer(x)
                      );
                      let ok = true;
                      for (const s of chosen) ok = (await unbundleSuggestion(s.id)) && ok;
                      if (leftovers.length === 1 && leftovers[0].status === 'pending' && filtered.includes(leftovers[0])) await unbundleSuggestion(leftovers[0].id);
                      if (ok) toast('success', `Unbundled ${chosen.length} suggestions`);
                      setSelectedIds(new Set());
                    }}
                  >
                    Unbundle
                  </Button>
                );
              }
              return (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Layers size={13} aria-hidden="true" />}
                  onClick={async () => {
                    if (await bundleSuggestions(chosen.map(x => x.id))) {
                      toast('success', `Bundled ${chosen.length} suggestions`);
                      setSelectedIds(new Set());
                    }
                  }}
                >
                  Bundle
                </Button>
              );
            })()}
            <Button size="sm" variant="ghost" onClick={() => setShowBulkModal(true)}>
              Manage
            </Button>
            <Button size="sm" onClick={() => void handleBulkApprove()} icon={<Check size={13} aria-hidden="true" />}>
              Approve {selected.length}
            </Button>
        </SelectionBar>
      )}

    {bundle && bundleMembers.length >= 2 && (
        <BundleApproveModal
          suggestions={bundleMembers}
          onClose={() => setBundle(null)}
          onApprove={async (ids, overrides) => {
            setBundle(null);
            if (await approveSuggestionBundle(ids, overrides, teamMemberId || '')) toast('success', 'Created one task from the bundle');
          }}
        />
    )}

    {/* Request Info Modal */}
    <Modal isOpen={!!infoTarget} onClose={() => setInfoInputId(null)} title="Request info"
      size="sm"
      primaryAction={{ label: 'Send request', onClick: () => handleRequestInfo(infoInputId!), disabled: !infoTarget || !infoText.trim() }}
    >
      {infoTarget && (
        <div className="space-y-4">
          <div>
            <p className="wrap-anywhere text-sm font-medium text-white mb-1">{infoTarget.title}</p>
            {infoTarget.goal_id && <p className="wrap-anywhere text-xs text-zinc-400"><span className="font-medium">Goal:</span> {getGoalTitle(infoTarget.goal_id)}</p>}
          </div>
          <Textarea
            label="What info do you need?"
            value={infoText}
            onChange={setInfoText}
            placeholder="Describe what additional information is needed"
            rows={3}
            autoFocus
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) handleRequestInfo(infoInputId!); }}
          />
        </div>
      )}
    </Modal>

    {/* Bulk Manage Modal */}
    <Modal isOpen={showBulkModal && hasSelection} onClose={() => { setShowBulkModal(false); }} title={`Review ${selected.length} suggestion${selected.length !== 1 ? 's' : ''}`}
      size="md"
      primaryAction={{ label: 'Approve all', onClick: () => { handleBulkApprove(); setShowBulkModal(false); } }}
    >
      <div className="space-y-4">
        {/* List selected suggestions, grouped exactly the way Approve All
            will treat them: bundle members render inside one framed unit
            that becomes ONE task; everything else is a solo row. */}
        {(() => {
          const removeFromSelection = (id: string) => {
            const next = new Set(selectedIds);
            next.delete(id);
            if (next.size === 0) { setShowBulkModal(false); setSelectedIds(new Set()); }
            else setSelectedIds(next);
          };

          const row = (s: TaskSuggestion, inBundle: boolean) => {
            const project = projects.find(p => p.id === s.project_id);
            return (
              <div key={s.id} className={`px-3 py-2 flex items-center gap-2 ${inBundle ? 'pl-5' : ''}`}>
                <div className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${priorityDots[s.priority] || 'bg-zinc-400'}`} />
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-white truncate">{s.title}</p>
                  {!inBundle && <p className="text-xs text-zinc-500 truncate">{project?.name}</p>}
                </div>
                <IconButton size="sm" icon={<X />} label={`Remove ${s.title} from selection`}
                  onClick={() => removeFromSelection(s.id)} />
              </div>
            );
          };

          return (
            <>
              <div className="max-h-64 overflow-y-auto space-y-2">
                {bundleGroups.map(group => {
                  let reason: string | null = null;
                  for (const m of group) {
                    const r = (m.metadata as Record<string, unknown> | null)?.bundle_reason;
                    if (typeof r === 'string' && r.trim()) { reason = r.trim(); break; }
                  }
                  return (
                    <div key={group[0].id} className="border border-brand-400/25 rounded-lg overflow-hidden">
                      <div className="px-3 py-1.5 bg-brand-500/[0.07] flex items-center gap-1.5">
                        <Layers size={12} className="text-brand-300 flex-shrink-0" aria-hidden="true" />
                        <span className="text-xs font-medium text-brand-300 truncate flex-1 min-w-0">
                          {reason ?? 'Bundled suggestions'}
                        </span>
                        <span className="text-[11px] font-medium text-brand-300 flex-shrink-0">
                          One task
                        </span>
                      </div>
                      <div className="divide-y divide-white/[0.06]">
                        {group.map(s => row(s, true))}
                      </div>
                    </div>
                  );
                })}
                {singles.length > 0 && (
                  <div className="border border-white/[0.08] rounded-lg divide-y divide-white/[0.06]">
                    {singles.map(s => row(s, false))}
                  </div>
                )}
              </div>
              {bundleGroups.length > 0 && (
                <p className="text-[11px] text-zinc-500">
                  Approve all creates {bundleGroups.length + singles.length} task{bundleGroups.length + singles.length === 1 ? '' : 's'}: each bundle becomes one composed task, singles convert individually.
                </p>
              )}
            </>
          );
        })()}

        {/* The other two answers, quiet, with what each means said in words */}
        <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] pt-3">
          <Button
            size="sm"
            variant="ghost"
            icon={<X size={14} aria-hidden="true" />}
            onClick={() => {
              const before = selected;
              setSelectedIds(new Set());
              setShowBulkModal(false);
              void bulkRejectSuggestions(before.map(x => x.id));
              toast('success', `Rejected ${before.length} suggestion${before.length === 1 ? '' : 's'}`, {
                action: { label: 'Undo', onClick: () => before.forEach(x => void undoSuggestionReview(x)) },
              });
            }}
          >
            Reject all
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<Ban size={14} aria-hidden="true" />}
            onClick={async () => {
              const before = selected;
              setSelectedIds(new Set());
              setShowBulkModal(false);
              const declined = await bulkDeclineSuggestions(before.map(x => x.id));
              if (declined > 0) toast('success', `Declined ${declined} suggestion${declined === 1 ? '' : 's'}`, {
                action: { label: 'Undo', onClick: () => before.forEach(x => void undoSuggestionReview(x)) },
              });
            }}
          >
            Decline all
          </Button>
          <p className="w-full text-xs text-zinc-400">
            Reject: no, and the agent learns why. Decline: not now, with no feedback.
          </p>
        </div>

      </div>
    </Modal>
    </>
  );
}
