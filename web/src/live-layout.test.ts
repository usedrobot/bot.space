import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layout, route, iso, statusOf, lastSeen, COL_Y, GY, ASLEEP_AFTER_MS, type Room, type Pt } from './live-layout.ts';

const crew = (n: number, withTeacher = true) => [
  ...(withTeacher ? [{ name: 'default', isDefault: true }] : []),
  ...Array.from({ length: n }, (_, i) => ({ name: `bot${i}`, isDefault: false })),
];

test('the default bot teaches; everyone else gets a desk', () => {
  for (const n of [0, 1, 2, 5, 6, 7, 12, 13]) {
    const r = layout(crew(n));
    assert.equal(r.teacher, 'default');
    const seated = r.desks.filter((d) => d.bot).map((d) => d.bot);
    assert.equal(seated.length, n);
    assert.equal(new Set(seated).size, n);
    assert.ok(!seated.includes('default'));
    assert.equal(r.rows, Math.max(2, Math.ceil(n / 3)));
    assert.equal(r.desks.length, r.rows * 3); // empty desks are open seats
  }
});

test('no two desks share a spot, and every desk fits inside the room', () => {
  for (const n of [1, 6, 7, 13]) {
    const r = layout(crew(n));
    const keys = r.desks.map((d) => `${d.dx},${d.yc}`);
    assert.equal(new Set(keys).size, keys.length);
    for (const d of r.desks) {
      assert.ok(d.dx > 3 && d.dx + 2.0 < r.gx, `row at ${d.dx} inside gx ${r.gx}`);
      assert.ok(COL_Y.includes(d.yc) && d.yc + 0.75 < GY);
    }
  }
});

test('the picture grows with the rows and always holds the room', () => {
  const small = layout(crew(5)), big = layout(crew(13));
  assert.ok(big.viewBox[2] > small.viewBox[2] && big.viewBox[3] > small.viewBox[3]);
  for (const r of [small, big]) {
    const [x, y, w, h] = r.viewBox;
    for (const p of [iso(0, 0, 3), iso(r.gx, 0), iso(r.gx, GY), iso(0, GY)]) {
      assert.ok(p[0] >= x && p[0] <= x + w && p[1] >= y && p[1] <= y + h);
    }
  }
});

test('a room with no default bot leaves the teacher desk empty', () => {
  const r = layout(crew(4, false));
  assert.equal(r.teacher, null);
  assert.equal(r.desks.filter((d) => d.bot).length, 4);
});

const inRoom = (r: Room, p: Pt) => p[0] > 0 && p[0] < r.gx && p[1] > 0 && p[1] < GY;
test('walks start at the chair, stay in the room and avoid desks', () => {
  const r = layout(crew(7));
  const desksAt = (p: Pt) => r.desks.some((d) => p[0] > d.dx - 0.05 && p[0] < d.dx + 0.95 && p[1] > d.yc - 0.8 && p[1] < d.yc + 0.8);
  for (const [from, to] of [['bot0', 'bot5'], ['bot6', 'default'], ['default', 'bot3'], ['bot4', 'coffee'], ['default', 'coffee']] as const) {
    const p = route(r, from, to)!;
    assert.ok(p && p.length >= 3, `${from}→${to}`);
    const seat = from === 'default' ? [1.05, 4.5] : r.desks.find((d) => d.bot === from)!.seat;
    assert.deepEqual(p[0], seat);
    for (let i = 1; i < p.length; i++) {
      // every leg runs along one axis, so checking points along it is enough
      assert.ok(p[i][0] === p[i - 1][0] || p[i][1] === p[i - 1][1], `${from}→${to} leg ${i} is straight`);
      for (let t = 0; t <= 1; t += 0.05) {
        const q: Pt = [p[i - 1][0] + (p[i][0] - p[i - 1][0]) * t, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * t];
        assert.ok(inRoom(r, q), `${from}→${to} stays in the room`);
        assert.ok(!desksAt(q), `${from}→${to} walks through a desk at ${q}`);
      }
    }
  }
});

test('no walk to yourself or to a bot that isn\'t here', () => {
  const r = layout(crew(3));
  assert.equal(route(r, 'bot1', 'bot1'), null);
  assert.equal(route(r, 'bot1', 'ghost'), null);
  assert.equal(route(r, 'ghost', 'coffee'), null);
});

