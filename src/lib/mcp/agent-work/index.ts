import type { PmTool } from '../core';
import { BUILDER_TOOLS } from './builder';
import { REVIEWER_TOOLS } from './reviewer';
import { COORDINATOR_TOOLS } from './coordinator';

/**
 * Work tools for fleet roles that carry the rules a role's plugin used to
 * hold, enforced on the server: a builder's spec and criteria gates and day
 * timer, a reviewer's ordered verdict, a coordinator's merging writes.
 */
export const AGENT_WORK_TOOLS: PmTool[] = [
  ...BUILDER_TOOLS,
  ...REVIEWER_TOOLS,
  ...COORDINATOR_TOOLS,
];
