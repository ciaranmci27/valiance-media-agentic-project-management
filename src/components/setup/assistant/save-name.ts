import { ASSISTANT_LANE, sendCurrent } from '@/components/assistant/assistant-api';
import { workspaceApi } from '@/lib/agent-workspace';
import type { ProfileSave, ProfileView } from '@/lib/agent-personalization';
import type { MyAssistantView } from '@/lib/assistant';
import { instantSave } from '@/lib/instant-save';
import { loadRead } from '@/lib/query-cache';
import { myAssistantRead, personalizationRead } from '@/lib/reads';

export interface NameEdit {
  name: string;
  color: number | null;
  /** A new photo, null to remove it, undefined to leave it. */
  photo?: Blob | null;
}

function pictureData(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read the photo. Choose it again.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Saves its name and picture with the same profile save its page uses. The
 * next steps call it by its new name at once; rejects, with the old name
 * back, when it was not saved.
 */
export async function saveName(agentId: string, viewer: string, edit: NameEdit): Promise<void> {
  const read = personalizationRead(agentId, viewer);
  const { name, color, photo } = edit;
  // The step's own preview goes when the step does.
  const preview = photo ? URL.createObjectURL(photo) : null;
  const pictured = <T extends { avatar_url?: string | null }>(shown: T): T => (photo === undefined ? shown : { ...shown, avatar_url: preview });
  try {
    await instantSave<ProfileView | null, NameEdit>({
      read, lane: ASSISTANT_LANE, tables: ['team_members', 'assistant_preferences'],
      apply: view => view && pictured({ ...view, draft: { ...view.draft, name, color } }),
      also: () => ({
        applies: key => key === myAssistantRead(false).key,
        apply: current => {
          const view = current as MyAssistantView;
          return view.assistant?.id === agentId ? { ...view, assistant: pictured({ ...view.assistant, name, avatar_tone: color }) } : view;
        },
      }),
      send: async () => {
        const picture = photo ? await pictureData(photo) : photo;
        const shown = await loadRead(read);
        return sendCurrent(read, shown, latest => latest?.draft.name === shown?.draft.name && latest?.draft.color === shown?.draft.color, latest => {
          if (!latest?.can_edit) throw new Error('You can no longer change its profile.');
          const body: ProfileSave = { revision: latest.revision, draft: { ...latest.draft, name, color } };
          if (picture !== undefined) body.picture = picture;
          return workspaceApi<ProfileView>(`/api/workspace/agents/${encodeURIComponent(agentId)}/profile`, { method: 'PATCH', body });
        });
      },
    }, edit);
  } finally {
    // Shown until the answer with the uploaded picture has replaced it.
    if (preview) setTimeout(() => URL.revokeObjectURL(preview), 60_000);
  }
}
