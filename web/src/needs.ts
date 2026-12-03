// The "Needs you" list and approval countdowns: pure helpers, kept out of App.tsx so they can be tested.

/** "Expires in 4 min" / "Expires in 40 s" / "Expired"; null when Hermes gave no deadline. */
export function timeLeft(deadlineAt: number | null, now: number): string | null {
  if (!deadlineAt) return null;
  const s = Math.ceil((deadlineAt - now) / 1000);
  if (s <= 0) return 'Expired';
  if (s < 60) return `Expires in ${s} s`;
  return `Expires in ${Math.ceil(s / 60)} min`;
}

/** How often a countdown needs to redraw. */
export const tickFor = (deadlineAt: number | null, now: number) => (deadlineAt && deadlineAt - now < 90_000 ? 1000 : 15_000);

const KIND_WORD = { approval: 'Approve', clarify: 'Question', connect: 'Connect' } as const;
export function needLine(kind: keyof typeof KIND_WORD, text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (kind === 'connect') return `Connect ${t.split(', ').map(appWord).join(', ')}`;
  return t ? `${KIND_WORD[kind]}: ${t}` : KIND_WORD[kind];
}
export const appWord = (slug: string) => slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

/** Items still worth showing: one past its deadline is gone (the server re-checks it within a minute). */
export function live<T extends { deadlineAt: number | null }>(items: T[], now: number): T[] {
  return items.filter((w) => !w.deadlineAt || w.deadlineAt > now);
}
