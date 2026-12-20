'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ICONS } from '@/lib/icons';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { Button } from '@/components/ui/Button';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { Toggle } from '@/components/ui/inputs/Toggle';
import { toast } from '@/components/ui/Toast';
import { workspaceApi } from '@/lib/agent-workspace';
import { useDemo } from '@/lib/demo-context';
import { invalidateTables, setReadData, useRead } from '@/lib/query-cache';
import { assistantSettingsRead, assistantSettingsReadFor } from '@/lib/reads';
import { ASSISTANT_DEFAULT_LABEL, ASSISTANT_LABEL_MAX } from '@/lib/assistant';
import { demoBlocked } from './demo';

/**
 * Settings > Assistants: assistants on or off for everyone, and what the
 * workspace calls them (the sidebar entry and the page title). Off puts
 * every assistant on hold: it stops working, its person keeps their page
 * and controls, and nobody new gets one until it is back on. Assistants run
 * on AI agents, so with that switched off this says where to turn it on.
 */
export function AssistantsSwitchSection({ agentsOn }: { agentsOn: boolean }) {
  const { isDemoMode } = useDemo();
  const read = useRead(assistantSettingsReadFor(isDemoMode));
  const settings = read.data;
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setLabel(settings?.custom_label ?? ''), [settings?.custom_label]);

  const save = async (patch: { enabled?: boolean; label?: string | null }, done: string) => {
    if (demoBlocked(isDemoMode)) return;
    setBusy(true);
    try {
      const next = await workspaceApi<{ enabled: boolean; label: string; custom_label: string | null }>('/api/workspace/assistants/settings', { method: 'PATCH', body: patch });
      setReadData(assistantSettingsRead, () => next);
      invalidateTables(['business_settings']);
      toast('success', done);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const labelChanged = (label.trim() || null) !== (settings?.custom_label ?? null);

  return (
    <section id="assistants-switch" className="glass-card scroll-mt-6 rounded-xl p-4 lg:p-5" aria-labelledby="assistants-heading">
      <SettingsSectionHeader
        icon={ICONS.ai}
        headingId="assistants-heading"
        title={settings && !settings.enabled ? 'Assistants are off' : 'Assistants'}
        description={settings && !settings.enabled
          ? 'Turn on personal assistants for your workspace. Each person chooses what theirs can do within their own access.'
          : 'Each person controls their assistant within the permissions you allow. Company agents are managed separately.'}
      />
      {!agentsOn ? (
        <p className="rounded-lg bg-white/[0.03] px-4 py-3 text-sm text-zinc-300">
          Assistants run on AI agents, which are off. Turn on AI agents in{' '}
          <Link href="/settings/workspace#features" className="text-brand-300 underline-offset-2 hover:underline">Settings &gt; Workspace</Link> first.
        </p>
      ) : read.failed ? (
        <div className="flex flex-wrap items-center gap-3 text-sm text-zinc-400" role="alert">
          Could not load the setting. <Button variant="secondary" size="sm" onClick={read.reload}>Try again</Button>
        </div>
      ) : !settings ? (
        <Skeleton label="Loading assistant settings" className="space-y-5">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2.5">
              <Bone className="h-6 w-11 rounded-full" />
              <Bone className="h-4 w-32" />
            </div>
            <Bone className="h-3 w-full max-w-xl" />
            <Bone className="h-3 w-2/3 sm:hidden" />
          </div>
          <Bone className="h-5 w-40" />
        </Skeleton>
      ) : (
        <div className="space-y-5">
          <Toggle
            checked={settings.enabled}
            disabled={busy}
            onChange={(enabled) => void save({ enabled }, enabled ? 'Assistants are on' : 'Assistants are off')}
            label="Turn on assistants"
            description={settings.enabled
              ? 'Turning this off pauses every personal assistant and stops new assignments. Company agents keep running.'
              : 'Turning this on also resumes existing assignments and eligibility rules.'}
          />
          {settings.enabled && <details className="text-sm text-zinc-300">
            <summary className="mb-3 cursor-pointer font-medium">Optional display name</summary>
            <form
              className="max-w-md"
              onSubmit={(event) => {
                event.preventDefault();
                if (labelChanged) void save({ label: label.trim() || null }, 'Name saved');
              }}
            >
              <TextInput
                label="What you call them"
                description="Sidebar and page name"
                placeholder={ASSISTANT_DEFAULT_LABEL}
                value={label}
                onChange={setLabel}
                maxLength={ASSISTANT_LABEL_MAX}
              />
              {labelChanged && (
                <div className="mt-2 flex gap-2">
                  <Button type="submit" size="sm" disabled={busy}>Save name</Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setLabel(settings.custom_label ?? '')}>Cancel</Button>
                </div>
              )}
            </form>
          </details>}
        </div>
      )}
    </section>
  );
}
