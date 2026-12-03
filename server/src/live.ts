// Live view (the bot classroom): the "days since last incident" sign and who a bot-to-bot message is for.
import { readFile } from 'node:fs/promises';

const DAY = 86_400_000;
export type Incidents = { lastStart: number | null; days: number | null; bestDays: number | null };

/**
 * Any gateway restart is an incident. Hermes appends one epoch-seconds line per gateway start to
 * <hermes home>/gateway-starts.log (gateway/status.py record_start_and_check_storm), so the sign is read from that
 * ledger: days since the last start, and the longest run between starts (the current one included).
 */
export function incidentsFrom(text: string, now = Date.now()): Incidents {
  const starts = text.split('\n').map((l) => Number(l.trim())).filter((n) => Number.isFinite(n) && n > 0).map((s) => s * 1000).sort((a, b) => a - b);
  if (!starts.length) return { lastStart: null, days: null, bestDays: null };
  const last = starts[starts.length - 1];
  let best = now - last;
  for (let i = 1; i < starts.length; i++) best = Math.max(best, starts[i] - starts[i - 1]);
  return { lastStart: last, days: Math.floor((now - last) / DAY), bestDays: Math.floor(best / DAY) };
}

export async function readIncidents(file: string): Promise<Incidents> {
  return incidentsFrom(await readFile(file, 'utf8').catch(() => ''));
}

/**
 * Which local bot a `message_agent` target means, matched the way Hermes does (tools/bot_mode_dm.py
 * _resolve_local_name): 'hermes' is the default bot, then an exact profile name, then a display name.
 * Peers on other machines ('a/b', 'x@y'), several targets, or an ambiguous name give null: never walk to a wrong desk.
 */
export function resolveTarget(target: unknown, bots: { name: string; title: string; isDefault: boolean }[]): string | null {
  if (typeof target !== 'string') return null;
  const want = target.trim().toLowerCase().replace(/^@/, '');
  if (!want || /[,/@]/.test(want)) return null;
  if (want === 'hermes' && !bots.some((b) => b.name.toLowerCase() === 'hermes')) return bots.find((b) => b.isDefault)?.name ?? null;
  const exact = bots.find((b) => b.name.toLowerCase() === want);
  if (exact) return exact.name;
  const byTitle = bots.filter((b) => b.title.toLowerCase() === want);
  return byTitle.length === 1 ? byTitle[0].name : null;
}
