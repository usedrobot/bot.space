import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toContext } from './hermes.js';

// Shapes measured from session.context_breakdown on Hermes v0.23.2.
test('real figures give a percentage', () => {
  assert.deepEqual(toContext({ context_max: 272000, context_used: 34660, context_percent: 13, estimated_total: 36218, context_estimated: false }),
    { used: 34660, max: 272000, pct: 13, estimated: false });
});

test('no window size falls back to the estimate, no percentage', () => {
  assert.deepEqual(toContext({ context_max: 0, context_used: 0, estimated_total: 224491 }), { used: 224491, max: 0, pct: 0, estimated: true });
});

test('nothing known, or the call failed, shows no meter', () => {
  assert.equal(toContext({ context_max: 0, context_used: 0, estimated_total: 0 }), null);
  assert.equal(toContext(null), null);
});
