import { answerHabit, answerHabitSchema } from '@/lib/communications/inbox-habits';
import { inboxRoute, readBody } from '@/lib/communications/inbox-route';

export const dynamic = 'force-dynamic';

/** Answers a habit question: yes, always; no, never ask again; null takes the answer back. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return inboxRoute(async (ctx) => answerHabit(ctx, id, (await readBody(request, answerHabitSchema)).answer));
}
