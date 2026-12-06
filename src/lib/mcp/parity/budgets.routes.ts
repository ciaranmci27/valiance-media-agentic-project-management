import 'server-only';
import type { HttpMethod } from '../core';
import * as aiBudgets from '@/app/api/v1/ai-budgets/route';
import * as aiBudgetUsage from '@/app/api/v1/ai-budgets/usage/route';
import * as myAiBudget from '@/app/api/v1/ai-budgets/mine/route';
import * as extendAiBudget from '@/app/api/v1/ai-budgets/extend/route';

/** AI budgets: the v1 route module behind each tool path (routes.ts merges these). */
export const BUDGETS_ROUTE_MODULES: Record<string, Partial<Record<HttpMethod, unknown>>> = {
  '/api/v1/ai-budgets': aiBudgets,
  '/api/v1/ai-budgets/usage': aiBudgetUsage,
  '/api/v1/ai-budgets/mine': myAiBudget,
  '/api/v1/ai-budgets/extend': extendAiBudget,
};
