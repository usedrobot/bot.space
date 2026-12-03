import type { Cmd } from './api';

/** `/word rest` → a known command and its argument; null for anything else (a path, an unknown word, plain text). */
export function matchCommand(text: string, cmds: Cmd[]): { cmd: Cmd; arg: string } | null {
  const m = /^\/([a-z][a-z0-9_-]*)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!m) return null;
  const w = m[1].toLowerCase();
  const cmd = cmds.find((c) => c.name === w || c.aliases.includes(w));
  return cmd ? { cmd, arg: (m[2] ?? '').trim() } : null;
}

/** Menu entries for what's typed so far: only while the text is a bare `/word` (no space yet). */
export function menuFor(text: string, cmds: Cmd[]): Cmd[] {
  const m = /^\/([a-z0-9_-]*)$/i.exec(text);
  if (!m) return [];
  const q = m[1].toLowerCase();
  return cmds.filter((c) => c.name.startsWith(q) || c.aliases.some((a) => a.startsWith(q)));
}
