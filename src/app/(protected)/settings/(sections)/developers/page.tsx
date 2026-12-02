'use client';

import { useAuth } from '@/lib/auth-context';
import { isModuleEnabled } from '@/lib/access-control';
import { ApiKeysSection } from '@/components/settings/ApiKeysSection';
import { KeyLifetimeSection } from '@/components/settings/KeyLifetimeSection';
import { WebhooksPanel } from '@/components/settings/WebhooksPanel';
import { WebhooksOffCard } from '@/components/settings/WebhooksOffCard';
import { WebhookRetriesCard } from '@/components/settings/WebhookRetriesCard';
import { DeveloperDocsSection } from '@/components/settings/DeveloperDocsSection';
import { useSettingsAccess } from '@/components/settings/settings-groups';

/**
 * Settings > Developers. Every member but a guest sees API keys: their own,
 * and for Owners and whoever manages every key, other people's and agents'
 * too, grouped (ApiKeysSection). Then how long new keys last (Owners),
 * webhooks (shown while the module is off too, with the way to turn it on)
 * and the MCP and API addresses and docs, for those who manage them.
 */
export default function DeveloperSettingsPage() {
  const { access } = useAuth();
  const { show, webhooksState } = useSettingsAccess();
  return (
    <>
      {/* One section for every key this person may see: Mine, plus People and Agents for key managers. */}
      {(show.myKeys || show.apiKeys) && <ApiKeysSection scope="workspace" />}

      {show.keyLifetimes && <KeyLifetimeSection agentsOn={isModuleEnabled(access, 'agents')} />}

      {show.webhooks && (
        <div id="webhooks" className="scroll-mt-6">
          {webhooksState === 'manage'
            ? <WebhooksPanel />
            : <WebhooksOffCard canTurnOn={webhooksState === 'turn-on'} />}
        </div>
      )}

      {/* Retrying failed deliveries on a schedule (Owners only, with webhooks on) */}
      {/* Carries its own anchor: it renders nothing once retries are on. */}
      {show.webhookRetries && <WebhookRetriesCard />}

      {show.developerDocs && <DeveloperDocsSection />}
    </>
  );
}
