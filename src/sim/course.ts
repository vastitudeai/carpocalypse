import type RAPIER from '@dimforge/rapier3d-compat';
import type { MapData, Net, Way } from './maps/map';
import { clamp, lerp, noise, smoothstep } from './noise';
import type { Route, Sample, World } from './track';

/** One bridge. */
export interface Deck {
  samples: Sample[];
  x: number;
  z: number;
  /** No part of it is further than this from its middle. */
  reach: number;
  /** The wooden legs that it stands on. */
  piers: { x: number; z: number; low: number; high: number }[];
}

const STEP = 2;
/** How far from the middle of a road the ground is shaped. */
const REACH = 26;

/** Turns the points of a way into samples that are about two metres apart. */
function sample(way: Way, s0: number, s1: number, grip: (x: number, z: number) => number): Route {
  const pts = way.points;
  const acc = [0];
  for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const total = acc[acc.length - 1];
  const count = Math.max(2, Math.round(total / STEP));
  const step = total / count;
  const samples: Sample[] = [];
  let j = 0;
  for (let i = 0; i <= count; i++) {
    const d = i * step;
    while (j < pts.length - 2 && acc[j + 1] < d) j++;
    const t = clamp((d - acc[j]) / (acc[j + 1] - acc[j] || 1), 0, 1);
    const [a, b] = [pts[j], pts[j + 1]];
    samples.push({
      x: lerp(a[0], b[0], t), z: lerp(a[1], b[1], t), y: lerp(a[2], b[2], t), tx: 0, tz: 0,
      d, s: lerp(s0, s1, i / count), half: way.half, solid: true, vmax: 60,
    });
  }
  samples.forEach((p, i) => {
    const [a, b] = [samples[Math.max(0, i - 1)], samples[Math.min(count, i + 1)]];
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    p.tx = (b.x - a.x) / l;
    p.tz = (b.z - a.z) / l;
  });
  for (const k of way.kickers ?? []) {
    for (const p of samples) {
      const before = k.d - p.d;
      if (before >= 0 && before < k.ramp) p.y += k.rise * (1 - before / k.ramp) ** 1.6;
      // Behind the lip the snow slopes away, so that a slow vehicle rolls down it instead of dropping.
      else if (before < 0 && -before < k.land) p.y += k.rise * 0.8 * (1 + before / k.land) ** 2;
    }
  }
  if (way.gap) {
    const { d, length, ramp, rise } = way.gap;
    for (const p of samples) {
      const before = d - p.d;
      if (before >= 0 && before < ramp) p.y += rise * (1 - before / ramp) ** 1.6;
      else if (before < 0 && -before < length) p.solid = false;
    }
  }
  if (way.deck) for (const p of samples) if (p.d >= way.deck[0] && p.d <= way.deck[1]) p.deck = true;
  samples.forEach((p, i) => {
    const [a, b] = [samples[Math.max(0, i - 5)], samples[Math.min(count, i + 5)]];
    const turn = Math.abs(Math.atan2(a.tx * b.tz - a.tz * b.tx, a.tx * b.tx + a.tz * b.tz));
    p.vmax = clamp(Math.sqrt((9.5 * grip(p.x, p.z)) / (turn / (b.d - a.d) + 1e-4)), 11, 60);
  });
  return { name: way.name, closed: false, samples, step, s0, s1, next: [], prev: [] };
}

/** The land, which the track owns and this file fills in. */
interface Land {
  world: World;
  heights: Float32Array;
  masks: Float32Array;
  across: Float32Array;
}

