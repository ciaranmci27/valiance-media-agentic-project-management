import type { EndpointDoc } from '../docs-data';

/** Projects, goals and brief entries. */
export const PROJECTS_ENDPOINTS: EndpointDoc[] = [
  {
    method: 'PUT', path: '/api/v1/projects/:id/credentials/:credentialId/members', group: 'Credentials',
    scopes: ['credentials.manage', "a person's own API key, never an agent (403 people_only); a connected AI tool never carries it"],
    description: 'Who the credential is shared with, as Share in the app: member_ids is the whole list afterwards, each a member of the project (422 not_project_member otherwise); [] shares it with nobody. Values are never read or answered. 404 when the credential is not in this project or is in Trash. Answers { credential_id, member_ids }. MCP: share_credential.',
    params: [
      { name: 'id', type: 'uuid', required: true, description: 'Project ID' },
      { name: 'credentialId', type: 'uuid', required: true, description: 'The credential' },
    ],
    body: [{ name: 'member_ids', type: 'uuid[]', required: true, description: 'Everyone it is shared with afterwards (up to 500)' }],
  },
];
