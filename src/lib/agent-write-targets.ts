import type { LogoKind } from './brand/types';

/** Route parameters are typed records, not display strings. The decision
 * maker needs both the parent and the actual record being changed. */
export const targetLabels = {
  agent: 'Agent', member: 'Team member', group: 'Group', key: 'API key', plan: 'Provider plan',
  inbox: 'Inbox', inboxMember: 'Member losing access', setup: 'Assistant setup',
  agentTemplate: 'Agent template', profile: 'Agent profile',
  identity: 'Linked account', address: 'Mail address', domain: 'Mail domain', connection: 'Connection',
  channel: 'Channel', webhook: 'Webhook', delivery: 'Delivery',
  project: 'Project', projectContact: 'Contact', projectNote: 'Project note', credential: 'Credential',
  goal: 'Goal', rate: 'Hourly rate', initiative: 'Section', entry: 'Entry', invoice: 'Invoice',
  payment: 'Payment', update: 'Portal update', attachment: 'Attachment', time: 'Time entry', retainer: 'Retainer',
  task: 'Task', criterion: 'Acceptance criterion', comment: 'Comment', file: 'Task file', subtask: 'Subtask',
  taskTemplate: 'Task template', contact: 'Contact', entityFile: 'File', lead: 'Lead', leadContact: 'Contact',
  leadField: 'Field', interaction: 'Interaction', proposal: 'Proposal', reminder: 'Reminder', schedule: 'Schedule',
  asanaPerson: 'Asana match',
} as const;
export type ReviewReference = keyof typeof targetLabels;

export function isProjectViewWrite(method: unknown, path: unknown): boolean {
  return method === 'PUT' && typeof path === 'string' && /^\/api\/v1\/project-experience\/?$/.test(path);
}

const logoNames: Record<LogoKind, string> = {
  light: 'Light theme logo', dark: 'Dark theme logo', favicon: 'Favicon', square_dark: 'Dark theme square logo',
};

export function logoKind(query: string): LogoKind | null {
  const kinds = new URLSearchParams(query).getAll('kind');
  if (kinds.length !== 1 || !Object.hasOwn(logoNames, kinds[0])) return null;
  return kinds[0] as LogoKind;
}

export function logoTarget(query: string): string | null {
  const kind = logoKind(query);
  return kind && logoNames[kind];
}

