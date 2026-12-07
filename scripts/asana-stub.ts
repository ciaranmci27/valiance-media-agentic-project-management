/**
 * A stand-in for Asana's REST API (the parts Import from Asana reads), for
 * scripts/verify-asana-import.ts and the local stack's browser check: point
 * ASANA_API_URL at it. Its data is plain objects the caller can change
 * between runs, and it can answer 429s or drop connections on purpose.
 *
 *   npx tsx scripts/asana-stub.ts 3099    (serves the sample data, token "stub-token")
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/* eslint-disable @typescript-eslint/no-explicit-any -- the stub's records are Asana's JSON, read loosely */
export interface StubData {
  token: string;
  me: { gid: string; name: string; email: string };
  workspaces: { gid: string; name: string }[];
  users: { gid: string; name: string; email: string | null }[];
  projects: any[];
  /** Top-level tasks by project gid, in order. */
  tasks: Record<string, any[]>;
  /** Subtasks by parent task gid. */
  subtasks: Record<string, any[]>;
  stories: Record<string, any[]>;
  attachments: Record<string, any[]>;
  /** Bytes served at /files/<name>. */
  files: Record<string, Buffer>;
  /** Sections by project gid, in order; without, the sections its tasks sit in. */
  sections?: Record<string, { gid: string; name: string }[]>;
  /** Asana project members (user gids) by project gid. */
  projectMembers?: Record<string, string[]>;
}

export interface Stub {
  url: string;
  data: StubData;
  /** Every request, as METHOD path?query. */
  log: string[];
  /** The next N API requests answer 429 with this Retry-After. */
  throttle: (count: number, retryAfter: number) => void;
  /** Requests whose path matches answer by dropping the connection, this many times. */
  drop: (pattern: RegExp, times: number) => void;
  /** Requests whose path matches answer this many ms late (0 to stop). */
  delay: (pattern: RegExp, ms: number) => void;
  served429: number;
  close: () => Promise<void>;
}

export function sampleData(): StubData {
  const task = (gid: string, name: string, extra: Record<string, unknown> = {}) => ({
    gid, name, notes: `${name} notes`, resource_subtype: 'default_task', assignee: null, completed: false, completed_at: null,
    created_at: '2026-03-01T10:00:00.000Z', due_on: null, due_at: null, start_on: null, tags: [], memberships: [],
    custom_fields: [], dependencies: [], num_subtasks: 0, parent: null, permalink_url: `https://app.asana.com/0/0/${gid}`, ...extra,
  });
  const inSection = (project: string, name: string) => [{ project: { gid: project }, section: { gid: `sec-${name}`, name } }];
  return {
    token: 'stub-token',
    me: { gid: '9000', name: 'Olive Owner', email: 'owner@example.com' },
    workspaces: [{ gid: '1001', name: 'Acme Asana' }],
    users: [
      { gid: '9000', name: 'Olive Owner', email: 'owner@example.com' },
      { gid: '9001', name: 'Max Member', email: 'MEMBER@example.com' },
      { gid: '9002', name: 'Zed Outsider', email: 'zed@elsewhere.test' },
    ],
    projects: [
      { gid: '2001', name: 'Website relaunch', notes: 'The new site', color: 'dark-blue', archived: false, completed: false, start_on: '2026-03-01', due_on: '2026-06-30', created_at: '2026-02-20T09:00:00.000Z', permalink_url: 'https://app.asana.com/0/2001' },
      { gid: '2002', name: 'Old campaign', notes: '', color: 'light-green', archived: true, completed: false, start_on: null, due_on: null, created_at: '2025-01-05T09:00:00.000Z', permalink_url: 'https://app.asana.com/0/2002' },
    ],
    tasks: {
      '2001': [
        task('3001', 'Design the homepage', {
          assignee: { gid: '9001', name: 'Max Member', email: 'member@example.com' }, memberships: inSection('2001', 'In progress'),
          tags: [{ gid: 't1', name: 'Design' }], custom_fields: [{ gid: 'cf1', name: 'Priority', display_value: 'High' }, { gid: 'cf2', name: 'Effort', display_value: '3' }],
          dependencies: [{ gid: '3002' }], due_on: '2026-04-15', start_on: '2026-04-01',
        }),
        task('3002', 'Write the copy', {
          assignee: { gid: '9002', name: 'Zed Outsider', email: 'zed@elsewhere.test' }, memberships: inSection('2001', 'Done'),
          completed: true, completed_at: '2026-03-20T16:00:00.000Z',
        }),
        task('3003', 'Launch checklist', { memberships: inSection('2001', 'Untitled section'), num_subtasks: 1 }),
      ],
      '2002': [task('3101', 'Retired ad set', { completed: true, completed_at: '2025-02-01T12:00:00.000Z' })],
    },
    subtasks: {
      '3003': [task('3201', 'Check the forms', { num_subtasks: 1, parent: { gid: '3003', name: 'Launch checklist' } })],
      '3201': [task('3301', 'Test the contact form', { parent: { gid: '3201', name: 'Check the forms' } })],
    },
    stories: {
      '3001': [
        { gid: '4001', type: 'comment', resource_subtype: 'comment_added', text: 'Looks good to me', created_at: '2026-03-02T11:00:00.000Z', created_by: { gid: '9001', name: 'Max Member' } },
        { gid: '4002', type: 'comment', resource_subtype: 'comment_added', text: 'Can we try blue?', created_at: '2026-03-03T11:00:00.000Z', created_by: { gid: '9002', name: 'Zed Outsider' } },
        { gid: '4003', type: 'system', resource_subtype: 'assigned', text: 'assigned to Max', created_at: '2026-03-01T11:00:00.000Z', created_by: { gid: '9000', name: 'Olive Owner' } },
      ],
    },
    attachments: {
      '3001': [
        { gid: '5001', name: 'mockup.png', host: 'asana', download_url: '/files/mockup.png', view_url: 'https://app.asana.com/app/asana/-/get_asset?asset_id=5001', permanent_url: 'https://app.asana.com/app/asana/-/get_asset?asset_id=5001', size: 8, created_at: '2026-03-02T12:00:00.000Z' },
        { gid: '5002', name: 'Brief', host: 'gdrive', download_url: null, view_url: 'https://drive.google.com/file/d/abc/view', permanent_url: null, size: null, created_at: '2026-03-02T12:30:00.000Z' },
      ],
    },
    files: { 'mockup.png': Buffer.from('\x89PNG\r\n\x1a\nstub', 'binary') },
  };
}

