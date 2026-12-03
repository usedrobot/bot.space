// Live view: every bot in one classroom (Settings → Live view). The default bot teaches at the front;
// the rest sit at desks in rows of three, laid out from the roster (live-layout.ts), so adding or retiring a bot
// changes the room. States come from the same feeds as the rest of the app: the activity socket (working,
// needs-you, bot-to-bot visits) and the roster (last seen → asleep). Coffee runs are the idle touch, on a random
// schedule (ambient-design). Never shows message text: a visit is only who walked to whom.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { activity, api, type Bot, type Waiting } from './api';
import { spriteCells, mix } from './BotFace';
import { iso, layout, route, lastSeen, statusOf, sceneOrder, slotFor, walkPlan, walkAt, GY, WALL, TEACHER_SEAT, type Item, type Pt, type W, type Room, type Status } from './live-layout';

const C = { floor: '#143b29', wall: '#0f2d20', panel: '#1a4733', cream: '#f5f2e8', amber: '#ffb800', ink: '#16121f',
  desk: '#e9e2cc', board: '#0b2a1c', seat: '#3a3346', body: '#24242a', beige: '#cfc8b2', wood: '#9a6b42', woodDark: '#6e4a2c' };

const pts = (...ps: W[]) => ps.map(([x, y, z]) => iso(x, y, z ?? 0).map((n) => n.toFixed(1)).join(',')).join(' ');
function Poly({ fill, p, stroke = true, className, opacity }: { fill: string; p: W[]; stroke?: boolean; className?: string; opacity?: number }) {
  return <polygon points={pts(...p)} fill={fill} className={className} opacity={opacity} {...(stroke ? { stroke: C.ink, strokeWidth: 1 } : {})} />;
}
/** An isometric box: top, left-front (+gy) and right-front (+gx) faces. */
function Box({ x, y, z = 0, w, d, h, col, className }: { x: number; y: number; z?: number; w: number; d: number; h: number; col: string; className?: string }) {
  return (
    <g className={className}>
      <Poly fill={col} p={[[x, y, z + h], [x + w, y, z + h], [x + w, y + d, z + h], [x, y + d, z + h]]} />
      <Poly fill={mix(col, '#000000', 0.18)} p={[[x, y + d, z], [x + w, y + d, z], [x + w, y + d, z + h], [x, y + d, z + h]]} />
      <Poly fill={mix(col, '#000000', 0.34)} p={[[x + w, y, z], [x + w, y + d, z], [x + w, y + d, z + h], [x + w, y, z + h]]} />
    </g>
  );
}
/** Text lying on a wall: the left wall (gx = 0) reads toward -gy, the back wall (gy = 0) toward +gx. */
const onLeftWall = (at: Pt) => `matrix(1,-0.5,0,1,${at[0].toFixed(1)},${at[1].toFixed(1)})`;
const onBackWall = (at: Pt) => `matrix(1,0.5,0,1,${at[0].toFixed(1)},${at[1].toFixed(1)})`;

function Sprite({ bot, look, at, size, sleeping, mood }: { bot: string; look?: { shape?: string | null; color?: string | null }; at: Pt; size: number; sleeping?: boolean; mood?: string }) {
  const cells = useMemo(() => spriteCells(bot, look, sleeping), [bot, look?.shape, look?.color, sleeping]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <g transform={`translate(${(at[0] - size / 2).toFixed(1)},${(at[1] - size).toFixed(1)})`}>
      <g className={`live-bob ${mood ?? ''}`}>
        <g transform={`scale(${size / 16})`} shapeRendering="crispEdges">
          {cells.map((c) => <rect key={`${c.x},${c.y}`} x={c.x} y={c.y} width={1.02} height={1.02} fill={c.fill} />)}
        </g>
      </g>
    </g>
  );
}

