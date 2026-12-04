import { internalAuthorization, privateHeaders } from '@/lib/webhooks/internal-auth';
import { getServiceClient } from '@/lib/api/supabase-service';
import { readSecret, savedInApp } from '@/lib/secrets/store';
import { sweepUnansweredChat } from '@/lib/chat/unanswered';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Marks chat requests no agent answered and tells the person and the agent's
 * owners (lib/chat/unanswered). Called by Supabase pg_cron
 * (pm.chat_unanswered_kick, every minute while one is overdue) with the
 * app's scheduler secret: the one saved in the app, else
 * WEBHOOK_SCHEDULER_SECRET, as notification deliveries.
 */
export async function POST(request: Request) {
  let saved: { secret: string | null; enabled: boolean } | null = null;
  if (process.env.SUPABASE_SERVICE_ROLE_KEY && process.env.NEXT_PUBLIC_SUPABASE_URL) {
    try {
      const service = getServiceClient();
      if (await savedInApp(service, 'webhook_scheduler_secret')) {
        saved = { secret: await readSecret(service, 'webhook_scheduler_secret'), enabled: true };
      }
    } catch {
      // The database is unreachable: fall back to the environment.
    }
  }
  const denied = internalAuthorization(request, 'scheduler', process.env, saved);
  if (denied) return denied;
  try {
    return Response.json(await sweepUnansweredChat(getServiceClient()), { headers: privateHeaders });
  } catch (error) {
    console.error('[chat] unanswered sweep failed', (error as { code?: string })?.code ?? error);
    return Response.json({ error: 'Sweep unavailable. Overdue requests are picked up on the next call.' }, { status: 503, headers: privateHeaders });
  }
}
