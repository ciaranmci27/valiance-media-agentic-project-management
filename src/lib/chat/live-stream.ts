/**
 * The live answer in a conversation, from the agent's progress broadcasts
 * (POST /api/v1/chat/messages/{id}/progress, Realtime topic
 * pm:chat:<member>:<agent>). Pure: no React, no socket; live-subscribe.ts
 * feeds it, the thread draws it.
 *
 * - Attempts: a claim's attempt number rides on every event. A newer one
 *   starts the message over (the greyed partial of a failed try goes); an
 *   older one is ignored.
 * - Order: seq rises per attempt; an event at or below the last applied
 *   seq is a duplicate or late, and is dropped.
 * - Deltas: words appended at a char offset of the current segment. An
 *   offset past what is here means something was lost: deltas wait (gap)
 *   until the next checkpoint, which carries the whole segment.
 * - Checkpoints replace: the current segment's full text and the full
 *   steps list.
 * - Segments: a tool call starts a new segment. Text streamed before it is
 *   that step's note; only the last segment is the answer.
 * - final: the reply is saved (reply_id). The entry stays until the thread
 *   shows the saved row, then goes (saved); any later event for that
 *   message is dropped. A final without a reply (a stopped turn that wrote
 *   nothing) closes it at once. stop: someone asked it to stop.
 */

export type LiveStepStatus = 'running' | 'done' | 'failed';

/** One real tool call (contract Step). */
export interface LiveStep {
  id: string;
  tool: string;
  /** The tool's progress_label, from its MCP definition. */
  label?: string;
  status: LiveStepStatus;
  started_at: string;
  ms?: number;
  /** A task or project name the asker may see (personal chats only). */
  object?: string;
}

export interface LivePayload {
  message_id: string;
  conversation_id?: string;
  attempt?: number;
  seq?: number;
  kind: 'delta' | 'checkpoint' | 'final' | 'stop';
  offset?: number;
  delta?: string;
  text?: string;
  steps?: LiveStep[];
  segment?: number;
  at?: string;
  reply_id?: string;
  /** On final: answered, or failed (stopped or broke off; its words, if any, are still the saved reply). */
  outcome?: 'answered' | 'failed';
}

export type LivePhase = 'live' | 'stopping' | 'final';

export interface LiveEntry {
  messageId: string;
  conversationId: string | null;
  attempt: number;
  /** The last seq applied (-1 before any). */
  seq: number;
  /** The segment being written now: the answer. Earlier ones are step notes. */
  segment: number;
  /** Text by segment index. */
  segments: string[];
  steps: LiveStep[];
  /** Segment of the first retained tool note, fixed until the next step list arrives. */
  stepStart: number;
  /** Words were lost: deltas wait for the next checkpoint. */
  gap: boolean;
  phase: LivePhase;
  replyId: string | null;
}

export interface LiveState {
  entries: Readonly<Record<string, LiveEntry>>;
  /** Messages whose saved reply is on screen: every later event for them is dropped (newest last, capped). */
  closed: readonly string[];
}

export type LiveAction =
  | { type: 'event'; payload: LivePayload }
  /** The saved reply for this message is in the thread: the live entry goes. */
  | { type: 'saved'; messageId: string }
  /** Forget an entry (Try again clears the greyed partial). */
  | { type: 'clear'; messageId: string }
  /** A local Stop was accepted: show Stopping until the final arrives. */
  | { type: 'stopping'; messageId: string };

export const LIVE_EMPTY: LiveState = { entries: {}, closed: [] };

/** How many closed message ids are remembered. */
export const LIVE_CLOSED_MAX = 50;

const KINDS = new Set<LivePayload['kind']>(['delta', 'checkpoint', 'final', 'stop']);

const fresh = (payload: LivePayload, attempt: number): LiveEntry => ({
  messageId: payload.message_id, conversationId: payload.conversation_id ?? null, attempt, seq: -1,
  segment: 0, segments: [''], steps: [], stepStart: 0, gap: false, phase: 'live', replyId: null,
});

const withEntry = (state: LiveState, entry: LiveEntry): LiveState => ({ ...state, entries: { ...state.entries, [entry.messageId]: entry } });

function withoutEntry(state: LiveState, messageId: string, close: boolean): LiveState {
  const has = messageId in state.entries;
  const closed = close && !state.closed.includes(messageId) ? [...state.closed, messageId].slice(-LIVE_CLOSED_MAX) : state.closed;
  if (!has && closed === state.closed) return state;
  const entries = { ...state.entries };
  delete entries[messageId];
  return { entries, closed };
}

