'use client';

import { useUndoTrash } from '@/components/projects/useUndoTrash';
import { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useApp, defaultFilters } from '@/lib/store';
import { Header, HeaderCreate } from '@/components/layout/Header';
import { LeadForm } from '@/components/leads/LeadForm';
import { ConvertLeadModal } from '@/components/leads/ConvertLeadModal';
import { Button } from '@/components/ui/Button';
import { FilterButton, FilterOption, FilterSection } from '@/components/ui/FilterButton';
import { EmptyState } from '@/components/ui/EmptyState';
import { DataReadError } from '@/components/ui/DataReadError';
import { Badge } from '@/components/ui/Badge';
import { AvatarGroup } from '@/components/ui/Avatar';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { SHOW_MORE_STEP } from '@/components/ui/ShowMore';
import { SectionHeader } from '@/components/ui/SectionHeader';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { Plus, Target, Edit, Trash2, ArrowRightCircle } from 'lucide-react';
import { Lead, LEAD_FIELD_DEFINITIONS } from '@/lib/types';
import { useAuth } from '@/lib/auth-context';
import { hasPermission } from '@/lib/access-control';
import { formatAgo } from '@/lib/time-format';

const PIPELINE_STAGES: { status: Lead['status']; label: string }[] = [
  { status: 'new', label: 'New' },
  { status: 'contacted', label: 'Contacted' },
  { status: 'qualified', label: 'Qualified' },
  { status: 'proposal', label: 'Proposal' },
];

type BadgeVariant = 'default' | 'success' | 'warning' | 'danger' | 'info' | 'purple';

const SOURCE_CONFIG: Record<Lead['source'], { label: string; variant: BadgeVariant }> = {
  referral: { label: 'Referral', variant: 'default' },
  website: { label: 'Website', variant: 'default' },
  social: { label: 'Social', variant: 'default' },
  cold_outreach: { label: 'Cold outreach', variant: 'default' },
  event: { label: 'Event', variant: 'default' },
  network: { label: 'Network', variant: 'default' },
  other: { label: 'Other', variant: 'default' },
};

// Ordered budget buckets (source of truth is the budget_range lead field), used to
// sort the Budget column sensibly instead of alphabetically.
const BUDGET_OPTIONS = LEAD_FIELD_DEFINITIONS.find(f => f.key === 'budget_range')?.options ?? [];

