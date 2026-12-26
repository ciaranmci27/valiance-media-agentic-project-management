'use client';

import { useState } from 'react';
import { Copy, KeyRound, Loader2, Lock, RefreshCw } from 'lucide-react';
import { RailCard } from '@/components/projects/TabLayout';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { toast } from '@/components/ui/Toast';
import { loadRead } from '@/lib/query-cache';
import { encryptionStatusRead } from '@/lib/reads';
import { copyText } from '@/lib/task-copy';

const CODE = 'rounded bg-white/[0.06] px-1.5 py-0.5 font-mono text-xs text-zinc-300';

/** Shown until the app has the key it encrypts with: makes one, says where it goes, then checks it. */
export function KeySetup() {
  const [made, setMade] = useState('');
  const [busy, setBusy] = useState<'make' | 'check' | null>(null);

  const make = async () => {
    setBusy('make');
    try {
      const res = await fetch('/api/encryption/generate-key', { method: 'POST' });
      const data = await res.json();
      if (!res.ok || typeof data.key !== 'string' || !data.key) throw new Error();
      setMade(data.key);
    } catch {
      toast('error', 'Could not make a key. Try again.');
    } finally {
      setBusy(null);
    }
  };
  const check = async () => {
    setBusy('check');
    try {
      if (await loadRead(encryptionStatusRead, { force: true })) toast('success', 'Encryption is on');
      else toast('error', 'APP_ENCRYPTION_KEY is not there yet. Redeploy or restart the app after adding it, then check again.');
    } catch {
      toast('error', 'Could not check the setup. Try again.');
    } finally {
      setBusy(null);
    }
  };
  const spinner = <Loader2 size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />;

  return (
    <RailCard title="Set up encryption" icon={<Lock size={16} className="text-zinc-400" aria-hidden="true" />}>
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-zinc-300">
          Keys are stored encrypted. Generate the app&apos;s encryption key and add it in your host as{' '}
          <code className={CODE}>APP_ENCRYPTION_KEY</code>. Keep it safe: without it, saved passwords and keys can&apos;t be recovered.
        </p>
        {!made ? (
          <Button onClick={() => void make()} disabled={busy !== null} icon={busy === 'make' ? spinner : <KeyRound size={14} aria-hidden="true" />}>
            Generate encryption key
          </Button>
        ) : (
          <>
            <div className="flex items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.03] py-1.5 pl-3 pr-1.5">
              <code className="min-w-0 flex-1 select-all break-all font-mono text-xs leading-relaxed text-zinc-300">APP_ENCRYPTION_KEY={made}</code>
              <IconButton icon={<Copy />} label="Copy" size="sm" onClick={() => void copyText(`APP_ENCRYPTION_KEY=${made}`, 'Encryption key')} />
            </div>
            <ol className="list-inside list-decimal space-y-1 text-sm text-zinc-400">
              <li>Copy the line above</li>
              <li>Add it to your host&apos;s Production environment variables, or to <code className={CODE}>.env.local</code> on your own computer</li>
              <li>Redeploy, or restart the app</li>
            </ol>
            <Button onClick={() => void check()} disabled={busy !== null} icon={busy === 'check' ? spinner : <RefreshCw size={14} aria-hidden="true" />}>
              Check setup
            </Button>
          </>
        )}
      </div>
    </RailCard>
  );
}
