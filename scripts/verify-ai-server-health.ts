import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ServerHealth } from '@/components/ai/ServerHealth';
import { serverUpdateStatus, liveChecks, type AiServerCapacity, type AiServerHeartbeat } from '@/lib/ai-server';

const heartbeat: AiServerHeartbeat = {
  version: null, provider: null, provider_ready: true, feed_connected: true,
  agents_hosted: 15, chat_workers: 10, errors: [], reported_at: new Date().toISOString(),
};
const capacity: AiServerCapacity = {
  running: 0, target: 4, limit: 6, queued: 0, oldest_wait_seconds: 0,
  skipped_late: 0, interrupted: 0, pressure: 'none',
};
function render(changes: Partial<AiServerCapacity>, beat: Partial<AiServerHeartbeat> = {}) {
  return renderToStaticMarkup(createElement(ServerHealth, {
    heartbeat: { ...heartbeat, capacity: { ...capacity, ...changes }, ...beat },
  })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}

assert.match(render({}), /Idle/);
assert.doesNotMatch(render({}), /Longest wait/);
assert.match(render({ queued: 1, oldest_wait_seconds: 14 }), /Longest wait is 14 sec/);
assert.match(render({ running: 4 }), /Working/);
assert.match(render({ running: 6, target: 6 }), /At capacity/);
assert.match(render({}), /No jobs skipped or interrupted since startup/);
assert.match(render({ running: 3, target: 1 }), /Running jobs can finish/);
const busy = render({ running: 5, target: 2, queued: 3, oldest_wait_seconds: 181, skipped_late: 1, interrupted: 2 });
for (const text of ['5 running', '3 waiting', '3 min', '2 jobs', 'maximum of 6', '1 job was skipped', '2 were interrupted']) {
  assert.ok(busy.includes(text), busy);
}
assert.match(render({ target: 0, running: 1 }), /New jobs paused/);
assert.match(render({ pressure: 'memory' }), /Low memory/);
assert.match(render({ pressure: 'cpu' }), /High CPU use/);
assert.match(render({ pressure: 'provider' }), /Provider rate limit/);
for (const unavailable of [
  { capacity: null }, { capacity: undefined }, { down_since: heartbeat.reported_at }, { reported_at: new Date(0).toISOString() },
]) {
  const unavailableLine = render({ running: 1 }, unavailable);
  assert.match(unavailableLine, 'capacity' in unavailable ? /did not report job counts/ : /Waiting for a fresh report/);
  assert.doesNotMatch(unavailableLine, /1 running|Idle/);
}
assert.equal(renderToStaticMarkup(createElement(ServerHealth, { heartbeat: null })), '');
const checks = liveChecks({
  heartbeat: { ...heartbeat, capacity: { ...capacity, target: 0, pressure: 'provider' } },
  agents: { total: 0, assistants: 0, company: 0, needs_key: 0 }, keys: [], collected: 0,
  app_version: 'test', assistants_on: true, backup: { state: 'unknown', last_at: null, size_bytes: null, kept: 0 },
}, 'codex');
assert.doesNotMatch(checks.find(row => row.key === 'listening')!.line, /workers? ready/);
const update = (version: string | null, state?: AiServerHeartbeat['update_state'], extra?: Partial<AiServerHeartbeat>) =>
  serverUpdateStatus({ heartbeat: { ...heartbeat, version, update_state: state, ...extra }, paused_at: null }, '2.1.10');
assert.equal(update('2.1.9', 'linked').label, 'Update pending');
assert.equal(update('2.1.10', 'linked').label, 'Linked');
assert.equal(update('2.1.11', 'linked').label, 'Ahead of PM');
assert.equal(update('2.1.11', 'linked').guide, 'manage');
assert.equal(update('2.1.11').guide, 'link', 'A manual server has no link to manage, even when ahead of PM');
assert.equal(update('2.1.9').label, 'Update available');
assert.equal(update('2.1.10').label, 'Manual');
assert.equal(update('2.1.9', 'updating').label, 'Updating');
assert.equal(update('2.1.9', 'waiting').label, 'Waiting');
assert.equal(update('2.1.9', 'failed').label, 'Update failed');
for (const old of ['0.2.0', 'development', null]) assert.equal(update(old).label, 'Version unknown');
for (const extra of [{ down_since: heartbeat.reported_at }, { reported_at: new Date(0).toISOString() }]) {
  assert.equal(update('2.1.10', 'linked', extra).label, 'Offline');
}
assert.equal(serverUpdateStatus({ heartbeat, paused_at: heartbeat.reported_at }, '2.1.10').label, 'Paused');
assert.equal(serverUpdateStatus({ heartbeat: null, paused_at: null }, '2.1.10').label, 'Awaiting connection');
console.log('AI server health passed');
