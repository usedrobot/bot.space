import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isThread, threadTitle } from './threads.js';

test('thread titles never collide with the Bot Chat or each other', () => {
  assert.deepEqual(threadTitle('  Finances ', []), { title: 'Thread: Finances' });
  assert.ok('error' in threadTitle('bot chat', []));
  assert.ok('error' in threadTitle('Bot  Chat', []));
  assert.ok('error' in threadTitle('Thread: x', []));
  assert.ok('error' in threadTitle('finances', ['Thread: Finances']));
  assert.ok('error' in threadTitle('', []));
  assert.ok('error' in threadTitle('x'.repeat(41), []));
});

test('only prefixed titles are threads; the Bot Chat never is', () => {
  assert.equal(isThread('Thread: Finances'), true);
  assert.equal(isThread('Bot Chat'), false);
  assert.equal(isThread('Thread: '), false);
});
