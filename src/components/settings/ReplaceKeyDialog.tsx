'use client';

import { useState } from 'react';
import { KeyRound, Loader2 } from 'lucide-react';
import { SecretOnce } from '@/components/agent/ConnectPanel';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Toggle } from '@/components/ui/inputs/Toggle';
import Modal from '@/components/ui/Modal';
import { toast } from '@/components/ui/Toast';
import type { KeyReplacement } from '@/lib/key-replacement';
import { invalidateTables } from '@/lib/query-cache';
import { useApp } from '@/lib/store';
import { formatAgo, formatDay, formatInZone } from '@/lib/time-format';

const formatEnd = (iso: string) => formatInZone(iso, { month: 'short', day: 'numeric', year: 'numeric' });

/**
 * Replace a key: a new secret for the same key, shown once. The old one keeps
 * working until the new one is in use, so nothing stops while it is put in
 * place. A key that leaked is the one exception, and a choice of its own.
 * For an agent's key (on its profile) and your own (Settings > Developers).
 */
export function ReplaceKeyDialog({ apiKey, agentName, onClose, onMakeAnother }: {
  apiKey: { id: string; name: string } | null;
  /** The agent it belongs to; left out for your own key. */
  agentName?: string;
  onClose: () => void;
  /** Makes a second key instead, when the person asked for a new one. */
  onMakeAnother?: () => void;
}) {
  // While it works, and while the new secret shows, only Done closes it.
  const [hold, setHold] = useState(false);
  const close = () => { setHold(false); onClose(); };
  return (
    <Modal isOpen={!!apiKey} onClose={() => { if (!hold) close(); }} title="Replace key" size="md">
      {apiKey && <Flow key={apiKey.id} apiKey={apiKey} agentName={agentName} onClose={close} onHold={setHold} onMakeAnother={onMakeAnother} />}
    </Modal>
  );
}

function Flow({ apiKey, agentName, onClose, onHold, onMakeAnother }: {
  apiKey: { id: string; name: string }; agentName?: string; onClose: () => void; onHold: (hold: boolean) => void; onMakeAnother?: () => void;
}) {
  const { replaceApiKey } = useApp();
  const [leaked, setLeaked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ secret: string; expires_at: string | null; old_stopped: boolean } | null>(null);
  const place = agentName ? `where ${agentName} runs` : 'wherever you use this key';

  const replace = async () => {
    setBusy(true);
    onHold(true);
    setError(null);
    try {
      setMade(await replaceApiKey(apiKey.id, leaked));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not replace the key.');
      onHold(false);
    } finally {
      setBusy(false);
    }
  };

  if (made) {
    return (
      <div className="space-y-4">
        <SecretOnce
          secret={{ secret: made.secret }}
          heading="Copy the new key now. You won’t see it again."
          hint={`Put it ${place}. ${made.old_stopped ? 'The old key has stopped.' : 'The old key keeps working until you do.'}${made.expires_at ? ` The new one expires ${formatEnd(made.expires_at)}.` : ''}`}
        />
        <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-300">
        You get a new key to put {place}. It keeps the same name and access.{' '}
        {leaked ? `The old one stops right away, so anything using it stops until you put the new one in.` : 'The old one keeps working until the new one is in use, so nothing stops.'}
      </p>
      <div className="flex items-center justify-between gap-4 rounded-xl bg-white/[0.04] px-4 py-3">
        <div className="min-w-0">
          <p id="replace-key-leaked" className="text-sm font-medium text-white">Stop the old key now</p>
          <p id="replace-key-leaked-why" className="mt-0.5 text-xs text-zinc-400">Only if someone else may have it.</p>
        </div>
        <Toggle checked={leaked} onChange={setLeaked} disabled={busy} aria-labelledby="replace-key-leaked" aria-describedby="replace-key-leaked-why" />
      </div>
      {error && <p role="alert" className="rounded-lg bg-red-500/[0.12] px-3 py-2 text-sm text-red-300">{error}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        {onMakeAnother && <Button variant="ghost" className="mr-auto" onClick={onMakeAnother} disabled={busy}>Make a second key instead</Button>}
        <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button onClick={() => { void replace(); }} disabled={busy}
          icon={busy ? <Loader2 size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <KeyRound size={15} aria-hidden="true" />}>
          {busy ? 'Replacing' : 'Replace key'}
        </Button>
      </div>
    </div>
  );
}

/** Under a key that is being replaced: where that stands, and the one thing to do about it. Nothing for any other key. */
export function KeyReplacementLine({ keyId, replacement, ended = false, canFinish }: {
  keyId: string; replacement: KeyReplacement | null | undefined;
  /** The key ran out while its new secret waited, which still works once used. */
  ended?: boolean;
  canFinish: boolean;
}) {
  const { finishKeyReplace } = useApp();
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  if (!replacement) return null;
  const { waiting, old } = replacement;

  const finish = async (keep: 'new' | 'old') => {
    setBusy(true);
    try {
      await finishKeyReplace(keyId, keep);
      invalidateTables(['api_keys']);
      toast('success', keep === 'new' ? 'The old key has stopped' : 'Replacement cancelled');
    } catch (failure) {
      toast('error', failure instanceof Error ? failure.message : 'Could not change the key');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
      <p className="min-w-0 text-zinc-300">
        {waiting
          ? `New key made ${formatDay(waiting.since)}, not used yet. ${ended ? 'The old one has ended.' : 'The old one works until it is.'}`
          : `The new key is in use. The old one still works${old?.last_used_at ? `, last used ${formatAgo(old.last_used_at, { midSentence: true })}` : ''}. It stops by ${formatDay(old!.ends_at)}.`}
      </p>
      {canFinish && (
        <span className="-ml-2.5 flex-shrink-0">
          {waiting
            ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void finish('old'); }}>Cancel replacement</Button>
            : <Button size="sm" variant="ghost" disabled={busy} onClick={() => setStopping(true)}>Stop it now</Button>}
        </span>
      )}
      <ConfirmDialog
        isOpen={stopping}
        onClose={() => setStopping(false)}
        onConfirm={() => { setStopping(false); void finish('new'); }}
        title="Stop the old key?"
        message="Anything still using it stops at once. The new key is not affected."
        confirmLabel="Stop the old key"
        variant="danger"
      />
    </div>
  );
}
