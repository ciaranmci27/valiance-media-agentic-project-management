'use client';

import { useState } from 'react';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';

import { AgentsPauseSection } from '@/components/settings/security/AgentsPauseSection';
import { AuditLogSection } from '@/components/settings/security/AuditLogSection';
import { AuditSettingsSection } from '@/components/settings/security/AuditSettingsSection';
import { ConnectAiSettingSection } from '@/components/settings/security/ConnectAiSettingSection';
import { DataRetentionSection } from '@/components/settings/security/DataRetentionSection';
import { EncryptionSection } from '@/components/settings/security/EncryptionSection';
import { SignInMethodsSection } from '@/components/settings/security/SignInMethodsSection';
import { useSettingsAccess } from '@/components/settings/settings-groups';
import { CardRow } from '@/components/ui/Card';

/**
 * Security (Owners only): how people sign in (who can get in comes first),
 * pause every agent at once, let people connect AI tools or not, read the
 * audit log, say how long it is kept and how long other data is kept, and,
 * while it needs attention, the app's encryption key (last: most visits it
 * has nothing to show).
 */
export default function SecuritySettingsPage() {
  const { show } = useSettingsAccess();
  const [dirtyAuditSettings, setDirtyAuditSettings] = useState(false);
  const [dirtyDataRetention, setDirtyDataRetention] = useState(false);
  const edits = [dirtyAuditSettings && 'Keeping the log', dirtyDataRetention && 'Keeping data'].filter(Boolean);
  const guard = useDiscardGuard(edits.length > 0, () => {}, `You have unsaved edits in ${edits.join(' and ')}. Leaving discards them.`, { links: true, autoSave: true });
  return (
    <>
      {guard.dialog}
      {show.signInMethods && (
        <div id="sign-in-methods" className="scroll-mt-6">
          <SignInMethodsSection />
        </div>
      )}
      {/* The two switches that let agents in or stop them, side by side when both show (Rule 9). */}
      {(show.agentsPause || show.connectAiSetting) && (
        <CardRow className={show.agentsPause && show.connectAiSetting ? 'lg:grid-cols-2' : ''}>
          {show.agentsPause && (
            <div id="agents-pause" className="scroll-mt-6">
              <AgentsPauseSection />
            </div>
          )}
          {show.connectAiSetting && (
            <div id="connect-ai-setting" className="scroll-mt-6">
              <ConnectAiSettingSection />
            </div>
          )}
        </CardRow>
      )}
      {show.auditLog && (
        <>
          <div id="audit-log" className="scroll-mt-6">
            <AuditLogSection />
          </div>
          <div id="audit-settings" className="scroll-mt-6">
            <AuditSettingsSection onDirty={setDirtyAuditSettings} />
          </div>
        </>
      )}
      {show.dataRetention && (
        <div id="data-retention" className="scroll-mt-6">
          <DataRetentionSection onDirty={setDirtyDataRetention} />
        </div>
      )}
      {/* Carries its own anchor: it renders nothing while there is nothing to do. */}
      {show.encryption && <EncryptionSection />}
    </>
  );
}
