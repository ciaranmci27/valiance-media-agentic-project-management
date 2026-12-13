'use client';

import { useState, useMemo, useEffect, useRef } from 'react';
import { openLink } from '@/lib/panels';
import { taskPath } from '@/lib/task-path';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { TaskSuggestion } from '@/lib/types';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Tooltip } from '@/components/ui/Tooltip';
import { Pill, sentenceCase, type PillTone } from '@/components/ui/Pill';
import { PriorityBadge } from '@/components/ui/Badge';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import Modal from '@/components/ui/Modal';
import { Textarea } from '@/components/ui/inputs/Textarea';
import {
  Check, Layers, X, HelpCircle, Lightbulb, ChevronDown, ChevronRight, Pencil, RotateCcw, ExternalLink, Ban,
} from 'lucide-react';
import { toast } from '@/components/ui/Toast';
import { BundleApproveModal } from '@/components/agent/BundleApproveModal';
import { appLocale } from '@/lib/region';
import { splitInfoAnswer, suggestionsInReach } from '@/lib/suggestion-reach';
import { SelectionBar, SelectCheckbox } from '@/components/ui/SelectionBar';
import { PendingFailure, PendingMark } from '@/components/ui/PendingMark';
import { pendingFor, useOutboxEntries, useOutboxOnline } from '@/lib/action-outbox';

type StatusFilter = '' | 'pending' | 'needs_info' | 'approved' | 'rejected' | 'declined';

interface ReviewQueueProps {
  onApprove: (id: string) => void;
  onEdit?: (id: string) => void;
  /** Opens the one Decline dialog (an optional reason rejects it with a lesson for the agent). */
  onDecline: (id: string) => void;
}

