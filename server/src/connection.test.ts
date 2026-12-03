import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toConnection } from './hermes.js';

// Shape of a real manage_connections tool result, with invented values.
const req = { op_id: '1a869e4fcee2', seq: 1, deadline_at: 1795178436.49, timeout_seconds: 600, tool_call_id: 'call_x',
  targets: [{ name: 'shopify', kind: 'connector', action: 'connect', state: 'initiated', alias: 'example-store',
    connect_url: 'https://connect.example.com/abc' }] };

test('a connection.request becomes an open card with the https link', () => {
  const c = toConnection(req, false)!;
  assert.equal(c.opId, '1a869e4fcee2');
  assert.equal(c.settled, false);
  assert.equal(c.deadlineAt, 1795178436490);
  assert.deepEqual(c.targets[0], { name: 'shopify', kind: 'connector', action: 'connect', state: 'initiated',
    alias: 'example-store', connectUrl: 'https://connect.example.com/abc', detail: '', instructions: '' });
});

test('only https links become buttons', () => {
  for (const u of ['http://x.example', 'javascript:alert(1)', 'hermes://connections/done', 42]) {
    const c = toConnection({ ...req, targets: [{ ...req.targets[0], connect_url: u }] }, false)!;
    assert.equal(c.targets[0].connectUrl, null, String(u));
  }
});

test('updates carry settlement; directory cards and junk are not cards', () => {
  assert.equal(toConnection({ ...req, seq: 3, settled: true }, true)!.settled, true);
  assert.equal(toConnection({ ...req, settled: true }, false)!.settled, false); // resume snapshot is always open
  assert.equal(toConnection({ op_id: 'd', seq: 1, targets: [], display: { suggested: ['gmail'] } }, false), null);
  assert.equal(toConnection(null, false), null);
});
