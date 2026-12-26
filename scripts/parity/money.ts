import type { Harness } from './harness';

/**
 * Billing and money: retainers, the billing plan, company invoice details
 * and hour approvals over REST and MCP. Money writes need invoices.manage or
 * settings.manage on the key and the member's api channel: an Owner's key
 * with the scope passes, an agent's key (no money permission on its role)
 * and a key without the scope are refused, and the database changes only
 * on the allowed calls.
 */
export async function moneyArea(h: Harness) {
  const { q, key, call, tool, toolNames, check, members } = h;
  const retainers = await import('../../src/app/api/v1/projects/[id]/retainers/route');
  const retainer = await import('../../src/app/api/v1/projects/[id]/retainers/[retainerId]/route');
  const amounts = await import('../../src/app/api/v1/projects/[id]/retainers/[retainerId]/amounts/route');
  const periods = await import('../../src/app/api/v1/projects/[id]/retainers/[retainerId]/periods/route');
  const duePeriods = await import('../../src/app/api/v1/projects/[id]/retainers/due-periods/route');
  const billingPlan = await import('../../src/app/api/v1/projects/[id]/billing-plan/route');
  const invoiceDetails = await import('../../src/app/api/v1/billing/invoice-details/route');
  const hourApprovals = await import('../../src/app/api/v1/time/hour-approvals/route');

  const P = (await q<{ id: string }>("INSERT INTO pm.projects (name) VALUES ('Money Retainer Co') RETURNING id"))[0].id;
  const P2 = (await q<{ id: string }>("INSERT INTO pm.projects (name) VALUES ('Money Other Ltd') RETURNING id"))[0].id;
  // The agent reaches the project, so its refusals are about money permissions, not reach.
  await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2), ($1, $3)', [P, members.agent, members.member]);

  const MONEY = ['projects.read', 'projects.read_all', 'invoices.read', 'invoices.manage'];
  const ownerKey = await key(members.owner, MONEY);
  const agentKey = await key(members.agent, MONEY);
  const readOnlyScopeKey = await key(members.owner, ['projects.read', 'projects.read_all', 'invoices.read']);
  await unbilledHoursArea(h, readOnlyScopeKey, P2);
  const base = `/api/v1/projects/${P}/retainers`;

  // -- Retainers: create ------------------------------------------------------
  const createBody = { name: 'Money monthly care plan', amount: 1200, start_date: '2026-01-01', lead_days: 3 };
  const made = await call(retainers.POST, ownerKey, 'POST', base, { id: P }, createBody);
  const R = made.json.data?.id as string;
  check('money: an Owner key with invoices.manage creates a retainer (201)', made.status === 201 && made.json.data?.name === 'Money monthly care plan' && made.json.data?.lead_days === 3, made.json);
  const rows = await q<{ project_id: string; status: string; amount: string }>(
    `SELECT r.project_id, r.status, a.amount FROM pm.project_retainers r JOIN pm.project_retainer_amounts a ON a.retainer_id = r.id
     WHERE r.id = $1 AND a.deleted_at IS NULL`, [R ?? '00000000-0000-0000-0000-000000000000']);
  check('money: the retainer and its first amount are in the database', rows.length === 1 && rows[0].project_id === P && Number(rows[0].amount) === 1200 && rows[0].status === 'active', rows);

  const agentMade = await call(retainers.POST, agentKey, 'POST', base, { id: P }, { ...createBody, name: 'Money agent retainer' });
  check('money: an agent key with the scope is refused (its role holds no invoices.manage)', agentMade.status === 403 && agentMade.json.error?.details?.reason === 'missing_member_permission', agentMade.json);
  const noScope = await call(retainers.POST, readOnlyScopeKey, 'POST', base, { id: P }, { ...createBody, name: 'Money no scope retainer' });
  check('money: a key without invoices.manage is refused', noScope.status === 403 && noScope.json.error?.details?.reason === 'missing_key_scope', noScope.json);
  const refusedRows = await q("SELECT id FROM pm.project_retainers WHERE name IN ('Money agent retainer', 'Money no scope retainer')");
  check('money: refused creates wrote nothing', refusedRows.length === 0, refusedRows);
  const badCreate = await call(retainers.POST, ownerKey, 'POST', base, { id: P }, { name: 'Money bad', amount: -5, start_date: '2026-02-30' });
  check('money: a negative amount or a day that does not exist is 422', badCreate.status === 422, badCreate.json);

  // -- Retainers: schedule an amount -------------------------------------------
  const scheduled = await call(amounts.POST, ownerKey, 'POST', `${base}/${R}/amounts`, { id: P, retainerId: R }, { amount: 1500, effective_date: '2026-06-01' });
  check('money: the Owner key schedules a new amount (201)', scheduled.status === 201 && scheduled.json.data?.amount === 1500 && scheduled.json.data?.effective_date === '2026-06-01', scheduled.json);
  const agentScheduled = await call(amounts.POST, agentKey, 'POST', `${base}/${R}/amounts`, { id: P, retainerId: R }, { amount: 9, effective_date: '2026-07-01' });
  check('money: an agent key may not schedule an amount', agentScheduled.status === 403, agentScheduled.json);
  const amountRows = await q<{ amount: string; effective_date: string }>(
    "SELECT amount, effective_date::text FROM pm.project_retainer_amounts WHERE retainer_id = $1 AND deleted_at IS NULL ORDER BY effective_date", [R]);
  check('money: the database holds the first and the scheduled amount, not the refused one', amountRows.length === 2 && Number(amountRows[1].amount) === 1500 && amountRows[1].effective_date === '2026-06-01', amountRows);
  const elsewhere = await call(amounts.POST, ownerKey, 'POST', `/api/v1/projects/${P2}/retainers/${R}/amounts`, { id: P2, retainerId: R }, { amount: 1, effective_date: '2026-08-01' });
  check('money: a retainer is reached only through its own project (404 elsewhere)', elsewhere.status === 404, elsewhere.json);

  // -- Retainers: edit, list, due, draft -----------------------------------------
  const paused = await call(retainer.PATCH, ownerKey, 'PATCH', `${base}/${R}`, { id: P, retainerId: R }, { status: 'paused' });
  const pausedRow = (await q<{ status: string; name: string }>('SELECT status, name FROM pm.project_retainers WHERE id = $1', [R]))[0];
  check('money: PATCH pauses the retainer and keeps the rest', paused.status === 200 && pausedRow.status === 'paused' && pausedRow.name === 'Money monthly care plan', { body: paused.json, row: pausedRow });
  const emptyPatch = await call(retainer.PATCH, ownerKey, 'PATCH', `${base}/${R}`, { id: P, retainerId: R }, {});
  check('money: an empty PATCH is 422', emptyPatch.status === 422, emptyPatch.json);
  await call(retainer.PATCH, ownerKey, 'PATCH', `${base}/${R}`, { id: P, retainerId: R }, { status: 'active' });

  const listed = await call(retainers.GET, readOnlyScopeKey, 'GET', base, { id: P });
  check('money: invoices.read lists the retainer with its amounts', listed.status === 200
    && (listed.json.data?.retainers ?? []).some((row: { id: string }) => row.id === R)
    && (listed.json.data?.amounts ?? []).filter((row: { retainer_id: string }) => row.retainer_id === R).length === 2
    && !('shares' in (listed.json.data ?? {})), listed.json);
  const due = await call(duePeriods.GET, ownerKey, 'GET', `${base}/due-periods`, { id: P });
  check('money: due periods list the January period of the retainer', due.status === 200
    && (due.json.data ?? []).some((row: { retainer_id: string; period_start: string }) => row.retainer_id === R && row.period_start === '2026-01-01'), due.json);
  const dueRefused = await call(duePeriods.GET, readOnlyScopeKey, 'GET', `${base}/due-periods`, { id: P });
  check('money: due periods need invoices.manage', dueRefused.status === 403, dueRefused.json);

  const drafted = await call(periods.POST, ownerKey, 'POST', `${base}/${R}/periods`, { id: P, retainerId: R }, { period_start: '2026-01-01' });
  check('money: the Owner key drafts the January invoice (201, a draft)', drafted.status === 201 && drafted.json.data?.status === 'draft' && drafted.json.data?.project_id === P, drafted.json);
  const invoiceRow = await q<{ id: string; amount: string }>('SELECT id, amount FROM pm.project_invoices WHERE id = $1 AND deleted_at IS NULL', [drafted.json.data?.id ?? '00000000-0000-0000-0000-000000000000']);
  check('money: the draft invoice is in the database for the January amount', invoiceRow.length === 1 && Number(invoiceRow[0].amount) === 1200, invoiceRow);
  const draftedAgain = await call(periods.POST, ownerKey, 'POST', `${base}/${R}/periods`, { id: P, retainerId: R }, { period_start: '2026-01-01' });
  check('money: drafting a period already on an invoice is 409', draftedAgain.status === 409, draftedAgain.json);
  const notAPeriod = await call(periods.POST, ownerKey, 'POST', `${base}/${R}/periods`, { id: P, retainerId: R }, { period_start: '2026-01-17' });
  check('money: a date that is not a period start is 400', notAPeriod.status === 400, notAPeriod.json);

  // -- Billing plan --------------------------------------------------------------
  const plan = await call(billingPlan.PATCH, ownerKey, 'PATCH', `/api/v1/projects/${P}/billing-plan`, { id: P }, { payment_terms_days: 15, hours_trigger: 'days_of_month', days_of_month: [1, 15] });
  const planRow = (await q<{ payment_terms_days: number; hours_trigger: string; days_of_month: number[]; starts_on: string | null }>(
    'SELECT payment_terms_days, hours_trigger, days_of_month, starts_on::text FROM pm.project_billing_plans WHERE project_id = $1', [P]))[0];
  check('money: the Owner key saves the billing plan, and drafting starts today', plan.status === 200 && planRow?.payment_terms_days === 15
    && planRow.hours_trigger === 'days_of_month' && planRow.days_of_month.join(',') === '1,15' && !!planRow.starts_on, { body: plan.json, row: planRow });
  const planRefused = await call(billingPlan.PATCH, agentKey, 'PATCH', `/api/v1/projects/${P}/billing-plan`, { id: P }, { payment_terms_days: 90 });
  check('money: an agent key may not change the billing plan', planRefused.status === 403, planRefused.json);
  const planBad = await call(billingPlan.PATCH, ownerKey, 'PATCH', `/api/v1/projects/${P}/billing-plan`, { id: P }, { hours_trigger: 'every_weeks' });
  check('money: every_weeks without weeks_anchor is 400 in the database\'s words', planBad.status === 400, planBad.json);
  const planRead = await call(billingPlan.GET, readOnlyScopeKey, 'GET', `/api/v1/projects/${P}/billing-plan`, { id: P });
  check('money: invoices.read reads the saved plan', planRead.status === 200 && planRead.json.data?.payment_terms_days === 15, planRead.json);
  const defaultPlan = await call(billingPlan.GET, ownerKey, 'GET', `/api/v1/projects/${P2}/billing-plan`, { id: P2 });
  check('money: a project with no plan reads the defaults', defaultPlan.status === 200 && defaultPlan.json.data?.hours_trigger === 'manual', defaultPlan.json);

  // -- MCP -----------------------------------------------------------------------
  const ownerTools = await toolNames(ownerKey);
  const agentTools = await toolNames(agentKey);
  check('money mcp: the Owner key sees the retainer and plan tools', ['list_retainers', 'create_retainer', 'schedule_retainer_amount', 'draft_retainer_invoice', 'update_billing_plan'].every((name) => ownerTools.includes(name)));
  check('money mcp: the agent key sees no money write tool', !['create_retainer', 'update_retainer', 'schedule_retainer_amount', 'draft_retainer_invoice', 'update_billing_plan', 'update_invoice_details', 'set_hour_approvals'].some((name) => agentTools.includes(name)));
  const overMcp = await tool(ownerKey, 'schedule_retainer_amount', { project_id: P, retainer_id: R, amount: 1750, effective_date: '2026-09-01' });
  const septRow = await q<{ amount: string }>("SELECT amount FROM pm.project_retainer_amounts WHERE retainer_id = $1 AND effective_date = '2026-09-01' AND deleted_at IS NULL", [R]);
  check('money mcp: schedule_retainer_amount schedules it in the database', overMcp.result.ok === true && septRow.length === 1 && Number(septRow[0].amount) === 1750, { result: overMcp.result, rows: septRow });
  const agentOverMcp = await tool(agentKey, 'schedule_retainer_amount', { project_id: P, retainer_id: R, amount: 1, effective_date: '2026-10-01' });
  const octRow = await q("SELECT id FROM pm.project_retainer_amounts WHERE retainer_id = $1 AND effective_date = '2026-10-01'", [R]);
  check('money mcp: the agent key is refused and nothing is written', agentOverMcp.result.ok !== true && octRow.length === 0, agentOverMcp.result);
  const createdOverMcp = await tool(ownerKey, 'create_retainer', { project_id: P2, name: 'Money MCP retainer', amount: 300, start_date: '2026-03-01' });
  check('money mcp: create_retainer creates one', createdOverMcp.result.ok === true && createdOverMcp.result.data?.project_id === P2, createdOverMcp.result);
  const planOverMcp = await tool(ownerKey, 'update_billing_plan', { project_id: P2, payment_terms_days: 30 });
  const p2Plan = await q<{ payment_terms_days: number }>('SELECT payment_terms_days FROM pm.project_billing_plans WHERE project_id = $1', [P2]);
  check('money mcp: update_billing_plan saves the plan', planOverMcp.result.ok === true && p2Plan[0]?.payment_terms_days === 30, { result: planOverMcp.result, rows: p2Plan });

  // -- Company invoice details and hour approvals (put back at the end) ---------
  const SETTINGS = ['settings.manage'];
  const ownerSettingsKey = await key(members.owner, SETTINGS);
  const memberSettingsKey = await key(members.member, SETTINGS);
  const agentSettingsKey = await key(members.agent, SETTINGS);
  const original = (await q<{ business_name: string; payment_terms: string; payment_instructions: string; auto_approve_human_hours: boolean }>(
    'SELECT business_name, payment_terms, payment_instructions, auto_approve_human_hours FROM pm.business_settings LIMIT 1'))[0];
  try {
    const read = await call(invoiceDetails.GET, ownerSettingsKey, 'GET', '/api/v1/billing/invoice-details');
    check('money: an Owner key with settings.manage reads the invoice details', read.status === 200 && read.json.data?.business_name === original.business_name
      && 'payment_instructions' in (read.json.data ?? {}) && !('api_enabled' in (read.json.data ?? {})), read.json);
    const changed = await call(invoiceDetails.PATCH, ownerSettingsKey, 'PATCH', '/api/v1/billing/invoice-details', {}, { business_name: '  Money Test Studio  ', payment_terms: '' });
    const after = (await q<{ business_name: string; payment_terms: string }>('SELECT business_name, payment_terms FROM pm.business_settings LIMIT 1'))[0];
    check('money: PATCH changes the invoice details (trimmed, blank terms read Upon receipt)', changed.status === 200
      && after.business_name === 'Money Test Studio' && after.payment_terms === 'Upon receipt', { body: changed.json, row: after });
    const memberRefused = await call(invoiceDetails.PATCH, memberSettingsKey, 'PATCH', '/api/v1/billing/invoice-details', {}, { business_name: 'Money Member' });
    const agentRefused = await call(invoiceDetails.PATCH, agentSettingsKey, 'PATCH', '/api/v1/billing/invoice-details', {}, { business_name: 'Money Agent' });
    const unchanged = (await q<{ business_name: string }>('SELECT business_name FROM pm.business_settings LIMIT 1'))[0];
    check('money: a member key and an agent key are refused, the details stay', memberRefused.status === 403 && agentRefused.status === 403 && unchanged.business_name === 'Money Test Studio', { member: memberRefused.json, agent: agentRefused.json });
    const scopeRefused = await call(invoiceDetails.GET, ownerKey, 'GET', '/api/v1/billing/invoice-details');
    check('money: a key without settings.manage may not read them', scopeRefused.status === 403, scopeRefused.json);
    const overMcpDetails = await tool(ownerSettingsKey, 'update_invoice_details', { payment_instructions: 'Money: pay by bank transfer' });
    const instructions = (await q<{ payment_instructions: string }>('SELECT payment_instructions FROM pm.business_settings LIMIT 1'))[0];
    check('money mcp: update_invoice_details changes the database', overMcpDetails.result.ok === true && instructions.payment_instructions === 'Money: pay by bank transfer', overMcpDetails.result);

    const off = await call(hourApprovals.PATCH, ownerSettingsKey, 'PATCH', '/api/v1/time/hour-approvals', {}, { auto_approve_human_hours: false });
    const flag = (await q<{ auto_approve_human_hours: boolean }>('SELECT auto_approve_human_hours FROM pm.business_settings LIMIT 1'))[0];
    check('money: the Owner key turns auto-approval of hours off', off.status === 200 && off.json.data?.auto_approve_human_hours === false && flag.auto_approve_human_hours === false, off.json);
    const agentHours = await call(hourApprovals.PATCH, agentSettingsKey, 'PATCH', '/api/v1/time/hour-approvals', {}, { auto_approve_human_hours: true });
    check('money: an agent key may not change hour approvals', agentHours.status === 403, agentHours.json);
    const hoursOverMcp = await tool(ownerSettingsKey, 'get_hour_approvals', {});
    check('money mcp: get_hour_approvals reads it', hoursOverMcp.result.ok === true && hoursOverMcp.result.data?.auto_approve_human_hours === false, hoursOverMcp.result);
  } finally {
    await q('UPDATE pm.business_settings SET business_name = $1, payment_terms = $2, payment_instructions = $3, auto_approve_human_hours = $4',
      [original.business_name, original.payment_terms, original.payment_instructions, original.auto_approve_human_hours]);
  }
}