/** Segments up to index `to`, earlier ones kept and missing ones empty. */
function segmentsTo(segments: readonly string[], to: number): string[] {
  const out = segments.slice(0, to + 1);
  while (out.length <= to) out.push('');
  return out;
}

const stepsOf = (value: unknown): LiveStep[] | null => (Array.isArray(value) ? (value.filter((s) => s && typeof s === 'object' && typeof s.id === 'string' && typeof s.tool === 'string') as LiveStep[]) : null);

function applyEvent(state: LiveState, payload: LivePayload): LiveState {
  if (!payload || typeof payload.message_id !== 'string' || !payload.message_id || !KINDS.has(payload.kind)) return state;
  const id = payload.message_id;
  if (state.closed.includes(id)) return state;
  const attempt = Number.isFinite(payload.attempt) ? Number(payload.attempt) : 0;
  const known = state.entries[id];
  if (known && attempt < known.attempt) return state;
  // A newer attempt starts over: the failed try's words go.
  let entry = known && attempt === known.attempt ? known : null;

  if (payload.kind === 'final') {
    // Nothing streamed, or nothing saved (a stopped turn with no words is only marked handled): the saved state is all there is.
    if (!entry || !payload.reply_id) return withoutEntry(state, id, true);
    if (entry.phase === 'final') return state;
    return withEntry(state, { ...entry, phase: 'final', replyId: payload.reply_id ?? null });
  }
  if (payload.kind === 'stop') {
    if (!entry || entry.phase !== 'live') return state;
    return withEntry(state, { ...entry, phase: 'stopping' });
  }
  if (entry?.phase === 'final') return state;
  const seq = Number.isFinite(payload.seq) ? Number(payload.seq) : (entry?.seq ?? -1) + 1;
  if (entry && seq <= entry.seq) return state;
  if (!entry) entry = fresh(payload, attempt);
  const segment = Number.isInteger(payload.segment) && payload.segment! >= 0 ? payload.segment! : entry.segment;
  const steps = stepsOf(payload.steps);
  // The server keeps only the newest steps. Deltas may move to another
  // segment before the checkpoint carrying that segment's steps arrives.
  if (steps) entry = { ...entry, steps, stepStart: Math.max(0, segment - steps.length) };

  if (payload.kind === 'checkpoint') {
    const segments = segmentsTo(entry.segments, segment);
    segments[segment] = typeof payload.text === 'string' ? payload.text : '';
    return withEntry(state, { ...entry, seq, segment, segments, gap: false });
  }

  // delta
  const words = typeof payload.delta === 'string' ? payload.delta : '';
  if (segment < entry.segment) return withEntry(state, { ...entry, seq });
  if (entry.gap) return withEntry(state, { ...entry, seq });
  const moving = segment > entry.segment;
  const current = moving ? '' : entry.segments[segment] ?? '';
  const offset = Number.isInteger(payload.offset) && payload.offset! >= 0 ? payload.offset! : current.length;
  if (offset > current.length) return withEntry(state, { ...entry, seq, gap: true });
  const segments = moving ? segmentsTo(entry.segments, segment) : [...entry.segments];
  segments[segment] = current.slice(0, offset) + words;
  return withEntry(state, { ...entry, seq, segment, segments });
}

export function liveReduce(state: LiveState, action: LiveAction): LiveState {
  switch (action.type) {
    case 'event': return applyEvent(state, action.payload);
    case 'saved': return withoutEntry(state, action.messageId, true);
    case 'clear': return withoutEntry(state, action.messageId, false);
    case 'stopping': {
      const entry = state.entries[action.messageId];
      return entry && entry.phase === 'live' ? withEntry(state, { ...entry, phase: 'stopping' }) : state;
    }
    default: return state;
  }
}

/** Applies many events at once (one animation frame's worth). */
export function liveReduceAll(state: LiveState, actions: readonly LiveAction[]): LiveState {
  let next = state;
  for (const action of actions) next = liveReduce(next, action);
  return next;
}

/** What the thread draws for one entry: the answer so far, and each step with the words written before it. */
export function liveView(entry: LiveEntry): { answer: string; steps: { step: LiveStep; note: string | null }[] } {
  return {
    answer: entry.segments[entry.segment] ?? '',
    steps: entry.steps.map((step, index) => {
      const segment = entry.stepStart + index;
      const note = segment < entry.segment ? entry.segments[segment]?.trim() : '';
      return { step, note: note || null };
    }),
  };
}
