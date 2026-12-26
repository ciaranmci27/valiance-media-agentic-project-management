'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarClock, Plus, Receipt } from 'lucide-react';
import ClientEmailPreviewModal from '@/components/projects/ClientEmailPreviewModal';
import { InvoicePreviewModal } from '@/components/projects/InvoicePreviewModal';
import { useUndoTrash } from '@/components/projects/useUndoTrash';
import { EmptyCard, SubNav, TabToolbar, ToolbarButton } from '@/components/projects/TabLayout';
import { DataReadError } from '@/components/ui/DataReadError';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterButton, FilterOption, FilterSection } from '@/components/ui/FilterButton';
import Modal from '@/components/ui/Modal';
import { SHOW_MORE_STEP, ShowMore } from '@/components/ui/ShowMore';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { Select } from '@/components/ui/inputs/Select';
import { hasPermission } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';
import { billsClient } from '@/lib/project-billing';
import { useBillingToday } from '@/lib/reads';
import { useApp } from '@/lib/store';
import type { Project, ProjectInvoice } from '@/lib/types';
import { InvoiceEditor, type InvoiceEditorTarget } from './InvoiceEditor';
import { filterCounts, inStatus, searchInvoices, type InvoiceFilter, type InvoiceNames } from './invoice-rules';
import { INVOICE_COLS, InvoiceRow, type InvoiceRights, type InvoiceRowActions } from './InvoiceRow';
import { useInvoiceActions } from './useInvoiceActions';

/**
 * Invoices and everything done to them: the search, the list, creating,
 * editing, sending, status and payments. With a `projectId`, that project's;
 * without one, every client's in one list. `totals` sits above the toolbar.
 */
