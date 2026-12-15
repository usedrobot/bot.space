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

test('no account limits (Gemini): falls back to the session block', () => {
  const g = '📊 **Session Token Usage**\nModel: `gemini-4-neon`\nInput tokens: 174,806\nOutput tokens: 3,588\nTotal: 1,297,273\nAPI calls: 8\nContext: 167,175 / 1,048,576 (16%)\nPrompt cache: live, 29m 53s left (until 08:33)\n\n🧩 **Context breakdown** _(estimated)_\n• System prompt: ~4,802 (~3%)';
  const u = parseUsage(g);
  assert.equal(u.provider, 'gemini-4-neon · this chat');
  assert.deepEqual(u.limits, [{ name: 'Context (167,175 of 1,048,576)', usedPct: 16, resets: null }]);
  assert.deepEqual(u.other.slice(0, 3), ['Input tokens: 174,806', 'Output tokens: 3,588', 'API calls: 8']);
  assert.equal(u.other.length, 4);
});
