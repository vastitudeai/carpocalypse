import { clamp, fbm, lerp, noise, smoothstep } from '../noise';
import type { MapData, Net, P, Scatter, Way } from './map';

/**
 * A ski mountain, raced from the top to the lodge. Two roads, red and black, zigzag down a steep face, side by side. `d` is
 * the distance along the line between them, from 0 at the first split.
 */
type Part =
  /** A straight. */
  | ['run', metres: number]
  /** A bend. Right is positive. A hairpin turns through `BACK` degrees. */
  | ['turn', radius: number, degrees: number]
  /** The two roads join here and split again. `apart` is how far each is from the middle after it. `park` puts a third road between them. */
  | ['meet', apart: number, park?: 'park']
  /** One road goes over the other here. */
  | ['bridge'];
const BACK = 164;
/** The whole route. Tight hairpins are on snow, and wide, fast ones are on ice. */
const ROUTE: Part[] = [
  ['meet', 22], ['run', 215], ['turn', 50, BACK], ['run', 235], ['turn', 55, -BACK], ['run', 95],
  ['meet', 33, 'park'], ['run', 370],
  ['meet', 22], ['run', 130], ['turn', 78, BACK], ['run', 235], ['turn', 50, -BACK], ['run', 115], ['bridge'], ['run', 115], ['turn', 52, BACK],
  ['run', 225], ['turn', 80, -BACK], ['run', 105],
  ['meet', 23], ['run', 85], ['turn', 120, 32], ['turn', 120, -64], ['turn', 120, 32], ['turn', 88, BACK], ['run', 60], ['turn', 110, -34],
  ['turn', 110, 68], ['turn', 110, -34], ['turn', 90, -BACK], ['run', 105],
  ['meet', 33, 'park'], ['run', 350],
  ['meet', 22], ['run', 125], ['turn', 62, BACK], ['run', 230], ['turn', 52, -BACK], ['run', 190],
];
/** How steep the road is on the straights and in the hairpins. */
const [STEEP, EASY] = [0.19, 0.105];
/** The road goes on this far before the first split and behind the finish. */
const [BEFORE, BEHIND] = [120, 170];
const GAP = 2;

interface Mid { x: number; z: number; y: number; tx: number; tz: number; d: number; leg: number }
interface Stop { d: number; kind: 'meet' | 'bridge'; apart: number; park: boolean }
interface Hairpin { from: number; to: number; way: 1 | -1; radius: number }

