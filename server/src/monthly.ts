// This month's Gemini usage across every bot, for Settings → Usage when the provider reports no plan limits.
// Hermes keeps running totals per chat and model (session_model_usage in each profile's state.db), not per month,
// so we keep a baseline taken at the start of the month (usage-month.json) and show current minus baseline.
// A chat first seen this month counts whole. The server re-reads hourly, so the baseline lands near the 1st.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Totals = { input: number; cached: number; output: number; calls: number; cost: number };
export type Row = Totals & { key: string; firstSeen: number; lastSeen: number };
export type Ledger = { month: string; since: number; base: Record<string, Totals> };
export type Monthly = Totals & { month: string; since: number; monthStart: number };

const ZERO: Totals = { input: 0, cached: 0, output: 0, calls: 0, cost: 0 };
const SQL = `SELECT session_id, model, billing_provider, billing_base_url, billing_mode, task, first_seen, last_seen,
  input_tokens, cache_read_tokens, output_tokens, api_call_count, estimated_cost_usd FROM session_model_usage
  WHERE billing_provider IN ('gemini', 'google-ai-ultra') OR model LIKE 'gemini%'`;

/** Every Gemini usage row in the default profile and each profiles/<name>/state.db. */
export function readRows(hermesHome: string): Row[] {
  const dbs: [string, string][] = [['default', join(hermesHome, 'state.db')]];
  const profiles = join(hermesHome, 'profiles');
  if (existsSync(profiles)) for (const p of readdirSync(profiles)) dbs.push([p, join(profiles, p, 'state.db')]);
  const rows: Row[] = [];
  for (const [profile, file] of dbs) {
    if (!existsSync(file)) continue;
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      for (const r of db.prepare(SQL).all() as any[]) rows.push({
        key: [profile, r.session_id, r.model, r.billing_provider, r.billing_base_url, r.billing_mode, r.task].join('|'),
        firstSeen: Number(r.first_seen ?? 0), lastSeen: Number(r.last_seen ?? 0),
        input: Number(r.input_tokens ?? 0), cached: Number(r.cache_read_tokens ?? 0), output: Number(r.output_tokens ?? 0),
        calls: Number(r.api_call_count ?? 0), cost: Number(r.estimated_cost_usd ?? 0),
      });
    } catch { /* a profile without the table: nothing to count */ } finally { db.close(); }
  }
  return rows;
}

const pick = (r: Totals): Totals => ({ input: r.input, cached: r.cached, output: r.output, calls: r.calls, cost: r.cost });

/** Sum this month's usage; returns a fresh ledger when the month changed (or there was none). Times in seconds. */
export function monthTotals(rows: Row[], ledger: Ledger | null, now: Date): { totals: Monthly; ledger: Ledger; changed: boolean } {
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime() / 1000;
  let changed = false;
  if (!ledger || ledger.month !== month) {
    // Rows from before this month start from what they hold now; rows first seen this month count from zero.
    const base: Record<string, Totals> = {};
    // If one of those was already used this month, that part is lost: count only from now, and say so.
    let missed = false;
    for (const r of rows) if (r.firstSeen < monthStart) { base[r.key] = pick(r); if (r.lastSeen >= monthStart) missed = true; }
    ledger = { month, since: missed ? now.getTime() / 1000 : monthStart, base };
    changed = true;
  }
  const t: Totals = { ...ZERO };
  for (const r of rows) {
    const b = ledger.base[r.key] ?? (r.firstSeen >= monthStart ? ZERO : pick(r)); // unseen old row: no known start, count nothing
    for (const k of Object.keys(t) as (keyof Totals)[]) t[k] += Math.max(0, r[k] - b[k]);
  }
  return { totals: { ...t, month, since: ledger.since, monthStart }, ledger, changed };
}

export class MonthlyUsage {
  constructor(private hermesHome: string, private file: string) {}
  read(now = new Date()): Monthly {
    let ledger: Ledger | null = null;
    try { ledger = JSON.parse(readFileSync(this.file, 'utf8')); } catch { /* first run */ }
    const r = monthTotals(readRows(this.hermesHome), ledger, now);
    if (r.changed) {
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(r.ledger), { mode: 0o600 });
      renameSync(tmp, this.file);
    }
    return r.totals;
  }
}

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

/** The Settings row: plain lines, no bar (there's no plan cap to measure against). */
export function monthlyLines(m: Monthly): { provider: string; other: string[] } {
  const name = new Date(m.monthStart * 1000).toLocaleString('en-US', { month: 'long' });
  const other = [
    `Input tokens: ${compact.format(m.input)}${m.cached ? ` (+${compact.format(m.cached)} cached)` : ''}`,
    `Output tokens: ${compact.format(m.output)}`,
    `API calls: ${m.calls.toLocaleString('en-US')}`,
    `Estimated cost at API prices: $${m.cost.toFixed(2)}`,
  ];
  // Counted from later than the 1st (first run mid-month): say so rather than pass it off as the whole month.
  if (m.since - m.monthStart > 3 * 3600) other.push(`Counted since ${new Date(m.since * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}.`);
  other.push('All bots. Resets on the 1st.');
  return { provider: `Gemini · ${name}`, other };
}
