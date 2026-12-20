import assert from 'node:assert/strict';
import { readSent } from '../src/components/projects/ClientCommunicationsLogPanel';
import { reviewedDraft } from '../src/components/projects/ClientEmailPreviewModal';
import { movePortalSection } from '../src/components/projects/PortalSectionsCard';

const draft = { overrides: { message: 'First' }, to: ['to@example.test'], cc: [], bcc: [] };
const result = { ...draft, subject: 'Subject', html: '<p>First</p>', defaults: {} };
const controller = new AbortController();
const accept = () => reviewedDraft(draft, result, controller.signal);
assert.deepEqual(accept(), draft);
assert.equal(reviewedDraft({ ...draft, to: [] }, result, controller.signal), null);
assert.equal(reviewedDraft({ ...draft, bcc: ['copy@example.test'] }, result, controller.signal), null);
assert.equal(reviewedDraft(draft, { ...result, html: '' }, controller.signal), null);
controller.abort();
const next = { ...draft, overrides: { message: 'Second' } };
assert.deepEqual(reviewedDraft(next, { ...result, html: '<p>Second</p>' }, new AbortController().signal), next);
assert.equal(accept(), null, 'A late response cannot replace a newer preview');

const order = ['show_progress', 'show_files', 'show_hours', 'show_updates', 'show_credentials'] as const;
assert.deepEqual(movePortalSection([...order], 'show_progress', 'show_updates'),
  ['show_updates', 'show_files', 'show_hours', 'show_progress', 'show_credentials']);
assert.deepEqual(movePortalSection([...order], 'show_credentials', 'show_files'),
  ['show_progress', 'show_credentials', 'show_hours', 'show_updates', 'show_files']);
assert.deepEqual(movePortalSection([...order], 'show_progress', 'show_files'), order);

async function verifySent() {
  assert.deepEqual(await readSent(Response.json({ communications: [] })), { status: 'ready', rows: [] });
  assert.deepEqual(await readSent(Response.json({})), { status: 'failed' });
  assert.deepEqual(await readSent(new Response(null, { status: 503 })), { status: 'failed' });
  for (const status of [401, 403, 404]) {
    assert.deepEqual(await readSent(new Response(null, { status })), { status: 'denied' });
  }
}
void verifySent();