/** Follows the route like a pen, and gives a point for every two metres of it. */
function draw(): { mids: Mid[]; stops: Stop[]; hairpins: Hairpin[]; length: number } {
  const [stops, hairpins]: [Stop[], Hairpin[]] = [[], []];
  // First the bend at each point, which is then smoothed, so that no bend begins all at once.
  const bends: number[] = Array(BEFORE / GAP).fill(0);
  const here = (): number => (bends.length - BEFORE / GAP) * GAP;
  for (const part of ROUTE) {
    if (part[0] === 'run') for (let i = 0; i < part[1] / GAP; i++) bends.push(0);
    else if (part[0] === 'turn') {
      const n = Math.round((part[1] * Math.abs(part[2]) * Math.PI) / 180 / GAP);
      if (Math.abs(part[2]) === BACK) hairpins.push({ from: here(), to: here() + n * GAP, way: part[2] > 0 ? 1 : -1, radius: part[1] });
      for (let i = 0; i < n; i++) bends.push((part[2] * Math.PI) / 180 / n);
    } else stops.push(part[0] === 'meet' ? { d: here(), kind: 'meet', apart: part[1], park: !!part[2] } : { d: here(), kind: 'bridge', apart: stops[stops.length - 1].apart, park: false });
  }
  const length = here();
  for (let i = 0; i <= BEHIND / GAP; i++) bends.push(0);
  const soft = bends.map((_, i) => {
    let [sum, w] = [0, 0];
    for (let k = -9; k <= 9; k++) {
      const f = 10 - Math.abs(k);
      sum += (bends[i + k] ?? 0) * f;
      w += f;
    }
    return sum / w;
  });
  let [x, z, y, a] = [0, 0, 0, (8 * Math.PI) / 180];
  const mids = soft.map((b, i): Mid => {
    const d = (i - BEFORE / GAP) * GAP;
    const m = { x, z, y, tx: Math.cos(a), tz: Math.sin(a), d, leg: hairpins.filter((h) => d > (h.from + h.to) / 2).length };
    a += b;
    x += Math.cos(a) * GAP;
    z += Math.sin(a) * GAP;
    const sharp = smoothstep(0.004, 0.015, Math.abs(b) / GAP);
    // The start is nearly level, and so is the ground behind the finish.
    // The ice is less steep, because nobody could stop on it.
    const calm = 1 - 0.25 * smoothstep(0.38, 0.45, d / length) * (1 - smoothstep(0.7, 0.77, d / length));
    y -= GAP * calm * lerp(STEEP, EASY, sharp) * smoothstep(-40, 90, d) * (1 - smoothstep(length - 60, length + 30, d));
    return m;
  });
  const span = (f: (m: Mid) => number): [number, number] => [Math.min(...mids.map(f)), Math.max(...mids.map(f))];
  const [[x0, x1], [z0, z1], [y0]] = [span((m) => m.x), span((m) => m.z), span((m) => m.y)];
  for (const m of mids) {
    m.x -= (x0 + x1) / 2;
    m.z -= (z0 + z1) / 2;
    m.y += 30 - y0;
  }
  return { mids, stops: [...stops, { d: length, kind: 'meet', apart: 22, park: false }], hairpins, length };
}
const { mids, stops: STOPS, hairpins: HAIRPINS, length: L } = draw();
/** The ground is drawn in tiles that need a whole number of coarse squares, which are ten metres wide. */
const even = (n: number): number => Math.ceil(n / 20) * 20;
const [HALF_X, HALF_Z] = [even(Math.max(...mids.map((m) => m.x)) + 150), even(Math.max(...mids.map((m) => m.z)) + 150)];
/** How far down the mountain a place is, from 0 at the top to 1 at the bottom. */
export const [TOP_Z, DOWN] = [mids[0].z, 1 / (mids[mids.length - 1].z - mids[0].z)];
const down = (z: number): number => clamp((z - TOP_Z) * DOWN, 0, 1);

function mid(d: number): Mid {
  const i = clamp(d / GAP + BEFORE / GAP, 0, mids.length - 1.001);
  const [a, b, t] = [mids[Math.floor(i)], mids[Math.floor(i) + 1], i - Math.floor(i)];
  const mix = (f: (m: Mid) => number): number => lerp(f(a), f(b), t);
  return { x: mix((m) => m.x), z: mix((m) => m.z), y: mix((m) => m.y), tx: mix((m) => m.tx), tz: mix((m) => m.tz), d, leg: a.leg };
}

/** How far black is to the right of the middle. Red is just as far to the left. They change sides at every stop. */
const OFFSET = ((): ((d: number) => number) => {
  const raw = (d: number): number => {
    for (let i = 0; i < STOPS.length - 1; i++) {
      const far = STOPS[i + 1].d - STOPS[i].d;
      const t = d - STOPS[i].d;
      if (t <= 0 || t >= far) continue;
      return (i % 2 ? -1 : 1) * STOPS[i].apart * smoothstep(0, 95, t) * smoothstep(0, 95, far - t);
    }
    return 0;
  };
  return raw;
})();

type Side = 'red' | 'black';
/** At a bridge one road goes up and the other goes down. */
function lift(side: Side, d: number): number {
  let y = 0;
  for (const s of STOPS) {
    const far = Math.abs(d - s.d) / 100;
    if (s.kind === 'bridge' && far < 1) y += (side === 'red' ? 4.8 : -4.4) * (0.5 + 0.5 * Math.cos(far * Math.PI));
  }
  return y;
}

