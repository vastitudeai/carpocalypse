import { buildNet, type Deck } from './course';
import type { Jump, MapData, Net, P, Surface } from './maps/map';
import { clamp, lerp, noise, smoothstep } from './noise';

/**
 * A circuit, built from the data of its map. This is all maths with no browser code, so a server can run it too.
 * X runs from left to right, Z runs towards the viewer, and Y is up. Units are metres.
 */
export const WATER_Y = 2;
/** The distance between two corners of the ground. */
const CELL = 2;

/** The size of the land, which lies around the middle of the world. */
export interface World {
  halfX: number;
  halfZ: number;
  cell: number;
  /** How many squares of ground there are each way. */
  nx: number;
  nz: number;
}

export interface Sample {
  x: number;
  y: number;
  z: number;
  /** Unit tangent on the ground plane. */
  tx: number;
  tz: number;
  /** Distance along this route. */
  d: number;
  /** Position along the main lap, 0 to track length. Branches are mapped onto the stretch that they replace. */
  s: number;
  half: number;
  /** False in the gap of a jump, where there is no road. */
  solid: boolean;
  /** The fastest speed that a bot should carry here. */
  vmax: number;
  /** The road is a bridge here, so the ground is somewhere below it. */
  deck?: boolean;
}

export interface Route {
  name: string;
  closed: boolean;
  samples: Sample[];
  step: number;
  s0: number;
  s1: number;
  /** On a one-way map: the roads that leave from its end, the roads that lead to its start, and the number of the place at its end. */
  next?: Route[];
  prev?: Route[];
  end?: number;
}

function catmull(a: number, b: number, c: number, d: number, t: number): number {
  return 0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t * t * t);
}

function sampleCurve(pts: P[], closed: boolean, step: number): { x: number; y: number; z: number }[] {
  const dense: { x: number; y: number; z: number }[] = [];
  const n = pts.length;
  const at = (i: number): P => {
    if (closed) return pts[(i + n) % n];
    if (i < 0) return [2 * pts[0][0] - pts[1][0], 2 * pts[0][1] - pts[1][1], pts[0][2]];
    if (i >= n) return [2 * pts[n - 1][0] - pts[n - 2][0], 2 * pts[n - 1][1] - pts[n - 2][1], pts[n - 1][2]];
    return pts[i];
  };
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let k = 0; k < 60; k++) {
      const t = k / 60;
      dense.push({
        x: catmull(a[0], b[0], c[0], d[0], t),
        z: catmull(a[1], b[1], c[1], d[1], t),
        // Heights use a plain smooth blend: a spline would dip below the points on either side.
        y: lerp(b[2], c[2], t),
      });
    }
  }
  const last = closed ? pts[0] : pts[n - 1];
  dense.push({ x: last[0], z: last[1], y: last[2] });
  let total = 0;
  const acc = [0];
  for (let i = 1; i < dense.length; i++) {
    total += Math.hypot(dense[i].x - dense[i - 1].x, dense[i].z - dense[i - 1].z);
    acc.push(total);
  }
  const count = Math.round(total / step);
  const out: { x: number; y: number; z: number }[] = [];
  let j = 0;
  for (let i = 0; i < (closed ? count : count + 1); i++) {
    const d = (i / count) * total;
    while (j < acc.length - 2 && acc[j + 1] < d) j++;
    const t = clamp((d - acc[j]) / (acc[j + 1] - acc[j] || 1), 0, 1);
    out.push({
      x: lerp(dense[j].x, dense[j + 1].x, t),
      y: lerp(dense[j].y, dense[j + 1].y, t),
      z: lerp(dense[j].z, dense[j + 1].z, t),
    });
  }
  // Round off the corners in the height profile.
  for (let pass = 0; pass < 6; pass++) {
    const ys = out.map((p) => p.y);
    for (let i = 0; i < out.length; i++) {
      if (!closed && (i === 0 || i === out.length - 1)) continue;
      out[i].y = (ys[(i - 1 + ys.length) % ys.length] + 2 * ys[i] + ys[(i + 1) % ys.length]) / 4;
    }
  }
  return out;
}

