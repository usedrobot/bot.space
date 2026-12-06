import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, sameEmail, Sessions, LoginLimiter } from './auth.js';
import { stepLabel, toMessages } from './hermes.js';

test('password hash verifies only the right password', () => {
  const h = hashPassword('correct horse battery');
  assert.ok(verifyPassword('correct horse battery', h));
  assert.ok(!verifyPassword('correct horse batterY', h));
  assert.ok(!verifyPassword('x', 'garbage'));
});

test('email match ignores case and spaces only', () => {
  assert.ok(sameEmail(' Me@Example.com', 'me@example.com'));
  assert.ok(!sameEmail('me@example.co', 'me@example.com'));
});

test('sessions expire and revoke', async () => {
  const s = new Sessions(20);
  const id = s.create();
  assert.ok(s.valid(id));
  assert.ok(!s.valid('nope'));
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(!s.valid(id));
  const id2 = new Sessions(1e6); const t = id2.create(); id2.revoke(t); assert.ok(!id2.valid(t));
});

test('sessions survive a restart and store only hashes', async () => {
  const { mkdtempSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const f = join(mkdtempSync(join(tmpdir(), 'bs-s-')), 'sessions.json');
  const a = new Sessions(1e6, f); const id = a.create();
  assert.ok(!readFileSync(f, 'utf8').includes(id), 'raw id never on disk');
  const b = new Sessions(1e6, f); assert.ok(b.valid(id));
  b.revoke(id); assert.ok(!new Sessions(1e6, f).valid(id));
});

test('limiter blocks after 5 fails', () => {
  const l = new LoginLimiter(5, 1e6);
  for (let i = 0; i < 5; i++) { assert.ok(!l.blocked('ip')); l.fail('ip'); }
  assert.ok(l.blocked('ip'));
  l.clear('ip'); assert.ok(!l.blocked('ip'));
});

test('history mapping hides empties, folds tool rows into steps and marks process notices', () => {
  const out = toMessages([
    { id: 1, role: 'user', content: 'hi' },
    { id: 2, role: 'assistant', content: '' },
    { id: 3, role: 'tool', content: 'x' },
    { id: 4, role: 'user', content: 'done', display_kind: 'process_complete' },
    { id: 5, role: 'assistant', content: [{ type: 'text', text: 'yo' }] },
  ]);
  assert.deepEqual(out.map((m) => m.role), ['user', 'steps', 'notice', 'assistant']);
  assert.equal(stepLabel('web_search'), 'Searching the web');
});
