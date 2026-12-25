'use client';

import { ASSISTANT_LANE, sendCurrent } from '@/components/assistant/assistant-api';
import { workspaceApi } from '@/lib/agent-workspace';
import type { FeatureOption, PersonalOptions } from '@/lib/assistant-management';
import { inLane } from '@/lib/instant-save';
import { loadRead, setReadData, type Read } from '@/lib/query-cache';
import { myAssistantRead } from '@/lib/reads';

/** Still what the row said when they chose it: the same step, with nothing added. */
function sameOffer(shown: PersonalOptions, latest: PersonalOptions, option: FeatureOption) {
  const now = latest.options.find(row => row.setting === option.setting);
  return latest.agent_id === shown.agent_id && !!now && now.action === option.action
    && now.includes.every(setting => option.includes.includes(setting)) && now.actions.every(action => option.actions.includes(action));
}

/** Turns on an ability that adds access, or asks an Owner for it: the save the Abilities tab uses. */
export function chooseAbility(read: Read<PersonalOptions>, shown: PersonalOptions, option: FeatureOption): Promise<void> {
  return inLane(ASSISTANT_LANE, async () => {
    const next = await sendCurrent(read, shown, latest => sameOffer(shown, latest, option), latest =>
      workspaceApi<PersonalOptions>('/api/workspace/assistant/access', { method: 'POST', body: {
        action: option.action, agent_id: latest.agent_id, version: latest.version, setting: option.setting,
      } }));
    // The switch goes from offered to on in one step, never through a gap.
    await loadRead(myAssistantRead(false), { force: true }).catch(() => undefined);
    setReadData(read, () => next);
  }, ['assistant_preferences', 'assistant_delegations']);
}
