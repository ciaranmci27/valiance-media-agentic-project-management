import type { SupabaseClient } from '@supabase/supabase-js';

// The only credentials on the socket are the same public key shipped to
// browsers and a rotating, content-free topic. All reads still use withApi.
export async function runtimeWake(service: SupabaseClient, key: string, instance: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anon || !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(url)
    || !instance || instance.length > 100) return null;
  try {
    if (!anon.startsWith('sb_publishable_') && JSON.parse(Buffer.from(anon.split('.')[1], 'base64url').toString()).role !== 'anon') return null;
    const { data, error } = await service.rpc('runtime_wake_lease', { p_key: key, p_instance: instance });
    if (error || !data?.topic) return null;
    return { ...data, url, anon };
  } catch {
    return null; // Before migration or without Realtime, use ordinary long polls.
  }
}
