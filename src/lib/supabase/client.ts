import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { PM_DB } from '@/lib/supabase/schema';

// Demo mode runs without a database (README, "Demo mode"): screens still make
// a client while they render, so it gets an address that answers nothing.
const DEMO = process.env.NEXT_PUBLIC_DEMO_MODE === 'true';

export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL || (DEMO ? 'http://demo.invalid' : ''),
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || (DEMO ? 'demo' : ''),
    { db: PM_DB }
  ) as unknown as SupabaseClient;
}
