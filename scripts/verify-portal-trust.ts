import assert from 'node:assert/strict';
import { portalSchedule, visitorProgress } from '../src/lib/portal-schedule';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProgressSection } from '../src/components/portal/ProgressSection';
import type { AccessContext, PermissionKey } from '../src/lib/access-control';
import { portalActions } from '../src/components/projects/portal-actions';
import { createPortalSubmission } from '../src/components/projects/portal-submission';
import { createClient } from '@supabase/supabase-js';
import { insertPortalUpdate, insertPortalUpdateAttachments } from '../src/lib/supabase/queries';

const project = { status: 'active', start_date: '2026-03-01', due_date: '2026-03-11' };
const today = '2026-03-06';
const evening = new Date('2026-03-12T02:00:00Z');
assert.equal(visitorProgress(project, evening, 'America/Los_Angeles').is_overdue, false);
assert.equal(visitorProgress(project, evening, 'Asia/Tokyo').is_overdue, true);
const elapsed = (start_date: string | null, due_date: string | null) =>
  portalSchedule({ ...project, start_date, due_date }, true, today).progress.percent;
assert.equal(elapsed(null, project.due_date), null);
assert.equal(elapsed(project.start_date, null), null);
assert.equal(elapsed('2026-02-29', project.due_date), null);
assert.equal(elapsed(project.start_date, 'not-a-date'), null);
assert.equal(elapsed(project.due_date, project.start_date), null);
assert.equal(elapsed(project.start_date, project.start_date), null);
assert.equal(portalSchedule(project, true, '2026-02-28').progress.percent, 0);
assert.equal(portalSchedule(project, true, today).progress.percent, 50);
assert.equal(portalSchedule(project, true, project.due_date).progress.is_overdue, false);
const late = portalSchedule(project, true, '2026-03-13');
assert.deepEqual(late.progress, { percent: 100, days_remaining: -2, is_overdue: true });
assert.equal(late.dates.status, 'active');
const early = portalSchedule({ ...project, status: 'completed' }, true, today);
assert.equal(early.progress.percent, 50);
assert.equal(early.progress.is_overdue, false);
const hidden = portalSchedule(project, false, today);
assert.deepEqual(hidden.dates, { start_date: null, due_date: null, status: null });
assert.deepEqual(hidden.progress, { percent: null, days_remaining: null, is_overdue: false });

function render(schedule: ReturnType<typeof portalSchedule>) {
  return renderToStaticMarkup(createElement(ProgressSection, {
    project: { ...schedule.dates, name: 'Test', color: '', description: '' },
    progress: schedule.progress,
  }));
}
assert.match(render(late), /Schedule elapsed/);
assert.match(render(late), /Overdue/);
assert.doesNotMatch(render(late), /complete|delivered/i);
assert.match(render(early), /Completed/);
assert.match(render(early), /50%/);
const unknown = render(portalSchedule({ ...project, start_date: null }, true, today));
assert.match(unknown, /Unknown/);
assert.doesNotMatch(unknown, /0%|Invalid Date/);

function actions(...app_permissions: PermissionKey[]) {
  const access: AccessContext = { member_id: 'me', role: 'member', status: 'active', project_ids: ['project'], app_permissions, api_permissions: [] };
  return portalActions(access);
}
assert.deepEqual(actions('portal.read', 'communications.read'), { publish: false, send: false, automate: false });
assert.deepEqual(actions('portal.manage'), { publish: true, send: false, automate: false });
assert.deepEqual(actions('communications.manage'), { publish: false, send: true, automate: false });
assert.deepEqual(actions('portal.manage', 'communications.manage'), { publish: true, send: true, automate: true });

async function checkSubmission() {
  const submit = createPortalSubmission();
  const ids: string[] = [];
  let resetCount = 0;
  const reset = () => { resetCount++; };
  let fail!: () => void;
  const pending = new Promise<void>((_, reject) => { fail = () => reject(new Error('network')); });
  const save = (id: string) => { ids.push(id); return pending; };
  const first = submit.save(save, reset);
  await submit.save(save, reset);
  assert.equal(ids.length, 1);
  assert.equal(resetCount, 0);
  fail();
  await assert.rejects(first, /network/);
  assert.equal(resetCount, 0);
  await submit.save(async id => { ids.push(id); }, reset);
  assert.equal(resetCount, 1);
  assert.equal(ids[0], ids[1]);
  await submit.save(async id => { ids.push(id); }, reset);
  assert.notEqual(ids[1], ids[2]);
}

// A previous attempt committed the post, but its confirmation was lost.
async function checkRetry() {
  let previous: { id: string; update_id: string; file_url: string }[] = [];
  const methods: string[] = [];
  const db = createClient('https://example.invalid', 'fixture', { global: {
    fetch: async (request, init) => {
      const url = new URL(String(request));
      methods.push(init?.method ?? '');
      if (url.pathname.endsWith('/portal_update_attachments')) {
        if (init?.method === 'GET') {
          assert.equal(url.searchParams.get('deleted_at'), 'is.null');
          return Response.json(previous);
        }
        return Response.json([]);
      }
      if (init?.method === 'POST') {
        return Response.json({ code: '23505', message: 'Duplicate' }, { status: 409 });
      }
      return Response.json({
        id: url.searchParams.get('id'), project_id: url.searchParams.get('project_id'), deleted: url.searchParams.get('deleted_at'),
      });
    },
  } });
  const post = { title: 'Test', content: 'Retry', project_id: 'project', pinned: false, update_type: 'general' as const, author_id: null };
  const result = await insertPortalUpdate(db, post, 'draft');
  assert.deepEqual(methods, ['POST', 'PATCH']);
  assert.deepEqual(result, { id: 'eq.draft', project_id: 'eq.project', deleted: 'is.null' });
  const file = { update_id: 'draft', name: 'Test', file_size: 1, file_url: '#', mime_type: 'text/plain', uploaded_by: null };
  await assert.rejects(insertPortalUpdateAttachments(db, [file], ['file']), /confirm all attachments/);
  previous = [{ id: 'file', update_id: 'another', file_url: '#' }];
  await assert.rejects(insertPortalUpdateAttachments(db, [file], ['file']), /confirm all attachments/);
  previous = [{ id: 'file', update_id: 'draft', file_url: '#' }];
  assert.deepEqual(await insertPortalUpdateAttachments(db, [file], ['file']), previous);
}

void Promise.all([checkSubmission(), checkRetry()]).then(() => console.log('Portal schedule, permissions and confirmed publishing passed.'));