test('status: needs you beats working beats asleep', () => {
  const now = 10 * ASLEEP_AFTER_MS;
  assert.equal(statusOf(true, true, 0, now), 'needs');
  assert.equal(statusOf(true, false, 0, now), 'work');
  assert.equal(statusOf(false, false, now - ASLEEP_AFTER_MS - 1, now), 'sleep');
  assert.equal(statusOf(false, false, now - 60_000, now), 'idle');
});

test('last seen mixes seconds and milliseconds correctly', () => {
  assert.equal(lastSeen({ lastActive: 1794958496.75, last: { ts: 1796220565310 } }), 1796220565310);
  assert.equal(lastSeen({ lastActive: 1796306805.5, last: null }), 1796306805500);
});

import { sceneOrder, slotFor, inFront, overlaps, walkPlan, walkAt } from './live-layout.ts';
test('a walking bot is drawn behind every desk group in front of it and over every one it has passed', () => {
  for (const n of [5, 7, 13]) {
    const r = layout(crew(n));
    const items = sceneOrder(r);
    const names = ['default', ...r.desks.filter((d) => d.bot).map((d) => d.bot!)];
    for (const from of names) for (const to of [...names, 'coffee']) {
      const path = route(r, from, to); if (!path) continue;
      const w = walkPlan(path, 1000);
      for (let ms = 0; ms <= w.total; ms += 40) {
        const { p } = walkAt(path, w, ms);
        const slot = slotFor(items, p);
        items.forEach((it, i) => {
          if (!overlaps(it, p)) return;
          const front = inFront(p, it);
          assert.equal(i < slot, front, `${n} bots ${from}→${to} at ${p.map((v) => v.toFixed(2))}: ${it.key} ${front ? 'should be behind the bot' : 'should cover the bot'}`);
        });
      }
    }
  }
});

test('a walk goes out, pauses, comes back, and starts and ends on the chair', () => {
  const r = layout(crew(4));
  const path = route(r, 'bot2', 'coffee')!;
  const w = walkPlan(path, 3000);
  assert.deepEqual(walkAt(path, w, 0), { p: path[0], z: 0.4, paused: false });
  assert.ok(walkAt(path, w, w.walkMs + 10).paused);
  assert.deepEqual(walkAt(path, w, w.walkMs + 10).p, path[path.length - 1]);
  const end = walkAt(path, w, w.total);
  assert.deepEqual(end.p, path[0]); assert.equal(end.z, 0.4);
});

test('walks keep clear of every desk, chair and the coffee table, with room for the bot\'s body', () => {
  const PAD = 0.2;
  for (const n of [5, 7, 13]) {
    const r = layout(crew(n));
    const items = sceneOrder(r);
    const coffee = { key: 'coffee', x0: r.gx - 2.1, x1: r.gx - 0.4, y0: 0.15, y1: 0.9 };
    const names = ['default', ...r.desks.filter((d) => d.bot).map((d) => d.bot!)];
    for (const from of names) for (const to of [...names, 'coffee']) {
      const path = route(r, from, to); if (!path) continue;
      const home = from === 'default' ? ['teacher-chair'] : [`desk-${r.desks.find((d) => d.bot === from)!.dx}-${r.desks.find((d) => d.bot === from)!.yc}`];
      const w = walkPlan(path, 0);
      for (let ms = 0; ms <= w.walkMs; ms += 20) {
        const { p } = walkAt(path, w, ms);
        for (const it of [...items, coffee]) {
          if (home.includes(it.key)) continue;
          const inside = p[0] > it.x0 - PAD && p[0] < it.x1 + PAD && p[1] > it.y0 - PAD && p[1] < it.y1 + PAD;
          assert.ok(!inside, `${n} bots ${from}→${to} brushes ${it.key} at ${p.map((v) => v.toFixed(2))}`);
        }
        assert.ok(p[0] > 0.3 && p[1] > 0.3 && p[0] < r.gx - 0.2 && p[1] < GY - 0.3, `${from}→${to} hugs a wall at ${p}`);
      }
    }
  }
});
