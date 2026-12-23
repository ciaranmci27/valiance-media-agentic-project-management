import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

async function main() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { keepAliveTimeout: 0, strictColumns: true });
  const q = async (sql: string, values: unknown[] = []) => (await db.query(sql, values)).rows;
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_APP_URL: 'http://localhost' });
  try {
    const client = (await import('../src/lib/api/supabase-service')).getServiceClient();
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { keyAssistantPolicy } = await import('../src/lib/api/assistant-access');
    const { readPersonalOptions, chooseFeature, reviewFeatures, decideFeature, actionHelp } = await import('../src/lib/api/assistant-management');
    const person = randomUUID(), owner = randomUUID(), agent = randomUUID(), key = randomUUID();
    await q("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    await q("INSERT INTO pm.business_settings(business_name) SELECT 'Test' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q('UPDATE pm.business_settings SET assistants_enabled=true, api_enabled=true');
    await q("UPDATE pm.workspace_modules SET enabled=true WHERE module_id IN ('agents','inbox','billing','time')");
    await q(`INSERT INTO pm.team_members(id,name,email,role) VALUES ($1,'Owner','owner@example.test','owner'),($2,'Alex','person@example.test','member')`, [owner, person]);
    await q(`INSERT INTO pm.team_members(id,name,email,role,delegate_of,agent_profile) VALUES ($1,'Helper','helper@example.test','agent',$2,'lean-assistant')`, [agent,person]);
    for (const channel of ['app','api']) await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      SELECT $1,p,$2,'allow' FROM unnest(ARRAY['invoices.read','invoices.manage']) p ON CONFLICT DO NOTHING`, [person,channel]);
    const scopes = ['tasks.read'];
    const addKey = async (id: string) => {
      await q(`INSERT INTO pm.api_keys(id,name,key_prefix,key_hash,team_member_id,scopes,permissions)
        VALUES ($1,'Personal','pk_live',$2,$3,$4,'scoped')`, [id, randomUUID().replaceAll('-','').repeat(2), agent, scopes]);
      await q(`INSERT INTO pm.assistant_key_support(api_key_id,agent_id,person_id,actions) VALUES($1,$2,$3,$4)`,
        [id,agent,person,['tasks.read','invoices.read','invoices.draft','invoices.notices','reports.read','inbox.read','inbox.triage','inbox.drafts']]);
    };
    await addKey(key);
    await q("INSERT INTO pm.inboxes(name,address,owner_member_id) VALUES ('One','first@example.test',$1),('Two','second@example.test',$1)", [person]);
    const me = (await resolveMemberAccess(client, person))!;
    const boss = (await resolveMemberAccess(client, owner))!;
    const get = () => readPersonalOptions(client, me);
    const change = async (action: 'adopt'|'enable'|'request'|'disable', setting: Parameters<typeof chooseFeature>[2]['setting'] = 'draft_invoices') => {
      const view = await get();
      return chooseFeature(client, me, { action, agent_id: agent, setting, version: view.version });
    };
    const policy = async (id: string = key) => keyAssistantPolicy(client, (await resolveMemberAccess(client, agent))!, { id, scopes, readOnly: false }, { running: true });
    const draft = async (id: string = key) => (await policy(id)).capabilities.actions.includes('invoices.draft');
    const help = async (id: string = key) => {
      const agentAccess = (await resolveMemberAccess(client,agent))!;
      return actionHelp(client, agentAccess, { id, scopes, readOnly: false }, await policy(id));
    };
    const before = await get();
    assert.deepEqual((await help()).find(item => item.id === 'invoices.draft'), {
      id: 'invoices.draft', action: 'connect', href: '/ai?tab=assistant&view=settings&action=invoices.draft',
    });
    assert.ok(before.adoption);
    assert.ok(!JSON.stringify(before).includes(key), 'never expose key identifiers in normal settings');
    await assert.rejects(change('enable'));
    await change('adopt', 'manual');
    assert.equal(await draft(), false, 'adoption alone grants nothing');
    await assert.rejects(chooseFeature(client, me, { action: 'enable', agent_id: agent, setting: 'draft_invoices', version: before.version }));
    await assert.rejects(change('enable'));
    await change('request');
    assert.equal((await help()).find(item => item.id === 'invoices.draft')?.action, 'pending');
    const pending = await reviewFeatures(client, boss);
    assert.equal(pending.requests.length, 1);
    const proposal = pending.requests[0];
    await assert.rejects(reviewFeatures(client, me));
    await assert.rejects(decideFeature(client, me, { id: proposal.id, decision: 'approve' }));
    await decideFeature(client, boss, { id: proposal.id, decision: 'approve' });
    await assert.rejects(decideFeature(client, boss, { id: proposal.id, decision: 'approve' }));
    assert.equal(await draft(), false, 'approval is a limit, not consent');
    await change('enable');
    const rights = await policy();
    assert.ok(await draft());
    assert.equal(rights.access.actions.find(a => a.id === 'invoices.draft')?.approval, 'always');
    assert.ok(rights.capabilities.actions.includes('invoices.read'));
    assert.ok(!rights.capabilities.actions.includes('invoices.notices'), 'one dependency does not unlock other tools using its scope');
    assert.ok(!rights.capabilities.actions.includes('reports.read'));
    assert.deepEqual(await q('SELECT scopes FROM pm.api_keys WHERE id=$1', [key]), [{ scopes }]);
    await change('request','sort_inbox');
    const req = (await reviewFeatures(client,boss)).requests.find(row => row.setting === 'sort_inbox')!;
    await decideFeature(client, boss, { id: req.id, decision: 'approve' });
    await change('enable','sort_inbox');
    assert.deepEqual(await q('SELECT inbox_id FROM pm.inbox_access WHERE member_id=$1',[agent]), [], 'permission must not select every mailbox');
    assert.equal((await policy()).switches.sort_inbox, false, 'enabling the feature alone cannot start work');
    assert.equal((await help()).some(item => item.id === 'invoices.draft'), false);
    await q("UPDATE pm.workspace_modules SET enabled=false WHERE module_id='inbox'");
    assert.ok(!(await help()).some(item => item.id.startsWith('inbox.')));
    await q("UPDATE pm.workspace_modules SET enabled=true WHERE module_id='inbox'");
    const sibling = randomUUID();
    await addKey(sibling);
    assert.equal(await draft(sibling), false);
    await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect) VALUES ($1,'invoices.draft','api','deny')`, [agent]);
    assert.equal(await draft(), false, 'explicit restriction wins over consent');
    await q(`DELETE FROM pm.team_member_permissions WHERE member_id=$1 AND permission_key='invoices.draft'`, [agent]);
    await q("UPDATE pm.workspace_modules SET enabled=false WHERE module_id='billing'");
    assert.equal(await draft(), false);
    const fresh = (await resolveMemberAccess(client, person))!;
    assert.ok(!JSON.stringify(await readPersonalOptions(client,fresh)).includes('draft_invoices'));
    await q("UPDATE pm.workspace_modules SET enabled=true WHERE module_id='billing'");
    assert.ok(await draft());
    await q("UPDATE pm.assistant_key_support SET reported_at=now()-interval '49 hours' WHERE api_key_id=$1", [key]);
    assert.equal(await draft(), false);
    await q("UPDATE pm.assistant_key_support SET reported_at=now() WHERE api_key_id=$1", [key]);
    await q("UPDATE pm.api_keys SET revoked_at=now() WHERE id=$1", [sibling]);
    await change('disable');
    assert.equal(await draft(), false);
    const { updateMyAssistant } = await import('../src/lib/api/assistant');
    await updateMyAssistant(client, person, me, { switches: { draft_invoices: true } });
    assert.ok(await draft());
    await q("SELECT set_config('pm.delegate_change', 'on', false)");
    await q('UPDATE pm.team_members SET delegate_of=NULL WHERE id=$1', [agent]);
    await q('UPDATE pm.team_members SET delegate_of=$2 WHERE id=$1', [agent,person]);
    assert.equal(await draft(), false, 'reassigning cannot restore a prior grant');
    assert.deepEqual(await q('SELECT revoked_at IS NOT NULL AS revoked FROM pm.api_keys WHERE id=$1',[key]), [{ revoked: true }]);
    const host = randomUUID(), stock = randomUUID();
    await q(`INSERT INTO pm.api_keys(id,name,key_prefix,key_hash,team_member_id,scopes,permissions,ai_server)
      VALUES ($1,'Standard','pk_live',$2,$3,'{agents.host}','scoped',true)`, [host,randomUUID(),owner]);
    const install = (id: string, from?: string) => q(`INSERT INTO pm.api_keys(id,name,key_prefix,key_hash,team_member_id,scopes,permissions,created_by_key_id,rotated_from)
      VALUES ($1,'Managed','pk_live',$2,$3,$4,'scoped',$5,$6)`, [id,randomUUID(),agent,scopes,host,from ?? null]);
    const register = (id: string) => q(`INSERT INTO pm.assistant_key_support(api_key_id,agent_id,person_id,actions,runtime)
      VALUES ($1,$2,$3,'{tasks.read,invoices.read,invoices.draft}','stock')`, [id,agent,person]);
    await install(stock);
    await register(stock);
    await decideFeature(client,boss,{ setting: 'draft_invoices', mode: 'allow' });
    await assert.rejects(change('enable'), 'dependencies require their own workspace approval');
    await decideFeature(client,boss,{ setting: 'read_billing', mode: 'allow' });
    await change('enable');
    assert.equal(await draft(stock), true, 'a managed feature can activate within all approved limits');
    await decideFeature(client,boss,{ setting: 'read_billing', mode: 'off' });
    assert.equal(await draft(stock), false, 'closing a dependency stops the feature');
    await decideFeature(client,boss,{ setting: 'read_billing', mode: 'allow' });
    const [{ successor }] = await q("SELECT pm.rotate_api_key_with_lineage($1,'pk_live',$2,$3,NULL,60,$4) AS successor",
      [stock, randomUUID(), owner, host]) as { successor: string }[];
    assert.equal(await draft(stock), false, 'retiring key cannot borrow delegated access');
    assert.equal(await draft(successor), false, 'renewal does not replace a report');
    await register(successor);
    assert.equal(await draft(successor), true, 'same server and identical scopes keep the confirmed choice on rotation');
    await q("UPDATE pm.api_keys SET scopes='{projects.read}' WHERE id=$1",[successor]);
    await q('UPDATE pm.api_keys SET scopes=$1 WHERE id=$2',[scopes,successor]);
    assert.equal(await draft(successor), false, 'editing the selected credentials closes the grant permanently');
    // Preview the role, never a named teammate or their individual overrides.
    await assert.rejects(reviewFeatures(client, me), { statusCode: 403 });
    await q(`INSERT INTO pm.role_permissions(role, permission_key, access_channel)
      SELECT 'member', p, c FROM unnest(ARRAY['tasks.read','invoices.read','invoices.manage']) p
      CROSS JOIN unnest(ARRAY['app','api']) c ON CONFLICT DO NOTHING`);
    const examples = (await reviewFeatures(client, boss)).preview;
    assert.equal(examples.member.draft_invoices, 'enable');
    assert.equal(examples.limited.draft_invoices, undefined);
    assert.equal(examples.limited.read_work, 'request');
    const reduced = await decideFeature(client, boss, { setting: 'read_billing', mode: 'off' });
    assert.equal(reduced.preview.member.draft_invoices, undefined, 'defaults apply to included features too');
    assert.equal((await reviewFeatures(client, { ...boss, modules: ['agents'] })).preview.member.draft_invoices, undefined);
    assert.equal(await draft(successor), false, 'the preview cannot enable anything');
    const clientEmail = async (modules: typeof boss.modules) => (await reviewFeatures(client, { ...boss, modules })).defaults
      .map(row => row.setting).filter(s => s === 'read_history' || s === 'send_updates').sort();
    assert.deepEqual(await clientEmail(['agents', 'inbox', 'contacts']), ['read_history', 'send_updates']);
    assert.deepEqual(await clientEmail(['agents', 'inbox']), [], 'an inbox alone brings no client defaults');
    console.log('Managed opt-in, one decision, no sibling scopes, restrictions and rebind checks passed.');
  } finally {
    await server.close();
    await db.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
