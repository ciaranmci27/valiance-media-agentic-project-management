import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { aiServerView } from '@/lib/api/ai-server';

/**
 * The AI server, as AI > Setup shows it: app_version (the standard
 * runtime's image tag), its working keys (never a secret) each with its last
 * heartbeat (with down_since while the down alert holds), the newest heartbeat, the agents it runs ({ total, assistants,
 * company, needs_key }) and how many hold a key it collected. An Owner's key
 * only (403 owner_only). MCP: get_ai_server_status.
 *
 * Permission: api_keys.manage_all.
 */
export const GET = withApi(async ({ supabase, access }) => success(await aiServerView(supabase, access)), { permission: 'api_keys.manage_all' });
