import { z } from 'zod';
import type { PmTool } from '../core';

const PROJECT_PATH = '/api/v1/projects/{id}';

const uuid = (what: string) => z.uuid(`${what} must be a uuid`);

/**
 * A coordinator's merging writes: what a person does in one click that the
 * REST route only offers as a whole-list replace. Each reads first and sends
 * the merged list, so nobody already there is dropped.
 */
export const COORDINATOR_TOOLS: PmTool[] = [
  {
    name: 'add_project_member',
    lead: 'Add one person to a project, keeping everyone on it.',
    progressLabel: 'Adding a project member',
    detail:
      "Reads the project's people and sends them back with this one added (update_project's member_ids replaces the whole list). Someone already on it changes nothing and answers added false. Answers the project with member_ids and added. For an agent, set_project_agent also sets up its work there. Needs projects.manage and project_members.manage.",
    input: z.object({
      project_id: uuid('project_id'),
      member_id: uuid('member_id'),
    }).strict(),
    permission: 'project_members.manage',
    requires: ['projects.manage'],
    routes: [
      { method: 'GET', path: PROJECT_PATH },
      { method: 'PATCH', path: PROJECT_PATH },
    ],
    write: true,
    destructive: false,
    idempotent: true,
    run: async (args, call) => {
      const { project_id, member_id } = args as { project_id: string; member_id: string };
      const read = await call({ method: 'GET', path: PROJECT_PATH, params: { id: project_id } });
      if (read.status !== 200 || !read.envelope?.success) return { kind: 'route', result: read };
      const project = read.envelope.data as { member_ids?: unknown } | null;
      const current = Array.isArray(project?.member_ids) ? project.member_ids.filter((id): id is string => typeof id === 'string') : [];
      if (current.includes(member_id)) return { kind: 'payload', payload: { ok: true, data: { ...project, added: false } } };
      const patched = await call({ method: 'PATCH', path: PROJECT_PATH, params: { id: project_id }, body: { member_ids: [...current, member_id] } });
      return { kind: 'route', result: patched, present: (data) => ({ ...(data as Record<string, unknown>), added: true }) };
    },
  },
];