function at(side: Side, d: number): P {
  const m = mid(d);
  const o = (side === 'black' ? 1 : -1) * OFFSET(d);
  return [m.x - m.tz * o, m.z + m.tx * o, m.y + lift(side, d)];
}

/** A shortcut plunges down the inside of a hairpin. `early` and `late` say how far from the bend it leaves and joins. */
interface Cut { hairpin: number; early: number; late: number; kind: 'leap' | 'chute' | 'bumps' }
const CUTS: Cut[] = [
  { hairpin: 0, early: 62, late: 55, kind: 'chute' }, { hairpin: 2, early: 60, late: 70, kind: 'leap' }, { hairpin: 3, early: 60, late: 45, kind: 'chute' },
  { hairpin: 4, early: 45, late: 60, kind: 'bumps' }, { hairpin: 5, early: 80, late: 10, kind: 'leap' }, { hairpin: 6, early: 10, late: 40, kind: 'leap' },
  { hairpin: 8, early: 45, late: 70, kind: 'bumps' }, { hairpin: 9, early: 70, late: 60, kind: 'chute' },
];

const flat = (a: P, b: P): number => Math.hypot(b[0] - a[0], b[1] - a[1]);
const long = (p: P[]): number => p.reduce((n, q, i) => (i ? n + flat(p[i - 1], q) : 0), 0);

