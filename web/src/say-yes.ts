// "yes" / "no" in the composer answers the one open approval card. Pure, so the guardrails are tested.

type Card = { id: string; kind: 'approval' | 'clarify'; choices: string[]; deadlineAt: number | null };

const YES = /^(yes|y|approve)[\s.!?,;:]*$/i;
const NO = /^(no|deny)[\s.!?,;:]*$/i;

/** The Hermes choice a bare reply stands for: yes / y / approve = "once", no / deny = "deny". Anything longer is a normal message. */
export function choiceFor(text: string): 'once' | 'deny' | null {
  const t = text.trim();
  return YES.test(t) ? 'once' : NO.test(t) ? 'deny' : null;
}

/**
 * What a submit should do: answer the single open approval card, or send as usual
 * (`many` = send as usual, but more than one card is open, so say which to tap).
 */
export function sayYes(text: string, attachments: number, cards: Card[], now: number):
  { do: 'answer'; id: string; choice: 'once' | 'deny' } | { do: 'send'; many: boolean } {
  const choice = attachments > 0 ? null : choiceFor(text);
  if (!choice) return { do: 'send', many: false };
  const open = cards.filter((c) => !c.deadlineAt || c.deadlineAt > now);
  // An open question beside the approval: the "yes"/"no" may be its answer, so it goes to the bot.
  if (open.some((c) => c.kind !== 'approval')) return { do: 'send', many: false };
  if (open.length > 1) return { do: 'send', many: true };
  if (open.length === 1 && open[0].choices.includes(choice)) return { do: 'answer', id: open[0].id, choice };
  return { do: 'send', many: false };
}
