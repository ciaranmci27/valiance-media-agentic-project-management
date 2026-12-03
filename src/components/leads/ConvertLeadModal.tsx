'use client';

import { useState, useEffect, useRef } from 'react';
import { Lead } from '@/lib/types';
import { useApp } from '@/lib/store';
import Modal, { ModalAdvanced } from '@/components/ui/Modal';
import { Input } from '@/components/ui/Input';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { useBrand } from '@/lib/brand/context';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { toast } from '@/components/ui/Toast';
import { workspaceApi } from '@/lib/agent-workspace';
import { invalidateTables } from '@/lib/query-cache';
import type { LeadHomeItems, LeadHomeMoveResult } from '@/lib/api/lead-home-items';

/** Work the lead had on the home project, offered to the new project once it exists. */
interface MoveOffer {
  projectId: string;
  projectName: string;
  homeName: string;
  tasks: number;
  reminders: number;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

const OTHER_COLORS = ['#8B5CF6', '#EC4899', '#EF4444', '#F59E0B', '#10B981', '#06B6D4', '#3B82F6'];

interface ConvertLeadModalProps {
  isOpen: boolean;
  onClose: () => void;
  lead: Lead | null;
}

export function ConvertLeadModal({ isOpen, onClose, lead }: ConvertLeadModalProps) {
  const { convertLead, updateLead, homeOnly } = useApp();
  const brand = useBrand();
  // The brand color first; a brand color that matches another swatch shows once.
  const projectColors = [...new Set([brand.colors.brand[500], ...OTHER_COLORS])];

  const [projectName, setProjectName] = useState('');
  const [projectColor, setProjectColor] = useState(projectColors[0]);
  const [projectDescription, setProjectDescription] = useState('');
  const [offer, setOffer] = useState<MoveOffer | null>(null);
  // While the conversion saves, the lead changes under the open modal: the
  // form keeps what was typed and the action stays off, so it runs once.
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  // A conversion that failed: the modal stays open with the reason, ready to try again.
  const [error, setError] = useState<string | null>(null);

  // The form fills when the modal opens for a lead, not on every change to the
  // lead object: a save or its rollback replaces that object, and the typed
  // name and the failure reason must survive it.
  const filledFor = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen || !lead) {
      filledFor.current = null;
      return;
    }
    if (filledFor.current === lead.id || submittingRef.current) return;
    filledFor.current = lead.id;
    setProjectName(lead.company || lead.name || '');
    setProjectColor(brand.colors.brand[500]);
    setProjectDescription('');
    setError(null);
  }, [lead, isOpen, brand.colors.brand]);

  // Once the project exists, the lead's follow-ups on the home project can move with it.
  const offerMove = async (leadId: string, projectId: string, name: string) => {
    try {
      const items = await workspaceApi<LeadHomeItems>(`/api/workspace/leads/${leadId}/home-items`);
      if (items.home_project && (items.tasks.length || items.reminders.length)) {
        setOffer({ projectId, projectName: name, homeName: items.home_project.name, tasks: items.tasks.length, reminders: items.reminders.length });
        return;
      }
    } catch {
      // Nothing to offer when it cannot be read: the work stays where it is.
    }
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lead || !projectName.trim() || submittingRef.current) return;

    const name = projectName.trim();
    const leadId = lead.id;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const projectId = await convertLead(leadId, name, projectColor, projectDescription.trim());
      // <name> only: the new project is hidden, so the lead's work stays on
      // the home project, where people see it; no move is offered.
      if (projectId && !homeOnly) await offerMove(leadId, projectId, name);
      else onClose();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Try again.');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const moveItems = async () => {
    if (!lead || !offer) return;
    const { projectId, projectName: name } = offer;
    setOffer(null);
    onClose();
    try {
      const result = await workspaceApi<LeadHomeMoveResult>(`/api/workspace/leads/${lead.id}/home-items`, { method: 'POST', body: { project_id: projectId } });
      invalidateTables(['tasks', 'reminders', 'projects']);
      const moved = [result.moved_tasks.length ? count(result.moved_tasks.length, 'task') : null, result.moved_reminders.length ? count(result.moved_reminders.length, 'reminder') : null].filter(Boolean).join(' and ');
      const stayed = [...result.skipped, ...result.skipped_reminders];
      const stayedCount = [result.skipped.length ? count(result.skipped.length, 'task') : null, result.skipped_reminders.length ? count(result.skipped_reminders.length, 'reminder') : null].filter(Boolean).join(' and ');
      if (stayed.length) toast('error', `${moved ? `Moved ${moved} to ${name}. ` : ''}${stayedCount} stayed: ${stayed[0].reason}`);
      else toast('success', `Moved ${moved || 'nothing'} to ${name}`);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not move them. Try again.');
    }
  };

  const handleSkip = () => {
    if (!lead) return;
    updateLead(lead.id, { status: 'won' });
    onClose();
  };

  if (!lead) return null;

  const offerParts = offer ? [offer.tasks ? count(offer.tasks, 'open task') : null, offer.reminders ? count(offer.reminders, 'reminder') : null].filter(Boolean).join(' and ') : '';

  return (
    <>
    <ConfirmDialog
      isOpen={!!offer}
      onClose={() => { setOffer(null); onClose(); }}
      onConfirm={() => void moveItems()}
      title={offer ? `Move this lead's work to ${offer.projectName}?` : ''}
      message={offer ? `${offerParts} from this lead ${offer.tasks + offer.reminders === 1 ? 'is' : 'are'} on ${offer.homeName}. Move ${offer.tasks + offer.reminders === 1 ? 'it' : 'them'} to ${offer.projectName}, or keep ${offer.tasks + offer.reminders === 1 ? 'it' : 'them'} on ${offer.homeName}.` : ''}
      confirmLabel="Move"
      variant="default"
    />
    <Modal
      isOpen={isOpen && !offer}
      onClose={() => { if (!submittingRef.current) onClose(); }}
      title="Convert to project"
      size="lg"
      primaryAction={{ label: 'Create project', form: 'convert-lead-form', disabled: !projectName.trim(), busy: submitting }}
    >
      <form id="convert-lead-form" onSubmit={handleSubmit} className="space-y-4">
        {error && <p role="alert" className="rounded-lg bg-red-500/15 px-3 py-2 text-sm text-red-300">Could not convert the lead: {error}</p>}
        <Input
          label="Project name"
          value={projectName}
          onChange={(e) => setProjectName(e.target.value)}
          placeholder="Project name"
          required
        />

        <ModalAdvanced label="Color and description">
        <div className="space-y-1.5">
          <label className="block text-sm font-medium text-zinc-300">Project color</label>
          <div className="flex gap-2">
            {projectColors.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setProjectColor(c)}
                className={`w-8 h-8 rounded-lg transition-all ${
                  projectColor === c ? 'ring-2 ring-offset-2 ring-brand-500 scale-110' : 'hover:scale-105'
                }`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        </div>

        <Textarea
          label="Project description"
          value={projectDescription}
          onChange={setProjectDescription}
          placeholder="Describe the project"
          rows={3}
        />

        </ModalAdvanced>

        {homeOnly && (
          <p className="text-xs text-zinc-400">
            The new project stays hidden while the workspace is set to {homeOnly.name} only. The lead&apos;s work stays on {homeOnly.name}.
          </p>
        )}

        <p className="text-xs text-zinc-400">
          No project needed?{' '}
          <button type="button" onClick={handleSkip} disabled={submitting} className="rounded font-medium text-brand-300 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500">
            Mark it won
          </button>
        </p>
      </form>
    </Modal>
    </>
  );
}
