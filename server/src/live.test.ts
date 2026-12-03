import { test } from 'node:test';
import assert from 'node:assert/strict';
import { incidentsFrom, resolveTarget } from './live.js';

const DAY = 86_400_000;
test('days since the last gateway start, and the best run', () => {
  const now = Date.UTC(2026, 11, 3, 12);
  const s = (d: number) => String((now - d * DAY) / 1000);
  const r = incidentsFrom([s(40), s(30), s(4.5), ''].join('\n'), now);
  assert.equal(r.days, 4);
  assert.equal(r.bestDays, 25); // 30 → 4.5 days ago
  assert.equal(r.lastStart, now - 4.5 * DAY);
});

test('the current run counts toward the best', () => {
  const now = Date.UTC(2026, 11, 3);
  assert.equal(incidentsFrom(`${(now - 50 * DAY) / 1000}\n`, now).bestDays, 50);
});

test('an empty or broken ledger shows nothing', () => {
  assert.deepEqual(incidentsFrom(''), { lastStart: null, days: null, bestDays: null });
  assert.equal(incidentsFrom('garbage\n\n').days, null);
});

const bots = [
  { name: 'default', title: 'Chief', isDefault: true },
  { name: 'dev-bot', title: 'Dev', isDefault: false },
  { name: 'growth', title: 'Growth', isDefault: false },
];
test('message targets map to a desk the way Hermes resolves them', () => {
  assert.equal(resolveTarget('hermes', bots), 'default');
  assert.equal(resolveTarget('dev-bot', bots), 'dev-bot');
  assert.equal(resolveTarget(' Dev ', bots), 'dev-bot');
  assert.equal(resolveTarget('@growth', bots), 'growth');
});

test('peers, fan-outs and unknown names go nowhere', () => {
  for (const t of ['mini/dev', 'dev@laptop', 'dev, growth', 'nobody', '', 42]) assert.equal(resolveTarget(t, bots), null);
});