function buildRoute(name: string, pts: P[], closed: boolean, half: number, jump?: Jump): Route {
  const step = 2;
  const raw = sampleCurve(pts, closed, step);
  const n = raw.length;
  const samples: Sample[] = raw.map((p, i) => {
    const a = raw[closed ? (i - 1 + n) % n : Math.max(0, i - 1)];
    const b = raw[closed ? (i + 1) % n : Math.min(n - 1, i + 1)];
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    return {
      x: p.x, y: p.y, z: p.z, tx: (b.x - a.x) / l, tz: (b.z - a.z) / l,
      d: i * step, s: i * step, half, solid: true, vmax: 99,
    };
  });
  if (jump) {
    const lip = nearestIndex(samples, jump.at[0], jump.at[1]) * step;
    const lipY = samples[lip / step].y;
    for (const p of samples) {
      const before = lip - p.d;
      const after = p.d - lip - jump.gap;
      if (before >= 0 && before < jump.ramp) p.y = Math.max(p.y, lipY) + jump.rise * Math.pow(1 - before / jump.ramp, 1.7);
      else if (before < 0 && after < 0) p.solid = false;
      else if (after >= 0 && after < jump.land) p.y += jump.landRise * (1 - after / jump.land);
    }
    // Inside the gap, `y` is the highest that the ground may be, so that no ledge sticks out under the jump.
    const landing = samples.find((p) => p.solid && p.d > lip)!.y;
    for (const p of samples) if (!p.solid) p.y = landing - 3.5;
  }
  // The speed that each bend allows, then a backward pass so that bots brake in time.
  for (let i = 0; i < n; i++) {
    const a = samples[closed ? (i - 5 + n) % n : Math.max(0, i - 5)];
    const b = samples[closed ? (i + 5) % n : Math.min(n - 1, i + 5)];
    const turn = Math.abs(Math.atan2(a.tx * b.tz - a.tz * b.tx, a.tx * b.tx + a.tz * b.tz));
    samples[i].vmax = clamp(Math.sqrt(9.5 / (turn / 20 + 1e-4)), 11, 60);
  }
  for (let k = 0; k < (closed ? 2 * n : n); k++) {
    const i = (2 * n - 1 - k) % n;
    if (!closed && i === n - 1) continue;
    const next = samples[(i + 1) % n];
    samples[i].vmax = Math.min(samples[i].vmax, Math.sqrt(next.vmax * next.vmax + 2 * 7 * step));
  }
  return { name, closed, samples, step, s0: 0, s1: n * step };
}

