'use client';

import { useSyncExternalStore } from 'react';
import Link from 'next/link';
import { BookOpen } from 'lucide-react';
import { CONNECT_HREF } from '@/lib/ai-home';
import { canConnectTools } from '@/lib/connect-ai';
import { useAuth } from '@/lib/auth-context';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { CopyButton } from '@/components/agent/ConnectPanel';
import { Button } from '@/components/ui/Button';
import { buildConnectInfo } from '@/lib/agent-connect';

const noSubscribe = () => () => {};

/**
 * Settings > Developers > API addresses: what code or an agent calls with an
 * API key, and the docs. People connecting Claude, ChatGPT or another AI
 * tool of their own are pointed to Settings > Connect.
 */
export function DeveloperDocsSection() {
  const { access } = useAuth();
  // This tab's address: the server renders nothing for it, the browser fills it in.
  const origin = useSyncExternalStore(noSubscribe, () => window.location.origin, () => '');
  const info = origin ? buildConnectInfo(origin) : null;

  return (
    <section id="developer-docs" className="glass-card scroll-mt-6 rounded-xl p-4 lg:p-5" aria-labelledby="developer-docs-heading">
      <SettingsSectionHeader
        icon={BookOpen}
        title="API addresses"
        headingId="developer-docs-heading"
        description={<>For code and agents that use an API key.{canConnectTools(access) && <> To connect Claude, ChatGPT or another AI tool of your own, use <Link href={CONNECT_HREF} className="rounded font-medium text-brand-300 underline underline-offset-2 hover:decoration-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">Connect</Link>. It needs no key.</>}</>}
        action={<Button href="/api/docs" size="sm" variant="secondary">API docs</Button>}
      />

      <ul className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08]">
        <Address label="MCP server" value={info?.mcp_url ?? ''} what="MCP server URL" />
        <Address label="REST API" value={info?.api_base ?? ''} what="REST API URL" />
      </ul>
    </section>
  );
}

function Address({ label, value, what }: { label: string; value: string; what: string }) {
  return (
    <li className="flex flex-col gap-1.5 px-4 py-3 sm:flex-row sm:items-center sm:gap-4">
      <span className="w-24 flex-shrink-0 text-xs text-zinc-400">{label}</span>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <code className="min-w-0 flex-1 break-all font-mono text-xs text-zinc-200">{value || 'Loading'}</code>
        <div className="flex-shrink-0">
          <CopyButton text={value} what={what} />
        </div>
      </div>
    </li>
  );
}
