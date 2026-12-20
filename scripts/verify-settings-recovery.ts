import assert from 'node:assert/strict';
import { rememberCreatedInbox, selectedInbox } from '@/components/settings/email/NewSharedInboxWizard';
import { notificationSaver } from '@/components/settings/NotificationPreferencesSection';
import { demoNotificationPreferences } from '@/lib/demo-notifications';
import { clearReads, peekRead, setReadData } from '@/lib/query-cache';
import { notificationPreferencesRead } from '@/lib/reads';

async function preferences(clearSession: boolean) {
  const read = notificationPreferencesRead(false);
  const initial = demoNotificationPreferences();
  const original = globalThis.fetch;
  const writes: boolean[] = [];
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  globalThis.fetch = async (_, options) => {
    const patch = JSON.parse(String(options?.body));
    writes.push(patch.email_enabled);
    if (writes.length === 1) await delayed;
    return Response.json({ data: { ...initial, ...patch } });
  };
  try {
    setReadData(read, () => initial);
    const first = notificationSaver(false, 'a')({ email_enabled: false }, 'Off');
    await Promise.resolve();
    const second = notificationSaver(false, 'a')({ email_enabled: true }, 'On');
    await Promise.resolve();
    assert.deepEqual(writes, [false], 'returning to settings waits for the earlier save');
    assert.equal(peekRead(read)?.email_enabled, true);
    if (clearSession) {
      clearReads();
      setReadData(read, () => initial);
      const next = notificationSaver(false, 'a')({ email_enabled: true }, 'On');
      await Promise.resolve();
      assert.deepEqual(writes, [false, true], 'a new session has its own queue');
      await next;
    }
    release();
    await Promise.all([first, second]);
    assert.deepEqual(writes, [false, true]);
    assert.equal(peekRead(read)?.email_enabled, true);
  } finally {
    release();
    globalThis.fetch = original;
    clearReads();
  }
}

const previous = { id: 'a', handler_member_id: 'old' };
const current = { id: 'b', handler_member_id: 'new' };
assert.equal(selectedInbox(previous, 'b'), null, 'the previous handler is unavailable while B loads');
assert.equal(selectedInbox(current, 'b')?.handler_member_id, 'new');
assert.equal(selectedInbox(current, null), null, 'a fresh setup has no existing inbox');
let details = '/settings/email/shared/new?step=details';
rememberCreatedInbox({ replaceState: (_, __, url) => { details = String(url); } }, 'b');
assert.equal(details, '/settings/email/shared/new?inbox=b&step=details', 'Back opens the created inbox');

void preferences(false).then(() => preferences(true));
