import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { assertPersonCaller } from '@/lib/api/people-only';
import { myAssistantMemory } from '@/lib/api/assistant-setup';

export const dynamic = 'force-dynamic';

/**
 * What the key's person's assistant remembers about them: every note the
 * app holds as its memory of them (context scope member), grouped (About
 * you, How you like things done, ...), newest first, with who wrote each.
 * Answers { remembering, total, groups }. Only the person: an agent's key
 * is refused (403 people_only); their assistant reads the same notes with
 * the context tools while "Remember things for me" is on.
 *
 * Permission: context.memory, on a person's own key.
 */
export const GET = withApi(async ({ supabase, access, teamMemberId }) => {
  assertPersonCaller(access);
  return success(await myAssistantMemory(supabase, teamMemberId, access));
}, { permission: 'context.memory' });
