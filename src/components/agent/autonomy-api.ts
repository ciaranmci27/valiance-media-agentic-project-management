'use client';

import { workspaceApi, WorkspaceApiError } from '@/lib/agent-workspace';
import { autonomyRefusal, type AutonomyLevel, type AutonomyView } from '@/lib/autonomy-levels';
import { invalidateTables } from '@/lib/query-cache';

/** The server's refusal in plain words: by its reason (details.reason), else its own message. */
function refusal(error: unknown): string {
  if (error instanceof WorkspaceApiError) {
    const reason = (error.details as { reason?: string } | undefined)?.reason ?? (error.status === 503 ? 'migration_pending' : error.code);
    return autonomyRefusal(reason) ?? error.message;
  }
  return error instanceof Error ? error.message : 'Could not save. Try again.';
}

const base = (agentId: string) => `/api/workspace/agents/${encodeURIComponent(agentId)}/autonomy`;

/**
 * Sets how much an agent asks (PUT /api/workspace/agents/{id}/autonomy) and
 * refreshes every read of it. Throws an Error with words a person can read.
 */
export async function saveAgentAutonomy(agentId: string, level: AutonomyLevel): Promise<AutonomyView> {
  try {
    const view = await workspaceApi<AutonomyView>(base(agentId), { method: 'PUT', body: { level } });
    invalidateTables(['team_members']);
    return view;
  } catch (error) {
    throw new Error(refusal(error));
  }
}

/**
 * Asks the people who may allow it to let the agent work fully on its own
 * (POST .../autonomy/request: one approval each, the first decision counts).
 * Asking again while a request is open asks nobody twice.
 */
export async function requestFullAutonomy(agentId: string): Promise<void> {
  try {
    await workspaceApi(`${base(agentId)}/request`, { method: 'POST' });
    invalidateTables(['team_members', 'questions']);
  } catch (error) {
    throw new Error(refusal(error));
  }
}
