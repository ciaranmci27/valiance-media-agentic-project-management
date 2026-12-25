import { WorkspaceApiError, type workspaceApi } from '@/lib/agent-workspace';
import type { AssistantRoutineView } from '@/lib/api/assistant-routines';
import type { RoutineChange, RoutineSetting } from '@/lib/assistant-routines';

export const ROUTINES_PATH = '/api/workspace/assistant/routines';

/** What the schedule window opens with: the saved schedule, else weekdays at 8 am in the person's zone. */
export function scheduleDraft(setting: RoutineSetting | null, zone: string): { time: string; timezone: string; weekdays: number[] } {
  if (setting && 'time' in setting) return { time: setting.time, timezone: setting.timezone, weekdays: setting.weekdays };
  return { time: '08:00', timezone: zone, weekdays: [1, 2, 3, 4, 5] };
}

/**
 * Saves one routine. When something else changed them first (another tab, a
 * saved preference), it answers a conflict with the current routines, so the
 * next press saves over what is there now. Any other failure is thrown.
 */
export async function saveRoutine(
  api: typeof workspaceApi, agentId: string, setting: RoutineChange, version: string | null,
): Promise<{ view: AssistantRoutineView; conflict: boolean }> {
  try {
    return { view: await api<AssistantRoutineView>(ROUTINES_PATH, { method: 'PATCH', body: { agent_id: agentId, version, setting } }), conflict: false };
  } catch (error) {
    if (!(error instanceof WorkspaceApiError) || error.status !== 409) throw error;
    return { view: await api<AssistantRoutineView>(ROUTINES_PATH), conflict: true };
  }
}
