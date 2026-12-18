import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isYes, sayYes } from './say-yes.ts';

const card = (id: string, extra: object = {}) => ({ id, kind: 'approval' as const, choices: ['once', 'session', 'always', 'deny'], deadlineAt: null, ...extra });

test('only a bare yes counts', () => {
  for (const t of ['yes', 'Yes', ' YES ', 'y', 'Y.', 'approve', 'Approve!', 'yes!!', 'yes.']) assert.ok(isYes(t), t);
  for (const t of ['yes, run it on staging instead', 'yes but change X first', 'yeah', 'ok', 'no', 'yes please', 'y y', '']) assert.ok(!isYes(t), t);
});

test('one open card: yes approves it once', () => {
  assert.deepEqual(sayYes('yes', 0, [card('a')], 0), { do: 'approve', id: 'a' });
});

test('no card, or two, sends a normal message', () => {
  assert.deepEqual(sayYes('yes', 0, [], 0), { do: 'send', many: false });
  assert.deepEqual(sayYes('yes', 0, [card('a'), card('b')], 0), { do: 'send', many: true });
});

test('a longer reply always goes to the bot', () => {
  assert.deepEqual(sayYes('yes, run it on staging instead', 0, [card('a')], 0), { do: 'send', many: false });
});

test('attachments, expired cards, questions and cards without "once" are left alone', () => {
  assert.deepEqual(sayYes('yes', 1, [card('a')], 0), { do: 'send', many: false });
  assert.deepEqual(sayYes('yes', 0, [card('a', { deadlineAt: 100 })], 500), { do: 'send', many: false });
  assert.deepEqual(sayYes('yes', 0, [card('a', { deadlineAt: 900 })], 500), { do: 'approve', id: 'a' });
  assert.deepEqual(sayYes('yes', 0, [{ id: 'q', kind: 'clarify', choices: ['yes', 'no'], deadlineAt: null }], 0), { do: 'send', many: false });
  assert.deepEqual(sayYes('yes', 0, [card('a', { choices: ['deny'] })], 0), { do: 'send', many: false });
  // An open question beside the approval: "yes" may answer it, so it goes to the bot.
  assert.deepEqual(sayYes('y', 0, [card('a'), { id: 'q', kind: 'clarify', choices: [], deadlineAt: null }], 0), { do: 'send', many: false });
  // ...unless that question has expired.
  assert.deepEqual(sayYes('y', 0, [card('a'), { id: 'q', kind: 'clarify', choices: [], deadlineAt: 1 }], 5), { do: 'approve', id: 'a' });
});
