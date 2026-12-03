// Live view (the bot classroom): where everything sits, worked out from the roster so the room grows and shrinks
// as bots are added or retired. Isometric world units: gx runs from the chalkboard wall toward the front of the
// room, gy from the back wall (COMPUTER WORK, coffee) toward the viewer's left; z is height.

export const U = 48, V = 24, Z = 48;
export type Pt = [number, number];
export type W = [number, number, number?];
export const iso = (x: number, y: number, z = 0): Pt => [(x - y) * U, (x + y) * V - z * Z];

export const COLS = 3;
export const COL_Y = [2.35, 4.75, 7.15];
export const ROW0 = 4.6, ROW_GAP = 3.0, GY = 9, WALL = 3;
/** Teacher's chair, behind the big desk under the chalkboard. */
export const TEACHER_SEAT: Pt = [1.05, 4.5];

export type RosterBot = { name: string; isDefault: boolean };
export type Desk = { bot: string | null; dx: number; yc: number; seat: Pt };
export type Room = { gx: number; rows: number; teacher: string | null; desks: Desk[]; viewBox: [number, number, number, number] };

/** Default bot teaches; everyone else gets a desk in rows of three, in roster order. Always at least two rows. */
export function layout(bots: RosterBot[]): Room {
  const teacher = bots.find((b) => b.isDefault)?.name ?? null;
  const students = bots.filter((b) => b.name !== teacher).map((b) => b.name);
  const rows = Math.max(2, Math.ceil(students.length / COLS));
  const gx = ROW0 + rows * ROW_GAP + 0.4;
  const desks: Desk[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < COLS; c++) {
      const dx = ROW0 + r * ROW_GAP, yc = COL_Y[c];
      desks.push({ bot: students[r * COLS + c] ?? null, dx, yc, seat: [dx + 1.28, yc] });
    }
  }
  const pad = 24;
  const minX = iso(0, GY)[0] - pad, maxX = iso(gx, 0)[0] + pad;
  const minY = iso(0, 0, WALL)[1] - pad, maxY = iso(gx, GY)[1] + pad;
  return { gx, rows, teacher, desks, viewBox: [minX, minY, maxX - minX, maxY - minY] };
}

// ---- walking routes (world points, seat first) ----
// Free corridors: x = dx + 2.0 behind each row's chairs, x = 3.1 in front of the teacher's desk, the lane
// y = 8.45 along the left-front wall, the lane y = 1.35 along the back wall, and x = gx - 0.9 at the front.
const LANE = 8.45, BACK_LANE = 1.35, HUB_X = 3.1;

function deskOf(room: Room, bot: string) { return room.desks.find((d) => d.bot === bot); }

/** From a bot's chair out to the left-front lane. */
function exitPath(room: Room, bot: string): Pt[] | null {
  if (bot === room.teacher) return [TEACHER_SEAT, [TEACHER_SEAT[0], 3.2], [HUB_X, 3.2], [HUB_X, LANE]];
  const d = deskOf(room, bot);
  if (!d) return null;
  return [d.seat, [d.dx + 2.0, d.yc], [d.dx + 2.0, LANE]];
}

/** From the left-front lane to where a visitor stands: beside a student's chair, or in front of the teacher's desk. */
function approach(room: Room, to: string): Pt[] | null {
  if (to === room.teacher) return [[HUB_X, LANE], [HUB_X, 4.5]];
  const d = deskOf(room, to);
  if (!d) return null;
  return [[d.dx + 2.0, LANE], [d.dx + 2.0, d.yc]];
}

/** The walk from a bot's chair to another bot (or the coffee table). Null when either end isn't in the room. */
export function route(room: Room, from: string, to: string | 'coffee'): Pt[] | null {
  if (from === to) return null;
  if (to === 'coffee') {
    // Straight back along the free lane by the back wall, no detour to the front.
    const cup: Pt = [room.gx - 1.4, BACK_LANE];
    if (from === room.teacher) return [TEACHER_SEAT, [TEACHER_SEAT[0], 3.2], [HUB_X, 3.2], [HUB_X, BACK_LANE], cup];
    const d = deskOf(room, from);
    return d ? [d.seat, [d.dx + 2.0, d.yc], [d.dx + 2.0, BACK_LANE], cup] : null;
  }
  const out = exitPath(room, from), inn = approach(room, to);
  if (!out || !inn) return null;
  const pts = [...out, ...inn];
  // Drop repeated points (the teacher's exit ends where the teacher-desk approach begins).
  return pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
}

// ---- what each bot is doing ----
export type Status = 'needs' | 'work' | 'idle' | 'sleep';
export const ASLEEP_AFTER_MS = 60 * 60_000;