function Monitor({ x, yc, on, z = 0.7 }: { x: number; yc: number; on: boolean; z?: number }) {
  const w = 0.1, d = 0.8, h = 0.5, y0 = yc - 0.6, zb = z + 0.1, xf = x + w;
  return (
    <g>
      <Box x={x + 0.02} y={yc - 0.25} z={z} w={0.06} d={0.1} h={0.1} col={C.beige} />
      <Box x={x - 0.08} y={yc - 0.38} z={z} w={0.26} d={0.36} h={0.02} col={C.beige} />
      <Box x={x} y={y0} z={zb} w={w} d={d} h={h} col={C.beige} />
      <Poly fill="#0c1222" stroke={false} p={[[xf, y0 + 0.06, zb + 0.06], [xf, y0 + d - 0.06, zb + 0.06], [xf, y0 + d - 0.06, zb + h - 0.06], [xf, y0 + 0.06, zb + h - 0.06]]} />
      {on && [0.5, 0.35, 0.55, 0.25].map((ln, k) => {
        const zz = zb + h - 0.14 - k * 0.1;
        return <polyline key={k} className={`live-scan s${k}`} points={pts([xf, y0 + 0.12, zz], [xf, y0 + 0.12 + ln, zz])} stroke={C.amber} strokeWidth={2.4} fill="none" />;
      })}
    </g>
  );
}
function Keyboard({ x, yc, z = 0.7 }: { x: number; yc: number; z?: number }) {
  return (
    <g>
      <Box x={x} y={yc - 0.32} z={z} w={0.26} d={0.64} h={0.03} col="#d9d2bd" />
      <polyline points={pts([x + 0.13, yc - 0.26, z + 0.035], [x + 0.13, yc + 0.26, z + 0.035])} stroke="#8f8873" strokeWidth={3} strokeDasharray="3 2" fill="none" />
    </g>
  );
}
function Mug({ x, y, z, col }: { x: number; y: number; z: number; col: string }) {
  const [cx, cy] = iso(x, y, z), rx = 5, ry = 2.5, top = cy - 9, side = mix(col, '#000000', 0.2);
  return (
    <g>
      <path d={`M${cx + rx},${top + 4} c5,0 5,5 0,5`} stroke={side} strokeWidth={2} fill="none" />
      <path d={`M${cx - rx},${top} L${cx - rx},${cy} A${rx},${ry} 0 0 0 ${cx + rx},${cy} L${cx + rx},${top} Z`} fill={side} stroke={C.ink} strokeWidth={1} />
      <ellipse cx={cx} cy={top} rx={rx} ry={ry} fill={mix(col, '#ffffff', 0.25)} stroke={C.ink} strokeWidth={1} />
      <ellipse cx={cx} cy={top + 0.5} rx={rx - 2} ry={ry - 0.8} fill="#4a2c1a" />
    </g>
  );
}

/** Name label over a bot, plus a yellow ! when it needs you. No status words in the room. */
function Tag({ at, size, name, needs }: { at: Pt; size: number; name: string; needs: boolean }) {
  const y = at[1] - size - 10, w = name.length * 7 + 10, x0 = at[0] - w / 2;
  return (
    <g className="live-tag">
      <rect x={x0} y={y - 14} width={w} height={16} fill={C.cream} stroke={C.ink} strokeWidth={1.5} />
      <text x={x0 + 5} y={y - 2} fontSize={11} fontWeight={700} fill={C.ink}>{name}</text>
      {needs && (
        <g className="live-blink" role="img" aria-label={`${name} needs you`}>
          <circle cx={x0 + w + 14} cy={y - 6} r={11} fill={C.amber} stroke={C.ink} strokeWidth={2} />
          <text x={x0 + w + 14} y={y - 1} fontSize={15} fontWeight={700} fill={C.ink} textAnchor="middle">!</text>
        </g>
      )}
    </g>
  );
}

