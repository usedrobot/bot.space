// Plain-English cron for the Activity panel. Covers the shapes routines actually use;
// anything else falls back to the raw expression.
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const FULL = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];

function time(h: number, m: number) {
  const d = new Date(2000, 0, 1, h, m);
  return d.toLocaleTimeString([], { hour: 'numeric', minute: m ? '2-digit' : undefined });
}

function days(dow: string): string | null {
  if (dow === '*') return 'Every day';
  if (dow === '1-5') return 'Weekdays';
  if (dow === '0,6' || dow === '6,0') return 'Weekends';
  if (/^\d$/.test(dow)) return FULL[+dow % 7];
  if (/^\d(,\d)+$/.test(dow)) return dow.split(',').map((d) => DAYS[+d % 7]).join(', ');
  return null;
}

export function humanCron(expr: string): string {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return expr;
  const [min, hour, dom, mon, dow] = f;
  if (dom !== '*' || mon !== '*' || !/^\d+$/.test(min)) return expr;
  const d = days(dow);
  if (!d) return expr;
  const m = +min;
  if (/^\d+$/.test(hour)) return `${d} at ${time(+hour, m)}`;
  let r = /^(\d+)-(\d+)\/(\d+)$/.exec(hour);
  if (r) return `${d}, every ${r[3]}h ${time(+r[1], m)}–${time(+r[2], m)}`;
  if (/^\d+(,\d+)+$/.test(hour)) {
    const hs = hour.split(',').map(Number);
    return hs.length > 3 ? `${d}, ${hs.length}× from ${time(hs[0], m)} to ${time(hs[hs.length - 1], m)}` : `${d} at ${hs.map((h) => time(h, m)).join(', ')}`;
  }
  return expr;
}

// ---- the routine form's simple schedule picker ----
export type Freq = 'daily' | 'weekdays' | 'weekly' | 'hourly' | 'custom';
export const HOURS = [1, 2, 3, 4, 6, 12];
export const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Read a cron expression back into the simple picker; anything else stays as custom text. */
export function parseSchedule(expr: string): { freq: Freq; time: string; day: number; every: number; custom: string } {
  const base = { freq: 'custom' as Freq, time: '09:00', day: 1, every: 2, custom: expr };
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5 || f[2] !== '*' || f[3] !== '*') return base;
  const [mi, h, , , dow] = f;
  const hh = (n: string) => n.padStart(2, '0');
  if (/^\d+$/.test(mi) && /^\d+$/.test(h)) {
    const time = `${hh(h)}:${hh(mi)}`;
    if (dow === '*') return { ...base, freq: 'daily', time };
    if (dow === '1-5') return { ...base, freq: 'weekdays', time };
    if (/^[0-6]$/.test(dow)) return { ...base, freq: 'weekly', time, day: +dow };
  }
  const ev = /^\*\/(\d+)$/.exec(h);
  if (mi === '0' && ev && dow === '*' && HOURS.includes(+ev[1])) return { ...base, freq: 'hourly', every: +ev[1] };
  if (mi === '0' && h === '*' && dow === '*') return { ...base, freq: 'hourly', every: 1 };
  return base;
}

export function buildSchedule(v: { freq: Freq; time: string; day: number; every: number; custom: string }) {
  const [h, m] = v.time.split(':').map((x) => String(+x));
  switch (v.freq) {
    case 'daily': return `${m} ${h} * * *`;
    case 'weekdays': return `${m} ${h} * * 1-5`;
    case 'weekly': return `${m} ${h} * * ${v.day}`;
    case 'hourly': return v.every === 1 ? '0 * * * *' : `0 */${v.every} * * *`;
    default: return v.custom.trim();
  }
}

