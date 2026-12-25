'use client';

import { inboxInput } from '@/components/settings/email/InboxForm';
import { inboxSettingsClient } from '@/lib/communications/inbox-client';
import { INBOX_TABLES, type InboxSettings, type MyInboxList } from '@/lib/communications/inbox-types';
import { instantSave } from '@/lib/instant-save';
import { peekReadBase, type Read } from '@/lib/query-cache';

/**
 * The inboxes one agent sorts, with whether it may act on their mail before
 * someone approves. A person's own inboxes for their assistant, the team's
 * for a company agent. Both screens and both switches share this one read.
 */
export type AgentInboxOwner = 'mine' | 'team';

export function agentInboxesRead(agentId: string, owner: AgentInboxOwner, isDemo: boolean): Read<InboxSettings[]> {
  return {
    key: `agent-inboxes:${isDemo ? 'demo:' : ''}${owner}:${agentId}`,
    tables: [...INBOX_TABLES, 'assistant_preferences'],
    load: async () => {
      const client = inboxSettingsClient(isDemo);
      const list = owner === 'mine' ? await client.myInboxes() : await client.list();
      return list.inboxes.filter(inbox => inbox.handler_member_id === agentId || (owner === 'mine' && sortsBeside(list as MyInboxList, inbox.id, agentId)));
    },
  };
}

/** Your assistant can sort an inbox beside its main handler, or without one. */
function sortsBeside(list: MyInboxList, inboxId: string, agentId: string) {
  return list.inbox_sorting?.agent_id === agentId
    && list.inbox_sorting.inboxes.some(row => row.inbox_id === inboxId && row.state === 'configured');
}

/** Shows at once and saves behind the page. Rejects, with only this choice taken off, when it was not saved. */
export function saveAsksBeforeEmail(agentId: string, owner: AgentInboxOwner, isDemo: boolean, inboxId: string, asks: boolean): Promise<void> {
  const read = agentInboxesRead(agentId, owner, isDemo);
  const client = inboxSettingsClient(isDemo);
  return instantSave<InboxSettings[], { id: string; asks: boolean }>({
    read,
    lane: 'inbox-switches',
    tables: INBOX_TABLES,
    apply: (list, change) => list.map(inbox => inbox.id === change.id ? { ...inbox, auto_apply: !change.asks } : inbox),
    send: async change => {
      const list = peekReadBase(read) ?? [];
      const inbox = list.find(item => item.id === change.id);
      if (!inbox) throw new Error('This inbox changed. Refresh and try again.');
      const updated = owner === 'mine'
        ? await client.updateMine(inbox.id, {
          address: inbox.address, handler_member_id: inbox.handler_member_id, enabled: inbox.enabled,
          access_member_ids: inbox.access_member_ids.filter(id => id !== inbox.handler_member_id), auto_apply: !change.asks,
        })
        : await client.update(inbox.id, { ...inboxInput(inbox), auto_apply: !change.asks });
      return list.map(item => item.id === updated.id ? updated : item);
    },
  }, { id: inboxId, asks });
}