export function InvoicesView({ projectId, totals }: { projectId?: string; totals?: ReactNode }) {
  const { projects, projectInvoices, projectContacts, contacts, invoicesLoading, loadErrors, refreshData, deleteInvoice } = useApp();
  const { access } = useAuth();
  const router = useRouter();
  const today = useBillingToday();
  const undoTrash = useUndoTrash();
  const { chooseStatus, recordPayment, removePayment, dialogs } = useInvoiceActions(today);

  const rights = useMemo<InvoiceRights>(() => {
    const manage = hasPermission(access, 'invoices.manage');
    return {
      read: hasPermission(access, 'invoices.read'),
      manage,
      recordPayments: manage || hasPermission(access, 'invoices.record_payments'),
      email: manage && hasPermission(access, 'communications.manage'),
    };
  }, [access]);

  const [filter, setFilter] = useState<InvoiceFilter>('all');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState(SHOW_MORE_STEP);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [editor, setEditor] = useState<InvoiceEditorTarget | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [sending, setSending] = useState<ProjectInvoice | null>(null);
  const sendRequest = useMemo(() => sending ? { type: 'invoice' as const, context: { invoiceId: sending.id } } : undefined, [sending]);

  const invoices = useMemo(
    () => projectId ? projectInvoices.filter((invoice) => invoice.project_id === projectId) : projectInvoices,
    [projectInvoices, projectId],
  );
  const projectById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  const names = useMemo(() => {
    if (projectId) return undefined;
    const contactById = new Map(contacts.map((contact) => [contact.id, contact]));
    const clientOf = new Map(projectContacts.filter((link) => link.is_primary_client).map((link) => {
      const contact = contactById.get(link.contact_id) ?? link.contact;
      return [link.project_id, contact?.company?.trim() || contact?.name || ''];
    }));
    return new Map<string, InvoiceNames>(projects.map((project) => [project.id, { project: project.name, client: clientOf.get(project.id) ?? '' }]));
  }, [projectId, projects, projectContacts, contacts]);
  const invoicedProjects = useMemo(() => {
    if (projectId) return [];
    const ids = new Set(projectInvoices.map((invoice) => invoice.project_id));
    return projects.filter((project) => ids.has(project.id)).sort((a, b) => a.name.localeCompare(b.name));
  }, [projectId, projectInvoices, projects]);

  const found = useMemo(() => searchInvoices(invoices, { query, projectIds: picked, names }), [invoices, query, picked, names]);
  const counts = useMemo(() => filterCounts(found), [found]);
  const visible = useMemo(() => inStatus(found, filter), [found, filter]);
  const narrow = (change: () => void) => { change(); setShown(SHOW_MORE_STEP); };
  const clear = () => narrow(() => { setFilter('all'); setQuery(''); setPicked(new Set()); });

  const toggle = (id: string) => setExpanded((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const actions: InvoiceRowActions = {
    preview: (invoice) => setPreviewId(invoice.id),
    send: setSending,
    edit: (invoice) => setEditor({ kind: 'edit', projectId: invoice.project_id, invoice }),
    duplicate: (invoice) => setEditor({ kind: 'duplicate', projectId: invoice.project_id, invoice }),
    trash: (invoice) => void deleteInvoice(invoice.id).then((done) => {
      if (done) undoTrash('project_invoices', invoice.id, { message: 'Invoice moved to Trash. Its hours are free to invoice again' });
    }),
    chooseStatus,
    recordPayment,
    removePayment,
  };
  const startNew = () => {
    const only = projectId ?? (picked.size === 1 ? [...picked][0] : null);
    if (only) setEditor({ kind: 'new', projectId: only });
    else setChoosing(true);
  };

  const failed = loadErrors.includes('invoices');
  const loading = invoicesLoading && invoices.length === 0;
  const empty = invoices.length === 0;

  return (
    <div className="space-y-6">
      {failed && <DataReadError title="Couldn't load invoices" onRetry={() => refreshData(['invoices'])} />}
      {!failed && totals}
      <div>
        <TabToolbar
          search={!empty ? {
            value: query,
            onChange: (value) => narrow(() => setQuery(value)),
            placeholder: 'Search invoices',
          } : undefined}
          filters={!empty && (
            <SubNav
              label="Show invoices"
              active={filter}
              onChange={(key) => narrow(() => setFilter(key))}
              items={[
                { key: 'all', label: 'All', count: counts.all },
                { key: 'open', label: 'Unpaid', count: counts.open },
                { key: 'draft', label: 'Drafts', count: counts.draft },
                { key: 'paid', label: 'Paid', count: counts.paid },
              ]}
            />
          )}
          extra={invoicedProjects.length > 1 && (
            <FilterButton activeCount={picked.size} onClear={() => narrow(() => setPicked(new Set()))} label="Project" title="Projects" focusPanel>
              <FilterSection label="Show invoices of">
                {invoicedProjects.map((project) => (
                  <FilterOption
                    key={project.id}
                    selected={picked.has(project.id)}
                    onToggle={() => narrow(() => setPicked((current) => {
                      const next = new Set(current);
                      if (!next.delete(project.id)) next.add(project.id);
                      return next;
                    }))}
                  >
                    {project.name}
                  </FilterOption>
                ))}
              </FilterSection>
            </FilterButton>
          )}
          actions={!projectId && (
            <ToolbarButton variant="secondary" icon={<CalendarClock />} label="Upcoming" hint="What bills next, by month" onClick={() => router.push('/finances/billing')} />
          )}
          primary={rights.manage && <ToolbarButton icon={<Plus />} label="New invoice" onClick={startNew} />}
        />
        {loading ? (
          <div className="glass-card overflow-hidden rounded-xl"><SkeletonRows label="Loading invoices" rows={5} action /></div>
        ) : empty ? !failed && (
          <EmptyCard
            icon={<Receipt />}
            title="No invoices yet"
            description={rights.manage
              ? 'Use New invoice to create one. Retainers and scheduled hours draft theirs here too.'
              : projectId ? 'Invoices show here once someone creates one for this project.' : 'Invoices show here once someone creates one.'}
          />
        ) : (
          <section className="glass-card @container overflow-hidden rounded-xl" aria-label="Invoices">
            <div className={`hidden gap-3 border-b border-white/[0.06] px-5 py-2.5 text-[11px] font-semibold text-zinc-400 @3xl:grid ${names ? INVOICE_COLS.all : INVOICE_COLS.project}`} aria-hidden="true">
              <span>Status</span>
              <span>Invoice</span>
              {names && <span>Client and project</span>}
              <span>Issued</span>
              <span>Due</span>
              {!names && <span>Paid</span>}
              <span className="text-right">Amount</span>
              <span />
            </div>
            {visible.length > 0 ? (
              <ul className="divide-y divide-white/[0.05]">
                {visible.slice(0, shown).map((invoice) => (
                  <InvoiceRow
                    key={invoice.id}
                    invoice={invoice}
                    project={projectById.get(invoice.project_id)}
                    names={names && (names.get(invoice.project_id) ?? { project: 'Project', client: '' })}
                    rights={rights}
                    actions={actions}
                    expanded={expanded.has(invoice.id)}
                    onToggle={() => toggle(invoice.id)}
                  />
                ))}
              </ul>
            ) : (
              <EmptyState variant="filtered" title="No invoices match" onClearFilters={clear} />
            )}
            <ShowMore divider noun="invoices" shown={Math.min(shown, visible.length)} total={visible.length} onMore={() => setShown((count) => count + SHOW_MORE_STEP)} />
          </section>
        )}
      </div>

      {dialogs}
      {choosing && (
        <ChooseProject
          projects={projects}
          names={names}
          onClose={() => setChoosing(false)}
          onChoose={(id) => { setChoosing(false); setEditor({ kind: 'new', projectId: id }); }}
        />
      )}
      {rights.manage && editor && (
        <InvoiceEditor
          key={`${editor.kind}:${editor.projectId}:${editor.kind === 'new' ? '' : editor.invoice.id}`}
          target={editor}
          onClose={() => setEditor(null)}
        />
      )}
      <InvoicePreviewModal invoiceId={previewId} onClose={() => setPreviewId(null)} />
      {sending && (
        <ClientEmailPreviewModal open onClose={() => setSending(null)} projectId={sending.project_id} manual={sendRequest} />
      )}
    </div>
  );
}

/** A new invoice from the list of every client starts with whose it is. Billed projects come first. */
function ChooseProject({ projects, names, onClose, onChoose }: {
  projects: Project[];
  names?: ReadonlyMap<string, InvoiceNames>;
  onClose: () => void;
  onChoose: (projectId: string) => void;
}) {
  const [chosen, setChosen] = useState('');
  const options = useMemo(() => projects
    .filter((project) => !project.is_home && !project.archived_at)
    .sort((a, b) => Number(billsClient(b)) - Number(billsClient(a)) || a.name.localeCompare(b.name))
    .map((project) => ({
      value: project.id,
      label: project.name,
      detail: names?.get(project.id)?.client || undefined,
      keywords: names?.get(project.id)?.client,
      group: billsClient(project) ? 'Billed to a client' : 'Not billed',
    })), [projects, names]);
  return (
    <Modal isOpen onClose={onClose} title="New invoice" size="sm" primaryAction={{ label: 'Continue', disabled: !chosen, onClick: () => onChoose(chosen) }}>
      <Select
        label="Project"
        visibleLabel="Project"
        value={chosen}
        onChange={setChosen}
        options={options}
        searchable={options.length > 8}
        placeholder="Choose a project"
        emptyText="No project matches."
      />
    </Modal>
  );
}
