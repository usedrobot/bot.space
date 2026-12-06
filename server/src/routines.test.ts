import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answersRoutine, isJobId, Mutes, parseRuns } from './routines.js';

test('run history lines parse; noise is skipped', () => {
  const out = '  1Password: applied 1 secret\n192c83d1551b4ef3ba306cac51df9650  completed  job=677366f6b1b1  source=builtin  2026-12-06T00:00:39.713996-05:00\n'
    + 'abcdef0123456789  missed  job=677366f6b1b1  source=catch_up  2026-12-05T16:00:00-05:00\nNo more runs.\n';
  assert.deepEqual(parseRuns(out), [
    { id: '192c83d1551b4ef3ba306cac51df9650', status: 'completed', source: 'builtin', at: '2026-12-06T00:00:39.713996-05:00' },
    { id: 'abcdef0123456789', status: 'missed', source: 'catch_up', at: '2026-12-05T16:00:00-05:00' },
  ]);
});

test('only hex job ids reach the command line', () => {
  assert.ok(isJobId('677366f6b1b1'));
  for (const bad of ['', '--accept-hooks', '6773;rm', 'ABC123', '../x']) assert.ok(!isJobId(bad), bad);
});

test('mutes persist 0600 and toggle', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'bs-')), 'muted.json');
  const m = new Mutes(file);
  m.set('n-bot', 'aa11bb22', true);
  assert.ok(new Mutes(file).has('n-bot', 'aa11bb22'));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  m.set('n-bot', 'aa11bb22', false);
  assert.ok(!new Mutes(file).has('n-bot', 'aa11bb22'));
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { 'n-bot': [] });
});

test('a reply answering a routine names it; ordinary replies do not', () => {
  const r = (role: string, text: string) => ({ role, text });
  assert.equal(answersRoutine([r('user', 'hi'), r('assistant', '**Routine: Weekly brief**\n\nnumbers'), r('steps', ''), r('assistant', 'Here it is')]), 'Weekly brief');
  assert.equal(answersRoutine([r('assistant', '**Routine: Vault sync**\n\nok')]), 'Vault sync');
  assert.equal(answersRoutine([r('user', 'hi'), r('assistant', 'hello')]), null);
  assert.equal(answersRoutine([]), null);
});
