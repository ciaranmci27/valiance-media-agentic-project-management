'use client';

import { workspaceApi } from '@/lib/agent-workspace';
import { invalidateTables, peekRead, setReadData } from '@/lib/query-cache';
import { myAssistantRead } from '@/lib/reads';
import type { MyAssistantView, UpdateMyAssistant } from '@/lib/assistant';

// Only the server can return updated capabilities. Never overwrite a newer
// access decision with an optimistic snapshot or a late response.
export async function saveMyAssistant(isDemo: boolean, patch: UpdateMyAssistant): Promise<MyAssistantView> {
  const read = myAssistantRead(isDemo);
  const before = peekRead(read);
  try {
    const view = await workspaceApi<MyAssistantView>('/api/workspace/assistant', { method: 'PATCH', body: patch });
    if (before && peekRead(read) === before) setReadData(read, () => view);
    return view;
  } finally {
    invalidateTables(['assistant_preferences']);
  }
}
