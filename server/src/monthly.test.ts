import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MonthlyUsage, monthTotals, monthlyLines, readRows, type Row } from './monthly.js';

const sec = (s: string) => new Date(s).getTime() / 1000;
const row = (key: string, firstSeen: string, lastSeen: string, input: number, cost = 0): Row =>
  ({ key, firstSeen: sec(firstSeen), lastSeen: sec(lastSeen), input, cached: 0, output: 0, calls: 1, cost });

test('a fresh month: rows from before it are a baseline, new rows count whole', () => {
  const now = new Date(2026, 11, 15, 9);
  const rows = [row('old', '2026-11-20T12:00', '2026-11-28T12:00', 500), row('new', '2026-12-09T12:00', '2026-12-14T12:00', 300, 1.5)];
  const r = monthTotals(rows, null, now);
  assert.equal(r.changed, true);
  assert.equal(r.totals.input, 300);
  assert.equal(r.totals.cost, 1.5);
  assert.equal(r.totals.since, r.totals.monthStart); // the old row wasn't used this month, so nothing was missed
  // Later the same month the old row grows: only the growth counts.
  rows[0] = { ...rows[0], input: 650 };
  const again = monthTotals(rows, r.ledger, new Date(2026, 11, 20));
  assert.equal(again.changed, false);
  assert.equal(again.totals.input, 450);
});

test('a new month starts from what every row holds at the rollover', () => {
  const rows = [row('a', '2026-12-09T12:00', '2026-12-31T12:00', 1000)];
  const dec = monthTotals(rows, null, new Date(2026, 11, 31, 22)).ledger;
  const jan = monthTotals(rows, dec, new Date(2027, 0, 1, 0, 30));
  assert.equal(jan.changed, true);
  assert.equal(jan.totals.month, '2027-01');
  assert.equal(jan.totals.input, 0);
});

test('an older chat already used this month before the baseline: counted from now, and the lines say so', () => {
  const now = new Date(2026, 11, 15, 9);
  const r = monthTotals([row('old', '2026-11-20T12:00', '2026-12-10T12:00', 500)], null, now);
  assert.equal(r.totals.since, now.getTime() / 1000);
  assert.ok(monthlyLines(r.totals).other.some((l) => l.startsWith('Counted since Dec 15')));
});

test('lines: month name, compact numbers, cost', () => {
  const m = monthTotals([{ ...row('n', '2026-12-09T12:00', '2026-12-14T12:00', 13_200_000, 43.1), cached: 70_000_000, output: 900_000, calls: 1234 }], null, new Date(2026, 11, 15)).totals;
  const l = monthlyLines(m);
  assert.equal(l.provider, 'Gemini · December');
  assert.deepEqual(l.other, ['Input tokens: 13.2M (+70M cached)', 'Output tokens: 900K', 'API calls: 1,234',
    'Estimated cost at API prices: $43.10', 'All bots. Resets on the 1st.']);
});

test('reads Gemini rows from the default and profile databases, keeps the ledger 0600', () => {
  const home = mkdtempSync(join(tmpdir(), 'bs-month-'));
  mkdirSync(join(home, 'profiles', 'helper'), { recursive: true });
  const make = (file: string, rows: [string, string, number][]) => {
    const db = new DatabaseSync(file);
    db.exec(`CREATE TABLE session_model_usage (session_id TEXT, model TEXT, billing_provider TEXT DEFAULT '', billing_base_url TEXT DEFAULT '',
      billing_mode TEXT DEFAULT '', task TEXT DEFAULT '', api_call_count INTEGER DEFAULT 0, input_tokens INTEGER DEFAULT 0,
      output_tokens INTEGER DEFAULT 0, cache_read_tokens INTEGER DEFAULT 0, estimated_cost_usd REAL DEFAULT 0, first_seen REAL, last_seen REAL)`);
    for (const [model, provider, input] of rows)
      db.prepare('INSERT INTO session_model_usage (session_id, model, billing_provider, input_tokens, first_seen, last_seen) VALUES (?,?,?,?,?,?)')
        .run('s1', model, provider, input, sec('2026-12-10T12:00'), sec('2026-12-11T12:00'));
    db.close();
  };
  make(join(home, 'state.db'), [['gemini-4-neon', 'gemini', 100], ['gpt-6-astra', 'openai-codex', 999]]);
  make(join(home, 'profiles', 'helper', 'state.db'), [['gemini-4-neon', 'google-ai-ultra', 50]]);
  assert.deepEqual(readRows(home).map((r) => r.input).sort(), [100, 50]);
  const file = join(home, 'usage-month.json');
  assert.equal(new MonthlyUsage(home, file).read(new Date(2026, 11, 15)).input, 150);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});
