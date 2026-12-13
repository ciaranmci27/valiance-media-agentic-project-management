'use client';

import { useState } from 'react';

import { useParams, useRouter } from 'next/navigation';
import { useApp } from '@/lib/store';
import { Header } from '@/components/layout/Header';
import { EmptyState } from '@/components/ui/EmptyState';
import { ProjectCard } from '@/components/projects/ProjectCard';
import { ProjectForm } from '@/components/projects/ProjectForm';
import { ContactForm } from '@/components/contacts/ContactForm';
import { Button } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Avatar } from '@/components/ui/Avatar';
import { FileAttachments } from '@/components/ui/FileAttachments';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { Edit, Mail, Phone, Building2, StickyNote, Plus, FolderKanban, Target, UserCircle, Receipt } from 'lucide-react';
import { Project } from '@/lib/types';
import { formatPhone } from '@/lib/format-phone';
import { excludedNote, totalInCurrency } from '@/lib/format';
import { useMoney } from '@/lib/region/context';
import { toast } from '@/components/ui/Toast';
import { useAuth } from '@/lib/auth-context';
import { hasPermission } from '@/lib/access-control';
import { projectTrashedLine } from '@/components/projects/trash-message';
import { useUndoTrash } from '@/components/projects/useUndoTrash';

export default function ContactDetailPage() {
  const params = useParams();
  const router = useRouter();
  const { getContact, getContactEmails, getProjectsByContact, getInvoicesByContact, getProject, leads, deleteProject, addProjectContact, updateContact, homeOnly } = useApp();
  const { access } = useAuth();
  const canManageContacts = hasPermission(access, 'contacts.manage');
  const canManageProjects = hasPermission(access, 'projects.manage');
  const canReadFiles = hasPermission(access, 'files.read');
  const canReadLeads = hasPermission(access, 'leads.read') || hasPermission(access, 'leads.read_all') || hasPermission(access, 'leads.manage');
  const canReadInvoices = hasPermission(access, 'invoices.read') || hasPermission(access, 'invoices.manage');
  const money = useMoney();

  const [isEditOpen, setIsEditOpen] = useState(false);
  const [isProjectFormOpen, setIsProjectFormOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const undoTrash = useUndoTrash();
  const [isEditingNotes, setIsEditingNotes] = useState(false);
  const [notesValue, setNotesValue] = useState('');

  const contactId = params.id as string;
  const contact = getContact(contactId);

  if (!contact) {
    return (
      <div className="animate-fadeIn min-h-screen p-4 lg:p-6">
        <EmptyState
          framed
          icon={<UserCircle />}
          title="Contact not found"
          description="It may have moved to Trash, or it is not shared with you."
          action={<Button size="sm" variant="secondary" onClick={() => router.push('/contacts')}>Back to contacts</Button>}
        />
      </div>
    );
  }

  // contacts.email mirrors the primary address; the rest are listed under the header.
  const primaryEmail = contact.email.trim().toLowerCase();
  const savedEmails = getContactEmails(contactId);
  const primaryEmailRow = savedEmails.find(row => row.email === primaryEmail);
  const otherEmails = savedEmails.filter(row => row.email !== primaryEmail);

  const linkedProjects = getProjectsByContact(contactId);
  const linkedLeads = leads.filter(l => l.contact_id === contactId);

  const handleEditProject = (project: Project) => {
    setEditingProject(project);
    setIsProjectFormOpen(true);
  };

  // Acts at once with Undo (DESIGN.md Rule 6), as on the Projects page.
  const handleDeleteProject = async (id: string) => {
    const name = getProject(id)?.name;
    if (await deleteProject(id)) undoTrash('projects', id, { message: projectTrashedLine(name, access) });
  };

  const handleCloseProjectForm = () => {
    setIsProjectFormOpen(false);
    setEditingProject(null);
  };

  const STATUS_CONFIG: Record<string, { label: string; variant: 'default' | 'success' | 'warning' | 'danger' | 'info' | 'purple' }> = {
    new: { label: 'New', variant: 'info' },
    contacted: { label: 'Contacted', variant: 'purple' },
    qualified: { label: 'Qualified', variant: 'warning' },
    proposal: { label: 'Proposal', variant: 'default' },
    won: { label: 'Won', variant: 'success' },
    lost: { label: 'Lost', variant: 'danger' },
  };

  return (
    <div className="animate-fadeIn min-h-screen">
      <Header
        title="Contact Details"
        actions={canManageContacts ? (
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={() => setIsEditOpen(true)} icon={<Edit size={16} />}>
              <span className="hidden [@media(min-width:400px)]:inline">Edit</span>
            </Button>
          </div>
        ) : undefined}
      />

      <div className="p-4 lg:p-6 space-y-6">
        {/* Contact Info + Leads row; the contact takes the row when Leads is off */}
        <div className={`card-row ${canReadLeads ? 'lg:grid-cols-2' : ''}`}>
        <div className="glass-card card-fill rounded-xl overflow-hidden">
          <div className="flex-shrink-0 px-4 sm:px-6 lg:px-7 pt-4 sm:pt-6 lg:pt-7">
            <div className="flex items-center gap-4 pb-5 border-b border-white/[0.06]">
              <Avatar name={contact.name} src={contact.avatar_url || undefined} size="lg" />
              <div className="min-w-0">
                <div className="flex flex-col lg:flex-row lg:items-center lg:gap-5">
                  <h2 className="text-lg font-semibold text-white truncate">{contact.name}</h2>
                  {contact.company && (
                    <p className="text-sm text-zinc-400 mt-0.5 truncate lg:hidden">{contact.company}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm mt-1 lg:mt-0 min-w-0">
                    {contact.email ? (
                      <span className="flex items-center gap-1.5 min-w-0 max-w-full">
                        <a href={`mailto:${contact.email}`} className="flex items-center gap-1.5 min-w-0 text-zinc-300 hover:text-brand-300 transition-colors">
                          <Mail size={14} className="text-zinc-500 flex-shrink-0" aria-hidden="true" />
                          <span className="truncate">{contact.email}</span>
                        </a>
                        {primaryEmailRow?.label && <Badge className="flex-shrink-0">{primaryEmailRow.label}</Badge>}
                        {otherEmails.length > 0 && <span className="sr-only">(primary)</span>}
                      </span>
                    ) : (
                      <span className="flex items-center gap-1.5 text-zinc-600 italic">
                        <Mail size={14} />
                        <span>No email</span>
                      </span>
                    )}
                    {contact.phone ? (
                      <a href={`tel:${contact.phone}`} className="flex items-center gap-1.5 text-zinc-300 hover:text-brand-300 transition-colors">
                        <Phone size={14} className="text-zinc-500" />
                        <span>{formatPhone(contact.phone)}</span>
                      </a>
                    ) : (
                      <span className="flex items-center gap-1.5 text-zinc-600 italic">
                        <Phone size={14} />
                        <span>No phone</span>
                      </span>
                    )}
                  </div>
                </div>
                {contact.company && (
                  <p className="text-sm text-zinc-400 mt-0.5 truncate hidden lg:block">{contact.company}</p>
                )}
                {otherEmails.length > 0 && (
                  <ul aria-label="Other email addresses" className="mt-2 space-y-1 text-sm">
                    {otherEmails.map(row => (
                      <li key={row.id} className="flex items-center gap-1.5 min-w-0 text-zinc-300">
                        <Mail size={14} className="text-zinc-500 flex-shrink-0" aria-hidden="true" />
                        <span className="truncate">{row.email}</span>
                        {row.label && <Badge className="flex-shrink-0">{row.label}</Badge>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>

          <div className="card-fill-grow px-4 sm:px-6 lg:px-7 py-4 sm:py-5">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2 text-zinc-400 text-sm">
                <StickyNote size={14} />
                <span>Notes</span>
              </div>
              {canManageContacts && !isEditingNotes && (
                <button
                  onClick={() => { setNotesValue(contact.notes || ''); setIsEditingNotes(true); }}
                  className="text-xs text-brand-300 hover:text-brand-300 transition-colors"
                >
                  {contact.notes ? 'Edit' : 'Add notes'}
                </button>
              )}
            </div>
            {isEditingNotes ? (
              <div className="space-y-2">
                <Textarea
                  value={notesValue}
                  onChange={setNotesValue}
                  rows={4}
                  autoFocus
                  placeholder="Add notes about this contact"
                />
                <div className="flex justify-end gap-2">
                  <button
                    onClick={() => setIsEditingNotes(false)}
                    className="px-3 py-1.5 text-xs text-zinc-300 hover:bg-white/[0.06] rounded-lg transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => {
                      updateContact(contact.id, { notes: notesValue });
                      setIsEditingNotes(false);
                      toast('success', 'Notes updated');
                    }}
                    className="px-3 py-1.5 text-xs text-white bg-brand-600 hover:bg-brand-700 rounded-lg transition-colors"
                  >
                    Save
                  </button>
                </div>
              </div>
            ) : (
              contact.notes ? (
                <p className="text-sm text-zinc-300 whitespace-pre-wrap">{contact.notes}</p>
              ) : (
                <p className="text-sm text-zinc-500 italic">No notes yet</p>
              )
            )}
          </div>
        </div>

        {/* Linked Leads */}
        {canReadLeads && (
        <div className="glass-card card-fill rounded-xl overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3.5 lg:px-5 border-b border-white/[0.06] flex-shrink-0">
            <div className="flex items-center gap-2">
              <Target size={16} aria-hidden="true" className="text-zinc-400" />
              <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                Leads <span className="text-xs font-normal tabular-nums text-zinc-500">{linkedLeads.length}</span>
              </h2>
            </div>
          </div>

          {linkedLeads.length > 0 ? (
            <div className="card-scroll divide-y divide-white/[0.06]">
              {linkedLeads.map((lead) => {
                const statusCfg = STATUS_CONFIG[lead.status] || STATUS_CONFIG.new;
                return (
                  <div key={lead.id} className="px-5 py-4 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium text-white text-sm truncate">{lead.name}</p>
                      <p className="text-xs text-zinc-400 truncate">{lead.company}</p>
                    </div>
                    <Badge variant={statusCfg.variant} className="flex-shrink-0">{statusCfg.label}</Badge>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
              <div className="w-10 h-10 rounded-full bg-white/[0.06] flex items-center justify-center mb-3">
                <Target size={18} className="text-zinc-500" />
              </div>
              <p className="text-sm font-medium text-zinc-400">No leads yet</p>
              <p className="text-xs text-zinc-500 mt-1">Leads linked to this contact will appear here</p>
            </div>
          )}
        </div>
        )}
        </div>

        {/* Invoices */}
        {canReadInvoices && (() => {
          const contactInvoices = getInvoicesByContact(contactId);
          if (contactInvoices.length === 0) return null;
          const statusColors: Record<string, string> = {
            draft: 'bg-white/[0.06] text-zinc-300',
            sent: 'bg-blue-500/15 text-blue-300',
            paid: 'bg-emerald-500/15 text-emerald-300',
            overdue: 'bg-red-500/15 text-red-300',
            cancelled: 'bg-white/[0.06] text-zinc-500',
          };
          const fmtDate = (dateStr: string) => {
            const [y, m, d] = dateStr.split('-').map(Number);
            return new Date(y, m - 1, d).toLocaleDateString(money.locale, { month: 'short', day: 'numeric', year: y !== new Date().getFullYear() ? 'numeric' : undefined });
          };
          // Totals in the workspace currency; an invoice in another currency is left out, never added.
          const paid = totalInCurrency(contactInvoices.filter(i => i.status === 'paid'), i => i.amount, i => i.currency, money.currency);
          const outstanding = totalInCurrency(contactInvoices.filter(i => i.status !== 'paid' && i.status !== 'cancelled' && i.status !== 'draft'), i => i.amount, i => i.currency, money.currency);
          const leftOut = excludedNote(paid.excluded + outstanding.excluded);
          return (
            <div className="glass-card rounded-xl overflow-hidden flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3.5 lg:px-5 border-b border-white/[0.06] flex-shrink-0">
                <div className="flex items-center gap-2">
                  <Receipt size={16} aria-hidden="true" className="text-zinc-400" />
                  <h2 className="flex items-center gap-2 text-sm font-semibold text-white">Invoices <span className="text-xs font-normal tabular-nums text-zinc-500">{contactInvoices.length}</span></h2>
                </div>
                <div className="flex items-center gap-4 text-xs">
                  <div>
                    <span className="text-zinc-500">Paid</span>
                    <span className="ml-1.5 font-semibold text-emerald-400">{money.exact(paid.total)}</span>
                  </div>
                  <div>
                    <span className="text-zinc-500">Outstanding</span>
                    <span className="ml-1.5 font-semibold text-white">{money.exact(outstanding.total)}</span>
                  </div>
                </div>
              </div>
              {leftOut && <p className="px-5 pt-3 text-xs text-zinc-500">{leftOut}</p>}
              {/* Invoice cards */}
              <div className="overflow-y-auto p-4 space-y-2" style={{ maxHeight: '250px' }}>
                {contactInvoices.map((invoice) => {
                  const project = getProject(invoice.project_id);
                  return (
                    <div key={invoice.id} className="p-3 rounded-lg border border-white/[0.08] hover:border-white/[0.12] transition-colors">
                      <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center gap-2">
                          <span className={`inline-flex items-center px-2 py-0.5 text-xs font-medium rounded-full ${statusColors[invoice.status] || 'bg-white/[0.06] text-zinc-300'}`}>
                            {invoice.status.charAt(0).toUpperCase() + invoice.status.slice(1)}
                          </span>
                          <span className="text-sm font-semibold text-white">{invoice.invoice_number}</span>
                        </div>
                        <span className="text-sm font-semibold text-white">
                          {money.exact(invoice.amount, invoice.currency)}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 text-xs text-zinc-400">
                        <span>Issued: {fmtDate(invoice.date)}</span>
                        {invoice.due_date && invoice.due_date !== invoice.date && <span>Due: {fmtDate(invoice.due_date)}</span>}
                        {invoice.paid_date && <span className="text-emerald-400">Paid: {fmtDate(invoice.paid_date)}</span>}
                      </div>
                      {project && (
                        <p className="mt-1.5 text-xs text-zinc-500">{project.name}</p>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {/* Linked Projects + Files row */}
        <div className={`card-row ${canReadFiles ? 'lg:grid-cols-2' : ''}`}>
          {/* Linked Projects */}
          <div className="glass-card card-fill rounded-xl overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3.5 lg:px-5 border-b border-white/[0.06] flex-shrink-0">
              <div className="flex items-center gap-2">
                <FolderKanban size={16} aria-hidden="true" className="text-zinc-400" />
                <h2 className="flex items-center gap-2 text-sm font-semibold text-white">
                  Projects <span className="text-xs font-normal tabular-nums text-zinc-500">{linkedProjects.length}</span>
                </h2>
              </div>
              {/* <name> only: a new project would be hidden, so none starts here. */}
              {canManageProjects && !homeOnly && <Button
                size="sm"
                href={`/projects/new?client=${encodeURIComponent(contactId)}`}
                icon={<Plus size={14} />}
              >
                New project
              </Button>}
            </div>

            {linkedProjects.length > 0 ? (
              <div className="card-scroll p-5">
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                  {linkedProjects.map((project) => (
                    <ProjectCard
                      key={project.id}
                      project={project}
                      onEdit={canManageProjects ? handleEditProject : undefined}
                      onDelete={canManageProjects ? handleDeleteProject : undefined}
                    />
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
                <div className="w-10 h-10 rounded-full bg-white/[0.06] flex items-center justify-center mb-3">
                  <FolderKanban size={18} className="text-zinc-500" />
                </div>
                <p className="text-sm font-medium text-zinc-400">No projects linked yet</p>
                <p className="text-xs text-zinc-500 mt-1">Create a project to link it to this contact</p>
              </div>
            )}
          </div>

          {canReadFiles && <FileAttachments entityType="contact" entityId={contactId} />}
        </div>

      </div>

      {canManageContacts && <ContactForm
        isOpen={isEditOpen}
        onClose={() => setIsEditOpen(false)}
        contact={contact}
      />}

      {canManageProjects && <ProjectForm
        isOpen={isProjectFormOpen}
        onClose={handleCloseProjectForm}
        project={editingProject}
      />}

    </div>
  );
}