function Classroom({ room, incidents }: { room: Room; incidents: Incidents | null }) {
  const gx = room.gx;
  const [bx, by] = iso(0, 8.45, 2.25), [px, py] = iso(3.2, 0, 2.1), [cx, cy] = iso(7.5, 0, 2.2), [sx, sy] = iso(0, 2.48, 1.93);
  const ct = gx - 2.1; // coffee table's back-left corner
  const [stx, sty] = iso(ct + 1.15, 0.7, 1.45), [lx, ly] = iso(ct + 1.1, 0.5, 2.2);
  const SH = 1.0, X0 = 0.2 + SH, X1 = 1.6 + SH, Y0 = 0.08, Y1 = 0.55, TOPZ = 2.0;
  const books: Record<string, [number, string, number][]> = {
    '0': [[0.32, '#4fb8d6', 0.42], [0.44, '#ff6f9f', 0.36], [0.55, C.cream, 0.46], [0.68, '#4caf7d', 0.4]],
    '0.66': [[0.34, C.amber, 0.4], [0.46, '#ff8a4c', 0.44], [0.98, '#8b5cf6', 0.38], [1.1, '#c7d94a', 0.42], [1.22, C.cream, 0.36]],
    '1.32': [[0.9, '#4fb8d6', 0.44], [1.02, '#ff6f9f', 0.4]],
  };
  const [qx, qy] = iso(0.8 + SH, 0.36, TOPZ + 0.25);
  return (
    <g>
      <Poly fill={C.wall} p={[[0, 0, 0], [0, GY, 0], [0, GY, WALL], [0, 0, WALL]]} />
      <Poly fill={C.panel} p={[[0, 0, 0], [gx, 0, 0], [gx, 0, WALL], [0, 0, WALL]]} />
      <Poly fill={C.floor} p={[[0, 0, 0], [gx, 0, 0], [gx, GY, 0], [0, GY, 0]]} />
      {Array.from({ length: Math.floor(gx) }, (_, i) => i + 1).map((i) => <polyline key={`gx${i}`} points={pts([i, 0], [i, GY])} stroke="#1b4a34" strokeWidth={1} fill="none" />)}
      {Array.from({ length: GY - 1 }, (_, j) => j + 1).map((j) => <polyline key={`gy${j}`} points={pts([0, j], [gx, j])} stroke="#1b4a34" strokeWidth={1} fill="none" />)}
      {/* chalkboard */}
      <Poly fill={C.beige} p={[[0, 3.0, 1.15], [0, 8.8, 1.15], [0, 8.8, 2.65], [0, 3.0, 2.65]]} stroke={false} />
      <Poly fill={C.board} p={[[0, 3.12, 1.25], [0, 8.68, 1.25], [0, 8.68, 2.55], [0, 3.12, 2.55]]} stroke={false} />
      <g transform={onLeftWall([bx, by])} fill={C.cream} opacity={0.9}>
        <text x={0} y={0} fontSize={15} fontWeight={700}>TODAY:</text>
        <text x={0} y={19} fontSize={12}>1. ship it</text>
        <text x={0} y={35} fontSize={12}>2. no lorem ipsum</text>
      </g>
      {/* days since last incident: any gateway restart resets it */}
      <Poly fill={C.cream} p={[[0, 2.6, 1.3], [0, 0.75, 1.3], [0, 0.75, 2.1], [0, 2.6, 2.1]]} />
      <g transform={onLeftWall([sx, sy])}>
        <text x={0} y={0} fontSize={7} fontWeight={700} fill={C.ink}>DAYS SINCE LAST</text>
        <text x={0} y={8} fontSize={7} fontWeight={700} fill={C.ink}>INCIDENT</text>
        <rect x={0} y={12} width={30} height={18} fill={C.ink} />
        <line x1={0} y1={21} x2={30} y2={21} stroke="#3a3346" strokeWidth={1} />
        <text x={15} y={26.5} fontSize={14} fontWeight={700} fill={C.amber} textAnchor="middle">{incidents?.days ?? '–'}</text>
        {incidents?.bestDays != null && <text x={35} y={26} fontSize={6} fill={C.ink} opacity={0.7}>best: {incidents.bestDays}</text>}
      </g>
      {/* poster and clock on the back wall */}
      <Poly fill={C.cream} p={[[3.0, 0, 1.55], [5.8, 0, 1.55], [5.8, 0, 2.75], [3.0, 0, 2.75]]} />
      <g transform={onBackWall([px, py])} fill={C.ink}>
        <text x={0} y={0} fontSize={20} fontWeight={700}>COMPUTER</text>
        <text x={0} y={22} fontSize={20} fontWeight={700}>WORK.</text>
      </g>
      <g transform={onBackWall([cx, cy])}>
        <circle cx={0} cy={0} r={17} fill={C.cream} stroke={C.ink} strokeWidth={3} />
        <line x1={0} y1={0} x2={0} y2={-11} stroke={C.ink} strokeWidth={2.5} />
        <line className="live-hand" x1={0} y1={0} x2={8} y2={0} stroke="#ff3b3b" strokeWidth={2} />
      </g>
      {/* bookshelf: owner manuals */}
      <Poly fill={C.woodDark} p={[[X0, Y0, 0], [X1, Y0, 0], [X1, Y0, TOPZ], [X0, Y0, TOPZ]]} />
      <Box x={X0} y={Y0} w={0.08} d={Y1 - Y0} h={TOPZ} col={C.wood} />
      {[0, 0.66, 1.32].map((zb) => (
        <g key={zb}>
          <Box x={X0 + 0.08} y={Y0} z={zb} w={X1 - X0 - 0.16} d={Y1 - Y0} h={0.06} col={C.wood} />
          {books[String(zb)].map(([bxx, col, bh]) => <Box key={bxx} x={bxx + SH} y={Y0 + 0.08} z={zb + 0.06} w={0.1} d={0.34} h={bh} col={col} />)}
        </g>
      ))}
      <Box x={X0 + 0.08} y={Y0} z={TOPZ - 0.06} w={X1 - X0 - 0.16} d={Y1 - Y0} h={0.06} col={C.wood} />
      <Box x={X1 - 0.08} y={Y0} w={0.08} d={Y1 - Y0} h={TOPZ} col={C.wood} />
      <Box x={0.3 + SH} y={0.3} z={TOPZ} w={1.0} d={0.06} h={0.5} col={C.cream} />
      <g transform={onBackWall([qx, qy])} fill={C.ink} fontWeight={700} textAnchor="middle">
        <text x={0} y={-2} fontSize={8.5} letterSpacing={0.5}>OWNER</text>
        <text x={0} y={8} fontSize={8.5} letterSpacing={0.5}>MANUALS</text>
      </g>
      {/* coffee */}
      <Box x={ct} y={0.15} w={1.7} d={0.75} h={0.72} col="#8a6a4a" />
      <Box x={ct + 0.9} y={0.25} z={0.72} w={0.45} d={0.45} h={0.62} col={C.body} />
      <Box x={ct + 0.95} y={0.3} z={1.34} w={0.35} d={0.35} h={0.06} col="#3a3a42" />
      <Poly fill={C.amber} className="live-blink-slow" stroke={false} p={[[ct + 1.35, 0.36, 1.1], [ct + 1.35, 0.5, 1.1], [ct + 1.35, 0.5, 1.2], [ct + 1.35, 0.36, 1.2]]} />
      <Mug x={ct + 0.15} y={0.3} z={0.72} col={C.cream} />
      <Mug x={ct + 0.2} y={0.75} z={0.72} col="#ff6f9f" />
      <g className="live-steam" stroke={C.cream} strokeWidth={2} fill="none" opacity={0.7}>
        <path d={`M${stx - 4},${sty} q-5,-8 0,-16 q5,-8 0,-16`} />
        <path className="s2" d={`M${stx + 6},${sty - 2} q-5,-8 0,-16 q5,-8 0,-16`} />
      </g>
      <text x={lx} y={ly} fontSize={10} fontWeight={700} fill={C.cream} letterSpacing={1.5} textAnchor="middle" opacity={0.8}>COFFEE</text>
    </g>
  );
}

