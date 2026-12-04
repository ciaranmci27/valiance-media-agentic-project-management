import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { notFound } from './errors';

/**
 * AI provider plans (AI Agents > Company AI > Analytics): one writer for the
 * screen's session route and the API (v1, MCP). Who may write (an Owner,
 * with the AI agents module on) is checked by each route before this.
 */

export const PROVIDER_PLAN_COLUMNS = 'id, provider, monthly_cost_usd, seats, notes, updated_at';

export const providerPlanSchema = z.object({
  provider: z.string().trim().min(1).max(100),
  monthly_cost_usd: z.number().min(0).max(1_000_000),
  seats: z.number().int().min(1).max(10_000).default(1),
  notes: z.string().trim().max(500).default(''),
}).strict();
export type ProviderPlanBody = z.infer<typeof providerPlanSchema>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Saves a provider's plan: one already listed (matched without regard to case) is changed. */
export async function saveProviderPlan(service: SupabaseClient, memberId: string, body: ProviderPlanBody) {
  const { data: plans, error: readError } = await service.from('provider_plans').select(PROVIDER_PLAN_COLUMNS);
  if (readError) throw readError;
  const existing = ((plans ?? []) as { id: string; provider: string }[]).find((plan) => plan.provider.toLowerCase() === body.provider.toLowerCase()) ?? null;
  const fields = { ...body, updated_by: memberId };
  const { data, error } = existing
    ? await service.from('provider_plans').update(fields).eq('id', existing.id).select(PROVIDER_PLAN_COLUMNS).single()
    : await service.from('provider_plans').insert(fields).select(PROVIDER_PLAN_COLUMNS).single();
  if (error) throw error;
  return { before: existing, plan: data as { id: string } & Record<string, unknown>, created: !existing };
}

/** Removes a provider's plan; Analytics stops estimating its subscription. Answers what was removed. */
export async function removeProviderPlan(service: SupabaseClient, id: string) {
  if (!UUID.test(id)) throw notFound('Provider plan');
  const { data, error } = await service.from('provider_plans').delete().eq('id', id).select('id, provider, monthly_cost_usd, seats, notes').maybeSingle();
  if (error) throw error;
  if (!data) throw notFound('Provider plan');
  return data;
}