// Only these exact actions can unlock a financial, deletion or access
// approval. verify-agent-autonomy walks every registered write on disk.
const actions = {
  'DELETE /agent-profiles/:profile': 'archive an agent profile',
  'DELETE /agent-templates/:agentTemplate': 'archive an agent template',
  'DELETE /assistant-setups/:setup': 'remove an assistant setup',
  'DELETE /chat/connections/:connection': 'disconnect a chat service',
  'DELETE /chat/connections/:connection/channels/:channel': 'remove a channel from a chat connection',
  'DELETE /contacts/:contact': 'move a contact to Trash',
  'DELETE /entity-files/:entityFile': 'move a file to Trash',
  'DELETE /groups/:group': 'move a group to Trash',
  'DELETE /groups/:group/members/:member': 'remove a member from a group',
  'DELETE /identities/:identity': 'unlink a team member’s account',
  'DELETE /imports/asana/people/:asanaPerson': 'remove a saved Asana match',
  'DELETE /inbox/addresses/:address': 'remove a mail address',
  'DELETE /inbox/domains/:domain': 'remove a mail domain',
  'DELETE /inbox/inboxes/:inbox/members/:inboxMember': 'remove access to an inbox',
  'DELETE /leads/:lead': 'move a lead to Trash',
  'DELETE /leads/:lead/contacts/:leadContact': 'unlink a contact from a lead',
  'DELETE /leads/:lead/fields/:leadField': 'remove a field from a lead',
  'DELETE /leads/:lead/interactions/:interaction': 'remove a lead interaction',
  'DELETE /leads/:lead/proposals/:proposal': 'remove a proposal from a lead',
  'DELETE /projects/:project': 'move a project to Trash',
  'DELETE /projects/:project/agents/:agent': 'remove an agent from a project',
  'DELETE /projects/:project/contacts/:projectContact': 'unlink a contact from a project',
  'DELETE /projects/:project/context/:projectNote': 'remove a project note',
  'DELETE /projects/:project/credentials/:credential': 'move a shared credential to Trash',
  'DELETE /projects/:project/goals/:goal': 'remove a project goal',
  'DELETE /projects/:project/hourly-rates/:rate': 'remove a project’s hourly rate',
  'DELETE /projects/:project/initiatives/:initiative': 'remove a project section',
  'DELETE /projects/:project/initiatives/:initiative/entries/:entry': 'remove an entry from a project section',
  'DELETE /projects/:project/invoices/:invoice': 'move an invoice to Trash',
  'DELETE /projects/:project/invoices/:invoice/payments/:payment': 'remove a payment from an invoice',
  'DELETE /projects/:project/portal/updates/:update': 'remove a client portal update',
  'DELETE /projects/:project/portal/updates/:update/attachments/:attachment': 'remove an attachment from a portal update',
  'DELETE /projects/:project/time-entries/:time': 'move a time entry to Trash',
  'DELETE /reminders/:reminder': 'move a reminder to Trash',
  'DELETE /schedules/:schedule': 'delete a schedule',
  'DELETE /task-templates/:taskTemplate': 'move a task template to Trash',
  'DELETE /tasks/:task': 'delete a task',
  'DELETE /tasks/:task/acceptance-criteria/:criterion': 'remove a task’s acceptance criterion',
  'DELETE /tasks/:task/comments/:comment': 'remove a task comment',
  'DELETE /tasks/:task/files/:file': 'remove a file from a task',
  'DELETE /tasks/:task/repeat': 'stop a repeating task',
  'DELETE /tasks/:task/subtasks/:subtask': 'remove a subtask',
  'DELETE /team-members/:member': 'remove a team member',
  'DELETE /webhook-endpoints/:webhook': 'remove a webhook endpoint',
  'DELETE /workspace/brand/logo': 'remove a workspace logo',
  'DELETE /workspace/provider-plans/:plan': 'remove an AI provider plan',
  'PATCH /agent-profiles/:profile': 'edit an agent profile',
  'PATCH /agent-templates/:agentTemplate': 'edit an agent template',
  'PATCH /agents/:agent': 'change an agent’s settings',
  'PATCH /agents/:agent/projects': 'change an agent’s projects',
  'PATCH /api-keys/:key': 'edit an API key',
  'PATCH /assistant-setups/:setup': 'edit an assistant setup',
  'PATCH /assistants/settings': 'change personal assistant settings',
  'PATCH /billing/invoice-details': 'change company details on invoices',
  'PATCH /chat/connections/:connection': 'edit a chat connection',
  'PATCH /chat/connections/:connection/channels/:channel': 'change a chat channel’s settings',
  'PATCH /groups/:group': 'edit a group',
  'PATCH /groups/:group/members/:member': 'change a member’s role in a group',
  'PATCH /inbox/addresses/:address': 'change a mail address',
  'PATCH /inbox/inboxes/:inbox': 'change an inbox’s settings',
  'PATCH /projects/:project/billing-plan': 'change a project’s billing plan',
  'PATCH /projects/:project/credentials/:credential': 'edit a shared credential',
  'PATCH /projects/:project/invoices/:invoice': 'edit an invoice',
  'PATCH /projects/:project/retainers/:retainer': 'edit a retainer',
  'PATCH /team-members/:member': 'edit a team member',
  'PATCH /time/hour-approvals': 'change automatic approval of new hours',
  'PATCH /webhook-endpoints/:webhook': 'edit a webhook endpoint',
  'PATCH /workspace/brand': 'change workspace branding',
  'PATCH /workspace/key-settings': 'change API key settings',
  'PATCH /workspace/key-settings/personal': 'change personal API key settings',
  'PATCH /workspace/region': 'change workspace region settings',
  'POST /agent-profiles': 'create an agent profile',
  'POST /agent-registries/import': 'import agent profiles and templates',
  'POST /agent-templates': 'create an agent template',
  'POST /agents': 'create an agent',
  'POST /agents/hire': 'create an agent',
  'POST /agents/import': 'import an agent',
  'POST /agents/:agent/template': 'apply a template to an agent',
  'POST /ai-server/agents/:agent/key': 'issue an agent key to the AI server',
  'POST /ai-server/agents/:agent/key/rotate': 'replace an agent key on the AI server',
  'POST /ai-server/keys/:key/move-runtime': 'move a key to another runtime',
  'POST /api-keys': 'issue an API key',
  'POST /api-keys/revoke-unused': 'revoke unused API keys',
  'POST /api-keys/:key/pause': 'pause an API key',
  'POST /api-keys/:key/resume': 'reactivate an API key',
  'POST /api-keys/:key/revoke': 'revoke an API key',
  'POST /api-keys/:key/rotate': 'replace an API key',
  'POST /assistant-setups': 'add an assistant setup',
  'POST /assistants/bind': 'change who an assistant works for',
  'POST /assistants/for-person': 'create a personal assistant',
  'POST /assistants/provision': 'set up assistants for eligible team members',
  'POST /assistants/:agent/key': 'issue a personal assistant key',
  'POST /chat/connections/:connection/channels': 'connect a chat channel',
  'POST /groups': 'create a group',
  'POST /groups/:group/members': 'add members to a group',
  'POST /identities': 'link an account to a team member',
  'POST /identities/:identity/move': 'move a linked account to another team member',
  'POST /inbox/addresses': 'add a mail address',
  'POST /inbox/addresses/ignored': 'ignore a mail address',
  'POST /inbox/domains': 'add a mail domain',
  'POST /inbox/inboxes': 'create an inbox',
  'POST /inbox/inboxes/:inbox/make-personal': 'make a shared inbox personal',
  'POST /inbox/inboxes/:inbox/members': 'grant access to an inbox',
  'POST /projects/:project/client-notifications': 'email the primary client a project update',
  'POST /projects/:project/portal/updates': 'publish an update for everyone with access to the client portal',
  'POST /projects/:project/credentials': 'add a shared credential',
  'POST /projects/:project/hourly-rates': 'set a project’s hourly rate',
  'POST /projects/:project/invoice-drafts': 'save an unsent invoice draft',
  'POST /projects/:project/invoice-drafts/:invoice': 'correct an unsent invoice draft',
  'POST /projects/:project/invoices': 'create an invoice',
  'POST /projects/:project/invoices/:invoice/payments': 'record a payment on an invoice',
  'POST /projects/:project/retainers': 'create a retainer',
  'POST /projects/:project/retainers/:retainer/amounts': 'set a retainer amount',
  'POST /projects/:project/retainers/:retainer/periods': 'add a retainer period',
  'POST /team-members': 'add a team member',
  'POST /team-members/:member/email': 'change a team member’s email address',
  'POST /team-members/:member/invite': 'send a team invitation',
  'POST /webhook-endpoints': 'create a webhook endpoint',
  'POST /webhook-endpoints/:webhook/deliveries/:delivery/requeue': 'retry a webhook delivery',
  'POST /webhook-endpoints/:webhook/secret': 'replace a webhook secret',
  'POST /workspace/brand/logo': 'upload a workspace logo',
  'PUT /agents/pause-all': 'change the pause setting for all agents',
  'PUT /agents/:agent/access': 'change who can use an agent',
  'PUT /agents/:agent/powers': 'change what an agent may do',
  'PUT /api-keys/:key/agents': 'change the agents assigned to an API key',
  'PUT /chat/connections/:connection/agents': 'change the agents on a chat connection',
  'PUT /inbox/inboxes/:inbox': 'change an inbox’s settings',
  'PUT /inbox/relay-domain': 'set the mail relay domain',
  'PUT /project-experience': 'change shared project defaults',
  'PUT /projects/:project/agents/:agent': 'change an agent’s project access',
  'PUT /workspace/analytics-exclusions': 'change which visits analytics excludes',
  'PUT /workspace/audit-settings': 'change audit settings',
  'PUT /workspace/data-retention': 'change how long workspace data is kept',
  'PUT /workspace/modules': 'change the available workspace modules',
  'PUT /workspace/provider-plans': 'set an AI provider plan',
  'PUT /workspace/webhook-retries': 'change webhook retry settings',
};

const routes = Object.entries(actions).map(([route, action]) => {
  const kinds: ReviewReference[] = [];
  const pattern = route.replace(/:(\w+)/g, (_, name: string) => {
    if (!Object.hasOwn(targetLabels, name)) throw new Error('Unknown approval target ' + name);
    kinds.push(name as ReviewReference);
    if (name === 'profile') return '([a-z][a-z0-9-]{0,39})';
    if (name === 'agentTemplate') return '([a-z0-9][a-z0-9-]{0,99})';
    if (name === 'asanaPerson') return '([0-9]{1,40})';
    return '([a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12})';
  });
  return { match: new RegExp('^' + pattern + '/?$'), kinds, action, logo: route.endsWith('/workspace/brand/logo') };
});

export function reviewRoute(method: string, path: string) {
  if (!path.startsWith('/api/v1/')) return null;
  const key = method + ' ' + path.slice('/api/v1'.length);
  for (const route of routes) {
    const match = route.match.exec(key);
    if (match) return {
      action: route.action, logo: route.logo,
      targets: route.kinds.map((kind, i) => ({ kind, id: match[i + 1].toLowerCase() })),
    };
  }
  return null;
}
