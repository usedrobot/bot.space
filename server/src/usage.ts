// Plan limits from Hermes's own /usage text ("📈 Account limits" block), for the Settings usage bars.
// Hermes has no structured call for this provider (usage.bars answers available:false), so we read
// the lines it prints; anything we can't read is passed through as plain lines, never guessed.
export type Limit = { name: string; usedPct: number; resets: string | null };
export type Usage = { provider: string | null; limits: Limit[]; other: string[] };

const LIMIT = /^\s*([A-Za-z][\w ]*?):\s*(\d{1,3})% remaining \((\d{1,3})% used\)(?:\s*•\s*resets in\s*([^(]+?)\s*(?:\(([^)]*)\))?)?\s*$/;

export function parseUsage(text: string): Usage {
  const block = text.split(/\n(?=\S*\s*\*\*)/).find((b) => /Account limits/i.test(b));
  return block ? accountLimits(block) : { provider: null, limits: [], other: [] };
}

function accountLimits(block: string): Usage {
  const out: Usage = { provider: null, limits: [], other: [] };
  for (const raw of block.split('\n').slice(1)) {
    const line = raw.replace(/\*\*/g, '').trim();
    if (!line) continue;
    const p = /^Provider:\s*(.+)$/.exec(line);
    if (p) { out.provider = p[1]; continue; }
    const m = LIMIT.exec(line);
    if (m) { out.limits.push({ name: m[1], usedPct: Math.min(100, Number(m[3])), resets: m[5] ?? m[4] ?? null }); continue; }
    if (/\/usage reset/.test(line)) continue; // a command hint, not a fact for Settings
    out.other.push(line);
  }
  return out;
}