/** Latest sign of life: profiles.list last_active is in seconds, the last message's ts in ms. */
export function lastSeen(b: { lastActive: number | null; last: { ts: number } | null }): number {
  return Math.max((b.lastActive ?? 0) * 1000, b.last?.ts ?? 0);
}

export function statusOf(working: boolean, needsYou: boolean, seen: number, now: number): Status {
  if (needsYou) return 'needs';
  if (working) return 'work';
  return now - seen > ASLEEP_AFTER_MS ? 'sleep' : 'idle';
}

// ---- depth: who is drawn in front of whom ----
// Furniture groups as floor footprints (desk + chair + seated bot; the teacher's chair and desk). The viewer looks
// from +gx/+gy, so something is in front of a footprint once it is past its far edge on either axis.
export type Item = { key: string; x0: number; x1: number; y0: number; y1: number };
export const TEACHER_CHAIR = { x0: 0.85, x1: 1.3, y0: 4.25, y1: 4.75 };
export const TEACHER_DESK = { x0: 1.55, x1: 2.55, y0: 3.5, y1: 5.5 };
export const deskBox = (d: Desk) => ({ x0: d.dx, x1: d.dx + 1.5, y0: d.yc - 0.75, y1: d.yc + 0.75 });

/** Painter's order, back to front: the teacher's chair and desk, then each row of desks in turn, back column first. */
export function sceneOrder(room: Room): Item[] {
  const desks = [...room.desks].sort((a, b) => a.dx - b.dx || a.yc - b.yc).map((d) => ({ key: `desk-${d.dx}-${d.yc}`, ...deskBox(d) }));
  return [{ key: 'teacher-chair', ...TEACHER_CHAIR }, { key: 'teacher-desk', ...TEACHER_DESK }, ...desks];
}
/** In front of a footprint, or standing on it (a bot getting off its own chair). */
export const inFront = (p: Pt, it: Item) => p[0] >= it.x1 || p[1] >= it.y1 || (p[0] > it.x0 && p[1] > it.y0);
/** Screen box of a furniture group, up to a seated bot's head. */
export function itemRect(it: Item) {
  const c = [iso(it.x0, it.y0), iso(it.x1, it.y0), iso(it.x0, it.y1), iso(it.x1, it.y1)];
  return { l: Math.min(...c.map((q) => q[0])), r: Math.max(...c.map((q) => q[0])), t: Math.min(...c.map((q) => q[1])) - 1.7 * Z, b: Math.max(...c.map((q) => q[1])) };
}
/** Does a walking bot's sprite (52 px, standing at p) overlap this group on screen? Only those need ordering. */
export function overlaps(it: Item, p: Pt) {
  const [sx, sy] = iso(p[0], p[1]), b = itemRect(it);
  return sx + 26 > b.l && sx - 26 < b.r && sy > b.t && sy - 52 < b.b;
}
/** Where a bot standing at p goes in the painter's order: after every overlapping group it is in front of. */
export function slotFor(items: Item[], p: Pt): number {
  let s = 0;
  items.forEach((it, i) => { if (overlaps(it, p) && inFront(p, it)) s = i + 1; });
  return s;
}

// ---- walking ----
export const WALK_SPEED = 1.7; // floor units per second
export const SEAT_Z = 0.4;
export type Walk = { legs: number[]; out: number; walkMs: number; pauseMs: number; total: number };
export function walkPlan(path: Pt[], pauseMs: number): Walk {
  const legs = path.slice(1).map((p, i) => Math.hypot(p[0] - path[i][0], p[1] - path[i][1]));
  const out = legs.reduce((a, b) => a + b, 0), walkMs = (out / WALK_SPEED) * 1000;
  return { legs, out, walkMs, pauseMs, total: walkMs * 2 + pauseMs };
}
/** Floor position and height ms into a trip: out along the path, a pause, then back the same way. The bot
 *  steps down off its chair over the first leg and back up on the last. */
export function walkAt(path: Pt[], w: Walk, ms: number): { p: Pt; z: number; paused: boolean } {
  const paused = ms >= w.walkMs && ms < w.walkMs + w.pauseMs;
  let dist = ms < w.walkMs ? (ms / w.walkMs) * w.out : paused ? w.out : Math.max(0, (1 - (ms - w.walkMs - w.pauseMs) / w.walkMs) * w.out);
  for (let i = 0; i < w.legs.length; i++) {
    if (dist <= w.legs[i] || i === w.legs.length - 1) {
      const t = w.legs[i] ? Math.min(1, dist / w.legs[i]) : 1;
      const p: Pt = [path[i][0] + (path[i + 1][0] - path[i][0]) * t, path[i][1] + (path[i + 1][1] - path[i][1]) * t];
      return { p, z: i === 0 ? SEAT_Z * (1 - t) : 0, paused };
    }
    dist -= w.legs[i];
  }
  return { p: path[path.length - 1], z: 0, paused };
}
