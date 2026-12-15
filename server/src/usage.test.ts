import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseUsage } from './usage.js';

const SAMPLE = '📊 **Session Token Usage**\nModel: `gpt-6-astra`\nContext: 132,320 / 272,000 (49%)\n\n📈 **Account limits**\nProvider: openai-codex (Prolite)\nWeekly: 94% remaining (6% used) • resets in 1d 17h (2026-11-26 08:19 EST)\nYou have 3 resets banked - use /usage reset to activate';

test('reads provider and limits from /usage', () => {
  const u = parseUsage(SAMPLE);
  assert.equal(u.provider, 'openai-codex (Prolite)');
  assert.deepEqual(u.limits, [{ name: 'Weekly', usedPct: 6, resets: '2026-11-26 08:19 EST' }]);
  assert.deepEqual(u.other, []);
});

test('unknown lines pass through; no block means nothing', () => {
  assert.deepEqual(parseUsage('📈 **Account limits**\nSomething new: 3 credits').other, ['Something new: 3 credits']);
  assert.deepEqual(parseUsage('no limits here'), { provider: null, limits: [], other: [] });
});

