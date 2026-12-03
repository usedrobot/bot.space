// Bot faces as 16-bit console sprites: robots, slimes and ghosts.
// Drawn as SVG cells (crisp at any size, no font fallback), animated on one shared clock.
// Moods: 'idle' (bob, blinks, glances, the odd squish), 'look' (faces you: hover),
// 'work' (a comet arc orbiting just outside the tile; CSS, see .face.sprite.working).
import { useEffect, useRef, type CSSProperties } from 'react';

export type Mood = 'idle' | 'look' | 'work';
export type SpriteKind = 'robot' | 'slime' | 'ghost';

// Desktop keeps a face *shape* in ui_meta; bot.space reads it as a sprite class so nothing new is
// written that Hermes Desktop wouldn't understand. Add Bot stores one representative shape per class.
const SHAPES = ['circle', 'squircle', 'pill', 'triangle', 'hexagon', 'cloud', 'drop'];
const SHAPE_KIND: Record<string, SpriteKind> = { squircle: 'robot', pill: 'robot', circle: 'slime', drop: 'slime', cloud: 'slime', hexagon: 'slime', triangle: 'ghost' };
export const KIND_SHAPE: Record<SpriteKind, string> = { robot: 'squircle', slime: 'circle', ghost: 'triangle' };
const PRIMARY = '#8b5cf6';

function hash(s: string) { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; }

/** Desktop's botAppearance() with no stored customisation. */
export function appearance(name: string): { shape: string; color: string } {
  if (name.trim().toLowerCase() === 'default') return { shape: 'squircle', color: PRIMARY };
  return { shape: SHAPES[hash(name) % SHAPES.length], color: `hsl(${hash(name.trim()) % 360} 68% 58%)` };
}

export function spriteKind(name: string, shape?: string | null): SpriteKind {
  if (shape && SHAPE_KIND[shape]) return SHAPE_KIND[shape];
  return SHAPE_KIND[appearance(name).shape];
}