/** Builds the roads of a one-way map, and the ground around them. */
export function buildNet(map: MapData, net: Net, land: Land): { routes: Route[]; decks: Deck[]; edges: Float32Array } {
  const grip = map.grip ?? ((): number => 1);
  const { ways, places } = net;
  const routes = ways.map((w) => sample(w, places[w.from], places[w.to], grip));
  const names = Object.keys(places);
  ways.forEach((w, i) => {
    routes[i].end = names.indexOf(w.to);
    ways.forEach((o, j) => {
      if (o.from === w.to) routes[i].next!.push(routes[j]);
      if (o.to === w.from) routes[i].prev!.push(routes[j]);
    });
  });
  // Bots brake in time for a bend, also when it is on the next road.
  for (const r of [...routes].sort((a, b) => b.s1 - a.s1)) {
    const n = r.samples.length - 1;
    for (const o of r.next!) r.samples[n].vmax = Math.min(r.samples[n].vmax, o.samples[0].vmax);
    for (let i = n - 1; i >= 0; i--) {
      const [p, q] = [r.samples[i], r.samples[i + 1]];
      // Braking takes longer on ice, and longer still downhill.
      const hold = Math.max(1.5, 8 * grip(p.x, p.z) + 12 * clamp((q.y - p.y) / r.step, -0.35, 0));
      p.vmax = Math.min(p.vmax, Math.sqrt(q.vmax ** 2 + 2 * hold * r.step));
    }
  }
  const decks = routes.flatMap((r): Deck[] => {
    // The bridge rests on the ground for four metres at each end. Otherwise there is a slot that wheels fall into.
    const samples = r.samples.filter((_, i) => [-2, 0, 2].some((k) => r.samples[i + k]?.deck));
    if (!samples.length) return [];
    const mid = samples[samples.length >> 1];
    return [{ samples, x: mid.x, z: mid.z, reach: Math.max(...samples.map((p) => Math.hypot(p.x - mid.x, p.z - mid.z))) + 14, piers: [] }];
  });
  const edges = shape(map, ways, routes, land);
  const { halfX, halfZ, nz, cell } = land.world;
  for (const d of decks) {
    for (let i = 3; i < d.samples.length - 3; i += 6) {
      for (const side of [-1, 1]) {
        const p = d.samples[i];
        const [x, z] = [p.x - p.tz * side * (p.half - 0.4), p.z + p.tx * side * (p.half - 0.4)];
        const k = Math.round((x + halfX) / cell) * (nz + 1) + Math.round((z + halfZ) / cell);
        // No leg stands on the road below.
        if (edges[k] > 2.2) d.piers.push({ x, z, low: land.heights[k] - 1.5, high: p.y - 0.8 });
      }
    }
  }
  return { routes, decks, edges };
}

