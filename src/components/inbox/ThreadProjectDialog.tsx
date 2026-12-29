'use client';

import { useMemo, useState } from 'react';
import { Check, FolderInput, Globe, UserPlus, X } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission } from '@/lib/access-control';
import Modal, { ModalAdvanced } from '@/components/ui/Modal';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { MultiSelect } from '@/components/ui/inputs/MultiSelect';
import { Select } from '@/components/ui/inputs/Select';
import { IconButton } from '@/components/ui/IconButton';
import { toast } from '@/components/ui/Toast';
import { inboxClient } from '@/lib/communications/inbox-client';
import { CANDIDATE_REASON_LABELS, isAgentChoice, type InboxThreadDetail, type ThreadProject } from '@/lib/communications/inbox-types';
import { OTHER_PROJECT } from './inbox-badges';

interface ThreadProjectDialogProps {
  isOpen: boolean;
  onClose: () => void;
  detail: InboxThreadDetail;
  agentName: string;
  /** Keeps a project the agent picked. */
  onKeep: (project: ThreadProject) => void;
  onRemove: (project: ThreadProject) => void;
  /** Brings the tasks the agent made from it along to a project; left out for someone who may not move them. */
  onMoveTasks?: (project: { id: string; name: string }) => void;
  /** Called with the project added, so the agent's tasks can be offered to follow. */
  onSaved: (project: { id: string; name: string }) => void | Promise<void>;
}

/**
 * Every project a conversation is on (a meeting or a teammate's email can
 * touch several), and another one beside them. The picker by the subject
 * changes the first; this keeps, removes and adds. Adding one can remember
 * the sender (they become a contact on the chosen projects) or their domain
 * (a client domain on the chosen projects), so future mail maps on arrival.
 * Only people do this: agents can suggest a project but never create a
 * mapping.
 */
