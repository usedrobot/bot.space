// Bot Library: read-only listing + download of two folders in a bot's Hermes home.
//   sent  = <home>/attachments  (files you gave the bot; Hermes's default attachment store)
//   bot   = <home>/workspace    (the bot's own working files)
// Every path is resolved with realpath and must stay inside its area (no symlink escape).
import { createReadStream } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';

export const AREAS = { sent: 'attachments', bot: 'workspace' } as const;
export type Area = keyof typeof AREAS;
export type LibFile = { area: Area; path: string; name: string; size: number; mtime: number };

const MAX_FILES = 200, MAX_DEPTH = 3;

async function areaRoot(home: string, area: Area): Promise<string | null> {
  try { return await realpath(join(home, AREAS[area])); } catch { return null; }
}

export async function listFiles(home: string): Promise<LibFile[]> {
  const out: LibFile[] = [];
  for (const area of Object.keys(AREAS) as Area[]) {
    const root = await areaRoot(home, area);
    if (!root) continue;
    const walk = async (dir: string, depth: number) => {
      if (depth > MAX_DEPTH || out.length >= MAX_FILES) return;
      let entries;
      try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith('.') || out.length >= MAX_FILES) continue;
        const full = join(dir, e.name);
        if (e.isDirectory()) await walk(full, depth + 1);
        else if (e.isFile()) {
          const st = await stat(full).catch(() => null);
          if (st) out.push({ area, path: relative(root, full), name: e.name, size: st.size, mtime: st.mtimeMs });
        }
      }
    };
    await walk(root, 0);
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** Resolve *rel* inside the area, or null if it escapes, is hidden, or is not a regular file. */
export async function resolveFile(home: string, area: Area, rel: string): Promise<{ full: string; size: number } | null> {
  const root = await areaRoot(home, area);
  if (!root || !rel || rel.split(/[\\/]/).some((part) => part === '..' || part.startsWith('.'))) return null;
  let full: string;
  try { full = await realpath(join(root, rel)); } catch { return null; }
  if (full !== root && !full.startsWith(root + sep)) return null;
  const st = await stat(full).catch(() => null);
  return st?.isFile() ? { full, size: st.size } : null;
}

export const open = (full: string) => createReadStream(full);
