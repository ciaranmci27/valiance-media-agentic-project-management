'use client';

import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { SecretOnce } from '@/components/agent/ConnectPanel';
import Modal from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { StepFooter, StepPanel, Stepper, type FlowStep } from '@/components/ui/Stepper';
import { toast } from '@/components/ui/Toast';
import { HOST_KEY_EXPIRES_IN_DAYS, HOST_SCOPE, makeHostKey, type MadeHostKey } from '@/lib/host-keys-ui';
import { useApp } from '@/lib/store';
import { HostAgentsChecklist } from './HostAgentsChecklist';
import { saveHostAgents } from './HostAgentsModal';

const STEPS: readonly FlowStep[] = [
  { key: 'agents', label: 'Agents it runs' },
  { key: 'key', label: 'Copy key' },
];

/**
 * Set up an AI server for company agents, as New key is set up: tick the agents it runs
 * (none is fine), then Make key makes one key that carries only agents.host
 * (it never expires: HOST_KEY_EXPIRES_IN_DAYS) and binds them. The secret
 * shows once on the last step, and only Done closes it: Escape, the X and a
 * click outside are held while the key is being made and while it shows. A
 * bind that fails keeps the secret on screen and says to tick agents later.
 */
export function AgentServerDialog({ isOpen, onClose, title, keyName }: { isOpen: boolean; onClose: () => void; title: string; keyName: string }) {
  const [holdOpen, setHoldOpen] = useState(false);
  const close = () => {
    setHoldOpen(false);
    onClose();
  };
  return (
    <Modal isOpen={isOpen} onClose={() => { if (!holdOpen) close(); }} title={title} size="lg">
      {isOpen && <AgentServerFlow keyName={keyName} onClose={close} onHoldOpen={setHoldOpen} />}
    </Modal>
  );
}

function AgentServerFlow({ keyName, onClose, onHoldOpen }: { keyName: string; onClose: () => void; onHoldOpen: (hold: boolean) => void }) {
  const { createApiKey } = useApp();
  const [ticked, setTicked] = useState<string[]>([]);
  const [allAssistants, setAllAssistants] = useState(false);
  const [making, setMaking] = useState(false);
  const [made, setMade] = useState<MadeHostKey | null>(null);

  const make = async () => {
    setMaking(true);
    onHoldOpen(true);
    let result: MadeHostKey | null = null;
    try {
      // The store says in a toast why a key was not made; the step stays for another try.
      result = await makeHostKey(ticked, {
        create: () => createApiKey(keyName, [HOST_SCOPE], HOST_KEY_EXPIRES_IN_DAYS),
        bind: saveHostAgents,
      }, allAssistants);
      setMade(result);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not make the key. Try again.');
    } finally {
      setMaking(false);
      // Held open while the secret shows; let go if nothing was made.
      if (!result) onHoldOpen(false);
    }
  };

  return (
    <div className="space-y-6">
      <Stepper steps={STEPS} current={made ? 1 : 0} reached={made ? 1 : 0} label="AI server setup progress" />

      {!made && (
        <StepPanel stepKey="server-agents" title="Tick the agents it runs"
          description="The server hears their work and hands it to their workers. It never replies, reads messages or acts for anyone. You can change this later.">
          <HostAgentsChecklist selected={ticked} onChange={setTicked} disabled={making} allAssistants={allAssistants} onAllAssistants={setAllAssistants} />
          <StepFooter onNext={() => void make()} nextLabel="Make key" busy={making} busyLabel="Making the key" />
        </StepPanel>
      )}

      {made && (
        <StepPanel stepKey="server-key" title={`${made.name} is ready`}
          description="Give it to your AI server as its API key. It never expires; revoke it here if the computer is lost.">
          {made.bindError && (
            <div role="alert" className="mb-4 flex items-start gap-2.5 rounded-lg bg-amber-500/[0.10] px-4 py-3 text-sm text-zinc-100">
              <AlertTriangle size={15} className="mt-0.5 flex-shrink-0 text-amber-300" aria-hidden="true" />
              <p className="min-w-0">Key made. Tick agents later with Edit agents.</p>
            </div>
          )}
          <SecretOnce
            secret={{ secret: made.secret }}
            heading="Copy the server's key now. It is not shown again."
            what="Server key"
            copyLabel="Copy key"
            hint="Only its first few characters are kept. Lost it? Set up another server key and revoke this one."
          />
          <div className="mt-6 flex justify-end">
            <Button onClick={onClose}>Done</Button>
          </div>
        </StepPanel>
      )}
    </div>
  );
}
