// Routine extras: run history (`hermes cron runs`), Run now (`hermes cron run`, one at a time per routine,
// polled) and muted routines (bot.space's own push setting; Hermes still runs and delivers them).
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type Run = { id: string; status: string; source: string; at: string };

/** `hermes cron runs` lines: "<run id>  <status>  job=<id>  source=<src>  <ISO time>". Other lines are skipped. */
export function parseRuns(out: string): Run[] {
  const runs: Run[] = [];
  for (const line of out.split('\n')) {
    const m = /^([0-9a-f]{8,64})\s+(\S+)\s+job=\S+\s+source=(\S+)\s+(\d{4}-\d\d-\d\dT\S+)\s*$/.exec(line.trim());
    if (m) runs.push({ id: m[1], status: m[2], source: m[3], at: m[4] });
  }
  return runs;
}

/** Job ids as Hermes makes them (hex); anything else never reaches a command line. */
export const isJobId = (id: string) => /^[0-9a-f]{6,64}$/.test(id);

const ENV = () => ({ ...process.env, PATH: `${process.env.HOME}/.local/bin:/opt/homebrew/bin:${process.env.PATH ?? '/usr/bin:/bin'}` });

export function cli(bin: string, args: string[], timeout: number): Promise<string> {
  return new Promise((resolve, reject) => execFile(bin, args, { timeout, maxBuffer: 1 << 20, env: ENV() }, (err, stdout, stderr) => {
    if (err) {
      const msg = `${stderr ?? ''}\n${stdout ?? ''}`.split('\n').map((l) => l.trim()).filter((l) => l && !/1Password/.test(l)).pop();
      reject(Object.assign(new Error(msg || 'Hermes did not answer'), { code: 400 }));
    } else resolve(String(stdout ?? ''));
  }));
}

export type RunNow = { state: 'running' | 'done' | 'failed'; started: number; finished: number | null; error: string | null };

/** Run-now jobs, keyed bot:job. A run executes the routine in full, so it can take minutes; the app polls. */
export class RunNowJobs {
  private jobs = new Map<string, RunNow>();
  constructor(private bin: string) {}
  get(bot: string, id: string) { return this.jobs.get(`${bot}:${id}`) ?? null; }
  start(bot: string, id: string): RunNow {
    if (!isJobId(id)) throw Object.assign(new Error('no such routine'), { code: 404 });
    if (this.get(bot, id)?.state === 'running') throw Object.assign(new Error('That routine is already running.'), { code: 409 });
    const job: RunNow = { state: 'running', started: Date.now(), finished: null, error: null };
    this.jobs.set(`${bot}:${id}`, job);
    cli(this.bin, ['-p', bot, 'cron', 'run', id], 30 * 60_000).then(
      () => { job.state = 'done'; job.finished = Date.now(); },
      (e) => { job.state = 'failed'; job.finished = Date.now(); job.error = String(e?.message ?? e); });
    return job;
  }
}

/** Routines whose results shouldn't buzz the phone: { bot: [job id] }. One user, one small 0600 file. */
export class Mutes {
  private map: Record<string, string[]> = {};
  constructor(private file: string) {
    try { this.map = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first run */ }
  }
  has(bot: string, id: string) { return (this.map[bot] ?? []).includes(id); }
  set(bot: string, id: string, muted: boolean) {
    const ids = new Set(this.map[bot] ?? []);
    if (muted) ids.add(id); else ids.delete(id);
    this.map[bot] = [...ids];
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.map), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

/** The routine name a reply answers, when the row before it is a routine's output ("**Routine: name**"). */
export function answersRoutine(messages: { role: string; text: string }[]): string | null {
  const rows = messages.filter((m) => m.role === 'user' || m.role === 'assistant');
  const name = (m?: { text: string }) => /^\*\*Routine: (.+?)\*\*/.exec(m?.text ?? '')?.[1] ?? null;
  const last = rows[rows.length - 1];
  return name(last) ?? (last?.role === 'assistant' ? name(rows[rows.length - 2]) : null);
}
