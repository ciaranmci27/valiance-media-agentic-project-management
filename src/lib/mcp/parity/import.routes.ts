import 'server-only';
import type { HttpMethod } from '../core';
import * as status from '@/app/api/v1/imports/asana/route';
import * as sources from '@/app/api/v1/imports/asana/sources/route';
import * as people from '@/app/api/v1/imports/asana/people/route';
import * as person from '@/app/api/v1/imports/asana/people/[id]/route';
import * as jobs from '@/app/api/v1/imports/asana/jobs/route';
import * as job from '@/app/api/v1/imports/asana/jobs/[id]/route';
import * as pause from '@/app/api/v1/imports/asana/jobs/[id]/pause/route';
import * as resume from '@/app/api/v1/imports/asana/jobs/[id]/resume/route';
import * as cancel from '@/app/api/v1/imports/asana/jobs/[id]/cancel/route';
import * as results from '@/app/api/v1/imports/asana/jobs/[id]/results/route';

/** Import from Asana: the v1 route module behind each tool path (routes.ts merges these). */
export const IMPORT_ROUTE_MODULES: Record<string, Partial<Record<HttpMethod, unknown>>> = {
  '/api/v1/imports/asana': status,
  '/api/v1/imports/asana/sources': sources,
  '/api/v1/imports/asana/people': people,
  '/api/v1/imports/asana/people/{id}': person,
  '/api/v1/imports/asana/jobs': jobs,
  '/api/v1/imports/asana/jobs/{id}': job,
  '/api/v1/imports/asana/jobs/{id}/pause': pause,
  '/api/v1/imports/asana/jobs/{id}/resume': resume,
  '/api/v1/imports/asana/jobs/{id}/cancel': cancel,
  '/api/v1/imports/asana/jobs/{id}/results': results,
};
