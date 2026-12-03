// Saved briefs: one JSON file per brief on the server. A brief is a ```brief block a bot put in
// a reply; the first time the app shows it, it is saved here and opens at /briefs/<id>.
// Same bot + same content → same id, so re-rendering a chat never makes duplicates.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export type Brief = { id: string; bot: string; title: string; summary: string; body: string; created: number };
export const LIMITS = { title: 200, summary: 800, body: 400_000 };
const ID = /^[0-9a-f]{20}$/;

export function briefId(bot: string, title: string, summary: string, body: string) {
  return createHash('sha256').update([bot, title, summary, body].join('\0')).digest('hex').slice(0, 20);
}

export async function saveBrief(dir: string, b: { bot: string; title: string; summary: string; body: string; written?: number }): Promise<string> {
  const title = b.title.trim(), summary = b.summary.trim(), body = b.body.trim();
  if (!title) throw new Error('brief needs a title');
  if (title.length > LIMITS.title || summary.length > LIMITS.summary || body.length > LIMITS.body) throw new Error('brief too large');
  const id = briefId(b.bot, title, summary, body);
  const path = join(dir, `${id}.json`);
  if (await getBrief(dir, id)) return id;
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  // `created` is when the bot wrote it (its message time) when known, else now.
  const created = typeof b.written === 'number' && b.written > 0 && b.written <= Date.now() + 60_000 ? b.written : Date.now();
  const rec: Brief = { id, bot: b.bot, title, summary, body, created };
  await writeFile(tmp, JSON.stringify(rec), { mode: 0o600 });
  await rename(tmp, path);
  return id;
}

export async function getBrief(dir: string, id: string): Promise<Brief | null> {
  if (!ID.test(id)) return null;
  try { return JSON.parse(await readFile(join(dir, `${id}.json`), 'utf8')) as Brief; } catch { return null; }
}

/** One bot's saved briefs, newest first (title and summary only). */
export async function listBriefs(dir: string, bot: string): Promise<Omit<Brief, 'body' | 'bot'>[]> {
  const { readdir } = await import('node:fs/promises');
  const names = await readdir(dir).catch(() => [] as string[]);
  const out: Omit<Brief, 'body' | 'bot'>[] = [];
  for (const n of names) {
    const m = /^([0-9a-f]{20})\.json$/.exec(n);
    if (!m) continue;
    const b = await getBrief(dir, m[1]);
    if (b && b.bot === bot) out.push({ id: b.id, title: b.title, summary: b.summary, created: b.created });
  }
  return out.sort((a, b) => b.created - a.created);
}