function nearestIndex(samples: Sample[], x: number, z: number): number {
  let best = 0;
  let bd = Infinity;
  for (let i = 0; i < samples.length; i++) {
    const d = (samples[i].x - x) ** 2 + (samples[i].z - z) ** 2;
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  return best;
}

export class Track {
  readonly main: Route;
  readonly branches: Route[];
  readonly length: number;
  /** The middle of the river, from its source to the far edge. It is empty on a map without one. */
  readonly river: { x: number; y: number; z: number }[];
  /** Heights at the grid corners, indexed by ix * (nz + 1) + iz, which is the order that Rapier wants. */
  readonly heights: Float32Array;
  /** For each grid corner: how much road, mud, grass and wet bank there is, from 0 to 1. */
  readonly masks: Float32Array;
  /** How far each grid corner is to the side of the nearest road, for drawing the worn wheel tracks. */
  readonly across: Float32Array;
  /** Where the start line is along the lap. */
  readonly startS: number;
  readonly world: World;
  /** The roads of a one-way map, or undefined for a lap. */
  readonly net: Net | undefined;
  /** The main road and all the others. */
  readonly routes: Route[];
  readonly decks: Deck[] = [];
  /** On a one-way map: how far each grid corner is from the edge of the nearest road, up to 24 metres. */
  private readonly edges: Float32Array | null = null;

  constructor(readonly map: MapData) {
    this.startS = map.startS;
    this.net = map.net;
    const [halfX, halfZ] = map.half;
    this.world = { halfX, halfZ, cell: CELL, nx: (halfX * 2) / CELL, nz: (halfZ * 2) / CELL };
    const corners = (this.world.nx + 1) * (this.world.nz + 1);
    this.heights = new Float32Array(corners);
    this.masks = new Float32Array(corners * 4);
    this.across = new Float32Array(corners).fill(30);
    this.river = map.river.length ? sampleCurve(map.river.map(([x, z]) => [x, z, 0] as P), false, 3) : [];
    if (map.net) {
      const { routes, decks, edges } = buildNet(map, map.net, this);
      this.routes = routes;
      [this.main, ...this.branches] = routes;
      this.decks = decks;
      this.edges = edges;
      this.length = Math.max(...routes.map((r) => r.s1));
      return;
    }
    this.main = buildRoute('main', map.main.points, true, map.main.half);
    this.length = this.main.samples.length * this.main.step;
    if (map.bumps) for (const p of this.main.samples) p.y += map.bumps(p.s);
    this.branches = map.branches.map((b) => buildRoute(b.name, b.points, false, b.half, b.jump));
    for (const b of this.branches) {
      const first = b.samples[0];
      const last = b.samples[b.samples.length - 1];
      b.s0 = this.main.samples[nearestIndex(this.main.samples, first.x, first.z)].s;
      b.s1 = this.main.samples[nearestIndex(this.main.samples, last.x, last.z)].s;
      for (const p of b.samples) p.s = lerp(b.s0, b.s1, p.d / last.d);
    }
    this.routes = [this.main, ...this.branches];
    this.buildTerrain();
  }

  /** How far people race, from the start line to the finish. */
  distance(laps: number): number {
    return this.net ? this.net.finish - this.startS : laps * this.length;
  }

  private buildTerrain(): void {
    const { halfX, halfZ, nx: NX, nz: NZ } = this.world;
    const routes = [this.main, ...this.branches];
    // Buckets of road samples, so that each grid corner looks only at the road near it.
    const B = 32;
    const buckets = new Map<string, { r: number; p: Sample }[]>();
    routes.forEach((route, r) => {
      for (const p of route.samples) {
        const key = `${Math.floor(p.x / B)},${Math.floor(p.z / B)}`;
        let list = buckets.get(key);
        if (!list) buckets.set(key, (list = []));
        list.push({ r, p });
      }
    });
    for (let ix = 0; ix <= NX; ix++) {
      for (let iz = 0; iz <= NZ; iz++) {
        const x = ix * CELL - halfX;
        const z = iz * CELL - halfZ;
        const k = ix * (NZ + 1) + iz;
        let river = Infinity;
        for (const p of this.river) river = Math.min(river, (p.x - x) ** 2 + (p.z - z) ** 2);
        river = Math.sqrt(river) + noise(x * 0.07, z * 0.07) * 2.5;
        let y = this.map.land(x, z, river);
        const riverT = smoothstep(9, 23, river);
        y = lerp(0.5 + noise(x * 0.15, z * 0.15) * 0.3, y, riverT);

        const near: ({ d: number; p: Sample } | null)[] = routes.map(() => null);
        const bx = Math.floor(x / B);
        const bz = Math.floor(z / B);
        for (let i = bx - 1; i <= bx + 1; i++) {
          for (let j = bz - 1; j <= bz + 1; j++) {
            for (const e of buckets.get(`${i},${j}`) ?? []) {
              const d = Math.hypot(e.p.x - x, e.p.z - z);
              const cur = near[e.r];
              if (!cur || d < cur.d) near[e.r] = { d, p: e.p };
            }
          }
        }
        for (const e of near) {
          if (e && !e.p.solid) y = lerp(Math.min(y, e.p.y), y, smoothstep(e.p.half + 2, e.p.half + 9, e.d));
        }
        const close = near.reduce((a, b) => (b && b.p.solid && (!a || b.d < a.d) ? b : a), null);
        if (close) this.across[k] = clamp(Math.abs((x - close.p.x) * -close.p.tz + (z - close.p.z) * close.p.tx), 0, 30);
        let sumW = 0;
        let sumY = 0;
        let edge = Infinity;
        for (const e of near) {
          if (!e || !e.p.solid) continue;
          // The height between two samples follows the slope of the road.
          const along = (x - e.p.x) * e.p.tx + (z - e.p.z) * e.p.tz;
          if (Math.abs(along) > 1.6 && e.d < 12 && this.isEnd(e.p)) continue;
          const w = 1 / (e.d ** 4 + 1);
          sumW += w;
          sumY += w * e.p.y;
          edge = Math.min(edge, e.d - e.p.half);
        }
        let road = 0;
        if (sumW > 0) {
          const roadY = sumY / sumW + noise(x * 0.22, z * 0.22) * 0.09;
          const shoulder = 1 - smoothstep(0.5, 8, edge + noise(x * 0.12, z * 0.12) * 1.5);
          y = lerp(y, roadY, shoulder);
          road = 1 - smoothstep(-1.5, 1.8, edge);
        }
        this.heights[k] = y;
        const s = near[0]?.p.s ?? -1;
        const [mud, green, wet] = this.map.ground({ x, z, y, road, river, s, branch: near.slice(1).map((e) => !!e) });
        this.masks[k * 4] = road;
        this.masks[k * 4 + 1] = mud;
        this.masks[k * 4 + 2] = clamp(green, 0, 1);
        this.masks[k * 4 + 3] = wet;
      }
    }
  }

  /** True for the two samples either side of a jump gap, where the road stops dead. */
  private isEnd(p: Sample): boolean {
    for (const b of this.branches) {
      const i = b.samples.indexOf(p);
      if (i >= 0) return b.samples[i + 1]?.solid === false || b.samples[i - 1]?.solid === false;
    }
    return false;
  }

  private bilinear(x: number, z: number, get: (k: number) => number): number {
    const { halfX, halfZ, nx: NX, nz: NZ } = this.world;
    const fx = clamp((x + halfX) / CELL, 0, NX - 1e-4);
    const fz = clamp((z + halfZ) / CELL, 0, NZ - 1e-4);
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const k = ix * (NZ + 1) + iz;
    const u = fx - ix;
    const v = fz - iz;
    return lerp(lerp(get(k), get(k + 1), v), lerp(get(k + NZ + 1), get(k + NZ + 2), v), u);
  }

  heightAt(x: number, z: number): number {
    return this.bilinear(x, z, (k) => this.heights[k]);
  }

  /** channel: 0 road, 1 mud, 2 grass, 3 wet. */
  maskAt(x: number, z: number, channel: 0 | 1 | 2 | 3): number {
    return this.bilinear(x, z, (k) => this.masks[k * 4 + channel]);
  }

  /** What the tyres roll on here. */
  surfaceAt(x: number, z: number): Surface {
    return this.map.surface(this, x, z);
  }

  /** The sample at lap position s, on the main road or on a branch. */
  sampleAt(route: Route, s: number): Sample {
    if (route.closed) {
      const n = route.samples.length;
      return route.samples[((Math.round(s / route.step) % n) + n) % n];
    }
    const t = clamp((s - route.s0) / (route.s1 - route.s0), 0, 1);
    return route.samples[Math.round(t * (route.samples.length - 1))];
  }

  edgeAt(x: number, z: number): number {
    return this.edges ? this.bilinear(x, z, (k) => this.edges![k]) : 0;
  }

  /** The height of the bridge that something at this height is on, or null when it is not on one. */
  deckAt(x: number, y: number, z: number): number | null {
    for (const d of this.decks) {
      if (Math.hypot(d.x - x, d.z - z) > d.reach) continue;
      let [best, bd] = [d.samples[0], Infinity];
      for (const p of d.samples) {
        const q = (p.x - x) ** 2 + (p.z - z) ** 2;
        if (q < bd) [best, bd] = [p, q];
      }
      if (bd < (best.half + 1.5) ** 2 && y > best.y - 2.5) return best.y;
    }
    return null;
  }

  /** The height of the road at a point near one of its samples. */
  roadY(p: Sample, x: number, z: number): number {
    return p.deck ? p.y : this.heightAt(x, z);
  }

  /** On a one-way map: the sample this many metres further on. `picks` says which road to take at the end of each one. */
  ahead(route: Route, s: number, metres: number, picks: number[]): Sample {
    let d = ((s - route.s0) / (route.s1 - route.s0)) * this.lengthOf(route) + metres;
    while (d < 0 && route.prev?.length) d += this.lengthOf((route = route.prev[0]));
    while (d > this.lengthOf(route) && route.next?.length) {
      d -= this.lengthOf(route);
      route = route.next[picks[route.end!]] ?? route.next[0];
    }
    return route.samples[clamp(Math.round(d / route.step), 0, route.samples.length - 1)];
  }

  lengthOf(route: Route): number {
    return (route.samples.length - 1) * route.step;
  }

  /** The nearest sample of one road, looking only near position s. */
  private nearOn(r: Route, x: number, y: number, z: number, s: number, window: number): { p: Sample; dist: number } | null {
    if (s < r.s0 - window || s > r.s1 + window) return null;
    const n = r.samples.length - 1;
    const scale = n / (r.s1 - r.s0);
    let best: Sample | null = null;
    let bd = Infinity;
    for (let i = Math.max(0, Math.floor((s - window - r.s0) * scale)); i <= Math.min(n, Math.ceil((s + window - r.s0) * scale)); i++) {
      const p = r.samples[i];
      // Height counts for a lot, because roads cross above each other.
      const d = (p.x - x) ** 2 + (p.z - z) ** 2 + ((p.y - y) * 1.6) ** 2;
      if (d < bd) [best, bd] = [p, d];
    }
    return best && { p: best, dist: Math.hypot(best.x - x, best.z - z) };
  }

  /**
   * On a one-way map: the road that somebody is on. They stay on their own road, or go on to the one after it, until they
   * have clearly left it and are on another one.
   */
  locateOn(x: number, y: number, z: number, s: number, route: Route, window = 60, picks?: number[]): { route: Route; p: Sample; dist: number } {
    const pick = (list: Route[]): { route: Route; p: Sample; dist: number } | null => {
      let best: { route: Route; p: Sample; dist: number } | null = null;
      for (const r of list) {
        const near = this.nearOn(r, x, y, z, s, window);
        if (near && (!best || near.dist < best.dist - 0.01)) best = { route: r, ...near };
      }
      return best;
    };
    // Roads lie on top of each other where they split. A bot goes on to the one that it picked, not to the first one in the list.
    const chosen = picks && route.next?.[picks[route.end!]];
    const own = pick([route, ...(chosen ? [chosen] : (route.next ?? [])), ...(route.prev ?? [])]);
    if (own && own.dist < own.p.half + 1) return own;
    const other = pick(this.routes.filter((r) => r !== route && s > r.s0 - window && s < r.s1 + window));
    if (!own) return other ?? { route, p: route.samples[0], dist: Infinity };
    return other && other.dist < other.p.half + 1 && Math.abs(other.p.y - y) < 5 ? other : own;
  }

  /** The nearest road sample within `window` metres of lap position s. */
  locate(x: number, y: number, z: number, s: number, window = 60): { route: Route; p: Sample; dist: number } {
    let best = this.main.samples[0];
    let route = this.main;
    let bd = Infinity;
    const test = (r: Route, p: Sample): void => {
      const d = (p.x - x) ** 2 + (p.z - z) ** 2 + ((p.y - y) * 0.4) ** 2;
      if (d < bd) {
        bd = d;
        best = p;
        route = r;
      }
    };
    const n = this.main.samples.length;
    const c = Math.round(s / 2);
    for (let i = -window / 2; i <= window / 2; i++) test(this.main, this.main.samples[(((c + i) % n) + n) % n]);
    for (const b of this.branches) {
      if (s < b.s0 - window || s > b.s1 + window) continue;
      for (const p of b.samples) if (Math.abs(p.s - s) < window) test(b, p);
    }
    return { route, p: best, dist: Math.sqrt(bd) };
  }
}