export default function LeadsPage() {
  const router = useRouter();
  const { leads, leadFields, deleteLead, getTeamMember, filters, setFilters, loadErrors, refreshData } = useApp();
  const { access } = useAuth();
  const canManageLeads = hasPermission(access, 'leads.manage');

  const [stages, setStages] = useState<Lead['status'][]>([]);
  const [sources, setSources] = useState<string[]>([]);
  const clearFacets = () => { setStages([]); setSources([]); };
  const budgets = useMemo(() => {
    const byLead = new Map<string, string>();
    for (const field of leadFields) {
      if (field.field_key === 'budget_range' && !byLead.has(field.lead_id)) byLead.set(field.lead_id, field.value);
    }
    return byLead;
  }, [leadFields]);
  const budgetForLead = (leadId: string) => budgets.get(leadId);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingLead, setEditingLead] = useState<Lead | null>(null);
  const [convertingLead, setConvertingLead] = useState<Lead | null>(null);
  const undoTrash = useUndoTrash();

  useEffect(() => { setFilters(defaultFilters); }, [setFilters]);

  const handleEdit = (lead: Lead) => {
    setEditingLead(lead);
    setIsFormOpen(true);
  };

  // Moving to Trash acts at once, with Undo (DESIGN.md Rule 6).
  const trashLead = async (id: string) => {
    if (await deleteLead(id)) undoTrash('leads', id, { message: 'Lead moved to Trash' });
  };

  const handleCloseForm = () => {
    setIsFormOpen(false);
    setEditingLead(null);
  };

  const searchLower = filters.search.toLowerCase();
  const searched = filters.search
    ? leads.filter(l =>
        l.name.toLowerCase().includes(searchLower) ||
        l.company.toLowerCase().includes(searchLower) ||
        l.email.toLowerCase().includes(searchLower))
    : leads;

  const filtered = searched.filter(lead =>
    (!stages.length || stages.includes(lead.status)) && (!sources.length || sources.includes(lead.source)));
  const wonLeads = filtered.filter(l => l.status === 'won');
  const lostLeads = filtered.filter(l => l.status === 'lost');

  const buildActions = (l: Lead): RowAction[] => {
    const canConvert = l.status !== 'won' && l.status !== 'lost';
    return [
      { label: 'Edit', icon: <Edit size={14} />, onClick: () => handleEdit(l) },
      ...(canConvert ? [{ label: 'Convert', icon: <ArrowRightCircle size={14} />, variant: 'success' as const, onClick: () => setConvertingLead(l) }] : []),
      { label: 'Move to Trash', icon: <Trash2 size={14} />, variant: 'danger' as const, onClick: () => void trashLead(l.id) },
    ];
  };

  const mobileCard = (l: Lead) => {
    const members = (l.member_ids || []).map(id => getTeamMember(id)).filter(Boolean) as { id: string; name: string; avatar?: string }[];
    return (
      <div className="glass-card rounded-xl p-4 hover:border-white/[0.12] transition-colors">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <Link
              href={`/leads/${l.id}`}
              onClick={(e) => e.stopPropagation()}
              className="font-semibold text-white block truncate focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 rounded"
            >
              {l.name}
            </Link>
            <p className={`text-sm truncate ${l.company ? 'text-zinc-400' : 'text-zinc-600 italic'}`}>{l.company || 'No company'}</p>
          </div>
          {canManageLeads && <RowActionsMenu actions={buildActions(l)} label={`Actions for ${l.name}`} />}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Badge variant={SOURCE_CONFIG[l.source].variant}>{SOURCE_CONFIG[l.source].label}</Badge>
        </div>

        {l.email && (
          <p className="mt-3 text-sm text-zinc-400 truncate">{l.email}</p>
        )}

        <div className="mt-3 flex items-center gap-2 text-sm">
          {budgetForLead(l.id)
            ? <span className="text-zinc-200 font-medium">{budgetForLead(l.id)}</span>
            : <span className="text-zinc-600 italic">No budget range</span>}
        </div>

        <div className="mt-3 flex items-center justify-between pt-3 border-t border-white/[0.06]">
          {members.length > 0
            ? <AvatarGroup users={members} max={3} size="xs" />
            : <span className="text-xs text-zinc-600 italic">No team</span>}
          <span className="text-xs text-zinc-500 whitespace-nowrap">Updated {formatAgo(l.updated_at, { midSentence: true })}</span>
        </div>
      </div>
    );
  };

  const columns: Column<Lead>[] = [
    {
      key: 'name',
      header: 'Name',
      width: 'w-[16%]',
      sortValue: (l) => l.name.toLowerCase(),
      render: (l) => (
        <Link
          href={`/leads/${l.id}`}
          onClick={(e) => e.stopPropagation()}
          className="font-semibold text-white hover:text-brand-300 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 rounded"
        >
          {l.name}
        </Link>
      ),
    },
    {
      key: 'company',
      header: 'Company',
      width: 'w-[15%]',
      className: 'hidden sm:table-cell',
      sortValue: (l) => l.company.toLowerCase(),
      render: (l) => l.company
        ? <span className="text-zinc-300">{l.company}</span>
        : <span className="text-zinc-600 italic">No company</span>,
    },
    {
      key: 'source',
      header: 'Source',
      width: 'w-[11%]',
      className: 'hidden md:table-cell',
      render: (l) => <Badge variant={SOURCE_CONFIG[l.source].variant}>{SOURCE_CONFIG[l.source].label}</Badge>,
    },
    {
      key: 'email',
      header: 'Email',
      width: 'w-[18%]',
      className: 'hidden lg:table-cell',
      render: (l) => l.email
        ? <span className="text-zinc-300 truncate block">{l.email}</span>
        : <span className="text-zinc-600 italic">No email</span>,
    },
    {
      key: 'budget',
      header: 'Budget',
      width: 'w-[12%]',
      className: 'hidden sm:table-cell',
      sortValue: (l) => {
        const b = budgetForLead(l.id);
        return b ? BUDGET_OPTIONS.indexOf(b) : -1;
      },
      render: (l) => {
        const b = budgetForLead(l.id);
        return b
          ? <span className="text-zinc-200">{b}</span>
          : <span className="text-zinc-600">-</span>;
      },
    },
    {
      key: 'team',
      header: 'Team',
      width: 'w-[8%]',
      className: 'hidden xl:table-cell',
      render: (l) => {
        const members = (l.member_ids || []).map(id => getTeamMember(id)).filter(Boolean) as { id: string; name: string; avatar?: string }[];
        return members.length > 0
          ? <AvatarGroup users={members} max={3} size="xs" />
          : <span className="text-zinc-600 text-xs">-</span>;
      },
    },
    {
      key: 'updated',
      header: 'Updated',
      align: 'right',
      width: 'w-[10%]',
      className: 'hidden lg:table-cell',
      sortValue: (l) => new Date(l.updated_at).getTime(),
      render: (l) => <span className="text-xs text-zinc-500 whitespace-nowrap">{formatAgo(l.updated_at)}</span>,
    },
    ...(canManageLeads ? [{
      key: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right' as const,
      width: 'w-12',
      render: (l: Lead) => <RowActionsMenu actions={buildActions(l)} label={`Actions for ${l.name}`} />,
    }] : []),
  ];

  const renderSection = (key: string, label: string, dotColor: string | undefined, rows: Lead[]) => (
    <section key={key}>
      <SectionHeader label={label} count={rows.length} dotColor={dotColor} />
      <DataTable
        columns={columns}
        data={rows}
        pageSize={SHOW_MORE_STEP}
        noun="leads"
        keyExtractor={(l) => l.id}
        onRowClick={(l) => router.push(`/leads/${l.id}`)}
        stickyHeader={false}
        fixedLayout
        mobileCard={mobileCard}
      />
    </section>
  );

  return (
    <div className="animate-fadeIn min-h-screen">
      <Header
        title="Leads"
        subtitle="Track each lead through the stages of your sales pipeline."
        searchPlaceholder="Search leads"
        actions={leads.length > 0 && (
          <FilterButton activeCount={stages.length + sources.length} onClear={clearFacets} fillOnPhone focusPanel>
            <FilterSection label="Stage">
              {[...PIPELINE_STAGES, { status: 'won' as const, label: 'Won' }, { status: 'lost' as const, label: 'Lost' }].map(({ status, label }) => (
                <FilterOption key={status} selected={stages.includes(status)}
                  onToggle={() => setStages(current => current.includes(status) ? current.filter(s => s !== status) : [...current, status])}>
                  {label}
                </FilterOption>
              ))}
            </FilterSection>
            <FilterSection label="Source">
              {Object.entries(SOURCE_CONFIG).map(([source, { label }]) => (
                <FilterOption key={source} selected={sources.includes(source)}
                  onToggle={() => setSources(current => current.includes(source) ? current.filter(s => s !== source) : [...current, source])}>
                  {label}
                </FilterOption>
              ))}
            </FilterSection>
          </FilterButton>
        )}
        primaryAction={canManageLeads && <HeaderCreate noun="lead" onClick={() => setIsFormOpen(true)} />}
      />

      <div className="p-4 lg:p-6 space-y-6">
        {filtered.length === 0 && loadErrors.includes('leads') ? (
          <DataReadError title="Could not load leads" onRetry={() => refreshData(['leads'])} />
        ) : leads.length === 0 ? (
          <EmptyState
            framed
            icon={<Target />}
            title="No leads yet"
            description={canManageLeads ? 'Add a lead to start your pipeline. It moves through each stage until won or lost.' : 'No leads are shared with you yet.'}
            action={canManageLeads ? <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={() => setIsFormOpen(true)}>Add lead</Button> : undefined}
          />
        ) : filtered.length === 0 ? (
          <EmptyState framed variant="filtered" title="No leads match" description="Try another search, stage or source." onClearFilters={() => { clearFacets(); setFilters(defaultFilters); }} />
        ) : (
          <>
            {PIPELINE_STAGES.map((stage) => {
              const rows = filtered.filter(l => l.status === stage.status);
              if (rows.length === 0) return null;
              return renderSection(stage.status, stage.label, undefined, rows);
            })}

            {wonLeads.length > 0 && renderSection('won', 'Won', '#34d399', wonLeads)}
            {lostLeads.length > 0 && renderSection('lost', 'Lost', '#f87171', lostLeads)}
          </>
        )}
      </div>

      {canManageLeads && <LeadForm
        isOpen={isFormOpen}
        onClose={handleCloseForm}
        lead={editingLead}
        onConvertRequested={(lead) => setConvertingLead(lead)}
      />}

      {canManageLeads && <ConvertLeadModal
        isOpen={!!convertingLead}
        onClose={() => setConvertingLead(null)}
        lead={convertingLead}
      />}
    </div>
  );
}
