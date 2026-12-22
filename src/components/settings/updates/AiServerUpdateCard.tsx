'use client';

import { useEffect } from 'react';
import { Server } from 'lucide-react';
import { useAuth } from '@/lib/auth-context';
import { isModuleEnabled } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { aiServerRead } from '@/lib/reads';
import { ServerUpdateLine } from '@/components/ai/AiServerUpdates';
import { Button } from '@/components/ui/Button';
import { Bone } from '@/components/ui/Skeleton';
import { SettingsSectionHeader } from '../SettingsSectionHeader';

export function useServerUpdates(live: boolean) {
  const { access } = useAuth();
  const enabled = live && access?.role === 'owner' && access.status === 'active' && isModuleEnabled(access, 'agents');
  const read = useRead(enabled ? aiServerRead : null);
  const { data, reload } = read;
  const connected = enabled && !!data?.keys.length;
  useEffect(() => {
    if (!connected) return;
    const refresh = () => { if (!document.hidden) reload(); };
    const timer = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [connected, reload]);
  return enabled ? read : null;
}

export function AiServerUpdateCard({ server }: { server: ReturnType<typeof useServerUpdates> }) {
  if (!server) return null;
  const { data, loading, failed, refreshFailed, revalidating, reload } = server;
  if (!loading && !failed && !refreshFailed && !data?.keys.length) return null;
  return (
    <section id="updates-ai-server" className="glass-card scroll-mt-6 rounded-xl p-4 lg:p-5" aria-labelledby="updates-ai-server-heading">
      <SettingsSectionHeader icon={Server} title="AI server updates" headingId="updates-ai-server-heading"
        description="Linked servers follow the PM version that goes live. Preparing an update leaves them running as they are."
        action={<Button size="sm" variant="secondary" onClick={reload} disabled={loading || revalidating}>
          {revalidating || loading ? 'Checking' : failed || refreshFailed ? 'Try again' : 'Check again'}
        </Button>} />
      {failed || refreshFailed ? <p role="alert" className="text-sm text-zinc-300">Could not check AI server updates. You can still update PM.</p>
        : !data ? <Bone className="h-10 w-full" />
        : <div className="divide-y divide-white/[0.06]">
          {data.keys.map(connection => <div key={connection.id} className="py-3 first:pt-0 last:pb-0">
            <ServerUpdateLine view={data} connection={connection} />
          </div>)}
        </div>}
    </section>
  );
}
