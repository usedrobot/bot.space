// Files a chat itself names: `MEDIA:<path>` lines a bot sends (Hermes's way of sending a photo or file,
// as the Telegram adapter does) and `[Image attached at: <path>]` markers Hermes stamps on your own
// image turns. bot.space serves a path only if that bot's chat named it, never an arbitrary one.
import { realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute } from 'node:path';

const MEDIA_LINE = /^[ \t]*MEDIA:[ \t]*(\S.*?)[ \t]*$/gm;
const IMAGE_MARKER = /\[Image attached at:\s*([^\]]+?)\s*\]/gi;
const SHORT_MARKER = /\[(?:screenshot|image|attachment|file)\]/gi;
const MEMORY_CONTEXT = /<memory-context>[\s\S]*?(?:<\/memory-context>|$)/gi;

export const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
};

/** Paths named in a bot reply's MEDIA lines. */
export function mediaPaths(text: string): string[] {
  return [...text.matchAll(MEDIA_LINE)].map((m) => m[1]);
}

/** Your image turn as Hermes stored it → what you typed, plus the image paths it carried. */
export function splitUserImages(text: string): { text: string; images: string[] } {
  const images = [...text.matchAll(IMAGE_MARKER)].map((m) => m[1]);
  if (!images.length) return { text, images };
  const clean = text.replace(MEMORY_CONTEXT, '').replace(IMAGE_MARKER, '').replace(SHORT_MARKER, '')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text: clean, images };
}

// Never served even if named: dotfiles, key and credential files.
const SECRET = /(^|\/)\.[^/]*\/|(^|\/)\.[^/]+$|\.(pem|key|p12|keychain)$|(^|\/)(auth|credentials|secrets?)\.json$/i;

/** A named path, checked: absolute, real, a regular file, not a secret. */
export async function servable(path: string): Promise<{ full: string; size: number; type: string | null } | null> {
  if (!isAbsolute(path)) return null;
  let full: string;
  try { full = await realpath(path); } catch { return null; }
  // ~/.hermes holds Hermes's own caches and bot folders: allowed despite the dot.
  const probe = full.replace(/\/\.hermes\/(cache|profiles\/[^/]+\/(workspace|attachments)|attachments|workspace)\//, '/hermes/$1/');
  if (SECRET.test(probe)) return null;
  const st = await stat(full).catch(() => null);
  if (!st?.isFile()) return null;
  return { full, size: st.size, type: IMAGE_TYPES[extname(full).toLowerCase()] ?? null };
}

export const safeName = (full: string) => basename(full).replace(/[^\w.\- ]/g, '_');
