import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failedAnchors } from './feed.ts';

const items = [{ id: 'a', ts: 100 }, { id: 'b', ts: 200 }, { id: 'x', ts: null }, { id: 'c', ts: 300 }];

test('a failed send stays after the last message before it, however many come later', () => {
  const m = failedAnchors([{ at: 250, text: 'lost' }], items);
  assert.deepEqual([...m.keys()], ['b']);
});

test('older than everything goes on top; newest goes after the last message', () => {
  const m = failedAnchors([{ at: 50 }, { at: 999 }], items);
  assert.equal(m.get('')?.length, 1);
  assert.equal(m.get('c')?.length, 1);
});

test('two failures between the same messages keep their order', () => {
  const m = failedAnchors([{ at: 110, n: 1 }, { at: 120, n: 2 }], items);
  assert.deepEqual(m.get('a')?.map((p) => p.n), [1, 2]);
});