export function ReviewQueue({ onApprove, onEdit, onDecline }: ReviewQueueProps) {
  const {
    taskSuggestions, projects, projectGoals, team,
    requestInfoOnSuggestion, updateSuggestion, undoSuggestionReview,
    bulkApproveSuggestions, bulkRejectSuggestions, bulkDeclineSuggestions,
    approveSuggestionBundle, bundleSuggestions, unbundleSuggestion,
  } = useApp();
  const { teamMemberId } = useAuth();

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('pending');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // The bundle whose approve-together modal is open, by shared key.
  const [bundleModalKey, setBundleModalKey] = useState<string | null>(null);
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

  const statusTabs: { key: StatusFilter; label: string; count: number }[] = [
    { key: '', label: 'All', count: activeSuggestions.length },
    { key: 'pending', label: 'Pending', count: activeSuggestions.filter(s => s.status === 'pending').length },
    { key: 'needs_info', label: 'Asked for info', count: activeSuggestions.filter(s => s.status === 'needs_info').length },
    { key: 'approved', label: 'Approved', count: activeSuggestions.filter(s => s.status === 'approved').length },
    { key: 'rejected', label: 'Rejected', count: activeSuggestions.filter(s => s.status === 'rejected').length },
    { key: 'declined', label: 'Declined', count: activeSuggestions.filter(s => s.status === 'declined').length },
  ];

  const filtered = useMemo(() => {
    return activeSuggestions
      .filter(s => !statusFilter || s.status === statusFilter)
      .sort((a, b) => {
        // Pending first, then needs_info, then by date
        const statusOrder: Record<string, number> = { pending: 0, needs_info: 1, approved: 2, rejected: 3, declined: 4 };
        const orderDiff = (statusOrder[a.status] ?? 4) - (statusOrder[b.status] ?? 4);
        if (orderDiff !== 0) return orderDiff;
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      });
  }, [activeSuggestions, statusFilter]);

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
      const aPending = a.suggestions.filter(s => s.status === 'pending').length;
      const bPending = b.suggestions.filter(s => s.status === 'pending').length;
      if (aPending !== bPending) return bPending - aPending;
      return a.projectName.localeCompare(b.projectName);
    });

    return groups;
  }, [filtered, projects]);

  const priorityDots: Record<string, string> = {
    low: 'bg-zinc-400',
    medium: 'bg-blue-500',
    high: 'bg-orange-500',
    urgent: 'bg-red-500',
  };

  const effortColors: Record<string, string> = {
    small: 'bg-emerald-500/15 text-emerald-300',
    medium: 'bg-amber-500/15 text-amber-300',
    large: 'bg-rose-500/15 text-rose-300',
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

  // Chip labels arrive as machine tokens (bug_risk, client-lifecycle-seams,
  // medium): render them as words.
  const titleCase = (value: string) =>
    value.split(/[\s_-]+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

  // A suggestion an agent sent in place of a task may have no goal.
  const getGoalTitle = (id: string | null) => (id ? projectGoals.find(g => g.id === id)?.title || 'Unknown' : 'No goal');
  const getAgentName = (id: string) => team.find(m => m.id === id)?.name || 'Unknown';
  const getAgentAvatar = (id: string) => team.find(m => m.id === id)?.avatar || '';

  // Pending rows in the order they show: Shift+click selects the range from the last click.
  const pendingOrder = useMemo(
    () => groupedByProject.flatMap(g => collapsedProjects.has(g.projectId) ? [] : g.suggestions.filter(s => s.status === 'pending').map(s => s.id)),
    [groupedByProject, collapsedProjects],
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
    () => groupedByProject.flatMap(g => g.suggestions.filter(s => s.status === 'pending').map(s => s.id)),
    [groupedByProject],
  );
  // Handled meanwhile (approved here, or by someone else): it leaves the selection.
  const selectedPending = useMemo(() => allPending.filter(id => selectedIds.has(id)), [allPending, selectedIds]);
  // Escape clears the selection (a dialog over the list closes first).
  const hasSelection = selectedIds.size > 0;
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


  // On the click: the row moves to Asked for info and the counts follow; the
  // save runs behind it, and a refusal puts it back with what failed.
  const handleRequestInfo = (id: string) => {
    const before = taskSuggestions.find(s => s.id === id);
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
    const when = s.reviewed_at ? formatTime(s.reviewed_at) : '';
    return [who, when && (when === 'Just now' ? 'just now' : `${when} ago`.replace(/^(\w{3} \d+) ago$/, 'on $1'))].filter(Boolean).join(', ');
  };

  // Bulk approve honors bundles: members sharing a bundle_key compose ONE
  // task, exactly as the session's "Approve N as one task" button does.
  // Selecting a bundle's row and approving from the Manage modal must never
  // explode it into separate tasks; the grouping is the point of the bundle.
  const handleBulkApprove = async () => {
    const ids = [...selectedPending];
    setSelectedIds(new Set());

    const claimable = (s: TaskSuggestion) => s.status === 'pending' || s.status === 'needs_info';
    const byBundle = new Map<string, TaskSuggestion[]>();
    for (const s of taskSuggestions) {
      if (!ids.includes(s.id) || !s.bundle_key || !claimable(s)) continue;
      const group = byBundle.get(s.bundle_key) ?? [];
      group.push(s);
      byBundle.set(s.bundle_key, group);
    }
    const bundleGroups = [...byBundle.values()].filter(g => g.length >= 2);
    const bundledIds = new Set(bundleGroups.flatMap(g => g.map(s => s.id)));
    const soloIds = ids.filter(id => !bundledIds.has(id));

    // Every bundle shows approved at once and saves side by side with the rest.
    const bundleWrites: number[] = bundleGroups.map(group => {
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
      void approveSuggestionBundle(group.map(s => s.id), overrides, teamMemberId || '');
      return group.length;
    });
    const soloApproved = soloIds.length > 0 ? await bulkApproveSuggestions(soloIds) : 0;
    // Said at once; a bundle the server refuses comes back with its own message.
    const bundles = bundleWrites.length;
    const approved = soloApproved + bundleWrites.reduce((sum, count) => sum + count, 0);

    if (approved > 0) {
      toast('success', bundles > 0
        ? `Approved ${approved} suggestion(s); ${bundles} bundle${bundles === 1 ? '' : 's'} became one task each`
        : `Approved ${approved} suggestion(s)`);
    }
  };

  const formatTime = (ts: string) => {
    const date = new Date(ts);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);
    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m`;
    if (diffHours < 24) return `${diffHours}h`;
    if (diffDays < 7) return `${diffDays}d`;
    return date.toLocaleDateString(appLocale(), { month: 'short', day: 'numeric' });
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

  // The proposing agent answers an info request by appending to the description
  // with a marker (suggestion-reach.ts). Splitting on it shows a clean
  // description plus a real Q&A block, and WHO HOLDS THE BALL: an unanswered
  // request waits on the agent, an answered one is back with the person (and
  // counts in Needs you again).
  const splitAnswer = splitInfoAnswer;
  const infoTarget = infoInputId ? activeSuggestions.find(s => s.id === infoInputId) : null;

  return (
    <>
    <div className="glass-card rounded-xl overflow-hidden lg:flex lg:flex-col lg:h-full">
      {/* Section header + filter tabs */}
      <div className="p-4 border-b border-white/[0.06] flex-shrink-0">
        {/* Mobile: title + Pending/All toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2 lg:hidden">
          <h2 className="font-semibold text-white">Suggestions</h2>
          <div className="seg-track">
            {[{ key: 'pending' as StatusFilter, label: 'Pending' }, { key: '' as StatusFilter, label: 'All' }].map((tab) => (
              <button
                key={tab.key}
                onClick={() => { setStatusFilter(tab.key); setSelectedIds(new Set()); }}
                className={`seg-item ${statusFilter === tab.key ? 'is-active' : ''}`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Desktop: title + full filter tabs */}
        <div className="hidden lg:block">
          <div className="flex items-center justify-between mb-3">
            <h2 className="font-semibold text-white">Suggestions</h2>
          </div>

          <div className="seg-track max-w-full overflow-x-auto">
            {statusTabs.map((tab) => (
              <button
                key={tab.key}
                onClick={() => { setStatusFilter(tab.key); setSelectedIds(new Set()); }}
                className={`seg-item flex items-center gap-1.5 whitespace-nowrap ${statusFilter === tab.key ? 'is-active' : ''}`}
              >
                {tab.label}
                {tab.count > 0 && (
                  <span className={`min-w-[18px] h-[18px] flex items-center justify-center rounded-full text-[11px] font-semibold px-1 ${
                    statusFilter === tab.key
                      ? 'bg-white/20 text-white'
                      : 'bg-white/[0.08] text-zinc-300'
                  }`}>
                    {tab.count}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Suggestion list grouped by project */}
      <div className="max-h-[500px] lg:max-h-none lg:flex-1 lg:min-h-0 overflow-y-auto wrap-anywhere board-column-scroll">
        {groupedByProject.map((group) => (
          <div key={group.projectId}>
            {/* Project group header (accordion toggle + select all) */}
            {/* Sticky, so it must be OPAQUE: a white-alpha tint here lets the
                content scrolling beneath show through the pinned row. The solid
                raised-surface token reads identically over the glass card. */}
            <div className="w-full px-3 lg:px-4 py-2 bg-surface-raised border-b border-white/[0.06] flex items-center gap-2 sticky top-0 z-[1] hover:brightness-110 transition-[filter]">
              {/* Select all checkbox for pending suggestions in this project */}
              {statusFilter === 'pending' && (() => {
                const pendingIds = group.suggestions.filter(s => s.status === 'pending').map(s => s.id);
                if (pendingIds.length === 0) return null;
                const allSelected = pendingIds.every(id => selectedIds.has(id));
                const someSelected = !allSelected && pendingIds.some(id => selectedIds.has(id));
                return (
                  <span onClick={(e) => e.stopPropagation()} className="inline-flex flex-shrink-0">
                    <Checkbox
                      size="sm"
                      checked={allSelected}
                      indeterminate={someSelected}
                      ariaLabel="Select"
                      onChange={() => {
                      setSelectedIds(prev => {
                        const next = new Set(prev);
                        if (allSelected) {
                          pendingIds.forEach(id => next.delete(id));
                        } else {
                          pendingIds.forEach(id => next.add(id));
                        }
                        return next;
                      });
                    }}
                    />
                  </span>
                );
              })()}
              <button
                onClick={() => toggleProjectCollapse(group.projectId)}
                className="flex-1 flex items-center gap-2 text-left"
              >
                <ChevronRight
                  size={12}
                  className={`text-zinc-500 transition-transform flex-shrink-0 ${
                    !collapsedProjects.has(group.projectId) ? 'rotate-90' : ''
                  }`}
                />
                {group.projectColor && (
                  <div
                    className="w-2 h-2 rounded-full flex-shrink-0"
                    style={{ backgroundColor: group.projectColor }}
                  />
                )}
                <span className="text-xs font-semibold text-zinc-300">{group.projectName}</span>
                <span className="text-[11px] text-zinc-500">{group.suggestions.length}</span>
              </button>
            </div>

            {/* Suggestions under this project */}
            {!collapsedProjects.has(group.projectId) && (
            <div className="divide-y divide-white/[0.06]">
              {group.suggestions.map((suggestion, idx) => {
                const isExpanded = expandedId === suggestion.id;
                const bundleKey = suggestion.bundle_key || null;
                const isBundleStart = Boolean(
                  bundleKey && (idx === 0 || group.suggestions[idx - 1].bundle_key !== bundleKey)
                );
                // Bundle members never render as list rows; the bundle is ONE
                // row (one decision, one row - the list's grammar), and its
                // expansion is the review session where members appear as
                // sections with their own verbs.
                if (bundleKey && !isBundleStart) return null;

                if (bundleKey) {
                  const bundleMembers = group.suggestions.filter(x => x.bundle_key === bundleKey);
                  const bundlePending = bundleMembers.filter(x => x.status === 'pending');
                  const bid = `bundle:${bundleKey}`;
                  const bundleExpanded = expandedId === bid;

                  // Title: the proposing agent's reason, else the members' common
                  // leading words, else the first title plus a count.
                  let bundleReason: string | null = null;
                  for (const m of bundleMembers) {
                    const r = (m.metadata as Record<string, unknown> | null)?.bundle_reason;
                    if (typeof r === 'string' && r.trim()) { bundleReason = r.trim(); break; }
                  }
                  let label = bundleReason;
                  if (!label) {
                    const split = bundleMembers.map(m => m.title.split(/\s+/));
                    const common: string[] = [];
                    for (let w = 0; ; w++) {
                      const word = split[0]?.[w];
                      if (!word || !split.every(t => t[w] === word)) break;
                      common.push(word);
                    }
                    if (common.join(' ').length >= 4) label = common.join(' ');
                  }
                  const labelIsFallback = !label;
                  if (!label) label = bundleMembers[0].title;

                  const bundleTop = ['urgent', 'high', 'medium', 'low'].find(pr => bundleMembers.some(m => m.priority === pr)) || 'medium';
                  const tierSet = new Set(bundleMembers.map(m => (m.metadata as Record<string, unknown> | null)?.tier).filter(Boolean));
                  const sharedTier = tierSet.size === 1 ? String([...tierSet][0]) : null;
                  const newest = bundleMembers.reduce((a, b) => (a.created_at > b.created_at ? a : b));
                  const memberIds = bundlePending.map(m => m.id);
                  const allSelected = memberIds.length > 0 && memberIds.every(id => selectedIds.has(id));
                  const someSelected = !allSelected && memberIds.some(id => selectedIds.has(id));

                  return (
                    <div key={suggestion.id} className="group">
                      {/* The bundle's own row: same silhouette as every other
                          decision in this list. */}
                      <div
                        role="button"
                        tabIndex={0}
                        aria-expanded={bundleExpanded}
                        className={`p-3 lg:p-4 cursor-pointer hover:bg-white/[0.03] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 ${bundleExpanded ? 'bg-white/[0.03]' : ''}`}
                        onClick={() => setExpandedId(bundleExpanded ? null : bid)}
                        onKeyDown={(e) => {
                          // Keys from the member checkbox bubble up; only the
                          // row itself may toggle expansion.
                          if (e.target !== e.currentTarget) return;
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setExpandedId(bundleExpanded ? null : bid);
                          }
                        }}
                      >
                        <div className="flex items-start gap-3">
                          {memberIds.length > 0 && statusFilter !== '' && (
                            <span onClick={(e) => e.stopPropagation()} className="inline-flex flex-shrink-0 mt-1">
                              <Checkbox
                                size="sm"
                                checked={allSelected}
                                indeterminate={someSelected}
                                ariaLabel="Select"
                                onChange={() => {
                                setSelectedIds(prev => {
                                  const next = new Set(prev);
                                  if (allSelected) memberIds.forEach(id => next.delete(id));
                                  else memberIds.forEach(id => next.add(id));
                                  return next;
                                });
                              }}
                              />
                            </span>
                          )}
                          <div className={`w-2 h-2 rounded-full mt-2 flex-shrink-0 ${priorityDots[bundleTop] || 'bg-zinc-400'}`} />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <Layers size={13} className="text-brand-300 flex-shrink-0" aria-label="Bundle" />
                              <h3 className="text-sm font-semibold text-white">{label}</h3>
                              <PriorityBadge priority={bundleTop} />
                              {sharedTier && tierConfig[sharedTier] && (
                                <Pill tone={tierConfig[sharedTier].tone}>{tierConfig[sharedTier].label}</Pill>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 mt-1">
                              <p className="text-xs text-zinc-500 truncate">
                                {labelIsFallback ? `${bundleMembers.length} bundled suggestions` : `${bundleMembers.length} suggestions, one review`}
                              </p>
                              <span className="text-xs text-zinc-600 flex-shrink-0">&middot;</span>
                              <span className="text-xs text-zinc-500 flex-shrink-0">{formatTime(newest.created_at)}</span>
                            </div>
                          </div>
                          <div className="flex items-center gap-2 flex-shrink-0">
                            <ChevronDown size={14} className={`text-zinc-500 transition-transform ${bundleExpanded ? 'rotate-180' : ''}`} />
                          </div>
                        </div>
                      </div>

                      {/* The review session: every member in full, each with
                          its own verbs, then one action that composes them. */}
                      {bundleExpanded && (
                        <div className="px-3 lg:px-4 pb-4 bg-white/[0.03] animate-slideDown">
                          <div className="ml-5 space-y-3">
                            {bundleReason && bundleReason !== label && (
                              <p className="text-xs text-zinc-400">{bundleReason}</p>
                            )}
                            {bundleMembers.map(m => {
                              const md = (m.metadata || {}) as Record<string, unknown>;
                              const crit = Array.isArray(md.acceptance_criteria)
                                ? (md.acceptance_criteria as unknown[]).filter((c): c is string => typeof c === 'string')
                                : [];
                              return (
                                <div key={m.id} className="rounded-lg border border-white/[0.07] bg-surface-raised overflow-hidden">
                                  <div className="px-3.5 py-2.5 flex items-center gap-2 border-b border-white/[0.06]">
                                    <div className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${priorityDots[m.priority] || 'bg-zinc-400'}`} />
                                    <h4 className="text-sm font-semibold text-white truncate">{m.title}</h4>
                                    {m.status !== 'pending' && (
                                      <Pill>{sentenceCase(m.status)}</Pill>
                                    )}
                                    <span className="ml-auto text-[11px] text-zinc-500 flex-shrink-0">{formatTime(m.created_at)}</span>
                                  </div>
                                  <div className="px-3.5 py-3 space-y-2.5">
                                    {typeof md.billing_case === 'string' && md.billing_case.trim() && (
                                      <div className="bg-brand-500/10 rounded-md px-3 py-2 border border-brand-500/25">
                                        <p className="text-xs text-brand-100/90 leading-relaxed">{md.billing_case}</p>
                                      </div>
                                    )}
                                    <p className="text-xs text-zinc-300 leading-relaxed">{m.description}</p>
                                    {typeof md.proposed_fix === 'string' && md.proposed_fix.trim() && (
                                      <p className="text-xs text-zinc-400 leading-relaxed">
                                        <span className="font-semibold text-zinc-300">Fix: </span>
                                        {md.proposed_fix}
                                      </p>
                                    )}
                                    {crit.length > 0 && (
                                      <ul className="space-y-1 pt-0.5">
                                        {crit.map((c, i) => (
                                          <li key={i} className="flex items-start gap-1.5 text-[11px] text-zinc-400 leading-relaxed">
                                            <Check size={11} className="text-zinc-500 mt-0.5 flex-shrink-0" aria-hidden="true" />
                                            {c}
                                          </li>
                                        ))}
                                      </ul>
                                    )}
                                  </div>
                                  {m.status === 'pending' && (
                                    <div className="px-3.5 py-2 border-t border-white/[0.06] flex flex-wrap items-center justify-end gap-1">
                                      <button
                                        onClick={(e) => { e.stopPropagation(); onApprove(m.id); }}
                                        className="px-2 py-1 rounded-md text-[11px] font-medium text-emerald-300 hover:bg-emerald-500/10 transition-colors"
                                      >
                                        Approve solo
                                      </button>
                                      <button
                                        onClick={(e) => { e.stopPropagation(); onDecline(m.id); }}
                                        className="px-2 py-1 rounded-md text-[11px] font-medium text-zinc-300 hover:bg-white/[0.08] transition-colors"
                                      >
                                        Decline
                                      </button>
                                      <button
                                        onClick={async (e) => {
                                          e.stopPropagation();
                                          if (await unbundleSuggestion(m.id)) toast('success', 'Removed from bundle');
                                        }}
                                        className="px-2 py-1 rounded-md text-[11px] font-medium text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200 transition-colors"
                                      >
                                        Unbundle
                                      </button>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                            {bundlePending.length >= 2 && (
                              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                                <p className="text-[11px] text-zinc-500">
                                  One task, {bundlePending.length} sections, criteria combined.
                                </p>
                                <Button size="sm" onClick={() => setBundleModalKey(bundleKey)}>
                                  Approve {bundlePending.length} as one task
                                </Button>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                }

                return (
                  <div key={suggestion.id} className="group">
                    {/* Collapsed row */}
                    <div
                      className={`p-3 lg:p-4 cursor-pointer hover:bg-white/[0.03] transition-colors ${
                        isExpanded ? 'bg-white/[0.03]' : ''
                      }`}
                      onClick={() => setExpandedId(isExpanded ? null : suggestion.id)}
                    >
                      <div className="flex items-start gap-3">
                        {/* Checkbox for pending (hidden on All tab) */}
                        {suggestion.status === 'pending' && statusFilter !== '' && (
                          <span onClick={(e) => e.stopPropagation()} className="inline-flex flex-shrink-0 mt-1">
                            <SelectCheckbox
                              checked={selectedIds.has(suggestion.id)}
                              label={suggestion.title}
                              onToggle={(range) => { toggleSelect(suggestion.id, range); }}
                            />
                          </span>
                        )}
                        {(() => {
                          const saving = pendingFor(outbox, suggestion.id, online);
                          return saving && saving.state !== 'failed' ? <span className="order-last mt-0.5 flex-shrink-0"><PendingMark pending={saving} /></span> : null;
                        })()}

                        {/* Priority dot */}
                        <div className={`w-2 h-2 rounded-full mt-2 flex-shrink-0 ${priorityDots[suggestion.priority] || 'bg-zinc-400'}`} />

                        {/* Content */}
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h3 className="text-sm font-semibold text-white">{suggestion.title}</h3>
                            <PriorityBadge priority={suggestion.priority} />
                            {suggestion.metadata?.tier && tierConfig[suggestion.metadata.tier] && (
                              <Pill tone={tierConfig[suggestion.metadata.tier].tone}>{tierConfig[suggestion.metadata.tier].label}</Pill>
                            )}
                            {suggestion.status === 'needs_info' && (
                              splitAnswer(suggestion).answer !== null ? (
                                <Pill tone="good">Agent answered</Pill>
                              ) : (
                                <Pill tone="waiting">Waiting on agent</Pill>
                              )
                            )}
                            {suggestion.status === 'approved' && (
                              <Pill tone="good">Approved</Pill>
                            )}
                            {suggestion.status === 'rejected' && (
                              <Pill tone="problem">Rejected</Pill>
                            )}
                            {suggestion.status === 'declined' && (
                              <Pill tone="neutral">Declined</Pill>
                            )}
                            {['approved', 'rejected', 'declined'].includes(suggestion.status) && reviewedLine(suggestion) && (
                              <span className="text-[11px] text-zinc-500">{reviewedLine(suggestion)}</span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 mt-1">
                            <p className="text-xs text-zinc-500 truncate"><span className="text-zinc-400">Goal:</span> {getGoalTitle(suggestion.goal_id)}</p>
                            <span className="text-xs text-zinc-600 flex-shrink-0">&middot;</span>
                            <span className="text-xs text-zinc-500 flex-shrink-0">{formatTime(suggestion.created_at)}</span>
                          </div>
                          {/* Refused: why, with Retry, under the row (clicks stay off the row's own toggle). */}
                          <div onClick={(e) => e.stopPropagation()}>
                            <PendingFailure pending={pendingFor(outbox, suggestion.id, online)} className="mt-2" />
                          </div>
                        </div>

                        {/* Right side: time + actions */}
                        <div className="flex items-center gap-2 flex-shrink-0">
                          {/* Desktop action buttons */}
                          {isActionable(suggestion) && (
                            <div className="hidden lg:flex items-center gap-1">
                              <Tooltip content="Approve">
                                <button
                                  onClick={(e) => { e.stopPropagation(); onApprove(suggestion.id); }}
                                  className="p-1.5 rounded-lg text-emerald-400 hover:bg-emerald-500/15 transition-colors"
                                >
                                  <Check size={16} />
                                </button>
                              </Tooltip>
                              {onEdit && (
                                <Tooltip content="Edit">
                                  <button
                                    onClick={(e) => { e.stopPropagation(); onEdit(suggestion.id); }}
                                    className="p-1.5 rounded-lg text-zinc-400 hover:bg-white/[0.06] transition-colors"
                                  >
                                    <Pencil size={16} />
                                  </button>
                                </Tooltip>
                              )}
                              {suggestion.status === 'pending' && (
                                <Tooltip content="Request Info">
                                  <button
                                    onClick={(e) => { e.stopPropagation(); setInfoInputId(suggestion.id); setInfoText(''); }}
                                    className="p-1.5 rounded-lg text-amber-400 hover:bg-amber-500/15 transition-colors"
                                  >
                                    <HelpCircle size={16} />
                                  </button>
                                </Tooltip>
                              )}
                              {/* One Decline: its dialog says what a reason changes (rejected with a lesson) and what no reason means. */}
                              <button
                                onClick={(e) => { e.stopPropagation(); onDecline(suggestion.id); }}
                                className="ml-1 inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-zinc-300 hover:bg-white/[0.08] hover:text-white transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                              >
                                <Ban size={13} aria-hidden="true" />
                                Decline
                              </button>
                            </div>
                          )}

                          <ChevronDown size={14} className={`text-zinc-500 transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
                        </div>
                      </div>

                    </div>

                    {/* Expanded content */}
                    {isExpanded && (
                      <div className="px-3 lg:px-4 pb-3 lg:pb-4 bg-white/[0.03] animate-slideDown">
                        <div className="ml-5 lg:ml-5 space-y-3">
                          {/* One visual system, one rule: every section is the same
                              raised card, and the single deviation is the Proposed Fix,
                              tinted brand because it is the action being approved. Code
                              sits in darker insets INSIDE its card. Mixing boxed and
                              bare sections made the anatomy read as noise.

                              Order mirrors how a finding is judged: what is wrong, why
                              it matters, the proof, the remedy, the definition of done. */}
                          {/* The billing case leads: the queue's standard is "would
                              the Owner sell this fix", so the sentence they could say to
                              the client is the first thing they judge, with the
                              demonstrable-harm category beside it. Older suggestions
                              predate the field and simply omit the section. */}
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

                          {suggestion.description && (
                            <div className="bg-surface-raised rounded-lg p-3 border border-white/[0.08]">
                              <p className="text-xs font-semibold text-zinc-400 mb-1.5">The finding</p>
                              <p className="text-sm text-zinc-100 leading-relaxed whitespace-pre-line">{splitAnswer(suggestion).description}</p>
                            </div>
                          )}

                          <div className="bg-surface-raised rounded-lg p-3 border border-white/[0.08]">
                            <p className="text-xs font-semibold text-zinc-400 mb-1.5">Why it matters</p>
                            <p className="text-sm text-zinc-300 leading-relaxed">{suggestion.reasoning}</p>
                          </div>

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

                          {/* Metadata row */}
                          <div className="flex flex-wrap items-center gap-2">
                            {suggestion.metadata?.ai_readiness_recommendation && (
                              <Tooltip content="The agent's recommendation for who should build this">
                                <span className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-default ${
                                  suggestion.metadata.ai_readiness_recommendation === 'ai_ready'
                                    ? 'bg-cyan-500/15 text-cyan-300'
                                    : suggestion.metadata.ai_readiness_recommendation === 'human_only'
                                      ? 'bg-amber-500/15 text-amber-300'
                                      : 'bg-white/[0.06] text-zinc-300'
                                }`} tabIndex={0}>
                                  {suggestion.metadata.ai_readiness_recommendation === 'ai_ready'
                                    ? 'AI Ready'
                                    : suggestion.metadata.ai_readiness_recommendation === 'human_only'
                                      ? 'Human Only'
                                      : 'Hybrid'}
                                </span>
                              </Tooltip>
                            )}
                            {suggestion.metadata?.question_id && (
                              <Tooltip content="The audit question that surfaced this finding">
                                <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-white/[0.06] text-zinc-400 cursor-default" tabIndex={0}>
                                  {titleCase(String(suggestion.metadata.question_id))}
                                </span>
                              </Tooltip>
                            )}
                            {suggestion.effort_estimate && (
                              <Tooltip content="The agent's estimate of implementation size">
                                <span className={`px-2 py-0.5 rounded-full text-xs font-medium cursor-default ${effortColors[suggestion.effort_estimate]}`} tabIndex={0}>
                                  {titleCase(suggestion.effort_estimate)} Effort
                                </span>
                              </Tooltip>
                            )}
                            {suggestion.task_type && (
                              <Tooltip content="Task type: decides which playbook the developer works from">
                                <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-white/[0.06] text-zinc-300 cursor-default" tabIndex={0}>
                                  {titleCase(suggestion.task_type)}
                                </span>
                              </Tooltip>
                            )}
                            <Tooltip content={`Proposed by ${getAgentName(suggestion.proposed_by)}`}>
                              <div className="flex items-center gap-1.5 text-xs text-zinc-400 cursor-default" tabIndex={0}>
                                <Avatar name={getAgentName(suggestion.proposed_by)} src={getAgentAvatar(suggestion.proposed_by) || undefined} size="xs" />
                                <span>{getAgentName(suggestion.proposed_by)}</span>
                              </div>
                            </Tooltip>
                          </div>

                          {/* Info request, with the agent's answer once it arrives */}
                          {suggestion.info_request && (() => {
                            const { answer } = splitAnswer(suggestion);
                            return (
                              <div className={`rounded-lg p-3 border ${answer ? 'bg-emerald-500/10 border-emerald-500/30' : 'bg-amber-500/15 border-amber-500/30'}`}>
                                <p className={`text-xs font-semibold mb-1 ${answer ? 'text-emerald-300' : 'text-amber-300'}`}>
                                  {answer ? 'The agent answered your question' : 'You asked for more info: waiting on the agent'}
                                </p>
                                <p className="text-sm text-zinc-300">
                                  <span className="text-zinc-500">You asked: </span>{suggestion.info_request}
                                </p>
                                {answer && (
                                  <p className="text-sm text-zinc-100 mt-2 leading-relaxed whitespace-pre-line">
                                    <span className="text-zinc-500">Answer: </span>{answer}
                                  </p>
                                )}
                              </div>
                            );
                          })()}

                          {/* Rejection reason display */}
                          {suggestion.rejection_reason && (
                            <div className="bg-red-500/15 rounded-lg p-3 border border-red-500/30">
                              <p className="text-xs font-semibold text-red-300 mb-1">Why it was rejected</p>
                              <p className="text-sm text-red-300">{suggestion.rejection_reason}</p>
                            </div>
                          )}

                          {/* View created task for approved suggestions */}
                          {suggestion.status === 'approved' && suggestion.converted_task_id && (
                            <div className="flex gap-2">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  openLink(taskPath(suggestion.converted_task_id!));
                                }}
                                className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium text-brand-300 bg-brand-500/15 hover:bg-brand-500/15 transition-colors"
                              >
                                <ExternalLink size={14} />
                                View Task
                              </button>
                            </div>
                          )}

                          {/* Reopen a rejected or declined suggestion */}
                          {(suggestion.status === 'rejected' || suggestion.status === 'declined') && (
                            <div className="flex gap-2">
                              <button
                                onClick={(e) => { e.stopPropagation(); handleReopen(suggestion.id); }}
                                className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-medium text-zinc-300 bg-white/[0.06] hover:bg-white/[0.08] transition-colors"
                              >
                                <RotateCcw size={14} />
                                Reopen
                              </button>
                            </div>
                          )}

                          {/* Mobile action buttons - 2x2 grid */}
                          {isActionable(suggestion) && (
                            <div className="lg:hidden grid grid-cols-2 gap-2">
                              <button
                                onClick={(e) => { e.stopPropagation(); onApprove(suggestion.id); }}
                                className="flex items-center justify-center gap-1.5 py-2 rounded-lg text-sm font-medium text-emerald-300 bg-emerald-500/15 hover:bg-emerald-500/15 transition-colors"
                              >
                                <Check size={14} />
                                Approve
                              </button>
                              {onEdit && (
                                <button
                                  onClick={(e) => { e.stopPropagation(); onEdit(suggestion.id); }}
                                  className="flex items-center justify-center gap-1.5 py-2 rounded-lg text-sm font-medium text-zinc-300 bg-white/[0.06] hover:bg-white/[0.08] transition-colors"
                                >
                                  <Pencil size={14} />
                                  Edit
                                </button>
                              )}
                              {suggestion.status === 'pending' && (
                                <button
                                  onClick={(e) => { e.stopPropagation(); setInfoInputId(suggestion.id); setInfoText(''); }}
                                  className="flex items-center justify-center gap-1.5 py-2 rounded-lg text-sm font-medium text-amber-300 bg-amber-500/15 hover:bg-amber-500/15 transition-colors"
                                >
                                  <HelpCircle size={14} />
                                  Info
                                </button>
                              )}
                              <button
                                onClick={(e) => { e.stopPropagation(); onDecline(suggestion.id); }}
                                className="flex items-center justify-center gap-1.5 py-2 rounded-lg text-sm font-medium text-zinc-300 bg-white/[0.06] hover:bg-white/[0.08] transition-colors"
                              >
                                <Ban size={14} />
                                Decline
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                  </div>
                );
              })}
            </div>
            )}
          </div>
        ))}

        {/* Empty state */}
        {filtered.length === 0 && (
          <div className="flex flex-col items-center justify-center h-full px-4">
            <div className="w-10 h-10 rounded-full bg-white/[0.06] flex items-center justify-center mb-3">
              <Lightbulb size={18} className="text-zinc-500" />
            </div>
            <p className="text-sm font-medium text-zinc-400">
              {statusFilter ? `No ${statusFilter.replace('_', ' ')} suggestions` : 'No suggestions yet'}
            </p>
            <p className="text-xs text-zinc-500 mt-1">
              When an agent suggests a task, it shows here for you to approve or decline.
            </p>
          </div>
        )}
      </div>

      {/* Select mode's bar: the count, Select all, and the bulk actions */}
      {selectedIds.size > 0 && (
        <div className="flex-shrink-0 px-3 pb-3">
          <SelectionBar
            count={selectedPending.length}
            total={allPending.length}
            onSelectAll={() => setSelectedIds(prev => allPending.length > 0 && allPending.every(id => prev.has(id)) ? new Set() : new Set(allPending))}
            onExit={() => setSelectedIds(new Set())}
            offline={!online}
            label="Selected suggestions"
          >
            {(() => {
              const chosen = taskSuggestions.filter(x => selectedIds.has(x.id) && x.status === 'pending');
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
                        x => x.bundle_key === sharedKey && !selectedIds.has(x.id) && x.status === 'pending'
                      );
                      let ok = true;
                      for (const s of chosen) ok = (await unbundleSuggestion(s.id)) && ok;
                      if (leftovers.length === 1) await unbundleSuggestion(leftovers[0].id);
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
            <Button size="sm" variant="ghost" onClick={() => setShowBulkModal(true)} disabled={!selectedPending.length}>
              Manage
            </Button>
            <Button size="sm" onClick={() => void handleBulkApprove()} disabled={!selectedPending.length} icon={<Check size={13} aria-hidden="true" />}>
              {selectedPending.length ? `Approve ${selectedPending.length}` : 'Approve'}
            </Button>
          </SelectionBar>
        </div>
      )}
    </div>

    {/* Bundle approve modal: every member visible, any subset approvable. */}
    {bundleModalKey && (() => {
      const members = taskSuggestions.filter(x => x.bundle_key === bundleModalKey && x.status === 'pending');
      if (members.length < 2) return null;
      return (
        <BundleApproveModal
          suggestions={members}
          onClose={() => setBundleModalKey(null)}
          onApprove={(ids, overrides) => {
            // On the click: the bundle leaves Pending and the counts follow; the
            // task is made behind it. A refusal puts every member back and says why.
            setBundleModalKey(null);
            void approveSuggestionBundle(ids, overrides, teamMemberId || '');
            toast('success', `Approved ${ids.length} suggestions as one task`);
          }}
        />
      );
    })()}

    {/* Request Info Modal */}
    <Modal isOpen={!!infoInputId} onClose={() => setInfoInputId(null)} title="Request info"
      size="sm"
      primaryAction={{ label: 'Send request', onClick: () => handleRequestInfo(infoInputId!), disabled: !infoTarget }}
    >
      {infoTarget && (
        <div className="space-y-4">
          <div>
            <p className="text-sm font-medium text-white mb-1">{infoTarget.title}</p>
            <p className="text-xs text-zinc-400"><span className="font-medium">Goal:</span> {getGoalTitle(infoTarget.goal_id)}</p>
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
    <Modal isOpen={showBulkModal} onClose={() => { setShowBulkModal(false); }} title={`Review ${selectedIds.size} suggestion${selectedIds.size !== 1 ? 's' : ''}`}
      size="md"
      primaryAction={{ label: 'Approve all', onClick: () => { handleBulkApprove(); setShowBulkModal(false); } }}
    >
      <div className="space-y-4">
        {/* List selected suggestions, grouped exactly the way Approve All
            will treat them: bundle members render inside one framed unit
            that becomes ONE task; everything else is a solo row. */}
        {(() => {
          const selected = [...selectedIds]
            .map(id => activeSuggestions.find(sug => sug.id === id))
            .filter((s): s is TaskSuggestion => Boolean(s));
          const byBundle = new Map<string, TaskSuggestion[]>();
          const rest: TaskSuggestion[] = [];
          for (const s of selected) {
            if (s.bundle_key && (s.status === 'pending' || s.status === 'needs_info')) {
              const group = byBundle.get(s.bundle_key) ?? [];
              group.push(s);
              byBundle.set(s.bundle_key, group);
            } else {
              rest.push(s);
            }
          }
          const bundleGroups = [...byBundle.values()].filter(g => g.length >= 2);
          const singles = [...rest, ...[...byBundle.values()].filter(g => g.length < 2).flat()];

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
                <button
                  onClick={() => removeFromSelection(s.id)}
                  aria-label={`Remove ${s.title} from selection`}
                  className="p-0.5 text-zinc-500 hover:text-zinc-300 flex-shrink-0"
                >
                  <X size={12} aria-hidden="true" />
                </button>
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
                    <div key={group[0].bundle_key} className="border border-brand-400/25 rounded-lg overflow-hidden">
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
              const before = taskSuggestions.filter(x => selectedPending.includes(x.id));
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
              const before = taskSuggestions.filter(x => selectedPending.includes(x.id));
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