type Incidents = { lastStart: number | null; days: number | null; bestDays: number | null };
type Trip = { id: number; bot: string; kind: 'coffee' | 'visit'; to: string; path: Pt[]; start: number };
// Bots are kept by name and titled when shown: the first activity snapshot can land before the roster loads.
type Event = { at: number; parts: (string | { bot: string })[] };

/**
 * A bot walking a route: out, a pause, and back. It moves by ref on animation frames, so the room doesn't
 * re-render every frame; it only tells the room when it crosses into a new place in the painter's order (behind
 * or in front of a desk group), and the room then draws it there. Timing hangs off trip.start, so moving it
 * between depth slots doesn't restart the walk.
 */
function Walker({ trip, look, items, slot, onSlot, onDone }: { trip: Trip; look?: { shape?: string | null; color?: string | null }; items: Item[]; slot: number; onSlot: (id: number, slot: number) => void; onDone: (id: number) => void }) {
  const g = useRef<SVGGElement>(null);
  const bubble = useRef<SVGGElement>(null);
  const plan = useMemo(() => walkPlan(trip.path, trip.kind === 'visit' ? 6000 : 3500), [trip]);
  const place = (ms: number) => { const { p, z, paused } = walkAt(trip.path, plan, ms); return { p, paused, at: iso(p[0], p[1], z) }; };
  useEffect(() => {
    let raf = 0;
    const frame = (now: number) => {
      const ms = now - trip.start;
      if (ms >= plan.total) { onDone(trip.id); return; }
      const { p, paused, at } = place(ms);
      g.current?.setAttribute('transform', `translate(${at[0].toFixed(1)},${at[1].toFixed(1)})`);
      bubble.current?.setAttribute('opacity', paused ? '1' : '0');
      const s = slotFor(items, p);
      if (s !== slot) { onSlot(trip.id, s); return; } // the room re-draws us in the new slot
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [trip, plan, items, slot]); // eslint-disable-line react-hooks/exhaustive-deps
  const { at, paused } = place(Math.min(plan.total, performance.now() - trip.start));
  return (
    <g ref={g} transform={`translate(${at[0].toFixed(1)},${at[1].toFixed(1)})`}>
      <Sprite bot={trip.bot} look={look} at={[0, 0]} size={52} mood="walk" />
      {trip.kind === 'visit' && (
        <g ref={bubble} opacity={paused ? 1 : 0}>
          <rect x={20} y={-72} width={34} height={20} fill={C.cream} stroke={C.ink} strokeWidth={2} />
          <text x={37} y={-58} fontSize={12} fontWeight={700} fill={C.ink} textAnchor="middle">…</text>
        </g>
      )}
    </g>
  );
}

const reduced = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const WORDS: Record<Status, string> = { work: 'Working', needs: 'Needs you', idle: 'At desk', sleep: 'Asleep' };

export function LiveView({ onClose }: { onClose: () => void }) {
  const [bots, setBots] = useState<Bot[]>([]);
  const [busy, setBusy] = useState<string[]>([]);
  const [waiting, setWaiting] = useState<Waiting[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [events, setEvents] = useState<Event[]>([]);
  const [incidents, setIncidents] = useState<Incidents | null>(null);
  const [now, setNow] = useState(Date.now());
  const nextId = useRef(1);
  const roomRef = useRef<Room | null>(null);
  const tripsRef = useRef<Trip[]>([]);
  tripsRef.current = trips;
  const log = (...parts: Event['parts']) => setEvents((es) => [{ at: Date.now(), parts }, ...es].slice(0, 6));

  // Roster every minute (a new or retired bot changes the room), the incident sign every ten.
  useEffect(() => {
    const load = () => api.bots().then(setBots, () => {});
    const inc = () => api.live().then((r) => setIncidents(r.incidents), () => {});
    load(); inc();
    const a = setInterval(load, 60_000), b = setInterval(inc, 600_000), c = setInterval(() => setNow(Date.now()), 30_000);
    return () => { clearInterval(a); clearInterval(b); clearInterval(c); };
  }, []);

  const room = useMemo(() => layout(bots), [bots]);
  const items = useMemo(() => sceneOrder(room), [room]);
  const [slots, setSlots] = useState<Record<number, number>>({});
  roomRef.current = room;
  const title = (name: string) => bots.find((b) => b.name === name)?.title ?? name;
  const startTrip = (bot: string, to: string | 'coffee', kind: Trip['kind']) => {
    if (reduced || tripsRef.current.some((t) => t.bot === bot)) return false;
    const r = roomRef.current; if (!r) return false;
    const path = route(r, bot, to);
    if (!path) return false;
    setTrips((ts) => [...ts, { id: nextId.current++, bot, kind, to, path, start: performance.now() }]);
    return true;
  };

  // Live feeds: working, needs-you, and bot-to-bot visits.
  const busyRef = useRef<string[]>([]);
  useEffect(() => activity((b) => {
    for (const n of b) if (!busyRef.current.includes(n)) log({ bot: n }, ' started working');
    busyRef.current = b; setBusy(b);
  }, setWaiting, (v) => { if (startTrip(v.from, v.to, 'visit')) log({ bot: v.from }, ' → ', { bot: v.to }); }), []); // eslint-disable-line react-hooks/exhaustive-deps

  const status = (b: Bot): Status => statusOf(busy.includes(b.name), waiting.some((w) => w.bot === b.name), lastSeen(b), now);

  // Idle touch: now and then a bot that's awake and not busy gets up for coffee (random schedule, never on input).
  const statusRef = useRef(status);
  statusRef.current = status;
  useEffect(() => {
    if (reduced) return;
    let t = 0;
    const plan = () => { t = window.setTimeout(go, 25_000 + Math.random() * 60_000); };
    const go = () => {
      if (document.visibilityState === 'visible') {
        const free = botsRef.current.filter((b) => statusRef.current(b) === 'idle' && !tripsRef.current.some((x) => x.bot === b.name));
        const pick = free[Math.floor(Math.random() * free.length)];
        if (pick && startTrip(pick.name, 'coffee', 'coffee')) log({ bot: pick.name }, ' went for coffee');
      }
      plan();
    };
    plan();
    return () => clearTimeout(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const botsRef = useRef(bots);
  botsRef.current = bots;

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  const byName = new Map(bots.map((b) => [b.name, b]));
  const away = new Set(trips.map((t) => t.bot));
  const look = (b?: Bot) => (b ? { shape: b.shape, color: b.color } : undefined);
  const counts = { work: 0, needs: 0, sleep: 0, idle: 0 } as Record<Status, number>;
  for (const b of bots) counts[status(b)]++;

  // Everything that has depth, back to front: teacher group first, then desks by row and column.
  const nodes = new Map<string, ReactNode>();
  const tags: ReactNode[] = [];
  const seated = (name: string, at: Pt, size: number) => {
    const b = byName.get(name); if (!b) return null;
    const st = status(b);
    if (!away.has(name)) {
      tags.push(<Tag key={`t-${name}`} at={at} size={size} name={b.title.toUpperCase()} needs={st === 'needs'} />);
    }
    if (away.has(name)) return null;
    return (
      <g key={`s-${name}`}>
        <Sprite bot={name} look={look(b)} at={at} size={size} sleeping={st === 'sleep'} mood={st} />
        {st === 'sleep' && (
          <g className="live-zz" fontWeight={700} fill={C.cream}>
            <text className="z1" x={at[0] + 29} y={at[1] - size + 6} fontSize={9}>z</text>
            <text className="z2" x={at[0] + 35} y={at[1] - size - 2} fontSize={11}>z</text>
            <text className="z3" x={at[0] + 42} y={at[1] - size - 11} fontSize={13}>Z</text>
          </g>
        )}
      </g>
    );
  };
  // Teacher: chair, bot, big desk, keyboard, and a monitor that faces the teacher (we see its back).
  {
    const t = room.teacher, tb = t ? byName.get(t) : undefined, on = !!tb && status(tb) === 'work';
    const gx0 = 2.18, gy0 = 4.55;
    nodes.set('teacher-chair',
      <g key="teacher-chair">
        <Box x={0.85} y={4.25} w={0.45} d={0.5} h={0.38} col={C.seat} />
        {t && seated(t, iso(TEACHER_SEAT[0], TEACHER_SEAT[1], 0.42), 60)}
      </g>);
    nodes.set('teacher-desk',
      <g key="teacher-desk">
        <Box x={1.55} y={3.5} w={1.0} d={2.0} h={0.78} col="#cbb894" />
        {on && <Poly fill={C.amber} stroke={false} opacity={0.22} className="live-blink-slow" p={[[gx0 - 0.5, gy0 - 0.35, 0.785], [gx0, gy0 - 0.35, 0.785], [gx0, gy0 + 0.45, 0.785], [gx0 - 0.5, gy0 + 0.45, 0.785]]} />}
        <Keyboard x={1.62} yc={gy0 + 0.05} z={0.78} />
        <Box x={gx0 + 0.02} y={gy0} z={0.78} w={0.06} d={0.1} h={0.1} col={C.beige} />
        <Box x={gx0 - 0.08} y={gy0 - 0.13} z={0.78} w={0.26} d={0.36} h={0.02} col={C.beige} />
        <Box x={gx0} y={gy0 - 0.35} z={0.88} w={0.14} d={0.8} h={0.5} col={C.beige} />
      </g>);
  }
  for (const d of room.desks) {
    const b = d.bot ? byName.get(d.bot) : undefined;
    const st = b ? status(b) : null;
    nodes.set(`desk-${d.dx}-${d.yc}`,
      <g key={`desk-${d.dx}-${d.yc}`}>
        <Box x={d.dx} y={d.yc - 0.75} w={0.9} d={1.5} h={0.7} col={C.desk} />
        <Monitor x={d.dx + 0.12} yc={d.yc} on={st === 'work' || st === 'needs'} />
        <Keyboard x={d.dx + 0.5} yc={d.yc + 0.1} />
        <Box x={d.dx + 1.05} y={d.yc - 0.27} w={0.45} d={0.54} h={0.38} col={C.seat} />
        {d.bot && seated(d.bot, iso(d.seat[0], d.seat[1], 0.4), 56)}
      </g>);
  }

  const [vx, vy, vw, vh] = room.viewBox;
  const list = bots.map((b) => {
    const trip = trips.find((t) => t.bot === b.name);
    const st = status(b);
    const word = trip ? (trip.kind === 'coffee' ? 'Getting coffee' : `Visiting ${title(trip.to)}`) : WORDS[st];
    // Up and walking: the chip says so, unless the bot is busy or needs you (those matter more).
    const chip = trip && (st === 'idle' || st === 'sleep') ? 'Away' : WORDS[st];
    return { b, st, word, chip };
  });

  return (
    <div className="live" role="dialog" aria-label="Live view">
      <header className="live-head">
        <button className="live-back" aria-label="Close Live view" onClick={onClose}>
          <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M15 18l-6-6 6-6" /></svg>
        </button>
        <span className="live-title">bot.space / class</span>
        <span className="live-spacer" />
        <span className="live-on"><i />LIVE</span>
        <span className="live-counts">{bots.length} bots · {counts.work} working · {counts.sleep} asleep{counts.needs ? ` · ${counts.needs} need${counts.needs === 1 ? 's' : ''} you` : ''}</span>
      </header>
      <div className="live-stage">
        <svg role="img" aria-label="Your bots in one classroom" viewBox={`${vx} ${vy} ${vw} ${vh}`} preserveAspectRatio="xMidYMid meet">
          <Classroom room={room} incidents={incidents} />
          {/* Back to front; each walking bot goes in its current slot, so desks nearer the viewer cover it. */}
          {Array.from({ length: items.length + 1 }, (_, i) => (
            <g key={`slot-${i}`}>
              {trips.filter((t) => (slots[t.id] ?? slotFor(items, t.path[0])) === i).map((t) => (
                <Walker key={t.id} trip={t} look={look(byName.get(t.bot))} items={items} slot={i}
                  onSlot={(id, s) => setSlots((m) => ({ ...m, [id]: s }))}
                  onDone={(id) => { setTrips((ts) => ts.filter((x) => x.id !== id)); setSlots((m) => { const { [id]: _, ...rest } = m; return rest; }); }} />
              ))}
              {i < items.length && nodes.get(items[i].key)}
            </g>
          ))}
          {tags}
        </svg>
      </div>
      <ul className="live-list">
        {list.map(({ b, st, word, chip }) => (
          <li key={b.name}><span className="n">{b.title}</span><span className="w">{word}</span><span className={`chip ${st}`}>{chip.toUpperCase()}</span></li>
        ))}
      </ul>
      <div className="live-ticker" aria-live="polite">
        {events.length ? events.slice(0, 4).map((e, i) => <span key={`${e.at}-${i}`}><b>{clock(e.at)}</b> {e.parts.map((p) => typeof p === 'string' ? p : title(p.bot)).join('')}</span>) : <span className="faint">Watching. Things show up here as they happen.</span>}
      </div>
    </div>
  );
}