export async function startAsanaStub(data: StubData = sampleData(), port = 0): Promise<Stub> {
  const log: string[] = [];
  let throttleLeft = 0;
  let throttleAfter = 1;
  const drops: { pattern: RegExp; times: number }[] = [];
  const delays: { pattern: RegExp; ms: number }[] = [];
  const stub = {} as Stub;
  stub.served429 = 0;

  const send = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    response.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    response.end(JSON.stringify(body));
  };
  const paged = (response: ServerResponse, url: URL, rows: any[]) => {
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 100) || 100, 100);
    const raw = url.searchParams.get('offset');
    // Asana's page tokens expire: one it does not know is a 400.
    if (raw !== null && !/^\d+$/.test(raw)) return send(response, 400, { errors: [{ message: 'offset: Your pagination token has expired.' }] });
    const offset = Number(raw ?? 0) || 0;
    const slice = rows.slice(offset, offset + limit);
    const next = offset + limit < rows.length ? { offset: String(offset + limit), path: '', uri: '' } : null;
    send(response, 200, { data: slice, next_page: next });
  };

  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? '/', 'http://stub');
    const late = delays.find((d) => d.ms > 0 && d.pattern.test(url.pathname));
    if (late) await new Promise((resolve) => setTimeout(resolve, late.ms));
    log.push(`${request.method} ${url.pathname}${url.search}`);
    const drop = drops.find((d) => d.times > 0 && d.pattern.test(url.pathname));
    if (drop) {
      drop.times--;
      request.socket.destroy();
      return;
    }
    if (url.pathname.startsWith('/files/')) {
      const bytes = data.files[decodeURIComponent(url.pathname.slice(7))];
      if (!bytes) return send(response, 404, {});
      response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(bytes.length) });
      response.end(bytes);
      return;
    }
    if (request.headers.authorization !== `Bearer ${data.token}`) return send(response, 401, { errors: [{ message: 'Not Authorized' }] });
    if (throttleLeft > 0) {
      throttleLeft--;
      stub.served429++;
      return send(response, 429, { errors: [{ message: 'Too many requests' }] }, { 'Retry-After': String(throttleAfter) });
    }
    const path = url.pathname.replace(/^\/api\/1\.0/, '');
    let match: RegExpExecArray | null;
    if (path === '/users/me') return send(response, 200, { data: { ...data.me, workspaces: data.workspaces } });
    if (path === '/users') return paged(response, url, data.users);
    if ((match = /^\/users\/(\d+)$/.exec(path))) {
      const user = data.users.find((u) => u.gid === match![1]);
      return user ? send(response, 200, { data: user }) : send(response, 404, { errors: [{ message: 'Not found' }] });
    }
    if (path === '/projects') return paged(response, url, data.projects.map((p) => ({ gid: p.gid, name: p.name, archived: p.archived })));
    if ((match = /^\/projects\/(\d+)\/sections$/.exec(path))) {
      // Given ones, else the sections its tasks sit in, in the order met.
      const given = data.sections?.[match[1]];
      if (given) return paged(response, url, given);
      const met = new Map<string, any>();
      for (const task of data.tasks[match[1]] ?? []) {
        for (const m of task.memberships ?? []) if (m.project?.gid === match[1] && m.section?.gid && !met.has(m.section.gid)) met.set(m.section.gid, { gid: m.section.gid, name: m.section.name });
      }
      return paged(response, url, [...met.values()]);
    }
    if ((match = /^\/projects\/(\d+)\/project_memberships$/.exec(path))) {
      return paged(response, url, (data.projectMembers?.[match[1]] ?? []).map((gid) => ({ gid: `pm-${match![1]}-${gid}`, user: data.users.find((u) => u.gid === gid) ?? { gid } })));
    }
    if ((match = /^\/tasks\/(\d+)$/.exec(path))) {
      const all = [...Object.values(data.tasks).flat(), ...Object.values(data.subtasks).flat()];
      const task = all.find((t) => t.gid === match![1]);
      return task ? send(response, 200, { data: task }) : send(response, 404, { errors: [{ message: 'Not found' }] });
    }
    if ((match = /^\/projects\/(\d+)\/task_counts$/.exec(path))) {
      return send(response, 200, { data: { num_tasks: (data.tasks[match[1]] ?? []).length } });
    }
    if ((match = /^\/projects\/(\d+)$/.exec(path))) {
      const project = data.projects.find((p) => p.gid === match![1]);
      return project ? send(response, 200, { data: project }) : send(response, 404, { errors: [{ message: 'Not found' }] });
    }
    if (path === '/tasks') return paged(response, url, data.tasks[url.searchParams.get('project') ?? ''] ?? []);
    if ((match = /^\/tasks\/(\d+)\/subtasks$/.exec(path))) return paged(response, url, data.subtasks[match[1]] ?? []);
    if ((match = /^\/tasks\/(\d+)\/stories$/.exec(path))) return paged(response, url, data.stories[match[1]] ?? []);
    if (path === '/attachments') {
      const rows = (data.attachments[url.searchParams.get('parent') ?? ''] ?? []).map((a) => ({
        ...a, download_url: a.download_url?.startsWith('/') ? `${stub.url.replace(/\/api\/1\.0$/, '')}${a.download_url}` : a.download_url,
      }));
      return paged(response, url, rows);
    }
    send(response, 404, { errors: [{ message: `No route ${path}` }] });
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  Object.assign(stub, {
    url: `http://127.0.0.1:${address.port}/api/1.0`,
    data,
    log,
    throttle: (count: number, retryAfter: number) => { throttleLeft = count; throttleAfter = retryAfter; },
    drop: (pattern: RegExp, times: number) => { drops.push({ pattern, times }); },
    delay: (pattern: RegExp, ms: number) => { delays.push({ pattern, ms }); },
    close: () => new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  });
  return stub;
}

if (require.main === module) {
  const port = Number(process.argv[2] ?? 3099);
  const data = sampleData();
  // ASANA_STUB_EMAILS=a@x.test,b@x.test: the first two people's emails, to match a local stack's members.
  const emails = (process.env.ASANA_STUB_EMAILS ?? '').split(',').map((e) => e.trim()).filter(Boolean);
  emails.slice(0, 2).forEach((email, index) => { data.users[index].email = email; });
  void startAsanaStub(data, port).then((stub) => console.log(`Asana stub on ${stub.url} (token stub-token)`));
}
