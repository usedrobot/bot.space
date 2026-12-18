// "yes" in the composer approves the one open approval card. Pure, so the guardrails are tested.

type Card = { id: string; kind: 'approval' | 'clarify'; choices: string[]; deadlineAt: number | null };

/** A bare yes / y / approve, any case, with trailing spaces or punctuation. Anything longer is a normal message. */
export const isYes = (text: string) => /^(yes|y|approve)[\s.!?,;:]*$/i.test(text.trim());

/**
 * What a submit should do: approve the single open approval card, or send as usual
 * (`many` = send as usual, but more than one card is open, so say which to tap).
 */
export function sayYes(text: string, attachments: number, cards: Card[], now: number):
  { do: 'approve'; id: string } | { do: 'send'; many: boolean } {
  if (attachments > 0 || !isYes(text)) return { do: 'send', many: false };
  const open = cards.filter((c) => !c.deadlineAt || c.deadlineAt > now);
  // An open question beside the approval: the "yes" may be its answer, so it goes to the bot.
  if (open.some((c) => c.kind !== 'approval')) return { do: 'send', many: false };
  if (open.length > 1) return { do: 'send', many: true };
  if (open.length === 1 && open[0].choices.includes('once')) return { do: 'approve', id: open[0].id };
  return { do: 'send', many: false };
}
