import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSchedule, parseSchedule } from './cron.ts';

test('picker round-trips the shapes it offers', () => {
  for (const expr of ['30 8 * * *', '0 9 * * 1-5', '15 17 * * 5', '0 */3 * * *', '0 * * * *']) {
    const v = parseSchedule(expr);
    assert.notEqual(v.freq, 'custom', expr);
    assert.equal(buildSchedule(v), expr);
  }
});

test('anything else stays custom, untouched', () => {
  for (const expr of ['0 9,13,17 * * 1-5', '0 9 1 * *', 'every 2h']) {
    const v = parseSchedule(expr);
    assert.equal(v.freq, 'custom');
    assert.equal(buildSchedule(v), expr);
  }
});
