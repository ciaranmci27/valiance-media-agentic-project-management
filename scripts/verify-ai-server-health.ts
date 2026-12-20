import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ServerHealth } from '@/components/ai/ServerHealth';
import { liveChecks, type AiServerCapacity, type AiServerHeartbeat } from '@/lib/ai-server';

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
console.log('AI server health passed');