// ---- colour helpers (stored colours are #rrggbb or Desktop's hsl()) ----
function rgb(c: string): [number, number, number] {
  const m = /^hsl\(\s*([\d.]+)\s+([\d.]+)%\s+([\d.]+)%\s*\)$/.exec(c);
  if (m) {
    const h = +m[1] / 360, s = +m[2] / 100, l = +m[3] / 100;
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    const f = (t: number) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
    return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((v) => Math.round(v * 255)) as [number, number, number];
  }
  const n = parseInt((c.startsWith('#') ? c.slice(1) : '8b5cf6').padEnd(6, '0').slice(0, 6), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
export function mix(c: string, to: string, t: number) {
  const a = rgb(c), b = rgb(to);
  return '#' + a.map((v, i) => Math.round(v * (1 - t) + b[i] * t).toString(16).padStart(2, '0')).join('');
}

// ---- sprites (16×16) ----
const ROBOT = ['.......yy.......', '.......yy.......', '.......kk.......', '...kkkkkkkkkk...', '..khhhhhhhhhhk..', '..khddddddddlk..', '..khdeeddeedlk..', '..khdeeddeedlk..', '..khddddddddlk..', '..khdddwwdddlk..', '..kllllllllmmk..', '...kkkkkkkkkk...', '.....kmmmmk.....', '....khllllmk....', '....khlkklmk....', '....kkk..kkk....'];
const SLIME = ['................', '................', '................', '................', '................', '................', '......kkkk......', '....kkllllkk....', '...klhhlllllk...', '..klhllllllllk..', '..kllwkllwkllk..', '.klllkkllkklllk.', '.kmllllllllllmk.', '.kmmllllllllmmk.', '..kmmmmmmmmmmk..', '...kkkkkkkkkk...'];
const GHOST = ['................', '................', '.....kkkkkk.....', '...kkllllllkk...', '..kllhhllllllk..', '..klhllllllllk..', '.kllhlllllllllk.', '.kllkkllllkkllk.', '.kllkwllllkwllk.', '.kllllllllllllk.', '.kllllllkkllllk.', '.kllllllllllllk.', '.kmllllllllllmk.', '.kmmmmmmmmmmmmk.', '.kmkkmmkkmmkkmk.', '.kk..kk..kk..kk.'];
const swap = (rows: string[], repl: Record<number, string>) => rows.map((r, i) => repl[i] ?? r);

// Eyes shut, for a sleeping bot in the Live view.
const SLEEP: Record<SpriteKind, Record<number, string>> = {
  robot: { 6: '..khddddddddlk..', 7: '..khdkkddkkdlk..' },
  slime: { 10: '..kllllllllllk..' },
  ghost: { 7: '.kllllllllllllk.', 8: '.kllkkllllkkllk.' },
};
/** The palette every face uses: k outline, l body, h highlight, m shade, d visor, e eye, w shine, y antenna. */
export function palette(name: string, color: string): Record<string, string> {
  return { k: '#16121f', l: mix(color, color, 0), h: mix(color, '#ffffff', 0.45), m: mix(color, '#000000', 0.35), d: '#0c1222',
    e: mix(color, '#ffffff', 0.7), w: '#ffffff', y: name === 'default' ? '#fcd34d' : mix(color, '#ffffff', 0.6) };
}
/** One still frame as 16×16 cells, for drawing a bot inside a bigger SVG (the Live view). */
export function spriteCells(name: string, look?: { shape?: string | null; color?: string | null }, sleeping = false): { x: number; y: number; fill: string }[] {
  const kind = spriteKind(name, look?.shape);
  const pal = palette(name, look?.color || appearance(name).color);
  const base = kind === 'robot' ? ROBOT : kind === 'slime' ? SLIME : GHOST;
  const rows = sleeping ? swap(base, SLEEP[kind]) : base;
  const out: { x: number; y: number; fill: string }[] = [];
  rows.forEach((r, y) => { for (let x = 0; x < r.length; x++) { const f = pal[r[x]]; if (f) out.push({ x, y, fill: f }); } });
  return out;
}

type State = { blinkUntil: number; nextBlink: number; glance: string | null; glanceUntil: number; nextGlance: number; squishAt: number; nextSquish: number };
type Face = { svg: SVGSVGElement; kind: SpriteKind; pal: Record<string, string>; mood: Mood; seed: number; st: State; last: string };

const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const rnd = (a: number, b: number) => a + Math.random() * (b - a);

function frame(f: Face, t: number): string {
  const { kind, mood, st } = f;
  const still = reduced;
  // The classic two-frame idle bob.
  const period = 0.54;
  const phase = still ? 0 : Math.floor((t + (f.seed % 7) * 0.13) / period) % 2;
  if (!still && mood !== 'look') {
    if (t > st.nextBlink) { st.blinkUntil = t + 0.13; st.nextBlink = t + rnd(2.4, 5.6); }
    if (kind === 'robot' && t > st.nextGlance) { st.glance = Math.random() < 0.5 ? 'eeddeedd' : 'ddeeddee'; st.glanceUntil = t + rnd(0.7, 1.4); st.nextGlance = t + rnd(3.5, 8); }
    if (kind === 'slime' && t > st.nextSquish) { st.squishAt = t; st.nextSquish = t + rnd(5, 10); }
  }
  const blinking = !still && t < st.blinkUntil;
  let rows = kind === 'robot' ? ROBOT : kind === 'slime' ? SLIME : GHOST;
  let up = phase ? -1 : 0;
  if (kind === 'robot') {
    if (blinking) rows = swap(rows, { 6: '..khddddddddlk..' });
    else if (st.glance && t < st.glanceUntil && mood !== 'look') rows = swap(rows, { 6: `..kh${st.glance}lk..`, 7: `..kh${st.glance}lk..` });
    if (!still && Math.floor(t / 1.1) % 2) rows = swap(rows, { 0: '.......kk.......', 1: '.......kk.......' });
  } else if (kind === 'slime') {
    if (blinking) rows = swap(rows, { 10: '..kllllllllllk..' });
    const since = t - st.squishAt;
    if (since < 0.14) rows = ['................', ...SLIME.filter((_, i) => i !== 8)];
    else if (since < 0.32) up = -2;
  } else {
    if (blinking) rows = swap(rows, { 7: '.kllllllllllllk.', 8: '.kllkkllllkkllk.' });
    if (phase) rows = swap(rows, { 14: '.kkmmkkmmkkmmkk.', 15: '..kk..kk..kk..k.' });
  }
  if (mood === 'look') up = 0;
  return cells(rows, f.pal, 0, up + 1);
}

function cells(rows: string[], pal: Record<string, string>, ox: number, oy: number) {
  let s = '';
  rows.forEach((r, y) => { for (let x = 0; x < r.length; x++) { const c = pal[r[x]]; if (c) s += `<rect x="${x + ox}" y="${y + oy}" width="1" height="1" fill="${c}"/>`; } });
  return s;
}

// One shared clock for every mounted face (8 fps is plenty for sprites); stops when the tab is hidden.
const faces = new Set<Face>();
let timer = 0;
function paint(f: Face, t: number) { const s = frame(f, t); if (s !== f.last) { f.svg.innerHTML = s; f.last = s; } }
function tick() { const t = performance.now() / 1000; faces.forEach((f) => paint(f, t)); }
function wake() {
  const run = faces.size > 0 && document.visibilityState === 'visible' && !reduced;
  if (run && !timer) timer = window.setInterval(tick, 120);
  if (!run && timer) { clearInterval(timer); timer = 0; }
}
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', wake);

/** The three classes, for the Add Bot picker (stored as a Desktop shape). */
export const FACE_SHAPES = [KIND_SHAPE.robot, KIND_SHAPE.slime, KIND_SHAPE.ghost];
export const SHAPE_LABEL: Record<string, string> = { squircle: 'Robot', circle: 'Slime', triangle: 'Ghost' };
/** bot.space's own 12 swatches, stored where Desktop keeps a chosen colour (ui_meta hermes-bots.color). */
export const FACE_COLORS = ['#8b5cf6', '#6366f1', '#3b82f6', '#06b6d4', '#14b8a6', '#22c55e', '#84cc16', '#eab308', '#f97316', '#ef4444', '#ec4899', '#64748b'];

export function BotFace({ name, size = 36, mood = 'idle', look }: { name: string; size?: number; mood?: Mood; look?: { shape?: string | null; color?: string | null } }) {
  const ref = useRef<SVGSVGElement>(null);
  const face = useRef<Face | null>(null);
  const color = look?.color || appearance(name).color;
  const kind = spriteKind(name, look?.shape);

  useEffect(() => {
    const pal = palette(name, color);
    const t = performance.now() / 1000;
    const st: State = { blinkUntil: 0, nextBlink: t + rnd(1, 4), glance: null, glanceUntil: 0, nextGlance: t + rnd(2, 6), squishAt: -9, nextSquish: t + rnd(3, 8) };
    const f: Face = { svg: ref.current!, kind, pal, mood, seed: hash(name), st, last: '' };
    face.current = f; faces.add(f); paint(f, t); wake();
    return () => { faces.delete(f); face.current = null; wake(); };
  }, [name, kind, color]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { const f = face.current; if (f && f.mood !== mood) { f.mood = mood; paint(f, performance.now() / 1000); } }, [mood]);

  const bg = `linear-gradient(${mix(color, '#0b0a10', 0.72)}, ${mix(color, '#0b0a10', 0.84)})`;
  // The working ring sits just outside the tile (see .face.working::before), so the sprite stays whole.
  const ring = { '--s': `${size}px`, '--ring': mix(color, '#ffffff', 0.25) } as CSSProperties;
  return (
    <span className={`face sprite${mood === 'work' ? ' working' : ''}`} aria-hidden style={{ width: size, height: size, ...ring }}>
      <span className="face-tile" style={{ background: bg }}>
        <svg ref={ref} viewBox="-1 -1 18 19" width={size} height={size} shapeRendering="crispEdges" />
      </span>
    </span>
  );
}
