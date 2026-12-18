import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choiceFor, sayYes } from './say-yes.ts';

const card = (id: string, extra: object = {}) => ({ id, kind: 'approval' as const, choices: ['once', 'session', 'always', 'deny'], deadlineAt: null, ...extra });
const approve = (id: string) => ({ do: 'answer', id, choice: 'once' });
const deny = (id: string) => ({ do: 'answer', id, choice: 'deny' });
const plain = { do: 'send', many: false };

test('only a bare yes or no counts', () => {
  for (const t of ['yes', 'Yes', ' YES ', 'y', 'Y.', 'approve', 'Approve!', 'yes!!', 'yes.']) assert.equal(choiceFor(t), 'once', t);
  for (const t of ['no', 'No.', ' NO ', 'deny', 'Deny!']) assert.equal(choiceFor(t), 'deny', t);
  for (const t of ['yes, run it on staging instead', 'yes but change X first', 'no, use staging', 'nope', 'n', 'yeah', 'ok', 'yes please', 'y y', '']) assert.equal(choiceFor(t), null, t);
});

test('one open card: yes approves once, no rejects', () => {
  assert.deepEqual(sayYes('yes', 0, [card('a')], 0), approve('a'));
  assert.deepEqual(sayYes('No', 0, [card('a')], 0), deny('a'));
  assert.deepEqual(sayYes('deny.', 0, [card('a')], 0), deny('a'));
});

test('no card, or two, sends a normal message', () => {
  assert.deepEqual(sayYes('yes', 0, [], 0), plain);
  assert.deepEqual(sayYes('no', 0, [], 0), plain);
  assert.deepEqual(sayYes('yes', 0, [card('a'), card('b')], 0), { do: 'send', many: true });
  assert.deepEqual(sayYes('no', 0, [card('a'), card('b')], 0), { do: 'send', many: true });
});

test('a longer reply always goes to the bot', () => {
  assert.deepEqual(sayYes('yes, run it on staging instead', 0, [card('a')], 0), plain);
  assert.deepEqual(sayYes('no, do it on staging', 0, [card('a')], 0), plain);
});

test('attachments, expired cards, questions and missing choices are left alone', () => {
  assert.deepEqual(sayYes('yes', 1, [card('a')], 0), plain);
  assert.deepEqual(sayYes('no', 1, [card('a')], 0), plain);
  assert.deepEqual(sayYes('yes', 0, [card('a', { deadlineAt: 100 })], 500), plain);
  assert.deepEqual(sayYes('yes', 0, [card('a', { deadlineAt: 900 })], 500), approve('a'));
  assert.deepEqual(sayYes('yes', 0, [{ id: 'q', kind: 'clarify', choices: ['yes', 'no'], deadlineAt: null }], 0), plain);
  assert.deepEqual(sayYes('yes', 0, [card('a', { choices: ['deny'] })], 0), plain);
  assert.deepEqual(sayYes('no', 0, [card('a', { choices: ['once'] })], 0), plain);
  // An open question beside the approval: "yes"/"no" may answer it, so it goes to the bot.
  assert.deepEqual(sayYes('y', 0, [card('a'), { id: 'q', kind: 'clarify', choices: [], deadlineAt: null }], 0), plain);
  assert.deepEqual(sayYes('no', 0, [card('a'), { id: 'q', kind: 'clarify', choices: [], deadlineAt: null }], 0), plain);
  // ...unless that question has expired.
  assert.deepEqual(sayYes('y', 0, [card('a'), { id: 'q', kind: 'clarify', choices: [], deadlineAt: 1 }], 5), approve('a'));
});
