'use client';

import { useUndoTrash } from '@/components/projects/useUndoTrash';
import { useState } from 'react';

import { useParams, useRouter } from 'next/navigation';
import { useApp } from '@/lib/store';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import { Header } from '@/components/layout/Header';
import { EmptyState } from '@/components/ui/EmptyState';
import { DataReadError } from '@/components/ui/DataReadError';
import { LeadForm } from '@/components/leads/LeadForm';
import { LeadInteractionForm } from '@/components/leads/LeadInteractionForm';
import { LeadProposalForm } from '@/components/leads/LeadProposalForm';
import { ConvertLeadModal } from '@/components/leads/ConvertLeadModal';
import { LeadFieldsSection } from '@/components/leads/LeadFieldsSection';
import { LeadContactsSection } from '@/components/leads/LeadContactsSection';
import { FileAttachments } from '@/components/ui/FileAttachments';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Avatar } from '@/components/ui/Avatar';
import { toast } from '@/components/ui/Toast';
import { LeadInteraction, LeadProposal } from '@/lib/types';
import { RichTextEditor } from '@/components/ui/RichTextEditor';
import { richTextToSafeHtml } from '@/lib/security/rich-text';
import {
  Edit, Trash2, ArrowRightCircle, Target,
  Mail, Phone, Building2, User, StickyNote, DollarSign, Plus, CalendarClock,
  PhoneCall, Users, Check,
} from 'lucide-react';
import { formatPhone } from '@/lib/format-phone';
import { formatMoney } from '@/lib/format';
import { appLocale } from '@/lib/region';
import { useAuth } from '@/lib/auth-context';
import { hasPermission } from '@/lib/access-control';

const STATUS_CONFIG: Record<string, { label: string; variant: 'default' | 'success' | 'warning' | 'danger' | 'info' | 'purple' }> = {
  new: { label: 'New', variant: 'info' },
  contacted: { label: 'Contacted', variant: 'purple' },
  qualified: { label: 'Qualified', variant: 'warning' },
  proposal: { label: 'Proposal', variant: 'default' },
  won: { label: 'Won', variant: 'success' },
  lost: { label: 'Lost', variant: 'danger' },
};

const SOURCE_CONFIG: Record<string, { label: string; variant: 'default' | 'success' | 'warning' | 'danger' | 'info' | 'purple' }> = {
  referral: { label: 'Referral', variant: 'success' },
  website: { label: 'Website', variant: 'info' },
  social: { label: 'Social', variant: 'purple' },
  cold_outreach: { label: 'Cold Outreach', variant: 'warning' },
  event: { label: 'Event', variant: 'default' },
  network: { label: 'Network', variant: 'info' },
  other: { label: 'Other', variant: 'default' },
};

const PROPOSAL_STATUS_CONFIG: Record<string, { label: string; variant: 'default' | 'success' | 'warning' | 'danger' | 'info' | 'purple' }> = {
  draft: { label: 'Draft', variant: 'default' },
  sent: { label: 'Sent', variant: 'info' },
  accepted: { label: 'Accepted', variant: 'success' },
  rejected: { label: 'Rejected', variant: 'danger' },
};

const INTERACTION_ICONS: Record<string, React.ReactNode> = {
  call: <PhoneCall size={16} />,
  email: <Mail size={16} />,
  meeting: <Users size={16} />,
  note: <StickyNote size={16} />,
  follow_up: <CalendarClock size={16} />,
};

function formatRelativeDate(dateStr: string) {
  const date = new Date(dateStr);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return 'just now';
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString(appLocale(), { month: 'short', day: 'numeric', year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined });
}

