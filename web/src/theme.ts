// Light/dark: follows the system unless the viewer picked one in the brief reader (remembered per device).
const KEY = 'bs.theme';
const dark = matchMedia('(prefers-color-scheme: dark)');
const picked = () => { try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : null; } catch { return null; } };
export const currentTheme = (): 'light' | 'dark' => picked() ?? (dark.matches ? 'dark' : 'light');
const apply = () => document.documentElement.setAttribute('data-theme', currentTheme());
export function initTheme() { apply(); dark.addEventListener('change', apply); }
export function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem(KEY, next); } catch { /* private mode */ }
  apply();
  return next;
}
