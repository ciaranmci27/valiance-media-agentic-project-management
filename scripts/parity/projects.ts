import { randomUUID } from 'node:crypto';
import type { Harness } from './harness';

/**
 * Projects, goals and brief entries: update_project reports what it left
 * alone and keeps budget history, archive round-trips, goals and brief
 * entries change over MCP as the app changes them, and the portal tools
 * never show the client's link token or PIN.
 */
export async function projectsArea(h: Harness) {
  const { q, key, call, tool, check, members } = h;
  const project = await import('../../src/app/api/v1/projects/[id]/route');

  const P = (await q<{ id: string }>("INSERT INTO pm.projects (name) VALUES ('Northwind Rebrand') RETURNING id"))[0].id;
  await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2), ($1, $3)', [P, members.member, members.agent]);
  const ownerKey = await key(members.owner, ['projects.read', 'projects.read_all', 'projects.manage', 'project_members.manage', 'billing.manage',
    'goals.read', 'goals.manage', 'project_context.read', 'project_context.manage', 'contacts.read', 'contacts.manage', 'portal.read', 'portal.manage']);
  // Without billing.manage: billing fields are left alone, and now the answer says so.
  const plainKey = await key(members.owner, ['projects.read', 'projects.read_all', 'projects.manage']);
  const agentKey = await key(members.agent, ['projects.read', 'project_context.read', 'project_context.manage', 'goals.read', 'goals.manage', 'tasks.read']);

  // -- update_project -------------------------------------------------------
  const plain = await call(project.PATCH, plainKey, 'PATCH', `/api/v1/projects/${P}`, { id: P }, { name: 'Northwind Rebrand 2027', budget_value: 120, budget_type: 'hours' });
  check('projects: without billing.manage the name changes and the budget is left alone, named in meta.ignored_fields',
    plain.status === 200 && plain.json.data?.name === 'Northwind Rebrand 2027' && plain.json.data?.budget_value === null
    && JSON.stringify(plain.json.meta?.ignored_fields?.map((f: { field: string }) => f.field).sort()) === JSON.stringify(['budget_type', 'budget_value'])
    && plain.json.meta.ignored_fields.every((f: { needs: string }) => f.needs === 'billing.manage'), plain.json);
  const plainMembers = await call(project.PATCH, plainKey, 'PATCH', `/api/v1/projects/${P}`, { id: P }, { member_ids: [members.member] });
  check('projects: replacing the people needs project_members.manage', plainMembers.status === 403, plainMembers.json);

  const budget = await tool(ownerKey, 'update_project', { project_id: P, budget_type: 'hours', budget_value: 80, member_ids: [members.member, members.admin, members.agent] });
  check('projects mcp: update_project sets the budget and the people', budget.listed && budget.result.ok === true && Number(budget.result.data?.budget_value) === 80
    && !budget.result.meta?.ignored_fields, budget.result);
  // -- create: nothing dropped in silence -------------------------------------------
  const collection = await import('../../src/app/api/v1/projects/route');
  const setup = await import('../../src/app/api/v1/projects/setup/route');
  const billed = { hourly_rate: 95, budget_type: 'hours', budget_value: 40, time_tracking_enabled: false, client_time_billing: 'included' };
  const storedProject = async (id: string) => (await q<Record<string, unknown>>('SELECT * FROM pm.projects WHERE id = $1', [id]))[0] ?? {};
  const creatorScopes = ['projects.read', 'projects.read_all', 'projects.create', 'projects.manage', 'project_members.manage'];
  const billingCreator = await key(members.owner, [...creatorScopes, 'billing.manage']);
  const plainCreator = await key(members.owner, creatorScopes);
  const madeFull = await call(collection.POST, billingCreator, 'POST', '/api/v1/projects', {}, { name: 'Create Full', ...billed });
  const fullRow = await storedProject(madeFull.json.data?.id);
  check('projects: a create saves the rate, budget and time switches it was sent', madeFull.status === 201 && Number(fullRow.hourly_rate) === 95 && fullRow.budget_type === 'hours'
    && Number(fullRow.budget_value) === 40 && fullRow.time_tracking_enabled === false && fullRow.client_time_billing === 'included' && !madeFull.json.meta?.ignored_fields, { body: madeFull.json, fullRow });
  const madePlain = await call(collection.POST, plainCreator, 'POST', '/api/v1/projects', {}, { name: 'Create Plain', hourly_rate: 95, budget_type: 'hours', budget_value: 40 });
  const plainRow = await storedProject(madePlain.json.data?.id);
  check('projects: without billing.manage a create leaves the money out and names it', madePlain.status === 201 && plainRow.budget_value === null && Number(plainRow.hourly_rate ?? 0) !== 95
    && JSON.stringify((madePlain.json.meta?.ignored_fields ?? []).map((f: { field: string }) => f.field).sort()) === JSON.stringify(['budget_type', 'budget_value', 'hourly_rate']), { body: madePlain.json, plainRow });
  const madeBare = await call(collection.POST, plainCreator, 'POST', '/api/v1/projects', {}, { name: 'Create Bare' });
  check('projects: a create that sent no billing names nothing', madeBare.status === 201 && !madeBare.json.meta?.ignored_fields, madeBare.json);
  const madeSetup = await call(setup.POST, plainCreator, 'POST', '/api/v1/projects/setup', {}, { project: { name: 'Setup Plain', hourly_rate: 95 } });
  check('projects: setup names it too', madeSetup.status === 201 && madeSetup.json.meta?.ignored_fields?.[0]?.field === 'hourly_rate', madeSetup.json);

  // -- billed to a client, and the fixed price ----------------------------------------
  const madeHourly = await call(collection.POST, billingCreator, 'POST', '/api/v1/projects', {}, { name: 'Create Hourly', client_time_billing: 'hourly', hourly_rate: 95 });
  check('projects: a create that turns on hourly billing bills a client', madeHourly.status === 201 && madeHourly.json.data?.bills_client === true, madeHourly.json);
  const madeFixed = await call(collection.POST, billingCreator, 'POST', '/api/v1/projects', {}, { name: 'Create Fixed', fixed_price: 5000 });
  check('projects: a create with a fixed price keeps it and bills a client', madeFixed.status === 201 && madeFixed.json.data?.bills_client === true && Number(madeFixed.json.data?.fixed_price) === 5000, madeFixed.json);
  check('projects: a create that says nothing of billing does not', madeBare.json.data?.id && (await storedProject(madeBare.json.data.id)).bills_client === false, madeBare.json);
  const fixedId = madeFixed.json.data?.id as string;
  const billingPatch = await key(members.owner, [...creatorScopes, 'billing.manage']);
  const stopped = await call(project.PATCH, billingPatch, 'PATCH', `/api/v1/projects/${fixedId}`, { id: fixedId }, { bills_client: false });
  check('projects: turning billing off keeps the price', stopped.status === 200 && stopped.json.data?.bills_client === false && Number(stopped.json.data?.fixed_price) === 5000, stopped.json);
  const noBilling = await call(project.PATCH, plainCreator, 'PATCH', `/api/v1/projects/${fixedId}`, { id: fixedId }, { bills_client: true, fixed_price: 1 });
  const fixedRow = await storedProject(fixedId);
  check('projects: without billing.manage neither changes, and both are named', noBilling.status === 200 && fixedRow.bills_client === false && Number(fixedRow.fixed_price) === 5000
    && JSON.stringify(noBilling.json.meta?.ignored_fields?.map((f: { field: string }) => f.field).sort()) === JSON.stringify(['bills_client', 'fixed_price']), noBilling.json);
  await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [fixedId, members.member]);
  const memberReader = await key(members.member, ['projects.read']);
  const [seenPlain, seenBilling] = [
    await call(project.GET, memberReader, 'GET', `/api/v1/projects/${fixedId}`, { id: fixedId }),
    await call(project.GET, billingPatch, 'GET', `/api/v1/projects/${fixedId}`, { id: fixedId }),
  ];
  check('projects: the price is read with the other billing fields, whether it bills by anyone', seenPlain.json.data?.fixed_price === null && seenPlain.json.data?.bills_client === false
    && Number(seenBilling.json.data?.fixed_price) === 5000 && seenBilling.json.data?.bills_client === false, { plain: [seenPlain.json.data?.fixed_price, seenPlain.json.data?.bills_client], billing: [seenBilling.json.data?.fixed_price, seenBilling.json.data?.bills_client] });
  const viaTool = await tool(ownerKey, 'update_project', { project_id: fixedId, bills_client: true, fixed_price: 6000 });
  check('projects mcp: update_project sets both', viaTool.result.ok === true && viaTool.result.data?.bills_client === true && Number(viaTool.result.data?.fixed_price) === 6000, viaTool.result);
  const starts = await call(project.PATCH, billingPatch, 'PATCH', `/api/v1/projects/${fixedId}`, { id: fixedId }, { default_work_type: 'internal' });
  const startsPlain = await call(project.PATCH, plainCreator, 'PATCH', `/api/v1/projects/${fixedId}`, { id: fixedId }, { default_work_type: 'client' });
  const startsTool = await tool(ownerKey, 'update_project', { project_id: fixedId, default_work_type: 'client' });
  check('projects: what new time starts as is set over REST and MCP, with billing.manage', starts.status === 200 && starts.json.data?.default_work_type === 'internal'
    && startsPlain.json.meta?.ignored_fields?.[0]?.field === 'default_work_type' && startsPlain.json.data?.default_work_type === 'internal' && startsTool.result.data?.default_work_type === 'client', { starts: starts.json, startsPlain: startsPlain.json });
  const negative = await call(project.PATCH, billingPatch, 'PATCH', `/api/v1/projects/${fixedId}`, { id: fixedId }, { fixed_price: -1 });
  check('projects: a price below zero is refused', negative.status === 422 || negative.status === 400, negative.json);
  const [home] = await q<{ id: string }>('SELECT id FROM pm.projects WHERE is_home LIMIT 1');
  if (home) {
    const homeBilled = await call(project.PATCH, billingPatch, 'PATCH', `/api/v1/projects/${home.id}`, { id: home.id }, { bills_client: true });
    check('projects: the home project cannot be billed', homeBilled.status === 409, homeBilled.json);
  }

  const history = await q<{ new_budget_type: string | null; new_budget_value: string | null }>(
    'SELECT * FROM pm.project_budget_history WHERE project_id = $1 ORDER BY created_at DESC LIMIT 1', [P]);
  check('projects: the budget change is kept in budget history', history.length === 1 && Number((history[0] as Record<string, unknown>).new_budget_value ?? (history[0] as Record<string, unknown>).new_value) === 80, history);
  const people = (await q<{ member_id: string }>('SELECT member_id FROM pm.project_members WHERE project_id = $1 ORDER BY member_id', [P])).map((r) => r.member_id).sort();
  check('projects: the people are replaced as sent', JSON.stringify(people) === JSON.stringify([members.admin, members.member, members.agent].sort()), people);
  const agentUpdate = await tool(agentKey, 'update_project', { project_id: P, name: 'Hijacked' });
  check('projects mcp: an agent without projects.manage neither sees nor runs update_project', !agentUpdate.listed && agentUpdate.result.ok !== true, agentUpdate.result);

  // -- add_project_member (a coordinator's merging write) ------------------------------
  // The agent manages projects and their people; its write is narrated, a person's is not.
  await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
    SELECT $1, key, 'api', 'allow' FROM unnest(ARRAY['projects.read', 'projects.manage', 'project_members.manage']) AS key ON CONFLICT DO NOTHING`, [members.agent]);
  const coordinatorKey = await key(members.agent, ['projects.read', 'projects.manage', 'project_members.manage']);
  const peopleOf = async () => (await q<{ member_id: string }>('SELECT member_id FROM pm.project_members WHERE project_id = $1', [P])).map((r) => r.member_id).sort();
  const narrated = async () => q<{ title: string; project_id: string | null; metadata: Record<string, unknown> }>(
    "SELECT title, project_id, metadata FROM pm.agent_activities WHERE activity_type = 'agent.write' AND metadata->>'tool' = 'add_project_member' ORDER BY created_at");
  const settle = async (count: number) => {
    for (let i = 0; i < 40 && (await narrated()).length < count; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    await new Promise((resolve) => setTimeout(resolve, 100));
    return narrated();
  };
  await q('DELETE FROM pm.project_members WHERE project_id = $1 AND member_id = $2', [P, members.admin]);
  const peopleBefore = await peopleOf();
  const addedByAgent = await tool(coordinatorKey, 'add_project_member', { project_id: P, member_id: members.admin });
  const peopleAfter = await peopleOf();
  check('projects mcp: add_project_member adds one person and keeps everyone already on it', addedByAgent.listed && addedByAgent.result.ok === true
    && addedByAgent.result.data?.added === true && JSON.stringify(peopleAfter) === JSON.stringify([...peopleBefore, members.admin].sort())
    && addedByAgent.result.data?.member_ids?.includes(members.admin), { result: addedByAgent.result, peopleBefore, peopleAfter });
  const lines = await settle(1);
  check('projects mcp: the agent\'s add is narrated once, on the project', lines.length === 1 && lines[0].title === 'Added a project member: Northwind Rebrand 2027'
    && lines[0].project_id === P && lines[0].metadata.entity_type === 'project' && lines[0].metadata.entity_id === P, lines);
  const again = await tool(coordinatorKey, 'add_project_member', { project_id: P, member_id: members.admin });
  check('projects mcp: someone already on it changes nothing and answers added false', again.result.ok === true && again.result.data?.added === false
    && JSON.stringify(await peopleOf()) === JSON.stringify(peopleAfter), again.result);
  await q('DELETE FROM pm.project_members WHERE project_id = $1 AND member_id = $2', [P, members.admin]);
  const addedByOwner = await tool(ownerKey, 'add_project_member', { project_id: P, member_id: members.admin });
  const quiet = await settle(2);
  check('projects mcp: a repeat that wrote nothing and a person\'s add leave no line', addedByOwner.result.ok === true && addedByOwner.result.data?.added === true
    && quiet.length === 1, { owner: addedByOwner.result, lines: quiet });
  const withoutPeople = await tool(plainKey, 'add_project_member', { project_id: P, member_id: members.member });
  check('projects mcp: without project_members.manage add_project_member is neither listed nor run', !withoutPeople.listed && withoutPeople.result.ok !== true, withoutPeople.result);
  const missing = await tool(ownerKey, 'add_project_member', { project_id: randomUUID(), member_id: members.admin });
  const outside = await tool(coordinatorKey, 'add_project_member', { project_id: randomUUID(), member_id: members.admin });
  check('projects mcp: a project that does not exist is 404, and one outside the key\'s projects 403', missing.result.ok === false && missing.result.status === 404
    && outside.result.ok === false && outside.result.status === 403, [missing.result, outside.result]);

  const stranger = await tool(ownerKey, 'add_project_member', { project_id: P, member_id: randomUUID() });
  check('projects mcp: adding someone who is not on the team is 400, not a server error', stranger.result.ok === false && stranger.result.status === 400, stranger.result);

  // -- Archive: the one state the screens and the lists share --------------------------
  const projectsRoute = await import('../../src/app/api/v1/projects/route');
  const stored = async () => (await q<{ status: string; archived_at: string | null }>('SELECT status, archived_at FROM pm.projects WHERE id = $1', [P]))[0];
  const listedIn = async (query: string) => {
    const page = await call(projectsRoute.GET, ownerKey, 'GET', `/api/v1/projects?limit=100${query}`);
    return (page.json.data as { id: string }[]).some((row) => row.id === P);
  };
  await tool(ownerKey, 'update_project', { project_id: P, status: 'completed' });
  const archived = await tool(ownerKey, 'archive_project', { project_id: P });
  const whileArchived = await stored();
  check('projects mcp: archive_project archives it on the screens too', archived.result.ok === true && archived.result.data?.status === 'archived'
    && whileArchived.status === 'archived' && !!whileArchived.archived_at, { result: archived.result, whileArchived });
  check('projects: an archived project leaves the default list and is found by status', !(await listedIn('')) && await listedIn('&status=archived') && await listedIn('&include_archived=true'));
  const unarchived = await tool(ownerKey, 'unarchive_project', { project_id: P });
  const back = await stored();
  check('projects mcp: unarchive_project brings it back with the status it had', unarchived.result.ok === true && unarchived.result.data?.status === 'completed'
    && back.status === 'completed' && back.archived_at === null, { result: unarchived.result, back });
  await tool(ownerKey, 'update_project', { project_id: P, status: 'archived' });
  check('projects: archived by status, as the screens do, leaves the default list', !(await listedIn('')) && !!(await stored()).archived_at);
  await tool(ownerKey, 'update_project', { project_id: P, status: 'active' });
  check('projects: active again, it is back in the default list', await listedIn('') && (await stored()).archived_at === null);

  // -- Contacts: one primary client, by the link's id or the contact's --------------------
  const person = async (name: string) => (await q<{ id: string }>('INSERT INTO pm.contacts (name) VALUES ($1) RETURNING id', [name]))[0].id;
  const [ann, ben] = [await person('Ann Client'), await person('Ben Client')];
  const primary = async () => (await q<{ contact_id: string }>('SELECT contact_id FROM pm.project_contacts WHERE project_id = $1 AND is_primary_client', [P])).map((r) => r.contact_id).join();
  await tool(ownerKey, 'link_project_contact', { project_id: P, contact_id: ann, role: 'Client', is_primary_client: true });
  const benLink = await tool(ownerKey, 'link_project_contact', { project_id: P, contact_id: ben, role: 'Developer' });
  const twice = await tool(ownerKey, 'link_project_contact', { project_id: P, contact_id: ben, role: 'Developer' });
  check('contacts mcp: linking a contact twice says so and changes nothing', twice.result.status === 409 && (twice.result.error as { id?: string } | undefined)?.id === benLink.result.data?.id && await primary() === ann, twice.result);
  const promoted = await tool(ownerKey, 'link_project_contact', { project_id: P, contact_id: ben, role: 'Client', is_primary_client: true });
  check('contacts mcp: linking a linked contact as primary promotes it', promoted.result.ok === true && promoted.result.data?.id === benLink.result.data?.id && await primary() === ben, promoted.result);
  const byContact = await tool(ownerKey, 'update_project_contact', { project_id: P, contact_id: ann, is_primary_client: true });
  check('contacts mcp: update_project_contact takes the contact\'s id', byContact.result.ok === true && byContact.result.data?.role === 'Client' && await primary() === ann, byContact.result);
  const byLink = await tool(ownerKey, 'update_project_contact', { project_id: P, contact_id: benLink.result.data?.id as string, role: 'Vendor' });
  check('contacts mcp: and still the link\'s id', byLink.result.ok === true && byLink.result.data?.contact_id === ben && byLink.result.data?.role === 'Vendor', byLink.result);
  const projectContact = await import('../../src/app/api/v1/projects/[id]/contacts/[contactId]/route');
  const odd = await call(projectContact.DELETE, ownerKey, 'DELETE', `/api/v1/projects/${P}/contacts/x`, { id: P, contactId: 'x,role.eq.Client' });
  check('contacts: an id that is no id is 404', odd.status === 404, odd.json);
  const unlinked = await tool(ownerKey, 'unlink_project_contact', { project_id: P, contact_id: ben });
  check('contacts mcp: unlink_project_contact takes the contact\'s id and only unlinks that one', unlinked.result.ok === true
    && (await q<{ contact_id: string }>('SELECT contact_id FROM pm.project_contacts WHERE project_id = $1', [P])).map((r) => r.contact_id).join() === ann, unlinked.result);
  const elsewhere = await tool(ownerKey, 'unlink_project_contact', { project_id: P, contact_id: ben });
  check('contacts mcp: a contact that is not on the project is 404', elsewhere.result.status === 404, elsewhere.result);

  // -- Goals ------------------------------------------------------------------
  const goal = await tool(ownerKey, 'create_project_goal', { project_id: P, title: 'Launch the new site' });
  const goalId = goal.result.data?.id as string;
  check('goals mcp: create_project_goal adds it', goal.result.ok === true && !!goalId, goal.result);
  const achieved = await tool(ownerKey, 'update_project_goal', { project_id: P, goal_id: goalId, status: 'achieved' });
  check('goals mcp: update_project_goal marks it achieved', achieved.result.ok === true
    && (await q<{ status: string }>('SELECT status FROM pm.project_goals WHERE id = $1', [goalId]))[0].status === 'achieved', achieved.result);
  const archivedGoal = await tool(ownerKey, 'archive_project_goal', { project_id: P, goal_id: goalId });
  check('goals mcp: archive_project_goal archives it', archivedGoal.result.ok === true && archivedGoal.result.data?.archived === true, archivedGoal.result);

  // -- Brief entries ------------------------------------------------------------
  const added = await tool(agentKey, 'add_context', { scope_type: 'project', scope_id: P, content: 'Use the navy palette from the brand book.', section: 'rules' });
  const entryId = added.result.data?.id as string;
  check('brief: the agent adds a project brief entry (written by an agent)', added.result.ok === true && !!entryId, added.result);
  const listed = await tool(ownerKey, 'list_context', { scope_type: 'project', scope_id: P });
  check('brief mcp: list_context reads the project brief with the entry', listed.result.ok === true && JSON.stringify(listed.result.data).includes(entryId), listed.result);
  const moved = await tool(ownerKey, 'update_context_entry', { entry_id: entryId, section: 'decisions', pinned: true, checked: true });
  const row = (await q<{ section: string | null; pinned: boolean; source: string | null }>('SELECT * FROM pm.project_context WHERE id = $1', [entryId]))[0] as Record<string, unknown>;
  check('brief mcp: update_context_entry moves, pins and marks it checked', moved.result.ok === true && row.section === 'decisions' && row.pinned === true, { result: moved.result, row });
  const empty = await tool(ownerKey, 'update_context_entry', { entry_id: entryId });
  check('brief mcp: an update with nothing to change is refused before any route', empty.result.ok !== true && empty.result.status === 422, empty.result);
  const removed = await tool(ownerKey, 'archive_context_entry', { entry_id: entryId });
  check('brief mcp: archive_context_entry archives it', removed.result.ok === true && removed.result.data?.archived === true, removed.result);

  // -- Portal: the first save keeps every setting ----------------------------------
  const P2 = (await q<{ id: string }>("INSERT INTO pm.projects (name) VALUES ('Portal First Save') RETURNING id"))[0].id;
  const order = ['show_files', 'show_invoices', 'show_progress', 'show_hours', 'show_updates', 'show_credentials'];
  const firstSave = await tool(ownerKey, 'update_portal_settings', { project_id: P2, enabled: true, show_invoices: true, show_credentials: true, section_order: order });
  const portalRow = (await q<Record<string, unknown>>('SELECT * FROM pm.portal_settings WHERE project_id = $1', [P2]))[0] ?? {};
  check('portal mcp: the first save keeps show_invoices, show_credentials and the section order', firstSave.result.ok === true && portalRow.enabled === true
    && portalRow.show_invoices === true && portalRow.show_credentials === true && JSON.stringify(portalRow.section_order) === JSON.stringify(order) && !!portalRow.token, { result: firstSave.result, portalRow });

  // -- Portal: never the token or PIN ----------------------------------------------
  await q("INSERT INTO pm.portal_settings (project_id, token, enabled, pin) VALUES ($1, 'p-secret-token-123', true, '4321')", [P]);
  const portalRead = await tool(ownerKey, 'get_portal_settings', { project_id: P });
  check('portal mcp: get_portal_settings shows the switches but never the token or PIN', portalRead.result.ok === true && portalRead.result.data?.enabled === true
    && portalRead.result.data?.has_pin === true && !JSON.stringify(portalRead.result).includes('p-secret-token-123') && !JSON.stringify(portalRead.result).includes('4321'), portalRead.result);
  const portalPin = await tool(ownerKey, 'update_portal_settings', { project_id: P, pin: '0000' });
  check('portal mcp: a tool cannot set the PIN', portalPin.result.ok !== true && portalPin.result.status === 422, portalPin.result);
  const update = await tool(ownerKey, 'post_portal_update', { project_id: P, title: 'Homepage design approved' });
  check('portal mcp: post_portal_update posts for the client', update.result.ok === true
    && (await q<{ n: number }>("SELECT count(*)::int AS n FROM pm.portal_updates WHERE project_id = $1 AND title = 'Homepage design approved'", [P]))[0].n === 1, update.result);
}