/** A bend, a straight and a bend, all to the same side: from one road onto the next one below it. */
function plunge(from: P, h0: number, to: P, h1: number, way: 1 | -1, r: number): P[] {
  const middle = (p: P, h: number): [number, number] => [p[0] - Math.sin(h) * r * way, p[1] + Math.cos(h) * r * way];
  const [a, b] = [middle(from, h0), middle(to, h1)];
  const line = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const wrap = (v: number): number => ((v % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  const [t0, t1] = [wrap((line - h0) * way), wrap((h1 - line) * way)];
  const run = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const total = r * (t0 + t1) + run;
  const n = Math.round(total / 3);
  return Array.from({ length: n + 1 }, (_, i): P => {
    const d = (i / n) * total;
    const onArc = (c: [number, number], h: number): [number, number] => [c[0] + Math.sin(h) * r * way, c[1] - Math.cos(h) * r * way];
    const [x, z] = d < r * t0 ? onArc(a, h0 + (d / r) * way)
      : d < r * t0 + run ? ((q) => [q[0] + Math.cos(line) * (d - r * t0), q[1] + Math.sin(line) * (d - r * t0)])(onArc(a, line))
      : onArc(b, line + ((d - r * t0 - run) / r) * way);
    // It leaves its road level, and it gets less steep again before it joins the other one.
    return [x, z, lerp(from[2], to[2], lerp(d / total, smoothstep(0, 1, d / total), 0.55))];
  });
}

/** How much a way bends between two distances along it. */
function bend(pts: P[], d0: number, d1: number): number {
  let [d, sum] = [0, 0];
  for (let i = 1; i < pts.length - 1; i++) {
    d += flat(pts[i - 1], pts[i]);
    if (d < d0 || d > d1) continue;
    const [a, b, c] = [pts[i - 1], pts[i], pts[i + 1]];
    const [p, q] = [Math.atan2(b[0] - a[0], b[1] - a[1]), Math.atan2(c[0] - b[0], c[1] - b[1])];
    sum += Math.abs(Math.atan2(Math.sin(q - p), Math.cos(q - p)));
  }
  return sum;
}
const pointAt = (pts: P[], d: number): P => {
  let [k, run] = [1, 0];
  while (k < pts.length - 1 && run < d) run += flat(pts[k - 1], pts[k++]);
  return pts[k];
};

/** Ramps along a way, each moved a little to where the road behind it is straightest. */
function kickers(pts: P[], every: number, first: number, rise: number, clear: number, land: number, blocked: (p: P) => boolean): NonNullable<Way['kickers']> {
  const total = long(pts);
  const out: NonNullable<Way['kickers']> = [];
  for (let want = first; want < total - clear; want += every) {
    let [best, least] = [-1, 0.42];
    for (let d = Math.max(40, want - every * 0.35); d <= Math.min(total - clear, want + every * 0.35); d += 5) {
      const b = bend(pts, d - 25, d + land);
      if (b < least && !blocked(pointAt(pts, d))) [best, least] = [d, b];
    }
    if (best > 0 && (!out.length || best - out[out.length - 1].d > every * 0.6)) out.push({ d: best, rise, ramp: 15, land: 22 });
  }
  return out;
}

/** Raises rolling bumps out of a stretch of a way. */
function roll(pts: P[], from: number, to: number, high: number, each: number): P[] {
  let d = 0;
  return pts.map((p, k) => {
    if (k) d += flat(pts[k - 1], p);
    const on = d > from && d < from + Math.floor((to - from) / each) * each;
    return on ? [p[0], p[1], p[2] + (high / 2) * (1 - Math.cos(((d - from) / each) * Math.PI * 2))] : p;
  });
}

function build(): Net {
  const places: Record<string, number> = { top: 0 };
  const ways: Way[] = [];
  STOPS.forEach((s, i) => (places[`m${i}`] = BEFORE + s.d));
  const finish = BEFORE + L;
  places.end = finish + BEHIND;
  const straight = (a: number, b: number): P[] => Array.from({ length: Math.round((b - a) / 5) + 1 }, (_, i) => mid(a + i * 5)).map((m) => [m.x, m.z, m.y]);
  ways.push({ name: 'start', mark: 'none', from: 'top', to: 'm0', half: 11, points: straight(-BEFORE, 0) });

  const cuts = CUTS.map((c, i) => {
    const h = HAIRPINS[c.hairpin];
    const [d0, d1] = [h.from - c.early, h.to + c.late];
    // The road on the inside of the bend is the one that it leaves and joins.
    const side: Side = OFFSET((h.from + h.to) / 2) * h.way > 0 ? 'black' : 'red';
    const heading = (d: number): number => {
      const [a, b] = [at(side, d - 1.5), at(side, d + 1.5)];
      return Math.atan2(b[1] - a[1], b[0] - a[0]);
    };
    places[`a${i}`] = BEFORE + d0;
    places[`b${i}`] = BEFORE + d1;
    return { ...c, side, d0, d1, points: plunge(at(side, d0), heading(d0), at(side, d1), heading(d1), h.way, 25) };
  });
  const nodes: P[] = [...STOPS.map((s) => at('red', s.d)), ...cuts.flatMap((c) => [c.points[0], c.points[c.points.length - 1]])];
  const crossed = (p: P): boolean => nodes.some((n) => flat(n, p) < 38) || STOPS.some((s) => s.kind === 'bridge' && flat(at('red', s.d), p) < 105);

  for (const side of ['red', 'black'] as const) {
    const list: [number, string][] = STOPS.flatMap((s, i): [number, string][] => (s.kind === 'meet' ? [[s.d, `m${i}`]] : []));
    cuts.forEach((c, i) => c.side === side && list.push([c.d0, `a${i}`], [c.d1, `b${i}`]));
    list.sort((a, b) => a[0] - b[0]);
    for (let i = 0; i < list.length - 1; i++) {
      const [[d0, from], [d1, to]] = [list[i], list[i + 1]];
      const n = Math.max(4, Math.round((d1 - d0) / 3));
      let points = Array.from({ length: n + 1 }, (_, k) => at(side, d0 + ((d1 - d0) * k) / n));
      const total = long(points);
      const way: Way = { name: `${side} ${from}`, mark: side, from, to, half: 9, points };
      const over = STOPS.find((s) => s.kind === 'bridge' && s.d > d0 && s.d < d1 && lift(side, s.d) > 0);
      if (over) {
        const other = Array.from({ length: 80 }, (_, k) => at(side === 'red' ? 'black' : 'red', over.d - 120 + k * 3));
        let d = 0;
        points.forEach((p, k) => {
          if (k) d += flat(points[k - 1], p);
          if (flat(p, at(side, over.d)) < 80 && other.some((q) => flat(p, q) < 23)) way.deck = [way.deck?.[0] ?? d, d];
        });
      }
      // Black has the big ramps. Red has smaller ones, rolling bumps and more boost strips.
      way.kickers = kickers(points, side === 'black' ? 105 : 150, 62, side === 'black' ? 2.3 : 1.5, 55, 72, crossed);
      way.strips = [];
      const busy = (d: number, before: number, after: number): boolean => !!way.kickers?.some((q) => d > q.d - before && d < q.d + after) || (!!way.deck && d > way.deck[0] - 12 && d < way.deck[1] + 12);
      for (let d = 30; d < total - 60; d += 10) {
        const last = way.strips[way.strips.length - 1]?.d ?? -999;
        if (d - last < (side === 'red' ? 170 : 300) || busy(d, 45, 40) || bend(points, d, d + 75) > 0.35) continue;
        way.strips.push({ d, lane: way.strips.length % 2 ? 4 : -4, top: 1.22 });
      }
      if (side === 'red') {
        for (let d = 45, last = -999; d < total - 110; d += 10) {
          if (d - last < 260 || [0, 22, 44, 66].some((q) => busy(d + q, 34, 40) || crossed(pointAt(points, d + q))) || bend(points, d, d + 80) > 0.3) continue;
          points = roll(points, d, d + 60, 0.85, 15);
          last = d;
        }
        way.points = points;
      }
      ways.push(way);
    }
  }
  cuts.forEach((c, i) => {
    const total = long(c.points);
    const way: Way = { name: `cut ${i}`, mark: 'cut', from: `a${i}`, to: `b${i}`, half: 5.5, points: c.points, pull: 0.55 };
    if (c.kind === 'leap') way.gap = { d: total * 0.5 - 8, length: 15, ramp: 10, rise: 1 };
    if (c.kind === 'chute') way.ledge = [total * 0.3, total * 0.7];
    if (c.kind === 'bumps') way.points = roll(c.points, total * 0.3, total * 0.7, 0.9, 13);
    ways.push(way);
  });
  STOPS.forEach((s, i) => {
    if (!s.park) return;
    const points = straight(s.d, STOPS[i + 1].d);
    const way: Way = { name: `park ${i}`, mark: 'park', from: `m${i}`, to: `m${i + 1}`, half: 9, points };
    way.kickers = kickers(points, 62, 70, 3, 60, 50, () => false);
    way.strips = way.kickers.length ? [{ d: 38, lane: 0, top: 1.12 }] : [];
    ways.push(way);
  });
  ways.push({ name: 'finish', mark: 'none', from: `m${STOPS.length - 1}`, to: 'end', half: 14, points: straight(L, L + BEHIND) });
  return { ways, places, finish };
}

const net = build();

/** How deep the drop between the roads is here, just after a split, and whether it is a lake. */
const SPLITS = STOPS.filter((s, i) => s.kind === 'meet' && i < STOPS.length - 1);
function drop(x: number, z: number): { deep: number; lake: boolean } {
  for (let i = 0; i < SPLITS.length; i++) {
    const c = mid(SPLITS[i].d + 80);
    if (Math.hypot(c.x - x, c.z - z) > 110) continue;
    let [best, bd] = [mid(SPLITS[i].d), Infinity];
    for (let d = 0; d <= 150; d += 3) {
      const m = mid(SPLITS[i].d + d);
      const q = Math.hypot(m.x - x, m.z - z);
      if (q < bd) [best, bd] = [m, q];
    }
    const far = best.d - SPLITS[i].d;
    const edge = Math.min(Math.abs(OFFSET(best.d)) - 9 - bd, SPLITS[i].park ? bd - 9 : Infinity) - 2 + noise(x * 0.11, z * 0.11);
    return { deep: 12 * smoothstep(0, 4.5, edge) * (1 - smoothstep(118, 146, far)) * smoothstep(0, 20, far), lake: i % 2 === 1 };
  }
  return { deep: 0, lake: false };
}

/** The mountain between the roads, worked out for every eight metres. It falls away steeply from each stretch of road to the next one below. */
const ROUGH = 8;
const COLS = Math.ceil((HALF_X * 2) / ROUGH) + 2;
const ROWS = Math.ceil((HALF_Z * 2) / ROUGH) + 2;
const { face, wild } = ((): { face: Float32Array; wild: Float32Array } => {
  const [out, wild] = [new Float32Array(COLS * ROWS), new Float32Array(COLS * ROWS)];
  const few = mids.filter((_, i) => i % 3 === 0).map((m) => ({ ...m, wide: Math.abs(OFFSET(m.d)) + 9 }));
  const legs = HAIRPINS.length + 1;
  for (let i = 0; i < COLS; i++) {
    for (let j = 0; j < ROWS; j++) {
      const [x, z] = [i * ROUGH - HALF_X, j * ROUGH - HALF_Z];
      const near: ({ d: number; m: Mid } | null)[] = Array(legs).fill(null);
      for (const m of few) {
        const d = Math.max(0, Math.hypot(m.x - x, m.z - z) - m.wide);
        const old = near[m.leg];
        if (!old || d < old.d) near[m.leg] = { d, m };
      }
      let at = 0;
      for (let k = 1; k < legs; k++) if (near[k]!.d < near[at]!.d) at = k;
      const one = near[at]!;
      // The other stretch is the one on the far side of this place.
      const side = (k: number): number => {
        const o = near[k]?.m;
        if (!o) return 1;
        const [ax, az, bx, bz] = [one.m.x - x, one.m.z - z, o.x - x, o.z - z];
        return (ax * bx + az * bz) / (Math.hypot(ax, az) * Math.hypot(bx, bz) + 1e-6);
      };
      const options = [at - 1, at + 1].filter((k) => k >= 0 && k < legs);
      const other = options.reduce((a, b) => (side(b) < side(a) ? b : a));
      const two = near[other]!;
      const [up, low] = other < at ? [two, one] : [one, two];
      const t = up.d / (up.d + low.d + 1e-3);
      // Most of the height is lost close to the upper road, which makes a cliff there.
      const between = lerp(up.m.y, low.m.y, smoothstep(-0.08, 0.42, t) * 0.88 + t * 0.12);
      const outside = one.m.y - 64 * smoothstep(-5, 34, one.d);
      const open = smoothstep(-0.35, 0.35, side(other));
      out[i * ROWS + j] = lerp(between, outside, open);
      // On the side of the valley no snow bank may hide the drop from the road.
      wild[i * ROWS + j] = Math.max(0.1, up === one || open > 0.5 ? smoothstep(6, 34, one.d) : 1);
    }
  }
  return { face: out, wild };
})();

function land(x: number, z: number): number {
  const [u, v] = [(x + HALF_X) / ROUGH, (z + HALF_Z) / ROUGH];
  const [i, j] = [Math.min(COLS - 2, Math.floor(u)), Math.min(ROWS - 2, Math.floor(v))];
  const k = i * ROWS + j;
  const read = (a: Float32Array): number => lerp(lerp(a[k], a[k + 1], v - j), lerp(a[k + ROWS], a[k + ROWS + 1], v - j), u - i);
  const rough = read(face);
  let y = rough + fbm(x * 0.03 + 7, z * 0.03, 3) * 5 * read(wild) + noise(x * 0.09, z * 0.09) * 0.5;
  const { deep, lake } = drop(x, z);
  if (deep > 0) y = lerp(y, rough - deep + (lake ? 0 : fbm(x * 0.06, z * 0.06) * 3), smoothstep(0, 2, deep));
  return Math.max(6, y);
}

/** Everything changes gradually on the way down: snow, then ice, then slush, then mud and grass. */
const iceAt = (z: number): number => smoothstep(0.42, 0.48, down(z)) * (1 - smoothstep(0.68, 0.73, down(z)));
const mudAt = (z: number): number => smoothstep(0.7, 0.86, down(z));

function scatter({ track, r, roadDist, slope: steep, add, put }: Scatter): void {
  for (let i = 0; i < 9000; i++) {
    const x = (r() * 2 - 1) * (HALF_X - 10);
    const z = (r() * 2 - 1) * (HALF_Z - 10);
    const [pick, size] = [r(), r()];
    const v = down(z) * 5200;
    if (roadDist(x, z) < 5 || steep(x, z) > 0.85 || drop(x, z).deep > 0.5) continue;
    // Trees grow in groups, and there are more of them further down.
    const wood = smoothstep(-0.25, 0.25, fbm(x * 0.011 + 90, z * 0.011)) * lerp(0.35, 0.8, smoothstep(200, 2400, v));
    if (pick < wood * 0.55) add(v > 4250 && size > 0.6 ? 'tree' : v + (r() - 0.5) * 900 < 3700 ? 'snowpine' : 'pine', x, z, 0.9 + size * 0.8);
    else if (pick > 0.95) add('rock', x, z, 0.8 + size * size * 2.6, 0.3);
    else if (v > 4100 && pick > 0.82) add('bush', x, z, 0.6 + size * 0.7);
  }
  // Posts show which road this is, and where its edges are.
  for (const w of track.routes) {
    const mark = net.ways[track.routes.indexOf(w)].mark;
    const kind = mark === 'none' ? 'post-orange' : `post-${mark}`;
    const every = Math.round((mark === 'cut' ? 12 : 16) / w.step);
    w.samples.forEach((p, i) => {
      if (i % every || p.deck || !p.solid) return;
      for (const side of [-1, 1]) {
        const out = (p.half + 0.7) * side;
        const [x, z] = [p.x - p.tz * out, p.z + p.tx * out];
        if (roadDist(x, z) > 0.3) put(kind, x, z, Math.atan2(p.tx, p.tz));
      }
    });
    // Snowmen stand at the edge of the road, where somebody who wants to hit one can.
    if (mark === 'none' || mark === 'cut') continue;
    for (let i = 30; i < w.samples.length - 20; i += 38) {
      const p = w.samples[i];
      const out = (p.half - 1.2) * (r() < 0.5 ? -1 : 1);
      const [x, z] = [p.x - p.tz * out, p.z + p.tx * out];
      if (r() < 0.55 && !p.deck && down(z) < 0.72) put('snowman', x, z, Math.atan2(-p.tx, -p.tz), 0.9 + r() * 0.3);
    }
  }
}

export const snowpark: MapData = {
  name: 'Snow Park',
  line: 'Straight down. Mind the edge.',
  half: [HALF_X, HALF_Z],
  net,
  main: { points: [], half: 9 },
  branches: [],
  river: [],
  startS: 62,
  land,
  grip: (_, z) => {
    const v = down(z);
    // Ice hardly holds at all. Mud is slippery too, but less so.
    return lerp(lerp(lerp(0.86, 0.36, smoothstep(0.42, 0.48, v)), 0.68, smoothstep(0.67, 0.73, v)), 0.62, smoothstep(0.78, 0.86, v));
  },
  ground: ({ x, z, road }) => {
    const { deep, lake } = drop(x, z);
    const green = smoothstep(0.76, 0.88, down(z) + fbm(x * 0.02, z * 0.02) * 0.1);
    return [road * mudAt(z) * 0.6, green, lake && deep > 9.5 ? 1 : 0];
  },
  surface: (_, x, z) => (mudAt(z) > 0.45 ? 'mud' : iceAt(z) > 0.5 && noise(x * 0.05, z * 0.05) > -0.4 ? 'ice' : 'snow'),
  strips: [],
  scatter,
  shapes: {
    ...Object.fromEntries(['post-red', 'post-black', 'post-park', 'post-cut', 'post-orange', 'snowman'].map((k) => [k, { solid: 'breaks' as const }])),
    snowpine: { solid: 'trunk', radius: 0.36, half: 2.6, lift: 2.4 },
  },
};
