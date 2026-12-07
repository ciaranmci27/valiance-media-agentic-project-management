import { z } from 'zod';

/**
 * The steps an agent takes while it answers in chat (live chat, 2026-12-07):
 * each real tool call, sent live with POST /api/v1/chat/messages/{id}/progress
 * and stored once with the reply (finish), at most STEPS_MAX of them. The
 * app shows words for each from its tool's progress_label (the MCP tool
 * definitions, one source); an unknown tool reads "Using <tool in words>".
 * A step names the thing it read (object) only in a person's own chat, never
 * in a channel. Arguments are never sent. Shared by the server routes; no
 * server-only imports here.
 */

export const STEPS_MAX = 30;
/** Steps a caller may send in one body; the newest STEPS_MAX are kept. */
export const STEPS_SENT_MAX = 200;

export const CHAT_STEP_STATUSES = ['running', 'done', 'failed'] as const;

export const chatStepSchema = z.object({
  id: z.string().trim().min(1).max(100),
  /** The tool's own name, as the agent called it (mcp__pm__list_tasks, list_tasks, web_search). */
  tool: z.string().trim().min(1).max(200),
  /** Words for it ("Searching tasks"); left out, the app fills its tool's progress_label. */
  label: z.string().trim().min(1).max(80).optional(),
  status: z.enum(CHAT_STEP_STATUSES),
  started_at: z.string().max(40).refine((value) => Number.isFinite(Date.parse(value)), 'started_at is an ISO 8601 time'),
  ms: z.number().int().min(0).max(604_800_000).optional(),
  /** What it read or changed by name (a task or project the person may see): personal chats only. */
  object: z.string().trim().min(1).max(200).optional(),
});
export type ChatStep = z.infer<typeof chatStepSchema>;

export const chatStepsSchema = z.array(chatStepSchema).max(STEPS_SENT_MAX, `steps lists at most ${STEPS_SENT_MAX}; the newest ${STEPS_MAX} are kept`);

/** The PM tool name inside a harness's name for it (mcp__pm__list_tasks, mcp_pm_list_tasks, pm.list_tasks, pm/list_tasks). */
export function bareToolName(tool: string): string {
  const match = /^(?:mcp__pm__|mcp_pm_|pm[./:])(.+)$/.exec(tool);
  return match ? match[1] : tool;
}

/**
 * The steps as stored and sent on: the newest STEPS_MAX, each with words
 * from its tool's progress_label when the caller sent none (labels: tool
 * name to label), and the object kept only in a person's own chat.
 */
export function normalizeSteps(steps: readonly ChatStep[] | null | undefined, options: { personal: boolean; labels?: ReadonlyMap<string, string> | null }): ChatStep[] | null {
  if (!steps) return null;
  return steps.slice(-STEPS_MAX).map((step) => {
    const label = step.label ?? options.labels?.get(bareToolName(step.tool)) ?? options.labels?.get(step.tool);
    const out: ChatStep = { id: step.id, tool: step.tool, status: step.status, started_at: step.started_at };
    if (label) out.label = label;
    if (step.ms !== undefined) out.ms = step.ms;
    if (step.object && options.personal) out.object = step.object;
    return out;
  });
}