/** Lays the roads into the land. */
function shape(map: MapData, ways: Way[], routes: Route[], { world, heights, masks, across }: Land): Float32Array {
  const { halfX, halfZ, nx, nz, cell } = world;
  const n = heights.length;
  // For every grid corner, the two nearest roads: how far from their edge it is, and how high they are there.
  const [e1, y1, bank1, e2, y2] = Array.from({ length: 5 }, () => new Float32Array(n));
  const [r1, r2] = [new Int16Array(n).fill(-1), new Int16Array(n).fill(-1)];
  e1.fill(24);
  e2.fill(24);
  /** The ground may not be higher than this, before the roads are laid. */
  const cap = new Float32Array(n).fill(1e6);
  /** The same, after the roads are laid. It keeps the space under a bridge free. */
  const under = new Float32Array(n).fill(1e6);
  const each = (p: Sample, reach: number, f: (k: number, dx: number, dz: number) => void): void => {
    for (let ix = Math.max(0, Math.ceil((p.x - reach + halfX) / cell)); ix <= Math.min(nx, Math.floor((p.x + reach + halfX) / cell)); ix++) {
      for (let iz = Math.max(0, Math.ceil((p.z - reach + halfZ) / cell)); iz <= Math.min(nz, Math.floor((p.z + reach + halfZ) / cell)); iz++) {
        f(ix * (nz + 1) + iz, ix * cell - halfX - p.x, iz * cell - halfZ - p.z);
      }
    }
  };
  routes.forEach((route, r) => {
    const { samples } = route;
    const { ledge } = ways[r];
    samples.forEach((p, i) => {
      const [before, after] = [samples[i - 1], samples[i + 1]];
      const free = (q: Sample | undefined): boolean => !!q && (!q.solid || !!q.deck);
      if (p.deck) {
        each(p, p.half + 3, (k, dx, dz) => {
          if (Math.abs(dx * p.tx + dz * p.tz) < 1.5) under[k] = Math.min(under[k], p.y - 1.4);
        });
        return;
      }
      const thin = ledge && p.d >= ledge[0] && p.d <= ledge[1];
      if (!p.solid || thin) {
        each(p, REACH, (k, dx, dz) => {
          const e = Math.hypot(dx, dz) - p.half;
          const drop = p.solid ? smoothstep(0.5, 5, e) * (1 - smoothstep(13, 20, e)) * 13 : (1 - smoothstep(3, 15, e)) * 12;
          if (drop > 0) cap[k] = Math.min(cap[k], p.y - drop);
        });
      }
      if (!p.solid) return;
      const rise = after && !free(after) ? (after.y - p.y) / route.step : before && !free(before) ? (p.y - before.y) / route.step : 0;
      each(p, REACH, (k, dx, dz) => {
        const along = dx * p.tx + dz * p.tz;
        // The road stops dead at a gap and at a bridge.
        if ((free(after) && along > 0.9) || (free(before) && along < -0.9)) return;
        // So does the end of a road, where the next one takes over.
        if ((!after && along > 1.5) || (!before && along < -1.5)) return;
        const e = Math.hypot(dx, dz) - p.half;
        const y = p.y + clamp(along, -1.5, 1.5) * rise;
        const wide = thin ? 1.6 : 5.5;
        const side = dx * -p.tz + dz * p.tx;
        if (r1[k] === r) {
          if (e < e1[k]) [e1[k], y1[k], bank1[k], across[k]] = [e, y, wide, Math.min(30, Math.abs(side))];
        } else if (e < e1[k]) {
          [e2[k], y2[k], r2[k]] = [e1[k], y1[k], r1[k]];
          [e1[k], y1[k], bank1[k], r1[k], across[k]] = [e, y, wide, r, Math.min(30, Math.abs(side))];
        } else if (e < e2[k]) {
          [e2[k], y2[k], r2[k]] = [e, y, r];
        }
      });
    });
  });
  for (let ix = 0; ix <= nx; ix++) {
    for (let iz = 0; iz <= nz; iz++) {
      const k = ix * (nz + 1) + iz;
      const [x, z] = [ix * cell - halfX, iz * cell - halfZ];
      let y = Math.min(map.land(x, z, Infinity), cap[k]);
      let road = 0;
      if (r1[k] >= 0) {
        const w1 = 1 / (Math.max(0, e1[k]) + 0.6) ** 4;
        const w2 = r2[k] >= 0 ? 1 / (Math.max(0, e2[k]) + 0.6) ** 4 : 0;
        const roadY = (y1[k] * w1 + y2[k] * w2) / (w1 + w2) + noise(x * 0.22, z * 0.22) * 0.05;
        y = lerp(y, roadY, 1 - smoothstep(0.5, bank1[k], e1[k]));
        road = 1 - smoothstep(-1, 1.4, e1[k]);
      }
      y = Math.min(y, under[k]);
      heights[k] = y;
      const [mud, green, wet] = map.ground({ x, z, y, road, river: Infinity, s: -1, branch: [] });
      masks[k * 4] = road;
      masks[k * 4 + 1] = mud;
      masks[k * 4 + 2] = clamp(green, 0, 1);
      masks[k * 4 + 3] = wet;
    }
  }
  return e1;
}

/** A bridge is a row of solid planks that share their ends, with a low rail on both sides. */
export function addDeckColliders(R: typeof RAPIER, world: RAPIER.World, decks: Deck[], groups: number): void {
  for (const { samples, piers } of decks) {
    for (const p of piers) world.createCollider(R.ColliderDesc.cylinder((p.high - p.low) / 2, 0.55).setTranslation(p.x, (p.low + p.high) / 2, p.z).setCollisionGroups(groups));
    for (let i = 1; i < samples.length; i++) {
      // From `a` to `b` across the road, and from `low` to `high` above it.
      const slab = (a: number, b: number, low: number, high: number): void => {
        const pts = [samples[i - 1], samples[i]].flatMap((p) => [a, b].flatMap((side) => [low, high].flatMap((up) => [p.x - p.tz * side, p.y + up, p.z + p.tx * side])));
        const hull = R.ColliderDesc.convexHull(new Float32Array(pts));
        if (hull) world.createCollider(hull.setFriction(0.5).setCollisionGroups(groups));
      };
      const w = samples[i].half + 0.6;
      slab(-w, w, -0.9, 0);
      slab(-w, -w + 0.4, 0, 0.9);
      slab(w - 0.4, w, 0, 0.9);
    }
  }
}
