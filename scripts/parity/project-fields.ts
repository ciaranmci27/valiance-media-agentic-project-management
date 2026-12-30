/**
 * A project saved from the app by someone without billing or agent access:
 * a field they sent and may not change is refused by name and nothing is
 * saved; a value they were shown, sent back as it was, never blocks a save.
 */
import { createRequire } from 'node:module';
import { NextRequest } from 'next/server';
import { MEMBER_USER, OWNER_USER, type Harness } from './harness';

type Row = Record<string, unknown>;

/** Session routes read the signed-in person from cookies: this hands them whoever `person.id` is. Answers its undo. */
function installSession(h: Harness, person: { id: string }) {
  const user = () => ({ id: person.id, email: 'person@example.com', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-11-24T00:00:00Z' });
  h.setAuth(async (_request, response, url) => {
    if (url.pathname !== '/auth/v1/user') return false;
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(user()));
    return true;
  });
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const name = `sb-${new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).hostname.split('.')[0]}-auth-token`;
  const store = {
    getAll: () => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const access_token = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: person.id, role: 'authenticated', aud: 'authenticated', exp })}.sig`;
      return [{ name, value: `base64-${part({ access_token, refresh_token: 'fake-refresh', token_type: 'bearer', expires_in: 3600, expires_at: exp, user: user() })}` }];
    },
    get: (key: string) => store.getAll().find((cookie) => cookie.name === key),
    set: () => undefined,
  };
  const nextHeaders = createRequire(__filename)('next/headers') as { cookies: () => Promise<unknown> };
  const { cookies } = nextHeaders;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  nextHeaders.cookies = async () => store;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'fake-anon-key';
  return () => {
    nextHeaders.cookies = cookies;
    if (anonKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anonKey;
    h.setAuth(null);
  };
}

export async function projectFieldsArea(h: Harness) {
  const { q, check, members } = h;
  const route = await import('../../src/app/api/workspace/projects/route');
  const setup = await import('../../src/app/api/workspace/projects/setup/route');
  const person = { id: OWNER_USER };
  const restore = installSession(h, person);
  try {
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, p, 'app', 'allow' FROM unnest(ARRAY['projects.manage', 'projects.read']) p ON CONFLICT DO NOTHING`, [members.member]);
    let id = '';
    const stored = async () => (await q<Row>('SELECT name, budget_type, budget_value::float, hourly_rate::float, billing_email, repo_path, suggestion_queue_cap FROM pm.projects WHERE id = $1', [id]))[0];
    const answer = async (response: Response) => ({ status: response.status, json: await response.json() as { data?: Row; error?: string; not_allowed?: { field: string; needs: string }[] } });
    const request = (method: string, body: Row, path = '/api/workspace/projects') => new NextRequest(`http://localhost${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const patch = async (body: Row) => answer(await route.PATCH(request('PATCH', { id, ...body })));
    const create = async (body: Row) => answer(await route.POST(request('POST', body)));
    const named = (name: string) => q('SELECT id FROM pm.projects WHERE name = $1', [name]);

    // Someone with the right makes one with all of it.
    const start = await create({ name: 'Northwind Site', budget_type: 'hours', budget_value: 40, hourly_rate: 95, billing_email: 'pay@northwind.example', repo_path: 'northwind/site', member_ids: [members.owner, members.member] });
    id = String(start.json.data?.id);
    const before = JSON.stringify(await stored());
    check('project-fields: someone with the right creates with them', start.status === 201 && before.includes('"budget_value":40') && before.includes('northwind/site'), { start, before });
    person.id = MEMBER_USER;

    // Changing what they may not: refused by name, and the rest of the save with it.
    for (const [what, body, words, fields] of [
      ['a budget', { name: 'Renamed', budget_type: 'hours', budget_value: 80 }, 'the budget', 'billing.manage'],
      ['a rate', { name: 'Renamed', hourly_rate: 120 }, 'the hourly rate', 'billing.manage'],
      ['an agent setting', { name: 'Renamed', suggestion_queue_cap: 25 }, 'the agent settings', 'agents.manage'],
      ['a cleared repository', { repo_path: null }, 'the agent settings', 'agents.manage'],
    ] as [string, Row, string, string][]) {
      const refused = await patch(body);
      check(`project-fields: changing ${what} without the right is refused by name`, refused.status === 403 && !!refused.json.error?.includes(words) && /nothing was saved/i.test(refused.json.error), refused);
      check(`project-fields: changing ${what} says which permission it needs`, !!refused.json.not_allowed?.length && refused.json.not_allowed.every((entry) => entry.needs === fields && entry.field in body), refused);
      check(`project-fields: changing ${what} without the right saves nothing, the name included`, JSON.stringify(await stored()) === before, await stored());
    }
    const both = await patch({ budget_value: 80, suggestion_queue_cap: 25 });
    check('project-fields: two kinds refused at once are both named', both.status === 403 && !!both.json.error?.includes('the budget') && both.json.error.includes('the agent settings'), both);
    // The refusal never tells what a hidden value is: a right guess is refused like a wrong one.
    const guess = await patch({ budget_value: 40 });
    check('project-fields: guessing a hidden budget is refused the same way', guess.status === 403 && !JSON.stringify(guess.json).includes('40'), guess);

    // The whole project sent back as it was shown, with one real change.
    const shown = (await answer(await route.GET())).json.data as unknown as Row[];
    const asShown = shown.find((project) => project.id === id)!;
    check('project-fields: the budget is hidden from them to begin with', asShown.budget_value === null && asShown.hourly_rate === null, asShown);
    const saved = await patch({ ...asShown, billing_email: '', name: 'Northwind Shop', member_ids: undefined });
    check('project-fields: unchanged billing and agent values never block a save', saved.status === 200 && saved.json.data?.name === 'Northwind Shop', saved);
    check('project-fields: and what is stored stays', JSON.stringify(await stored()) === before.replace('Northwind Site', 'Northwind Shop'), await stored());

    // Creating.
    const made = await create({ name: 'Tailspin Budget', budget_type: 'hours', budget_value: 10 });
    check('project-fields: creating with a budget is refused by name, nothing made', made.status === 403 && !!made.json.error?.includes('the budget') && (await named('Tailspin Budget')).length === 0, made);
    const inOne = await answer(await setup.POST(request('POST', { project: { name: 'Tailspin Setup', hourly_rate: 90 } }, '/api/workspace/projects/setup')));
    check('project-fields: so is setting one up in one call', inOne.status === 403 && JSON.stringify(inOne.json).includes('the hourly rate') && (await named('Tailspin Setup')).length === 0, inOne);
    const plain = await create({ name: 'Tailspin Plain', budget_type: null, budget_value: null, hourly_rate: null, billing_email: '', bills_client: false, default_work_type: 'client', client_time_billing: 'included', autonomous_enabled: false, integration_branch: 'dev' });
    check('project-fields: creating with those left at their defaults works', plain.status === 201 && (await named('Tailspin Plain')).length === 1, plain);

    // With the right, all of it saves.
    person.id = OWNER_USER;
    const allowed = await patch({ budget_value: 80, suggestion_queue_cap: 25 });
    const after = await stored();
    check('project-fields: and someone with the right changes them', allowed.status === 200 && after.budget_value === 80 && after.suggestion_queue_cap === 25, { allowed, after });
  } finally {
    restore();
    await q("DELETE FROM pm.team_member_permissions WHERE member_id = $1 AND permission_key = ANY(ARRAY['projects.manage', 'projects.read'])", [members.member]);
  }
}
