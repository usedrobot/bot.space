// Slash commands for a Bot Chat. Telegram's Hermes menu is the basis; each one maps to the verb
// Hermes's own gateway clients use (acp_adapter/gateway_commands.py, hermes_cli/gateway_chat_commands.py,
// v0.23.1). Inventory and routes: docs/hermes-command-parity-v0.23.1.md.
//
// route:
//   slash  → `slash.exec` on the bot's session; Hermes's own handler answers (reads + per-session settings)
//   native → bot.space calls the canonical verb itself (session.mutate, session.steer, prompt.btw, …)
//   system → runs a Hermes CLI command on the server, behind a confirm sheet (affects every bot)

export type Route = 'slash' | 'native' | 'system';
export type Command = { name: string; aliases: string[]; args: string; desc: string; group: string; route: Route; needsArg?: boolean };

export const COMMANDS: Command[] = [
  { name: 'new', aliases: ['reset'], args: '', desc: 'Start a fresh session in this chat', group: 'Chat', route: 'native' },
  { name: 'retry', aliases: [], args: '', desc: 'Resend your last message', group: 'Chat', route: 'native' },
  { name: 'undo', aliases: [], args: '[N]', desc: 'Take back the last N turns (default 1)', group: 'Chat', route: 'native' },
  { name: 'stop', aliases: [], args: '', desc: 'Stop the current turn', group: 'Chat', route: 'native' },
  { name: 'compress', aliases: ['compact'], args: '[focus]', desc: 'Compress the context to free room', group: 'Chat', route: 'native' },
  { name: 'title', aliases: [], args: '', desc: 'Show the session title', group: 'Chat', route: 'slash' },
  { name: 'steer', aliases: ['s'], args: '<text>', desc: 'Nudge the running turn after its next step', group: 'While working', route: 'native', needsArg: true },
  { name: 'btw', aliases: [], args: '<question>', desc: 'Side question, without interrupting', group: 'While working', route: 'native', needsArg: true },
  { name: 'queue', aliases: ['q'], args: '<text>', desc: 'Line up the next prompt', group: 'While working', route: 'native', needsArg: true },
  { name: 'model', aliases: [], args: '', desc: 'Switch model for this chat (or make it the default)', group: 'Model', route: 'native' },
  { name: 'reasoning', aliases: [], args: '[level]', desc: 'Show or set reasoning effort', group: 'Model', route: 'slash' },
  { name: 'fast', aliases: [], args: '[mode]', desc: 'Show or set fast mode', group: 'Model', route: 'slash' },
  { name: 'yolo', aliases: [], args: '', desc: 'Toggle YOLO: skip every approval in this chat', group: 'Model', route: 'slash' },
  { name: 'status', aliases: [], args: '', desc: 'Session, model and context', group: 'Info', route: 'slash' },
  { name: 'usage', aliases: [], args: '', desc: 'Tokens and rate limits', group: 'Info', route: 'slash' },
  { name: 'context', aliases: ['ctx'], args: '', desc: 'What is filling the context', group: 'Info', route: 'slash' },
  { name: 'help', aliases: [], args: '', desc: 'List these commands', group: 'Info', route: 'native' },
  { name: 'restart', aliases: [], args: '', desc: 'Restart the Hermes gateway (all bots + Telegram)', group: 'System', route: 'system' },
  { name: 'update', aliases: [], args: '', desc: 'Update Hermes, then restart the gateway', group: 'System', route: 'system' },
];

const BY_WORD = new Map<string, Command>();
for (const c of COMMANDS) for (const w of [c.name, ...c.aliases]) BY_WORD.set(w, c);

/** `/word rest` → the command and its argument; null when the text is not one of ours (a path, an unknown word). */
export function parseCommand(text: string): { cmd: Command; arg: string } | null {
  const m = /^\/([a-z][a-z0-9_-]*)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!m) return null;
  const cmd = BY_WORD.get(m[1].toLowerCase());
  return cmd ? { cmd, arg: (m[2] ?? '').trim() } : null;
}

/**
 * Hermes runs any message that starts with `/word` as its own command, inside that turn, and answers nothing visible
 * (measured 2026-11-17: `/new` failed session_busy; `/whoami` and `/zzqx …` vanished). So such text never goes as a message.
 * Paths (`/usr/local/bin …`) don't match: the word must end at a space or the end.
 */
export function hermesCommandWord(text: string): string | null {
  const m = /^\s*\/([A-Za-z][A-Za-z0-9_-]*)(?=\s|$)/.exec(text);
  return m ? m[1].toLowerCase() : null;
}

export function findCommand(name: string): Command | null { return BY_WORD.get(name) ?? null; }

export function helpText(): string {
  const groups = [...new Set(COMMANDS.map((c) => c.group))];
  return groups.map((g) => `**${g}**\n` + COMMANDS.filter((c) => c.group === g)
    .map((c) => `- \`/${c.name}${c.args ? ` ${c.args}` : ''}\` ${c.desc}${c.aliases.length ? ` (also ${c.aliases.map((a) => `/${a}`).join(', ')})` : ''}`)
    .join('\n')).join('\n\n');
}

/**
 * Human-authored live user rows, oldest first, as Hermes's `_user_turns` picks them for a rewind:
 * a durable row id, no display-only kind other than a typed /steer, not archived by a compression.
 */
export function userTurns(messages: any[]): any[] {
  return (messages ?? []).filter((m) => m?.role === 'user' && Number.isInteger(m.row_id)
    && (m.display_kind == null || m.display_kind === '' || m.display_kind === 'steer') && !m.archived);
}

/** The row to rewind to for `/undo N` or `/retry`, or null when there are not enough turns. */
export function rewindTarget(messages: any[], turnsBack: number): number | null {
  const turns = userTurns(messages);
  return turns.length >= turnsBack ? turns[turns.length - turnsBack].row_id : null;
}

/** `/undo` takes an optional positive whole number. */
export function undoCount(arg: string): number | null {
  if (!arg) return 1;
  return /^\d{1,3}$/.test(arg) && Number(arg) > 0 ? Number(arg) : null;
}

/** Plain text of a rewound user row (`/retry` resends only text turns, like Hermes). */
export function turnText(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (Array.isArray(content) && content.every((p) => p?.type === 'text')) return content.map((p) => p.text).join('\n');
  return null;
}

/** The compress summary lines Hermes reports, joined. */
export function compressText(r: any): string {
  if (r?.status === 'preview') return (r.lines ?? []).join('\n');
  const s = r?.summary ?? {};
  const lines = [s.headline, s.token_line, s.note].filter(Boolean).join('\n');
  return lines || (r?.status === 'noop' ? 'Nothing to compress yet.' : 'Context compressed.');
}

/** Strip noise a Hermes CLI prints (the 1Password env line) and keep the tail that matters. */
export function cliTail(out: string, lines = 12): string {
  return out.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() && !/1Password/.test(l)).slice(-lines).join('\n');
}
