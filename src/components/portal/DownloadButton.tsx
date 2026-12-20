'use client';

import { useState } from 'react';
import { Download, Loader2, RefreshCw } from 'lucide-react';
import { Tooltip } from '@/components/ui/Tooltip';
import { toast } from '@/components/ui/Toast';

export function DownloadButton({ name, download }: { name: string; download: () => Promise<void> }) {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const label = state === 'failed' ? 'Retry download' : state === 'busy' ? 'Downloading' : 'Download';
  const Icon = state === 'failed' ? RefreshCw : state === 'busy' ? Loader2 : Download;

  async function start() {
    if (state === 'busy') return;
    setState('busy');
    try {
      await download();
      setState('idle');
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      setState('failed');
      toast('error', `Could not download ${name}. Try again.`);
    }
  }

  return (
    <Tooltip content={label}>
      <button type="button" onClick={start} disabled={state === 'busy'} aria-label={`${label} ${name}`} className="vm-icon-btn">
        <Icon size={16} className={state === 'busy' ? 'animate-spin' : ''} aria-hidden="true" />
      </button>
    </Tooltip>
  );
}
