// Bot sections: named, collapsible, ordered groups of bots in the rail and on the phone's Home list.
// Kept per device in localStorage. Pure helpers so the rules are tested; App.tsx only renders them.

export type Section = { id: string; name: string; collapsed: boolean; bots: string[] };
export type Sections = Section[];

/**
 * Split a roster into sections and the ungrouped rest. Bots missing from the roster are skipped but
 * kept in storage (a failed or partial roster read must never undo the layout); a bot listed twice
 * counts once, in its first section. Ungrouped bots keep the roster's order.
 */
export function layout(roster: string[], sections: Sections): { sections: (Section & { shown: string[] })[]; ungrouped: string[] } {
  const known = new Set(roster);
  const placed = new Set<string>();
  const out = sections.map((s) => {
    const shown = s.bots.filter((b) => known.has(b) && !placed.has(b));
    shown.forEach((b) => placed.add(b));
    return { ...s, shown };
  });
  return { sections: out, ungrouped: roster.filter((b) => !placed.has(b)) };
}

export function parse(raw: string | null): Sections {
  try {
    const v = JSON.parse(raw ?? '[]');
    if (!Array.isArray(v)) return [];
    return v.filter((s) => s && typeof s.id === 'string' && typeof s.name === 'string' && Array.isArray(s.bots))
      .map((s) => ({ id: s.id, name: s.name, collapsed: !!s.collapsed, bots: s.bots.filter((b: unknown) => typeof b === 'string') }));
  } catch { return []; }
}

const move = <T,>(xs: T[], i: number, by: number) => {
  const j = i + by;
  if (i < 0 || j < 0 || j >= xs.length) return xs;
  const c = [...xs]; [c[i], c[j]] = [c[j], c[i]]; return c;
};

export const add = (s: Sections, name: string, id: string): Sections => [...s, { id, name: name.trim(), collapsed: false, bots: [] }];
// Stored as typed (so a space can be typed mid-name); `label` trims it for display.
export const rename = (s: Sections, id: string, name: string): Sections => s.map((x) => (x.id === id ? { ...x, name } : x));
export const label = (x: { name: string }) => x.name.trim() || 'Untitled';
/** Deleting a section only drops the folder: its bots fall back to the ungrouped list. */
export const remove = (s: Sections, id: string): Sections => s.filter((x) => x.id !== id);
export const toggle = (s: Sections, id: string): Sections => s.map((x) => (x.id === id ? { ...x, collapsed: !x.collapsed } : x));
export const moveSection = (s: Sections, id: string, by: -1 | 1): Sections => move(s, s.findIndex((x) => x.id === id), by);

/** Put a bot at the end of a section (null = ungrouped), taking it out of wherever it was. */
export const place = (s: Sections, bot: string, to: string | null): Sections =>
  s.map((x) => ({ ...x, bots: x.id === to ? [...x.bots.filter((b) => b !== bot), bot] : x.bots.filter((b) => b !== bot) }));

/** Move a bot up or down inside its section, stepping over bots that aren't in the roster right now. */
export function moveBot(s: Sections, bot: string, by: -1 | 1, roster: string[]): Sections {
  return s.map((x) => {
    if (!x.bots.includes(bot)) return x;
    const shown = x.bots.filter((b) => roster.includes(b));
    const next = move(shown, shown.indexOf(bot), by);
    const hidden = x.bots.filter((b) => !roster.includes(b));
    return { ...x, bots: [...next, ...hidden] };
  });
}
