import assert from 'node:assert/strict';
import { createFullSchemaDatabase } from './full-schema-db';

async function main() {
  const db = await createFullSchemaDatabase();
  try {
    const one = async (sql: string, args: unknown[] = []) => (await db.query<Record<string, string>>(sql, args)).rows[0];
    const { id: project } = await one("INSERT INTO pm.projects(name) VALUES ('Launch') RETURNING id");
    const { id: person } = await one("INSERT INTO pm.team_members(name,email,role) VALUES ('Developer','dev@fixture.example','owner') RETURNING id");
    const add = async (title: string) => (await one('INSERT INTO pm.tasks(project_id,title) VALUES ($1,$2) RETURNING id', [project,title])).id;
    const [a,b,c] = [await add('Design'),await add('Review'),await add('Launch')];
    await db.query("UPDATE pm.tasks SET start_date='2026-12-14' WHERE id=$1",[a]);
    await assert.rejects(db.query("UPDATE pm.tasks SET due_date='2026-12-13' WHERE id=$1",[a]), /start date/i);
    await db.query("UPDATE pm.tasks SET due_date='2026-12-15' WHERE id=$1",[a]);
    await db.query('INSERT INTO pm.task_dependencies(task_id,blocked_by_task_id) VALUES ($1,$2),($3,$1)',[b,a,c]);
    await assert.rejects(db.query('INSERT INTO pm.task_dependencies(task_id,blocked_by_task_id) VALUES ($1,$2)',[a,c]), /cycle/i);
    await db.query('INSERT INTO pm.task_assignees(task_id,member_id) VALUES ($1,$2)',[b,person]);
    await db.query('UPDATE pm.tasks SET reviewer_id=$1 WHERE id=$2',[person,b]);
    await assert.rejects(db.query('UPDATE pm.tasks SET reviewer_id=$1 WHERE id=$2',[person,c]),/assigned/);
    await db.query('UPDATE pm.tasks SET delay_note=$1 WHERE id=$2',['Waiting for access',a]);
    const delayed = await one('SELECT delay_note, delayed_since, due_date FROM pm.tasks WHERE id=$1',[a]);
    assert.equal(delayed.due_date,'2026-12-15');
    assert.ok(delayed.delayed_since);
    await db.query('UPDATE pm.tasks SET delay_note=null WHERE id=$1',[a]);
    assert.equal((await one('SELECT delayed_since FROM pm.tasks WHERE id=$1',[a])).delayed_since,null);
    const snap = async () => (await one('SELECT pm.schedule_snapshot($1) AS state',[project])).state;
    const [first,second,dependent] = [await add('One'),await add('Two'),await add('Ready once')];
    await db.query('INSERT INTO pm.task_assignees(task_id,member_id) VALUES ($1,$2)',[dependent,person]);
    await db.query('INSERT INTO pm.task_dependencies(task_id,blocked_by_task_id) VALUES ($1,$2),($1,$3)',[dependent,first,second]);
    await db.query("UPDATE pm.tasks SET status='done' WHERE id IN ($1,$2)",[first,second]);
    assert.equal((await one("SELECT count(*)::int AS n FROM pm.team_member_notifications WHERE entity_id=$1 AND title='Prerequisites complete'",[dependent])).n,1,'One ready notice per person after a bulk completion');
    const parent = await add('Old milestone');
    const child = (await one("INSERT INTO pm.tasks(project_id,title,parent_task_id) VALUES ($1,'Hidden action',$2) RETURNING id", [project,parent])).id;
    await db.query('UPDATE pm.tasks SET deleted_at=now() WHERE id=$1',[parent]);
    const original = await snap();
    assert.equal(JSON.stringify(original).includes(child),false,'Children of trashed tasks stay out of the schedule');
    const apply = async (snapshot: unknown) => one('SELECT pm.apply_schedule($1,$2,$3,$4,$5) AS applied',
      [project,person,snapshot,JSON.stringify([{id:a,start_date:'2026-12-14',due_date:'2026-12-16'}]),'Design slipped']);
    await db.query("UPDATE pm.tasks SET fixed_date=true WHERE id=$1",[c]);
    assert.equal((await apply(original)).applied,null);
    const batch = (await apply(await snap())).applied;
    assert.ok(batch);
    assert.equal((await one('SELECT due_date FROM pm.tasks WHERE id=$1',[a])).due_date,'2026-12-16');
    const undo = async (id: string) => (await one('SELECT pm.undo_schedule($1,$2,$3) AS ok',[project,person,id])).ok;
    assert.equal(await undo(batch),true);
    assert.equal(await undo(batch),false);
    assert.equal((await one('SELECT due_date FROM pm.tasks WHERE id=$1',[a])).due_date,'2026-12-15');
    const next = (await apply(await snap())).applied;
    await db.query("UPDATE pm.tasks SET status='done' WHERE id=$1",[a]);
    await db.query("UPDATE pm.tasks SET title='Finished' WHERE id=$1",[a]);
    assert.equal(await undo(next),false);
    assert.equal((await one("SELECT count(*)::int AS n FROM pm.team_member_notifications WHERE entity_id=$1 AND title='Prerequisites complete'",[b])).n,1);
    assert.equal((await one("SELECT has_function_privilege('authenticated','pm.apply_schedule(uuid,uuid,jsonb,jsonb,text)','EXECUTE') AS allowed")).allowed,false);
    await db.query('DELETE FROM pm.task_assignees WHERE task_id=$1 AND member_id=$2',[b,person]);
    assert.equal((await one('SELECT reviewer_id FROM pm.tasks WHERE id=$1',[b])).reviewer_id,null);
    const different = (await one("INSERT INTO pm.projects(name) VALUES ('Other') RETURNING id")).id;
    const other = (await one("INSERT INTO pm.tasks(project_id,title) VALUES ($1,'Elsewhere') RETURNING id",[different])).id;
    await assert.rejects(db.query('INSERT INTO pm.task_dependencies(task_id,blocked_by_task_id) VALUES ($1,$2)',[b,other]),/same project/);
    await assert.rejects(db.query('UPDATE pm.tasks SET project_id=$1 WHERE id=$2',[different,b]),/dependencies/i);
    console.log('Schedule writes passed');
  } finally { await db.close(); }
}
void main();
