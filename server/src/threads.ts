// Topic threads (scan #4): extra chats per bot beside its Bot Chat, e.g. your main bot → "Finances". Same bot,
// same memory (Hermes keeps MEMORY.md/USER.md per profile). Kept apart from the Bot Chat on purpose:
// - titled "Thread: <name>", so nothing can ever take the exact "Bot Chat" title that bot-to-bot
//   delivery, bot-chat routines and bot.space itself look up;
// - their own Hermes socket per bot, so their events never reach the Bot Chat's stream, ring or Needs-you list;
// - no slash commands (/new would archive and recreate the Bot Chat).
export const PREFIX = 'Thread: ';

/** A thread name as typed → its stored title, or an error. */
export function threadTitle(name: string, existing: string[]): { title: string } | { error: string } {
  const n = name.replace(/\s+/g, ' ').trim();
  if (!n) return { error: 'Give the thread a name.' };
  if (n.length > 40) return { error: 'Keep the name under 40 characters.' };
  if (/^bot chat$/i.test(n) || /^thread:/i.test(n)) return { error: 'Pick another name.' };
  const title = PREFIX + n;
  if (existing.some((t) => t.toLowerCase() === title.toLowerCase())) return { error: 'There is already a thread with that name.' };
  return { title };
}

export const isThread = (title: unknown) => typeof title === 'string' && title.startsWith(PREFIX) && title.length > PREFIX.length;
