import { test } from 'node:test';
import assert from 'node:assert/strict';
import { live, needLine, tickFor, timeLeft } from './needs.ts';

test('countdown words', () => {
  assert.equal(timeLeft(null, 0), null);
  assert.equal(timeLeft(40_000, 0), 'Expires in 40 s');
  assert.equal(timeLeft(181_000, 0), 'Expires in 4 min');
  assert.equal(timeLeft(1000, 5000), 'Expired');
});

test('ticks every second only near the end', () => {
  assert.equal(tickFor(60_000, 0), 1000);
  assert.equal(tickFor(600_000, 0), 15_000);
  assert.equal(tickFor(null, 0), 15_000);
});

test('one line per item', () => {
  assert.equal(needLine('approval', 'Run  git push\norigin'), 'Approve: Run git push origin');
  assert.equal(needLine('clarify', 'Which store?'), 'Question: Which store?');
  assert.equal(needLine('connect', 'google-drive, shopify'), 'Connect Google Drive, Shopify');
});

test('expired items drop out; no-deadline items stay', () => {
  const items = [{ id: 'a', deadlineAt: 10 }, { id: 'b', deadlineAt: null }, { id: 'c', deadlineAt: 100 }];
  assert.deepEqual(live(items, 50).map((x) => x.id), ['b', 'c']);
});
