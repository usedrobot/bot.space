// Chat bubble colors (Settings): one pick for your bubbles, one for the bots'. Remembered per device, like dark
// mode. A pick overrides the theme's default in both light and dark; the text color follows the fill so it stays
// readable. No pick = the theme's own colors.
export type Who = 'user' | 'bot';
const KEY: Record<Who, string> = { user: 'bs.bubble.user', bot: 'bs.bubble.bot' };
const HEX = /^#[0-9a-f]{6}$/i;

export function bubbleColor(who: Who): string | null {
  try { const v = localStorage.getItem(KEY[who]); return v && HEX.test(v) ? v : null; } catch { return null; }
}

/** Black or white text, whichever contrasts more with *hex* (WCAG relative luminance). */
export function textOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (lum + 0.05) / 0.05 > 1.05 / (lum + 0.05) ? '#09090b' : '#ffffff';
}

function apply(who: Who) {
  const root = document.documentElement.style;
  const c = bubbleColor(who);
  if (c) { root.setProperty(`--bubble-${who}`, c); root.setProperty(`--bubble-${who}-text`, textOn(c)); }
  else { root.removeProperty(`--bubble-${who}`); root.removeProperty(`--bubble-${who}-text`); }
}

export function initBubbles() { apply('user'); apply('bot'); }

/** Save a pick (null = back to the theme's default) and apply it at once. */
export function setBubbleColor(who: Who, hex: string | null) {
  try { if (hex && HEX.test(hex)) localStorage.setItem(KEY[who], hex); else localStorage.removeItem(KEY[who]); } catch { /* private mode */ }
  apply(who);
}
