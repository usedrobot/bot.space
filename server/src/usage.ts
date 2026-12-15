// Plan limits from Hermes's own /usage text ("📈 Account limits" block), for the Settings usage bars.
// Hermes has no structured call for this provider (usage.bars answers available:false), so we read
// the lines it prints; anything we can't read is passed through as plain lines, never guessed.
// Providers with no account limits (Gemini, any API key) print only "Session Token Usage": then we show
// that instead, labelled as the one chat it is, with the context window as the bar.
export type Limit = { name: string; usedPct: number; resets: string | null };
export type Usage = { provider: string | null; limits: Limit[]; other: string[] };

const LIMIT = /^\s*([A-Za-z][\w ]*?):\s*(\d{1,3})% remaining \((\d{1,3})% used\)(?:\s*•\s*resets in\s*([^(]+?)\s*(?:\(([^)]*)\))?)?\s*$/;

const SESSION_KEEP = /^(Input tokens|Output tokens|API calls):/;

export function parseUsage(text: string): Usage {
  const blocks = text.split(/\n(?=\S*\s*\*\*)/);
  const block = blocks.find((b) => /Account limits/i.test(b));
  return block ? accountLimits(block) : sessionUsage(blocks.find((b) => /Session Token Usage/i.test(b)) ?? '');
}

function sessionUsage(block: string): Usage {
  const out: Usage = { provider: null, limits: [], other: [] };
  for (const raw of block.split('\n').slice(1)) {
    const line = raw.replace(/\*\*|`/g, '').trim();
    const model = /^Model:\s*(.+)$/.exec(line);
    if (model) { out.provider = `${model[1]} · this chat`; continue; }
    const ctx = /^Context:\s*([\d,]+)\s*\/\s*([\d,]+)\s*\((\d{1,3})%\)/.exec(line);
    if (ctx) { out.limits.push({ name: `Context (${ctx[1]} of ${ctx[2]})`, usedPct: Math.min(100, Number(ctx[3])), resets: null }); continue; }
    if (SESSION_KEEP.test(line)) out.other.push(line);
  }
  if (out.provider || out.limits.length) out.other.push('No plan limits from this provider; showing the default bot’s current chat.');
  return out;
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
