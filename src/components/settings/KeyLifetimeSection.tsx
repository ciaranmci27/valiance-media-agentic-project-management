'use client';

import { useState } from 'react';
import { Timer } from 'lucide-react';
import { SettingsSectionHeader } from '@/components/settings/SettingsSectionHeader';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { AutoSave } from '@/components/ui/AutoSave';
import { Select } from '@/components/ui/inputs/Select';
import { workspaceApi } from '@/lib/agent-workspace';
import { agentKeyLifetimeSettingOptions, keyLifetimeChoice, keyLifetimeDays, keyLifetimeSettingOptions } from '@/lib/developers-settings';
import { invalidateTables, peekReadBase, setReadData, useRead } from '@/lib/query-cache';
import { agentKeyLifetimeRead, personalKeyLifetimeRead } from '@/lib/reads';

/**
 * Settings > Developers (Owners only): how long new keys last. People's keys
 * start on the personal lifetime, and agent keys get the agent lifetime; for
 * anyone but an Owner each is also the longest a new key may last. Keys made
 * before keep their own expiry. The agent lifetime shows while AI agents is on.
 */
export function KeyLifetimeSection({ agentsOn }: { agentsOn: boolean }) {
  const personalRead = useRead(personalKeyLifetimeRead);
  const agentRead = useRead(agentsOn ? agentKeyLifetimeRead : null);
  const personalDays = personalRead.data?.personal_key_lifetime_days;
  const agentDays = agentRead.data?.agent_key_lifetime_days;
  const [personalEdit, setPersonal] = useState<string | null>(null);
  const [agentEdit, setAgent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const personal = personalEdit ?? (personalDays === undefined ? null : keyLifetimeChoice(personalDays));
  const agent = agentEdit ?? (agentDays === undefined ? null : keyLifetimeChoice(agentDays));
  const loaded = personal !== null && (!agentsOn || agent !== null);
  const personalChanged = personalEdit !== null && personalDays !== undefined && personal !== keyLifetimeChoice(personalDays);
  const agentChanged = agentsOn && agentEdit !== null && agentDays !== undefined && agent !== keyLifetimeChoice(agentDays);
  const failed = (personalRead.failed && !personalRead.data) || (agentsOn && agentRead.failed && !agentRead.data);

  const discard = () => {
    setPersonal(null);
    setAgent(null);
  };

  const dirty = personalChanged || agentChanged;
  const guard = useDiscardGuard(dirty || busy, discard, undefined, { links: true, autoSave: true });

  const save = async () => {
    setBusy(true);
    try {
      if (personalChanged) {
        const next = await workspaceApi<{ personal_key_lifetime_days: number | null }>('/api/workspace/key-settings/personal', {
          method: 'PATCH', body: { personal_key_lifetime_days: keyLifetimeDays(personal!) },
        });
        if (peekReadBase(personalKeyLifetimeRead) === personalRead.data) setReadData(personalKeyLifetimeRead, () => next);
        setPersonal((edit) => (edit === personal ? null : edit));
      }
      if (agentChanged) {
        const next = await workspaceApi<{ agent_key_lifetime_days: number | null }>('/api/workspace/key-settings', {
          method: 'PATCH', body: { agent_key_lifetime_days: keyLifetimeDays(agent!) },
        });
        if (peekReadBase(agentKeyLifetimeRead) === agentRead.data) setReadData(agentKeyLifetimeRead, () => next);
        setAgent((edit) => (edit === agent ? null : edit));
      }
      invalidateTables(['business_settings', 'api_audit_log']);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section id="key-lifetimes" className="glass-card rounded-xl p-4 lg:p-5 scroll-mt-6" aria-labelledby="key-lifetimes-heading">
      <SettingsSectionHeader
        icon={Timer}
        headingId="key-lifetimes-heading"
        title="Key lifetimes"
        description="How long new keys last before they stop working. Keys made before keep their own expiry."
      />
      {!loaded ? (
        <p className="text-sm text-zinc-400" role="status">{failed ? 'Could not load the settings.' : 'Loading'}</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          <Select
            label="People's keys"
            value={personal!}
            onChange={setPersonal}
            options={keyLifetimeSettingOptions(personalDays ?? null)}
            helperText="New keys start here, and a replaced key keeps its own length within it. Only an Owner can make one that lasts longer."
          />
          {agentsOn && (
            <Select
              label="AI agent keys"
              value={agent!}
              onChange={setAgent}
              options={agentKeyLifetimeSettingOptions(agentDays ?? null)}
              helperText="Every new company agent key lasts this long, and so does each key that replaces one. Replace it before it ends to keep the agent connected."
            />
          )}
        </div>
      )}
      {guard.dialog}
      <AutoSave dirty={dirty} saving={busy} value={[personalEdit, agentEdit]} delay={0}
        disabled={!loaded || failed} onDiscard={discard} onSave={save} />
    </section>
  );
}
