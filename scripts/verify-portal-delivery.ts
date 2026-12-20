import assert from 'node:assert/strict';
import { downloadFile } from '../src/lib/storage/download-file';
import { createPortalAccess, portalRefusal } from '../src/components/portal/portal-links';

async function check() {
  const access = createPortalAccess('synthetic');
  assert.equal(access.pin, 'synthetic');
  const batch = { files: { a: '/new-a', b: '/new-b' }, invoices: {}, attachments: {} };
  let requests = 0;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const load = async () => {
    requests++;
    await waiting;
    return batch;
  };
  const focus = access.refresh(load);
  const downloads = [access.refresh(load), access.refresh(load)];
  release();
  assert.deepEqual(await Promise.all([focus, ...downloads]), [batch, batch, batch]);
  assert.equal(await access.refresh(load), batch);
  assert.equal(requests, 1);
  access.abort();
  assert.equal(access.pin, undefined);
  assert.equal(await access.refresh(load), undefined);
  assert.equal(requests, 1);
  const next = createPortalAccess();
  const stale = next.refresh(load);
  next.abort();
  assert.equal(await stale, undefined);
  assert.equal(requests, 2);

  const originalFetch = globalThis.fetch;
  const saved: string[] = [];
  const anchor = { download: '', click() { saved.push(this.download); }, remove() {} };
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { createElement: () => anchor, body: { appendChild() {} } },
  });
  try {
    globalThis.fetch = async () => new Response('Expired', { status: 403 });
    await assert.rejects(downloadFile('/expired', 'sample.pdf'));
    globalThis.fetch = async () => { throw new Error('Offline'); };
    await assert.rejects(downloadFile('/offline', 'sample.pdf'));
    assert.deepEqual(saved, []);
    const calls: string[] = [];
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      return url === '/fresh' ? new Response('Document') : new Response('Expired', { status: 403 });
    };
    await downloadFile('/expired', 'sample.pdf', async () => '/fresh');
    assert.deepEqual(calls, ['/expired', '/fresh']);
    const controller = new AbortController();
    await assert.rejects(downloadFile('/expired', 'sample.pdf', async () => {
      controller.abort();
      return '/fresh';
    }, controller.signal), { name: 'AbortError' });
    assert.deepEqual(calls, ['/expired', '/fresh', '/expired']);
    assert.deepEqual(saved, ['sample.pdf']);
  } finally {
    globalThis.fetch = originalFetch;
    Reflect.deleteProperty(globalThis, 'document');
  }

  for (const error of ['Credential not found', 'Credential submission is not enabled', 'Cannot edit admin-created credentials', 'File uploads are not enabled']) {
    const res = Response.json({ error }, { status: error === 'Credential not found' ? 404 : 403 });
    assert.equal(await portalRefusal(res), null);
    assert.deepEqual(await res.json(), { error });
  }
  assert.deepEqual(await portalRefusal(Response.json({ error: 'Portal not found' }, { status: 404 })), { kind: 'unavailable' });
  assert.equal(await portalRefusal(new Response(null, { status: 503 })), null);
  assert.equal(await portalRefusal(Response.json({ error: 'Too many events' }, { status: 429 })), null);
  assert.deepEqual(await portalRefusal(new Response(null, { status: 404 })), { kind: 'unavailable' });
  assert.deepEqual(await portalRefusal(new Response(null, { status: 401 })), { kind: 'pin', lock: null });
  assert.deepEqual(await portalRefusal(Response.json({ pin_required: true, locked: true, error: 'Wait' }, { status: 429 })), { kind: 'pin', lock: 'Wait' });
}

void check();