export function ThreadProjectDialog({ isOpen, onClose, detail, agentName, onKeep, onRemove, onMoveTasks, onSaved }: ThreadProjectDialogProps) {
  const { projects, visibleProjects } = useApp();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const client = useMemo(() => inboxClient(isDemoMode), [isDemoMode]);
  const canRememberSender = hasPermission(access, 'contacts.manage');
  const canRememberDomain = hasPermission(access, 'contacts.manage') || hasPermission(access, 'inbound_email.manage');

  const [projectId, setProjectId] = useState('');
  const [senderAddress, setSenderAddress] = useState('');
  const [rememberSender, setRememberSender] = useState(false);
  const [senderProjects, setSenderProjects] = useState<string[]>([]);
  const [rememberDomain, setRememberDomain] = useState(false);
  const [domainProjects, setDomainProjects] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  // Candidates without a name are in projects this member cannot open: shown, never chosen.
  const reachable = (id: string) => projects.some((p) => p.id === id);
  const filed = new Set(detail.projects.map((p) => p.id));

  /** What its sender points to and it is not on yet. */
  const matched = detail.candidates.filter((candidate) => !filed.has(candidate.project_id));

  // Start fresh when the dialog opens or the thread changes, never when the
  // thread merely refreshes: a realtime ping must not wipe a choice mid-edit.
  // Only people are remembered: a note taker, a notification or a newsletter
  // writes for every client, so mapping it would file all of its mail on one project.
  const machineSenders = new Set(detail.messages
    .filter((message) => message.sorting && message.sorting.kind !== 'person' && message.sorting.kind !== 'team')
    .map((message) => (message.original_sender ?? message.from)?.address?.toLowerCase())
    .filter((address): address is string => !!address));
  const rememberable = detail.senders.filter((s) => !machineSenders.has(s.address.toLowerCase()));
  const formKey = isOpen ? detail.id : null;
  const [preparedFor, setPreparedFor] = useState<string | null>(null);
  if (formKey !== preparedFor) {
    setPreparedFor(formKey);
    if (formKey) {
      const initial = detail.candidates.find((c) => c.name !== null && reachable(c.project_id) && !filed.has(c.project_id))?.project_id || '';
      setProjectId(initial);
      setSenderAddress(rememberable[0]?.address ?? '');
      setRememberSender(false);
      setRememberDomain(false);
      setSenderProjects(initial ? [initial] : []);
      setDomainProjects(initial ? [initial] : []);
    }
  }

  const projectName = (id: string) => projects.find((p) => p.id === id)?.name ?? detail.candidates.find((c) => c.project_id === id)?.name ?? OTHER_PROJECT;
  const projectOptions = visibleProjects
    .filter((p) => p.status !== 'archived' || p.id === projectId)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((p) => ({ value: p.id, label: p.name }));
  // The project picker leaves out what the thread is already filed on; the remember lists keep every project.
  const addOptions = projectOptions.filter((option) => !filed.has(option.value));
  const sender = rememberable.find((s) => s.address === senderAddress) ?? null;

  // The chosen project follows into the remember lists until they are edited.
  const chooseProject = (id: string) => {
    setProjectId(id);
    setSenderProjects((current) => (current.length <= 1 ? [id] : current));
    setDomainProjects((current) => (current.length <= 1 ? [id] : current));
  };

  const save = async () => {
    if (saving) return;
    if (!projectId) {
      toast('error', 'Choose a project');
      return;
    }
    if (rememberSender && senderProjects.length === 0) {
      toast('error', 'Choose at least one project to remember the sender for');
      return;
    }
    if (rememberDomain && domainProjects.length === 0) {
      toast('error', 'Choose at least one project to remember the domain for');
      return;
    }
    setSaving(true);
    try {
      const result = await client.addProject(detail.id, {
        project_id: projectId,
        remember_sender: rememberSender && sender ? { address: sender.address, project_ids: senderProjects } : null,
        remember_domain: rememberDomain && sender && !sender.domain_is_public ? { domain: sender.domain, project_ids: domainProjects } : null,
      });
      const parts = [filed.size ? `Added ${result.project.name}` : `Project set to ${result.project.name}`];
      if (result.remembered_sender) parts.push(result.remembered_sender.created_contact ? 'sender added as a contact' : 'sender remembered');
      if (result.remembered_domain) parts.push(`${result.remembered_domain.domain} remembered`);
      toast('success', parts.join(', '));
      await onSaved({ id: result.project.id, name: result.project.name });
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Could not add the project');
    } finally {
      setSaving(false);
    }
  };

  const adding = filed.size > 0;

  return (
    <Modal isOpen={isOpen} onClose={onClose} preventDismiss={saving} title={adding ? 'Manage projects' : 'Set project'}
      size="lg"
      primaryAction={{ label: adding ? 'Add project' : 'Set project', onClick: () => void save(), disabled: !projectId, busy: saving }}
    >
      <div className="space-y-5" inert={saving} aria-busy={saving}>
        {adding && (
          <ul className="divide-y divide-white/[0.06] rounded-xl border border-white/[0.07]" aria-label="Projects it is on">
            {detail.projects.map((project) => {
              const name = project.name || OTHER_PROJECT;
              const agentChoice = isAgentChoice(project.source);
              return (
                <li key={project.id} className="flex min-h-11 items-center gap-2 py-1 pl-3 pr-1.5">
                  <span className="h-2 w-2 flex-shrink-0 rounded-full bg-zinc-500" style={{ backgroundColor: projects.find((p) => p.id === project.id)?.color }} aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-zinc-100">{name}</span>
                    {agentChoice && <span className="block text-xs text-zinc-400">{agentName} picked it</span>}
                  </span>
                  {agentChoice && <IconButton icon={<Check />} label={`Keep ${name}`} onClick={() => onKeep(project)} />}
                  {onMoveTasks && reachable(project.id) && <IconButton icon={<FolderInput />} label={`Move ${agentName}\u2019s tasks to ${name}`} onClick={() => onMoveTasks({ id: project.id, name })} />}
                  <IconButton icon={<X />} label={`Remove ${name}`} onClick={() => onRemove(project)} />
                </li>
              );
            })}
          </ul>
        )}
        <div className="space-y-2">
          <Select
            label={adding ? 'Add a project' : 'Project'}
            visibleLabel={adding ? 'Add a project' : 'Project'}
            value={projectId}
            onChange={chooseProject}
            options={addOptions}
            searchable
            placeholder="Choose a project"
          />
          {matched.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-zinc-400">Mapping matched:</span>
              {matched.map((candidate) => (
                candidate.name !== null && reachable(candidate.project_id) ? (
                  <button
                    key={candidate.project_id}
                    type="button"
                    onClick={() => chooseProject(candidate.project_id)}
                    aria-pressed={projectId === candidate.project_id}
                    className={`rounded-full px-2.5 py-1 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
                      projectId === candidate.project_id ? 'bg-brand-500/15 text-brand-300' : 'bg-white/[0.05] text-zinc-300 hover:bg-white/[0.08]'
                    }`}
                  >
                    {candidate.name}
                    <span className="sr-only"> (matched by {candidate.reasons.map((reason) => CANDIDATE_REASON_LABELS[reason] ?? reason).join(' and ')})</span>
                  </button>
                ) : (
                  <span key={candidate.project_id} className="rounded-full border border-dashed border-white/[0.16] px-2.5 py-1 text-xs text-zinc-400">
                    {OTHER_PROJECT}
                    <span className="sr-only"> (matched, but you cannot open that project)</span>
                  </span>
                )
              ))}
            </div>
          )}
        </div>

        <ModalAdvanced label="Remember for future mail" defaultOpen={rememberSender || rememberDomain}>
        {detail.senders.length === 0 ? (
          <p className="rounded-lg bg-white/[0.03] px-3 py-2.5 text-xs text-zinc-400">
            Every sender here is a teammate or an inbox, so there is no client address to remember.
          </p>
        ) : rememberable.length === 0 ? (
          <p className="rounded-lg bg-white/[0.03] px-3 py-2.5 text-xs text-zinc-400">
            {detail.senders[0].name || detail.senders[0].address} sends automatic mail for every client, so it is never remembered for one project.
            The project is added here only.
          </p>
        ) : (
          <div className="space-y-4 rounded-lg border border-white/[0.08] bg-white/[0.02] p-4">
            <p className="text-xs text-zinc-400">Mail from this sender then maps to a project on arrival.</p>
            {rememberable.length > 1 && (
              <Select
                label="Sender"
                value={senderAddress}
                onChange={setSenderAddress}
                options={rememberable.map((s) => ({ value: s.address, label: s.name ? `${s.name} <${s.address}>` : s.address }))}
              />
            )}

            {sender && (
              <>
                <div className="space-y-2">
                  <Checkbox
                    checked={rememberSender}
                    onChange={setRememberSender}
                    disabled={!canRememberSender}
                    label={<span className="inline-flex items-center gap-1.5 text-sm text-zinc-200"><UserPlus size={13} aria-hidden="true" />Remember {sender.address}</span>}
                    description={
                      !canRememberSender
                        ? 'You need permission to manage contacts.'
                        : sender.contact_ids.length
                          ? 'They are already a contact; they are added to the projects below.'
                          : `${sender.name || 'They'} will be added as a contact on the projects below.`
                    }
                  />
                  {sender.mapped_project_ids.length > 0 && (
                    <p className="pl-7 text-xs text-zinc-400">Already maps to {sender.mapped_project_ids.map(projectName).join(', ')}.</p>
                  )}
                  {rememberSender && (
                    <div className="pl-7">
                      <MultiSelect label="Projects for this sender" options={projectOptions} value={senderProjects} onChange={setSenderProjects} searchable />
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <Checkbox
                    checked={rememberDomain && !sender.domain_is_public}
                    onChange={setRememberDomain}
                    disabled={!canRememberDomain || sender.domain_is_public}
                    label={<span className="inline-flex items-center gap-1.5 text-sm text-zinc-200"><Globe size={13} aria-hidden="true" />Remember everyone at @{sender.domain}</span>}
                    description={
                      sender.domain_is_public
                        ? `${sender.domain} is a public email service, so only the exact address can be remembered.`
                        : !canRememberDomain
                          ? 'You need permission to manage contacts or inboxes.'
                          : 'Any address at this domain maps to the projects below.'
                    }
                  />
                  {sender.domain_project_ids.length > 0 && (
                    <p className="pl-7 text-xs text-zinc-400">@{sender.domain} already maps to {sender.domain_project_ids.map(projectName).join(', ')}.</p>
                  )}
                  {rememberDomain && !sender.domain_is_public && (
                    <div className="pl-7">
                      <MultiSelect label="Projects for this domain" options={projectOptions} value={domainProjects} onChange={setDomainProjects} searchable />
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}
        </ModalAdvanced>
      </div>
    </Modal>
  );
}
