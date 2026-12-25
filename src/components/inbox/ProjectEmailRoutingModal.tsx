'use client';

import { useId } from 'react';
import Modal from '@/components/ui/Modal';
import { ClientEmailAddresses } from '@/components/projects/ClientEmailAddresses';
import { ClientEmailDomains } from '@/components/projects/ClientEmailDomains';

interface ProjectEmailRoutingModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
}

/** How mail finds this project: who it is sent from (the client's people and domains). */
export function ProjectEmailRoutingModal({ isOpen, onClose, projectId }: ProjectEmailRoutingModalProps) {
  const headingId = useId();
  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Mail routing" size="lg">
      <section aria-labelledby={headingId} className="space-y-4">
        <h3 id={headingId} className="text-xs font-medium text-zinc-400">Sent from</h3>
        <ClientEmailAddresses isOpen={isOpen} projectId={projectId} />
        <ClientEmailDomains isOpen={isOpen} projectId={projectId} />
      </section>
    </Modal>
  );
}
