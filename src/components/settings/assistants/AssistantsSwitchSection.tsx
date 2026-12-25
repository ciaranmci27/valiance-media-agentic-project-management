'use client';

import { useInstantSave } from '@/components/ui/useInstantSave';
import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ICONS } from '@/lib/icons';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import Modal from '@/components/ui/Modal';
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
export function AssistantsSwitchSection({ agentsOn, footer }: { agentsOn: boolean; footer?: ReactNode }) {
  const { isDemoMode } = useDemo();
  const read = useRead(assistantSettingsReadFor(isDemoMode));
  const settings = read.data;
  const [label, setLabel] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const switches = useInstantSave<boolean>('assistants-settings');
  const allowed = switches.value('enabled', settings?.enabled ?? false);

  const save = async (patch: { label: string | null }, done: string) => {
    if (busy || demoBlocked(isDemoMode)) return;
    setBusy(true);
    try {
      const next = await workspaceApi<{ enabled: boolean; label: string; custom_label: string | null }>('/api/workspace/assistants/settings', { method: 'PATCH', body: patch });
      setReadData(assistantSettingsRead, () => next);
      invalidateTables(['business_settings']);
      setLabel(null);
      toast('success', done);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : 'Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const allow = (enabled: boolean) => void switches.save('enabled', enabled, async () => {
    const next = await workspaceApi<{ enabled: boolean; label: string; custom_label: string | null }>('/api/workspace/assistants/settings', { method: 'PATCH', body: { enabled } });
    setReadData(assistantSettingsRead, () => next);
    invalidateTables(['business_settings']);
  });

  const labelChanged = (label?.trim() || null) !== (settings?.custom_label ?? null);

  return (
    <section id="assistants-switch" className="glass-card h-full scroll-mt-6 rounded-xl p-4 lg:p-5" aria-labelledby="assistants-heading">
      <SettingsSectionHeader
        icon={ICONS.ai}
        headingId="assistants-heading"
        title="Personal assistants"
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
        <div className="space-y-3">
          <Toggle
            checked={allowed}
            disabled={isDemoMode}
            onChange={allow}
            label="Allow personal assistants"
            description={allowed
              ? 'Turning this off pauses every personal assistant and stops new assignments.'
              : 'Turning this on also resumes existing assignments and rules.'}
          />
          {allowed && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/[0.06] pt-3">
              <p className="min-w-0 flex-1 wrap-anywhere text-xs text-zinc-400">
                Display name <span className="ml-1 font-medium text-zinc-200">{settings.label}</span>
              </p>
              <Button size="sm" variant="secondary" disabled={busy || isDemoMode} onClick={() => setLabel(settings.custom_label ?? '')}>
                Edit name
              </Button>
              <Modal title="Edit display name" size="sm" isOpen={label !== null} preventDismiss={busy} onClose={() => setLabel(null)}
                primaryAction={{ label: 'Save name', form: 'assistants-display-name', disabled: !labelChanged, busy }}>
                <form id="assistants-display-name" onSubmit={event => {
                  event.preventDefault();
                  if (labelChanged) void save({ label: label?.trim() || null }, 'Name saved');
                }}>
                  <TextInput label="Display name" value={label ?? ''} onChange={setLabel} disabled={busy}
                    description="Shown in the sidebar and page title. Leave blank to use the default."
                    placeholder={ASSISTANT_DEFAULT_LABEL} maxLength={ASSISTANT_LABEL_MAX} />
                </form>
              </Modal>
            </div>
          )}
          {allowed && footer}
        </div>
      )}
    </section>
  );
}
