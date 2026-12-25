/**
 * How any agent is, in one set of words (company agents and personal
 * assistants alike): the dot, the pill, the lists, chat and the agent's page
 * all read this, so a dot never says something its label does not.
 *
 * - working: doing something right now.
 * - online: reachable and ready.
 * - needs_you: stopped until a person answers.
 * - offline: cannot be reached (no key, or its host stopped reporting).
 * - paused: held back on purpose (by its person, an admin or a budget).
 * - starting: a new assistant still collecting its key, a few minutes at most.
 *
 * Why it is that way is a sentence beside it, never another status word.
 */

import type { AssistantState } from './assistant';
import type { Presence } from './agents-ui';

export type AgentState = 'working' | 'online' | 'needs_you' | 'offline' | 'paused' | 'starting';
export type AgentStateTone = 'good' | 'waiting' | 'problem' | 'neutral';

export const AGENT_STATE: Record<AgentState, { label: string; tone: AgentStateTone; live?: true }> = {
  working: { label: 'Working', tone: 'good', live: true },
  online: { label: 'Online', tone: 'good' },
  needs_you: { label: 'Needs you', tone: 'waiting' },
  offline: { label: 'Offline', tone: 'problem' },
  paused: { label: 'Paused', tone: 'neutral' },
  starting: { label: 'Starting', tone: 'neutral', live: true },
};

export const PRESENCE_STATE: Record<Presence, AgentState> = {
  working: 'working', reviewing: 'working', idle: 'online', shipped: 'online',
  blocked: 'needs_you', offline: 'offline', paused: 'paused', suspended: 'paused',
};

/** A personal assistant's: `working` there means healthy, so it is only Online until it is busy. */
export const ASSISTANT_STATE: Record<AssistantState, AgentState> = {
  working: 'online', paused: 'paused', on_hold: 'paused', getting_ready: 'starting', broken: 'offline',
};

/** The dot for a state, for the avatar. */
export const STATE_PRESENCE: Record<AgentState, Presence> = {
  working: 'working', online: 'idle', needs_you: 'blocked', offline: 'offline', paused: 'paused', starting: 'paused',
};