/** Unbilled hours: the invoice form's own numbers, for whoever may read invoices, on projects they open. */
async function unbilledHoursArea(h: Harness, readKey: string, flatProject: string) {
  const { q, key, call, tool, check, members } = h;
  const route = await import('../../src/app/api/v1/projects/[id]/unbilled-hours/route');
  const { unbilledHours } = await import('../../src/lib/invoice-summary');
  const { fetchAllProjectInvoices, fetchTimeEntriesByProject } = await import('../../src/lib/supabase/queries');
  const { getServiceClient } = await import('../../src/lib/api/supabase-service');
  const id = async (sql: string, args: unknown[]) => (await q<{ id: string }>(`${sql} RETURNING id`, args))[0].id;
  // Money rows are written as the server writes them.
  await q("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
  const project = await id("INSERT INTO pm.projects (name, hourly_tracking, client_time_billing, hourly_rate) VALUES ('Unbilled Co', true, 'hourly', 100)", []);
  await q("UPDATE pm.team_members SET timezone = 'America/Los_Angeles', timezone_set = true WHERE id = $1", [members.owner]);
  const session = (member: string, start: string, end: string, work = 'client') => id(`INSERT INTO pm.project_time_entries (project_id, member_id, start_time, end_time, segments, hourly_rate, work_type)
    VALUES ($1, $2, $3::timestamptz, $4::timestamptz, jsonb_build_array(jsonb_build_object('start', $3::text, 'end', $4::text)), 100, $5)`, [project, member, start, end, work]);
  await session(members.owner, '2026-03-02T17:00:00Z', '2026-03-02T20:00:00Z');
  const second = await session(members.member, '2026-03-10T17:00:00Z', '2026-03-10T21:00:00Z');
  // March 19 in the reader's zone, March 20 in UTC.
  await session(members.owner, '2026-03-20T02:00:00Z', '2026-03-20T04:00:00Z');
  await session(members.owner, '2026-03-25T17:00:00Z', '2026-03-25T18:00:00Z', 'internal');
  // An agent's hours wait for approval.
  await session(members.agent, '2026-03-26T17:00:00Z', '2026-03-26T22:00:00Z');
  const invoice = (number: string, status: string, amount: number, line: string) => id(`INSERT INTO pm.project_invoices (project_id, invoice_number, amount, status, invoice_type, date, paid_date, line_items)
    VALUES ($1, $2, $3, $4, 'hourly', '2026-04-01', CASE WHEN $4 = 'paid' THEN date '2026-04-02' END, $5::jsonb)`,
  [project, number, amount, status, JSON.stringify([{ id: line, item_type: 'hourly', description: 'Hours', amount, position: 0 }])]);
  await invoice('UB-1', 'paid', 200, 'paid-line');
  const draft = await invoice('UB-2', 'draft', 150, 'draft-line');
  await q(`INSERT INTO pm.invoice_time_entry_allocations (invoice_id, line_item_id, time_entry_id, start_offset_hours, allocated_hours, allocated_amount)
    VALUES ($1, 'draft-line', $2, 0, 1.5, 150)`, [draft, second]);
  await q("SELECT set_config('request.jwt.claim.role', '', false)");

  const read = (query = '', secret = readKey, target = project) => call(route.GET, secret, 'GET', `/api/v1/projects/${target}/unbilled-hours${query}`, { id: target });
  const all = await read();
  // 9 approved client hours, less 2 paid and 1.5 a draft holds.
  check('money: unbilled hours leave out paid, drafted, internal and unapproved time', all.status === 200 && all.json.data?.hours === 5.5 && all.json.data?.amount === 550
    && all.json.data?.sessions === 3 && all.json.data?.bills_by_the_hour === true && all.json.data?.first_day === '2026-03-02' && all.json.data?.last_day === '2026-03-19'
    && all.json.data?.timezone === 'America/Los_Angeles' && /^[A-Z]{3}$/.test(all.json.data?.currency ?? ''), all.json);
  check('money: with the project figures: drafts and hours are not invoiced, nothing is owed', all.json.data?.not_invoiced === 700 && all.json.data?.unpaid === 0 && all.json.data?.overdue === 0, all.json);
  const service = getServiceClient();
  const row = (await service.from('projects').select('*').eq('id', project).single()).data;
  const [invoices, entries] = [await fetchAllProjectInvoices(service, project), await fetchTimeEntriesByProject(service, project)];
  for (const [from, to, hours] of [['2026-03-10', '2026-03-19', 4.5], ['2026-03-20', '2026-03-31', 0], ['2026-03-01', '2026-03-05', 1]] as const) {
    const answer = await read(`?from=${from}&to=${to}`);
    const form = unbilledHours(row, invoices, entries, { from, to, timezone: 'America/Los_Angeles' }).draft;
    check(`money: unbilled hours ${from} to ${to} are what the invoice form offers`, answer.json.data?.hours === hours && answer.json.data?.amount === hours * 100
      && (form?.hours ?? 0) === hours && (form?.amount ?? 0) === hours * 100, { body: answer.json, form });
  }
  // Sent at 10%, then the project's rate changes: what was sent keeps its own.
  await q("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
  await q('UPDATE pm.projects SET tax_rate = 10, fixed_price = 1000 WHERE id = $1', [project]);
  const sent = await id(`INSERT INTO pm.project_invoices (project_id, invoice_number, amount, status, invoice_type, date, due_date, line_items)
    VALUES ($1, 'UB-3', 300, 'overdue', 'fixed', '2026-04-01', '2026-04-15', '[{"id":"fixed-line","item_type":"fixed","description":"Phase 1","amount":300,"position":0}]')`, [project]);
  await q('UPDATE pm.projects SET tax_rate = 20 WHERE id = $1', [project]);
  await q("SELECT set_config('request.jwt.claim.role', '', false)");
  const owing = await read('?from=2026-03-10&to=2026-03-19');
  // Draft 150 at 20%, 550 of hours whatever the period, 700 left of the fixed price.
  check('money: unpaid is the sent invoice at its own tax, not_invoiced the drafts, hours and rest of the price', owing.json.data?.unpaid === 330 && owing.json.data?.overdue === 330
    && owing.json.data?.not_invoiced === 1430 && owing.json.data?.hours === 4.5, owing.json);
  const invoicesRoute = await import('../../src/app/api/v1/invoices/route');
  const listed = await call(invoicesRoute.GET, readKey, 'GET', `/api/v1/invoices?project_id=${project}`, {});
  const rate = (number: string) => listed.json.data?.find((row: { invoice_number: string }) => row.invoice_number === number);
  check('money: an invoice list says the rate each invoice is taxed at', rate('UB-3')?.tax_rate === 10 && rate('UB-3')?.tax_amount === 30 && rate('UB-2')?.tax_rate === 20 && rate('UB-2')?.tax_amount === 30
    && Boolean(sent), listed.json);
  const overMcp = await tool(readKey, 'get_unbilled_hours', { project_id: project, from: '2026-03-10', to: '2026-03-19' });
  check('money mcp: get_unbilled_hours answers the same', overMcp.listed && overMcp.result.ok === true && overMcp.result.data?.hours === 4.5 && overMcp.result.data?.amount === 450, overMcp.result);
  check('money: unbilled hours never say who worked', !JSON.stringify(all.json).includes(members.member), all.json);
  const flat = await read('', readKey, flatProject);
  check('money: a project that does not bill time says so', flat.status === 200 && flat.json.data?.bills_by_the_hour === false && flat.json.data?.hours === 0, flat.json);
  const wrong = await Promise.all([read('?from=2026-02-30'), read('?from=2026-03-02&to=2026-03-01')]);
  check('money: a day that does not exist, or a period backwards, is refused', wrong.every((answer) => answer.status === 400), wrong.map((answer) => answer.json));

  await q("INSERT INTO pm.workspace_modules (module_id, enabled) VALUES ('billing', false) ON CONFLICT (module_id) DO UPDATE SET enabled = false");
  try {
    const off = await read();
    const offTool = await tool(readKey, 'get_unbilled_hours', { project_id: project });
    check('money: with Client invoicing off, unbilled hours are closed', off.status >= 400 && !off.json.data && !offTool.listed && offTool.result.ok !== true, { off: off.json, offTool });
  } finally {
    await q("UPDATE pm.workspace_modules SET enabled = true WHERE module_id = 'billing'");
  }
  const noInvoices = await read('', await key(members.owner, ['projects.read', 'projects.read_all', 'time.read_all']));
  check('money: unbilled hours need invoices.read', noInvoices.status === 403, noInvoices.json);
  const agentScoped = await tool(await key(members.agent, ['projects.read', 'invoices.read']), 'get_unbilled_hours', { project_id: project });
  check('money mcp: an agent not allowed to read invoices gets nothing', !agentScoped.listed && agentScoped.result.ok !== true, agentScoped.result);
  await q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'invoices.read', 'api', 'allow') ON CONFLICT DO NOTHING", [members.agent]);
  const outside = await read('', await key(members.agent, ['projects.read', 'invoices.read']));
  check('money: nor does a reader who cannot open the project', outside.status === 403 && outside.json.error?.details?.reason === 'project_scope', outside.json);
  await q("DELETE FROM pm.team_member_permissions WHERE member_id = $1 AND permission_key = 'invoices.read'", [members.agent]);
  await q("UPDATE pm.team_members SET timezone = 'UTC', timezone_set = false WHERE id = $1", [members.owner]);
}
