/**
 * Reviewing time over the API follows the app's rule: pending and rejected
 * time can be decided, approved and running time is left alone, and the
 * answer says what was skipped and why. A review that fails changes nothing.
 *
 *   npm run -s test:time-review
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { NextRequest } from 'next/server';
import { startFakePostgrest } from './fake-postgrest';
import { createFullSchemaDatabase } from './full-schema-db';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;

async function main() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { keepAliveTimeout: 0 });
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_APP_URL: 'http://localhost' });
  // The budget checks a route leaves for after its answer; there is no request scope here.
  let later: Array<() => unknown> = [];
  (createRequire(__filename)('next/server') as { after: (work: () => unknown) => void }).after = (work) => { if (String(work).includes('evaluateBudgetAlerts')) later.push(work); };
  try {
    const q = async (sql: string, args: unknown[] = []) => (await db.query<Loose>(sql, args)).rows;
    const id = async (sql: string, args: unknown[] = []) => (await q(sql + ' RETURNING id', args))[0].id as string;
    await q("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    await q("INSERT INTO pm.business_settings(business_name) SELECT 'Example' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q('UPDATE pm.business_settings SET auto_approve_human_hours=false');
    await q('UPDATE pm.workspace_modules SET enabled=true');
    const member = (name: string, role: string) => id('INSERT INTO pm.team_members(name,email,role) VALUES ($1,$2,$3)', [name, `${name.toLowerCase()}@example.test`, role]);
    const olivia = await member('Olivia', 'owner'), sam = await member('Sam', 'member'), unpaid = await member('Uma', 'member'), aria = await member('Aria', 'agent');
    await q("INSERT INTO pm.team_member_hourly_rates(member_id,hourly_rate,effective_at) VALUES ($1,40,'2020-01-01')", [sam]);
    const project = await id("INSERT INTO pm.projects(name,time_tracking_enabled,hourly_tracking,hourly_rate) VALUES ('Shared',true,true,100)");
    const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
    await q("INSERT INTO pm.api_keys(name,key_prefix,key_hash,team_member_id,scopes,permissions) VALUES ('Fixture','pk_live',$1,$2,$3,'scoped')",
      [createHash('sha256').update(secret).digest('hex'), olivia, ['projects.read', 'projects.read_all', 'time.approve']]);
    let hour = 0;
    const entry = async (who: string, status: string, multiplier = 1) => {
      const start = `2026-12-10T${String(hour++).padStart(2, '0')}:00:00Z`, end = status === 'running' ? null : start.replace(':00:00', ':30:00');
      const made = await id(`INSERT INTO pm.project_time_entries(project_id,member_id,start_time,end_time,segments,hourly_rate,billing_multiplier) VALUES ($1,$2,$3,$4,$5::jsonb,100,$6)`,
        [project, who, start, end, JSON.stringify([{ start, end }]), multiplier]);
      if (['rejected', 'approved'].includes(status)) {
        await q('UPDATE pm.project_time_entries SET approval_status=$2, rejection_reason=$3 WHERE id=$1', [made, status, status === 'rejected' ? 'Wrong day' : null]);
      }
      return made;
    };
    const row = async (one: string) => (await q('SELECT * FROM pm.project_time_entries WHERE id=$1', [one]))[0];
    const { POST } = await import('../src/app/api/v1/projects/[id]/time-entries/review/route');
    const review = async (entry_ids: string[], decision: string, reason?: string) => {
      const response = await POST(new NextRequest(`http://localhost/api/v1/projects/${project}/time-entries/review`, {
        method: 'POST', headers: { 'x-api-key': secret, 'content-type': 'application/json' }, body: JSON.stringify({ entry_ids, decision, reason }),
      }), { params: Promise.resolve({ id: project }) } as never);
      return { status: response.status, json: await response.json() as Loose };
    };

    const rejected = await entry(sam, 'rejected'), pending = await entry(sam, 'pending'), approved = await entry(sam, 'approved'), running = await entry(sam, 'running');
    const untouched = await row(approved);
    const mixed = await review([rejected, pending, approved, running, pending], 'approved');
    assert.equal(mixed.status, 200, JSON.stringify(mixed.json));
    for (const one of [rejected, pending]) {
      const now = await row(one);
      assert.deepEqual([now.approval_status, now.approved_by, now.rejection_reason, Number(now.compensation_rate)], ['approved', olivia, null, 40]);
    }
    assert.deepEqual(await row(approved), untouched, 'approved time is not decided again');
    assert.equal((await row(running)).approval_status, 'draft');
    assert.equal(mixed.json.data.length, 4);
    assert.equal(mixed.json.meta.reviewed, 2);
    assert.deepEqual(mixed.json.meta.skipped.map((s: Loose) => [s.entry_id, s.reason]).sort(), [[approved, 'already_approved'], [running, 'still_running']].sort());

    // A rejected agent entry converts once, to its billed slot, like any approved one.
    const agents = await entry(aria, 'rejected', 2);
    assert.equal((await review([agents], 'approved')).json.meta.reviewed, 1);
    const converted = await row(agents);
    assert.ok(converted.billing_converted_at);
    assert.equal(Date.parse(converted.end_time) - Date.parse(converted.start_time), 60 * 60_000);

    // Rejecting again only changes the reason, as in the app.
    const again = await entry(sam, 'rejected');
    assert.equal((await review([again], 'rejected', 'No notes')).json.meta.reviewed, 1);
    assert.deepEqual([(await row(again)).approval_status, (await row(again)).rejection_reason], ['rejected', 'No notes']);

    // Refused whole: a missing pay rate, or one's own time, leaves every entry as it was.
    const noRate = await entry(unpaid, 'rejected'), waiting = await entry(sam, 'pending'), sent = await entry(sam, 'rejected'), noRatePending = await entry(unpaid, 'pending');
    const statuses = async () => Promise.all([noRate, waiting, sent, noRatePending].map(async one => [(await row(one)).approval_status, (await row(one)).rejection_reason]));
    const start = await statuses();
    for (const set of [[noRate, waiting], [sent, noRatePending]]) {
      const missing = await review(set, 'approved');
      assert.equal(missing.status, 400, JSON.stringify(missing.json));
      assert.match(missing.json.error.message, /Compensation rate missing/);
      assert.deepEqual(await statuses(), start);
    }
    const mine = await entry(olivia, 'pending');
    assert.equal((await review([sent, mine], 'approved')).status, 400);
    assert.deepEqual(await statuses(), start);
    // A client's budget alert counts approved hours, so approving is what sends it: once, after the answer, whatever happens to it.
    const client = await id("INSERT INTO pm.contacts(name,email) VALUES ('Casey','casey@example.test')");
    await q('INSERT INTO pm.project_contacts(project_id,contact_id,is_primary_client) VALUES ($1,$2,true)', [project, client]);
    await q("UPDATE pm.projects SET budget_type='hours', budget_value=1 WHERE id=$1", [project]);
    await q("INSERT INTO pm.portal_settings(project_id,token,enabled,alert_mode,notification_thresholds,require_alert_approval) VALUES ($1,'fixture-token',true,'percentage','{50}',true)", [project]);
    const alerts = () => q("SELECT status FROM pm.client_communications WHERE project_id=$1 AND notification_type='budget_threshold'", [project]);
    later = [];
    const refused = await entry(sam, 'pending');
    await review([refused], 'rejected', 'Wrong project');
    await review([approved], 'approved');
    assert.equal(later.length, 0, 'rejecting, or approving nothing new, does not check the budget');
    const good = await Promise.all([entry(sam, 'pending'), entry(sam, 'pending')]);
    assert.equal((await review(good, 'approved')).status, 200);
    assert.equal(later.length, 1, 'one check for the whole review');
    assert.equal((await alerts()).length, 0, 'the answer does not wait for it');
    await later[0]();
    assert.equal((await alerts()).length, 1);
    await review([await entry(sam, 'pending')], 'approved');
    await later[1]();
    assert.equal((await alerts()).length, 1, 'a second approval does not send it again');
    await q("UPDATE pm.workspace_modules SET enabled=false WHERE module_id='portal'");
    assert.equal((await review([await entry(sam, 'pending')], 'approved')).status, 200);
    assert.equal(later.length, 2, 'no client portal, no alert');
    console.log('Time review passed');
  } finally { await server.close(); await db.close(); }
}

main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
