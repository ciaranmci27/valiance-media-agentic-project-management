'use client';

import { workspaceApi, WorkspaceApiError } from '@/lib/agent-workspace';
import { actionRules } from '@/lib/assistant-actions';
import { abilitiesLoaded, applySetupChange, EMPTY_SETUP } from '@/lib/assistant-setup';
import { instantSave, type SaveTarget } from '@/lib/instant-save';
import { loadRead, peekReadBase, type Read } from '@/lib/query-cache';
import { myAssistantRead } from '@/lib/reads';
import type { MyAssistantView, UpdateMyAssistant } from '@/lib/assistant';

/** Switches, inbox sharing and access change each other on the server, so their saves keep one order. */
export const ASSISTANT_LANE = 'my-assistant';

/**
 * How the page reads with a choice made. Only what the person chose changes:
 * what the assistant may be given (`configurable`) stays the server's answer.
 */
export function applyAssistantChange(view: MyAssistantView, { switches, paused, setup }: UpdateMyAssistant): MyAssistantView {
  const { assistant, capabilities } = view;
  if (!assistant || (!switches && !setup && paused === undefined)) return view;
  const next = { ...assistant };
  if (switches) next.preferences = { ...assistant.preferences, switches: { ...assistant.preferences.switches, ...switches } };
  if (paused && assistant.state !== 'on_hold') Object.assign(next, { state: 'paused', reason: null });
  if (paused === false && assistant.state === 'paused') Object.assign(next, { state: 'working', reason: null });
  if (setup) {
    // The server's own rule: finished only once it is known what the assistant can do.
    next.setup = applySetupChange(assistant.setup ?? EMPTY_SETUP, setup, undefined, abilitiesLoaded(view));
  }
  if (!switches || !capabilities) return { ...view, assistant: next };
  const on = capabilities.configurable.filter(key => switches[key] === true && !capabilities.enabled.includes(key));
  const enabled = [...capabilities.enabled.filter(key => switches[key] !== false), ...on];
  const actions = [
    ...capabilities.actions.filter(id => !actionRules[id] || switches[actionRules[id].setting] !== false),
    ...Object.keys(actionRules).filter(id => on.includes(actionRules[id].setting) && !capabilities.actions.includes(id)),
  ];
  return { ...view, assistant: next, capabilities: { ...capabilities, enabled, actions } };
}

const inboxTables = ['communications.inbox_access', 'communications.inbox_handlers'];

/** Shows the change at once and saves it behind the page. Rejects, with only this change taken off, when it was not saved. */
export function saveMyAssistant(isDemo: boolean, patch: UpdateMyAssistant): Promise<void> {
  const { switches } = patch;
  const sorting = switches?.sort_inbox !== undefined;
  const target: SaveTarget<MyAssistantView, UpdateMyAssistant> = {
    read: myAssistantRead(isDemo),
    lane: ASSISTANT_LANE,
    apply: applyAssistantChange,
    send: body => workspaceApi<MyAssistantView>('/api/workspace/assistant', { method: 'PATCH', body }),
    tables: ['assistant_preferences', ...(sorting ? inboxTables : [])],
    // Sorting on its own can also repair access, and setup steps are recorded one by one.
    ...(switches && !sorting && Object.keys(patch).length === 1
      ? { merge: (first, second) => ({ switches: { ...first.switches, ...second.switches } }) } : {}),
  };
  return instantSave(target, patch);
}

/**
 * Sends a choice with the server's current version of what it was made from.
 * The person's own earlier taps move that version on, so a conflict reads it
 * again and carries on, but only while it still offers what they agreed to.
 */
export async function sendCurrent<T, R>(read: Read<T>, shown: T, unchanged: (latest: T) => boolean, attempt: (latest: T) => Promise<R>): Promise<R> {
  const cached = peekReadBase(read) ?? shown;
  try {
    if (cached === shown || unchanged(cached)) return await attempt(cached);
  } catch (error) {
    if (!(error instanceof WorkspaceApiError) || error.status !== 409) throw error;
  }
  const latest = await loadRead(read, { force: true });
  if (!unchanged(latest)) throw new Error('This changed while you were here. Check it and choose again.');
  return attempt(latest);
}
