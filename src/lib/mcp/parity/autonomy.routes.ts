import 'server-only';
import type { HttpMethod } from '../core';
import * as agentAutonomy from '@/app/api/v1/agents/[id]/autonomy/route';
import * as agentAutonomyRequest from '@/app/api/v1/agents/[id]/autonomy/request/route';
import * as agentAutonomyHintDismiss from '@/app/api/v1/agents/[id]/autonomy/hint/dismiss/route';

/** Autonomy levels: the v1 route module behind each tool path (routes.ts merges these). */
export const AUTONOMY_ROUTE_MODULES: Record<string, Partial<Record<HttpMethod, unknown>>> = {
  '/api/v1/agents/{id}/autonomy': agentAutonomy,
  '/api/v1/agents/{id}/autonomy/request': agentAutonomyRequest,
  '/api/v1/agents/{id}/autonomy/hint/dismiss': agentAutonomyHintDismiss,
};
