import { internalAuthorization, privateHeaders } from '@/lib/webhooks/internal-auth';
import { getServiceClient } from '@/lib/api/supabase-service';
import { readSecret, savedInApp } from '@/lib/secrets/store';
import { checkChatConnections } from '@/lib/chat/health';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Checks that every connected chat bot still receives messages, and tells the
 * people it concerns once when one stopped (lib/chat/health). Called by
 * Supabase pg_cron (pm.chat_health_kick, every 15 minutes while a chat app is
 * connected) with the app's scheduler secret: the one saved in the app, else
 * WEBHOOK_SCHEDULER_SECRET, as unanswered chat.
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
    return Response.json(await checkChatConnections(getServiceClient()), { headers: privateHeaders });
  } catch (error) {
    console.error('[chat] health check failed', (error as { code?: string })?.code ?? error);
    return Response.json({ error: 'Check unavailable. Chat bots are checked on the next call.' }, { status: 503, headers: privateHeaders });
  }
}
