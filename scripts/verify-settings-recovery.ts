import assert from 'node:assert/strict';
import { rememberCreatedInbox, selectedInbox } from '@/components/settings/email/NewSharedInboxWizard';
import type { AccessContext } from '@/lib/access-control';
import { DEMO_MY_ASSISTANT } from '@/lib/assistant-demo';
import { notificationHelp, notificationSaver } from '@/components/settings/NotificationPreferencesSection';
import { demoNotificationPreferences } from '@/lib/demo-notifications';
import { clearReads, peekRead, setReadData } from '@/lib/query-cache';
import { notificationPreferencesRead } from '@/lib/reads';

const member: AccessContext = { member_id: 'person', role: 'member', status: 'active', app_permissions: [], api_permissions: [], project_ids: [] };
const unavailable = { ...demoNotificationPreferences(), email_available: false, chat_available: false };
const off = { ...member, modules: [] };
const disabled = notificationHelp(unavailable, off, false, DEMO_MY_ASSISTANT);
assert.equal(disabled.chat.href, undefined, 'Agents off must not lead to chat accounts');
assert(!disabled.updates.includes('AI Agents'), 'Agents off must not send people to AI Activity');
assert.equal(disabled.email.href, undefined, 'Sending setup requires permission');
assert.equal(notificationHelp(unavailable, { ...off, role: 'owner' }, true, null).chat.href, '/settings/workspace#features', 'Owners can enable AI before setting up chat');
const guest = notificationHelp(unavailable, { ...member, role: 'guest' }, false, { ...DEMO_MY_ASSISTANT, assistant: null });
assert(!guest.chat.href && !guest.updates.includes('AI Agents'), 'Guests without assistants have no AI sidebar destination');
const delegated = notificationHelp(unavailable, member, true, DEMO_MY_ASSISTANT);
assert.equal(delegated.email.href, '/settings/email/sending', 'Delegated sending managers can open setup');
assert.equal(delegated.chat.href, '/ai?tab=assistant#chat-accounts', 'An assigned assistant and enabled bot allow linking');
for (const assistant of [null, { ...DEMO_MY_ASSISTANT, assistant: null }, { ...DEMO_MY_ASSISTANT, enabled: false },
  { ...DEMO_MY_ASSISTANT, connections: DEMO_MY_ASSISTANT.connections.map(bot => ({ ...bot, enabled: false })) }]) {
  assert.equal(notificationHelp(unavailable, member, false, assistant).chat.href, undefined, 'Only show an available action');
}
const owner = notificationHelp(unavailable, { ...member, role: 'owner' }, true, { ...DEMO_MY_ASSISTANT, connections: [] });
assert.equal(owner.chat.href, '/ai?tab=setup#chat-connections', 'Owners can open chat app setup');
const linked = notificationHelp({ ...unavailable, chat_available: true, chat_enabled: true }, off, false, null);
assert(linked.chatOn && !linked.chat.href, 'Existing delivery still works with Agents off');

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