function formatDate(dateStr: string) {
  return new Date(dateStr).toLocaleDateString(appLocale(), { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export default function LeadDetailPage() {
  const params = useParams();
  const router = useRouter();
  const {
    loadErrors, refreshData, getLead, getTeamMember, getInteractionsByLead, getProposalsByLead, getUpcomingFollowUps,
    updateLead, deleteLead, updateLeadInteraction, deleteLeadInteraction, deleteLeadProposal,
  } = useApp();
  const { access } = useAuth();
  const canManageLeads = hasPermission(access, 'leads.manage');
  const canReadFiles = hasPermission(access, 'files.read');

  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isConvertOpen, setIsConvertOpen] = useState(false);
  const undoTrash = useUndoTrash();
  const [isInteractionFormOpen, setIsInteractionFormOpen] = useState(false);
  const [editingInteraction, setEditingInteraction] = useState<LeadInteraction | null>(null);
  const [isProposalFormOpen, setIsProposalFormOpen] = useState(false);
  const [editingProposal, setEditingProposal] = useState<LeadProposal | null>(null);
  const [isEditingNotes, setIsEditingNotes] = useState(false);
  const [savingNotes, setSavingNotes] = useState(false);
  const [notesValue, setNotesValue] = useState('');

  const leadId = params.id as string;
  const lead = getLead(leadId);

  const subtitle = 'Review past conversations, proposals and upcoming follow-ups.';

  if (!lead) {
    const failed = loadErrors.includes('leads');
    return (
      <div className="animate-fadeIn min-h-screen">
        <Header title="Lead details" subtitle={failed ? subtitle : 'Check the lead link or ask a teammate for access.'} />
        <div className="p-4 lg:p-6">
          {failed ? (
            <DataReadError title="Could not load this lead" onRetry={() => refreshData(['leads'])} />
          ) : (
            <EmptyState
              framed
              icon={<Target />}
              title="Lead not found"
              description="It may have moved to Trash, or it is not shared with you."
              action={<Button size="sm" variant="secondary" onClick={() => router.push('/leads')}>Back to leads</Button>}
            />
          )}
        </div>
      </div>
    );
  }

  const members = (lead.member_ids || []).map(id => getTeamMember(id)).filter(Boolean) as NonNullable<ReturnType<typeof getTeamMember>>[];
  const interactions = getInteractionsByLead(leadId);
  const proposals = getProposalsByLead(leadId);
  const upcomingFollowUps = getUpcomingFollowUps(leadId);
  const statusCfg = STATUS_CONFIG[lead.status] || STATUS_CONFIG.new;
  const sourceCfg = SOURCE_CONFIG[lead.source] || SOURCE_CONFIG.other;
  const canConvert = lead.status !== 'won' && lead.status !== 'lost';

  // Moving to Trash acts at once, with Undo (DESIGN.md Rule 6); the toast outlives the page change.
  const handleDelete = async () => {
    router.push('/leads');
    if (await deleteLead(leadId)) undoTrash('leads', leadId, { message: 'Lead moved to Trash' });
  };

  const handleMarkFollowUpComplete = async (interaction: LeadInteraction) => {
    const ok = await updateLeadInteraction(interaction.id, { completed: true });
    if (ok) toast('success', 'Follow-up marked complete');
  };

  const handleEditInteraction = (interaction: LeadInteraction) => {
    setEditingInteraction(interaction);
    setIsInteractionFormOpen(true);
  };

  const handleEditProposal = (proposal: LeadProposal) => {
    setEditingProposal(proposal);
    setIsProposalFormOpen(true);
  };

  const trashInteraction = async (id: string) => {
    if (await deleteLeadInteraction(id)) undoTrash('lead_interactions', id, { message: 'Interaction moved to Trash' });
  };

  const trashProposal = async (id: string) => {
    if (await deleteLeadProposal(id)) undoTrash('lead_proposals', id, { message: 'Proposal moved to Trash' });
  };

  const isOverdue = (scheduledAt: string) => new Date(scheduledAt) < new Date();

  return (
    <div className="animate-fadeIn min-h-screen">
      <Header
        title="Lead details"
        subtitle={subtitle}
        actions={canManageLeads && (
          <RowActionsMenu
            label={`Actions for ${lead.name}`}
            triggerClassName="liquid-glass !p-0 w-9 h-9 flex items-center justify-center !text-zinc-300"
            actions={[
              { label: 'Edit', icon: <Edit size={14} />, onClick: () => setIsEditOpen(true) },
              { label: 'Move to Trash', icon: <Trash2 size={14} />, variant: 'danger', onClick: () => void handleDelete() },
            ]}
          />
        )}
        primaryAction={canManageLeads && canConvert && (
          <Button aria-label="Convert lead" onClick={() => setIsConvertOpen(true)} icon={<ArrowRightCircle size={16} />}>
            Convert
          </Button>
        )}
      />

      <div className="p-4 lg:p-6 space-y-6">
        {/* Lead Info Card */}
        <div className="glass-card rounded-xl p-5 lg:p-5">
          <div className="flex flex-col lg:flex-row lg:items-center lg:gap-5 mb-4">
            <h2 className="flex items-center gap-2 text-lg font-semibold text-white">
              <User size={18} className="text-zinc-500" />
              {lead.name}
            </h2>
            {lead.company && (
              <span className="flex items-center gap-1.5 text-sm text-zinc-400">
                <Building2 size={14} className="text-zinc-500" />
                {lead.company}
              </span>
            )}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm mt-1 lg:mt-0 min-w-0">
              {lead.email ? (
                <a href={`mailto:${lead.email}`} className="flex items-center gap-1.5 min-w-0 max-w-full text-zinc-300 hover:text-brand-300 transition-colors">
                  <Mail size={14} className="text-zinc-500 flex-shrink-0" />
                  <span className="truncate">{lead.email}</span>
                </a>
              ) : (
                <span className="flex items-center gap-1.5 text-zinc-600 italic">
                  <Mail size={14} />
                  <span>No email</span>
                </span>
              )}
              {lead.phone ? (
                <a href={`tel:${lead.phone}`} className="flex items-center gap-1.5 text-zinc-300 hover:text-brand-300 transition-colors">
                  <Phone size={14} className="text-zinc-500" />
                  <span>{formatPhone(lead.phone)}</span>
                </a>
              ) : (
                <span className="flex items-center gap-1.5 text-zinc-600 italic">
                  <Phone size={14} />
                  <span>No phone</span>
                </span>
              )}
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-[1fr_1fr_3fr] gap-4 mb-4">
            <div>
              <p className="text-xs text-zinc-400 mb-1">Status</p>
              <Badge variant={statusCfg.variant}>{statusCfg.label}</Badge>
            </div>
            <div>
              <p className="text-xs text-zinc-400 mb-1">Source</p>
              <Badge variant={sourceCfg.variant}>{sourceCfg.label}</Badge>
            </div>
            <div className="col-span-2 sm:col-span-1">
              <p className="text-xs text-zinc-400 mb-1">Team Members</p>
              {members.length > 0 ? (
                <div className="flex items-center gap-1.5 flex-wrap">
                  {members.map(m => (
                    <div key={m.id} className="flex items-center gap-1.5 bg-white/[0.03] rounded-full px-2 py-0.5">
                      <Avatar name={m.name} src={m.avatar || undefined} size="xs" />
                      <span className="text-sm text-zinc-300">{m.name}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <span className="text-sm text-zinc-500">No members assigned</span>
              )}
            </div>
          </div>

          {/* Editable Notes */}
          <div className="mt-4 pt-4 border-t border-white/[0.06]">
            <div className="flex items-center justify-between mb-1">
              <div className="flex items-center gap-2 text-zinc-400 text-sm">
                <StickyNote size={14} />
                <span>Notes</span>
              </div>
              {canManageLeads && !isEditingNotes && (
                <button
                  onClick={() => { setNotesValue(lead.notes || ''); setIsEditingNotes(true); }}
                  className="text-xs text-brand-300 hover:text-brand-300 transition-colors"
                >
                  {lead.notes ? 'Edit' : 'Add notes'}
                </button>
              )}
            </div>
            {canManageLeads && isEditingNotes ? (
              <div className="space-y-2" inert={savingNotes}>
                <RichTextEditor
                  value={notesValue}
                  onChange={setNotesValue}
                  placeholder="Add notes about this lead"
                  rows={3}
                />
                <div className="flex justify-end gap-2">
                  <Button size="sm" variant="secondary" disabled={savingNotes} onClick={() => setIsEditingNotes(false)}>Cancel</Button>
                  <Button size="sm" disabled={savingNotes} aria-busy={savingNotes} onClick={async () => {
                    setSavingNotes(true);
                    const saved = await updateLead(lead.id, { notes: notesValue });
                    setSavingNotes(false);
                    if (saved) {
                      setIsEditingNotes(false);
                      toast('success', 'Notes updated');
                    }
                  }}>
                    {savingNotes ? 'Saving' : 'Save'}
                  </Button>
                </div>
              </div>
            ) : (
              lead.notes ? (
                <div
                  className="text-sm text-zinc-300 prose prose-sm prose-zinc max-w-none"
                  // Escaped, with only the editor's own tags turned back on: notes come
                  // from members, agents and email triage (src/lib/security/rich-text.ts).
                  dangerouslySetInnerHTML={{ __html: richTextToSafeHtml(lead.notes) }}
                />
              ) : (
                <p className="text-sm text-zinc-500 italic">No notes yet</p>
              )
            )}
          </div>
        </div>

        {/* Lead Details (Dynamic Fields) */}
        <LeadFieldsSection leadId={leadId} readOnly={!canManageLeads} />

        {/* Upcoming Follow-ups */}
        {upcomingFollowUps.length > 0 && (
          <div className="bg-amber-500/15 rounded-xl border border-amber-500/30 p-5 lg:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <div className="flex items-center gap-2">
                <CalendarClock size={16} aria-hidden="true" className="text-amber-300" />
                <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                  Upcoming follow-ups <span className="text-xs font-normal tabular-nums text-zinc-500">{upcomingFollowUps.length}</span>
                </h2>
              </div>
              {canManageLeads && <Button
                size="sm"
                onClick={() => { setEditingInteraction(null); setIsInteractionFormOpen(true); }}
                icon={<Plus size={14} />}
              >
                Add follow-up
              </Button>}
            </div>
            <div className="space-y-3">
              {upcomingFollowUps.map((fu) => {
                const overdue = fu.scheduled_at ? isOverdue(fu.scheduled_at) : false;
                return (
                  <div
                    key={fu.id}
                    className={`flex items-center justify-between gap-3 p-3 rounded-lg ${
                      overdue ? 'bg-red-500/15 border border-red-500/30' : 'bg-surface-raised border border-amber-500/30'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <CalendarClock size={16} aria-hidden="true" className={overdue ? 'text-red-300' : 'text-amber-300'} />
                      <div className="min-w-0">
                        <p className={`text-sm font-medium truncate ${overdue ? 'text-red-300' : 'text-white'}`}>
                          {fu.title}
                        </p>
                        <p className={`text-xs ${overdue ? 'text-red-300' : 'text-zinc-400'}`}>
                          {fu.scheduled_at ? formatDate(fu.scheduled_at) : ''}
                          {overdue && ', overdue'}
                        </p>
                      </div>
                    </div>
                    {canManageLeads && <button
                      onClick={() => handleMarkFollowUpComplete(fu)}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-300 hover:bg-amber-500/15 rounded-lg transition-colors flex-shrink-0"
                    >
                      <Check size={14} />
                      Mark done
                    </button>}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Interactions + Proposals row */}
        <div className="card-row lg:grid-cols-2">
          {/* Interactions Timeline */}
          <div className="glass-card card-fill rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3.5 lg:px-5 border-b border-white/[0.06] flex-shrink-0">
              <div className="flex items-center gap-2">
                <StickyNote size={16} aria-hidden="true" className="text-zinc-400" />
                <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                  Interactions <span className="text-xs font-normal tabular-nums text-zinc-500">{interactions.length}</span>
                </h2>
              </div>
              {canManageLeads && <Button
                size="sm"
                onClick={() => { setEditingInteraction(null); setIsInteractionFormOpen(true); }}
                icon={<Plus size={14} />}
              >
                Add
              </Button>}
            </div>

            {interactions.length > 0 ? (
              <div className="card-scroll p-3 space-y-1">
                {interactions.map((interaction) => {
                  const author = interaction.created_by ? getTeamMember(interaction.created_by) : null;
                  const isCompletedFollowUp = interaction.type === 'follow_up' && interaction.completed;

                  return (
                    <div
                      key={interaction.id}
                      className={`flex items-start gap-3 px-3 py-2.5 rounded-lg bg-white/[0.03] hover:bg-white/[0.06] transition-colors group ${isCompletedFollowUp ? 'opacity-60' : ''}`}
                    >
                      <div className={`flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center ${
                        isCompletedFollowUp ? 'bg-emerald-500/15 text-emerald-400' :
                        interaction.type === 'call' ? 'bg-blue-500/15 text-blue-400' :
                        interaction.type === 'email' ? 'bg-brand-500/15 text-brand-300' :
                        interaction.type === 'meeting' ? 'bg-violet-500/15 text-violet-400' :
                        interaction.type === 'follow_up' ? 'bg-amber-500/15 text-amber-400' :
                        'bg-white/[0.06] text-zinc-300'
                      }`}>
                        {isCompletedFollowUp ? <Check size={16} /> : INTERACTION_ICONS[interaction.type]}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="min-w-0 text-sm font-medium text-white truncate">{interaction.title}</p>
                          <Badge variant={interaction.type === 'follow_up' ? 'warning' : 'default'}>
                            {interaction.type === 'follow_up' ? 'Follow-up' : interaction.type.charAt(0).toUpperCase() + interaction.type.slice(1)}
                          </Badge>
                          {isCompletedFollowUp && <Badge variant="success">Completed</Badge>}
                        </div>
                        {interaction.description && (
                          <p className="text-sm text-zinc-300 mt-1 line-clamp-2">{interaction.description}</p>
                        )}
                        <div className="flex items-center gap-3 mt-1.5 text-xs text-zinc-500">
                          <span>{formatRelativeDate(interaction.occurred_at)}</span>
                          {author && <span>by {author.name}</span>}
                        </div>
                      </div>
                      {canManageLeads && (
                        <RowActionsMenu
                          label={`Actions for interaction ${interaction.title}`}
                          actions={[
                            { label: 'Edit', icon: <Edit size={14} />, onClick: () => handleEditInteraction(interaction) },
                            { label: 'Move to Trash', icon: <Trash2 size={14} />, variant: 'danger', onClick: () => void trashInteraction(interaction.id) },
                          ]}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
                <div className="w-10 h-10 rounded-full bg-white/[0.06] flex items-center justify-center mb-3">
                  <StickyNote size={18} className="text-zinc-500" />
                </div>
                <p className="text-sm font-medium text-zinc-400">No interactions yet</p>
                <p className="text-xs text-zinc-500 mt-1">Record calls, emails, and meetings</p>
              </div>
            )}
          </div>

          {/* Proposals */}
          <div className="glass-card card-fill rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3.5 lg:px-5 border-b border-white/[0.06] flex-shrink-0">
              <div className="flex items-center gap-2">
                <DollarSign size={16} aria-hidden="true" className="text-zinc-400" />
                <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                  Proposals <span className="text-xs font-normal tabular-nums text-zinc-500">{proposals.length}</span>
                </h2>
              </div>
              {canManageLeads && <Button
                size="sm"
                onClick={() => { setEditingProposal(null); setIsProposalFormOpen(true); }}
                icon={<Plus size={14} />}
              >
                Add
              </Button>}
            </div>

            {proposals.length > 0 ? (
              <div className="card-scroll p-3 space-y-1">
                {proposals.map((proposal) => {
                  const pStatus = PROPOSAL_STATUS_CONFIG[proposal.status] || PROPOSAL_STATUS_CONFIG.draft;
                  return (
                    <div key={proposal.id} className="flex items-start gap-3 px-3 py-2.5 rounded-lg bg-white/[0.03] hover:bg-white/[0.06] transition-colors group">
                      <div className="w-8 h-8 rounded-lg bg-surface-raised border border-white/[0.08] flex items-center justify-center flex-shrink-0">
                        <DollarSign size={14} className="text-zinc-500" />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="text-sm font-medium text-white truncate">{proposal.title}</p>
                          <Badge variant={pStatus.variant}>{pStatus.label}</Badge>
                        </div>
                        {proposal.description && (
                          <p className="text-xs text-zinc-400 mt-1 line-clamp-2">{proposal.description}</p>
                        )}
                        {proposal.estimated_value != null && (
                          <p className="text-xs text-zinc-500 mt-1">
                            {formatMoney(proposal.estimated_value)}
                          </p>
                        )}
                      </div>
                      {canManageLeads && (
                        <RowActionsMenu
                          label={`Actions for proposal ${proposal.title}`}
                          actions={[
                            { label: 'Edit', icon: <Edit size={14} />, onClick: () => handleEditProposal(proposal) },
                            { label: 'Move to Trash', icon: <Trash2 size={14} />, variant: 'danger', onClick: () => void trashProposal(proposal.id) },
                          ]}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
                <div className="w-10 h-10 rounded-full bg-white/[0.06] flex items-center justify-center mb-3">
                  <DollarSign size={18} className="text-zinc-500" />
                </div>
                <p className="text-sm font-medium text-zinc-400">No proposals yet</p>
                <p className="text-xs text-zinc-500 mt-1">Create proposals for this lead</p>
              </div>
            )}
          </div>
        </div>

        {/* Contacts + Files row */}
        <div className={`card-row ${canReadFiles ? 'lg:grid-cols-2' : ''}`}>
          <LeadContactsSection leadId={leadId} readOnly={!canManageLeads} />
          {canReadFiles && <FileAttachments entityType="lead" entityId={leadId} />}
        </div>

      </div>

      {/* Modals */}
      {canManageLeads && <LeadForm
        isOpen={isEditOpen}
        onClose={() => setIsEditOpen(false)}
        lead={lead}
        onConvertRequested={() => setIsConvertOpen(true)}
      />}

      {canManageLeads && <ConvertLeadModal
        isOpen={isConvertOpen}
        onClose={() => setIsConvertOpen(false)}
        lead={lead}
      />}

      {canManageLeads && <LeadInteractionForm
        isOpen={isInteractionFormOpen}
        onClose={() => { setIsInteractionFormOpen(false); setEditingInteraction(null); }}
        leadId={leadId}
        interaction={editingInteraction}
      />}

      {canManageLeads && <LeadProposalForm
        isOpen={isProposalFormOpen}
        onClose={() => { setIsProposalFormOpen(false); setEditingProposal(null); }}
        leadId={leadId}
        proposal={editingProposal}
      />}
    </div>
  );
}
