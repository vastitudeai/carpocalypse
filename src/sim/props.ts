import type RAPIER from '@dimforge/rapier3d-compat';
import { buildCliffs, underCliff } from './cliffs';
import type { Way } from './maps/map';
import { rng } from './noise';
import type { Track } from './track';

/** The kinds that every map can use. A map can add its own in `shapes`. */
export type PropKind = 'tree' | 'pine' | 'rock' | 'cactus' | 'bush' | 'fence' | (string & {});

/** How a kind of scenery behaves when something hits it. Sizes are in metres, for a scale of 1. */
export type PropShape =
  /** The boulder that `rockPoints` makes. */
  | { solid: 'boulder' }
  /** An upright cylinder that stands on the ground, such as a trunk. */
  | { solid: 'trunk'; radius: number; half: number; lift: number }
  /** It flies to pieces. */
  | { solid: 'breaks' }
  /** Vehicles drive through it. */
  | { solid: 'no' };

const SHAPES: Record<string, PropShape> = {
  rock: { solid: 'boulder' },
  tree: { solid: 'trunk', radius: 0.36, half: 2.6, lift: 2.4 },
  pine: { solid: 'trunk', radius: 0.36, half: 2.6, lift: 2.4 },
  cactus: { solid: 'trunk', radius: 0.34, half: 1.3, lift: 1.3 },
  bush: { solid: 'no' },
  fence: { solid: 'breaks' },
};
export const shapeOf = (track: Track, kind: PropKind): PropShape => track.map.shapes?.[kind] ?? SHAPES[kind] ?? { solid: 'no' };

export interface Prop {
  kind: PropKind;
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  variant: number;
}

export const ROCK_VARIANTS = 6;

/** Points of a chunky boulder of about 1 m radius. The picture and the collider are both built from these. */
export function rockPoints(variant: number): Float32Array {
  const r = rng(900 + variant);
  const n = 26;
  const out = new Float32Array(n * 3);
  const sx = 0.85 + r() * 0.4;
  const sy = 0.6 + r() * 0.35;
  const sz = 0.85 + r() * 0.4;
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const a = i * 2.39996;
    const q = Math.sqrt(1 - y * y);
    const v = [Math.cos(a) * q, y, Math.sin(a) * q];
    // Pushing the sphere towards a cube gives flat, blocky faces.
    const p = Math.pow(v.reduce((s, c) => s + Math.abs(c) ** 4, 0), -0.25) * (0.88 + r() * 0.16);
    out[i * 3] = v[0] * p * sx;
    out[i * 3 + 1] = v[1] * p * sy;
    out[i * 3 + 2] = v[2] * p * sz;
  }
  return out;
}

const made = new WeakMap<Track, Prop[]>();

/** Places the scenery. It is seeded, so every machine gets the same trees in the same places. */
export function buildProps(track: Track): Prop[] {
  let list = made.get(track);
  // It takes a while, and a server runs many races on one track, so it is done once.
  if (!list) made.set(track, (list = work(track)));
  return list;
}

function work(track: Track): Prop[] {
  const r = rng(77);
  const out: Prop[] = [];
  const cliffs = buildCliffs(track);
  const roads = [track.main, ...track.branches].flatMap((b) => b.samples.map((p) => ({ p, gap: !p.solid })));
  const roadDist = (x: number, z: number): number => {
    if (track.net) return track.edgeAt(x, z);
    let d = Infinity;
    for (const { p, gap } of roads) d = Math.min(d, Math.hypot(p.x - x, p.z - z) - p.half - (gap ? 6 : 0));
    return d;
  };
  const slope = (x: number, z: number): number =>
    Math.max(
      Math.abs(track.heightAt(x + 2, z) - track.heightAt(x - 2, z)),
      Math.abs(track.heightAt(x, z + 2) - track.heightAt(x, z - 2)),
    ) / 4;
  const add = (kind: PropKind, x: number, z: number, scale: number, sink = 0): void => {
    out.push({
      kind, x, z, y: track.heightAt(x, z) - sink, yaw: r() * Math.PI * 2, scale, variant: Math.floor(r() * ROCK_VARIANTS),
    });
  };
  track.map.scatter({
    track, r, roadDist, slope, add,
    covered: (x, z) => cliffs.some((c) => underCliff(c, x, z, 1)),
    put: (kind, x, z, yaw, scale = 1) => out.push({ kind, x, z, y: track.heightAt(x, z), yaw, scale, variant: 0 }),
  });
  return out;
}

export interface Landmark { x: number; y: number; z: number; yaw: number }
/** An arch over a road, in the colour of its posts. It shows where the road goes from a split. */
export interface Gate extends Landmark { half: number; mark: Way['mark'] }

/** The built things beside the track. The picture and the colliders both read their places from here. */
export function landmarks(track: Track): { arch: Landmark & { half: number }; signs: Landmark[]; poles: Landmark[]; gates: Gate[] } {
  const p = track.sampleAt(track.main, track.startS);
  const arch = { x: p.x, y: track.heightAt(p.x, p.z), z: p.z, yaw: Math.atan2(p.tx, p.tz), half: p.half + 1.6 };
  const signs: Landmark[] = [];
  const poles: Landmark[] = [];
  if (track.net) return { arch, signs, poles, gates: gates(track) };
  for (const b of track.branches) {
    const lip = b.samples.findIndex((q) => !q.solid) - 1;
    // A branch without a jump needs no flags.
    for (const i of lip < 0 ? [] : [lip, lip - 6]) {
      for (const side of [-1, 1]) {
        const q = b.samples[i];
        const x = q.x - q.tz * side * (q.half + 1.2);
        const z = q.z + q.tx * side * (q.half + 1.2);
        poles.push({ x, z, y: track.heightAt(x, z), yaw: 0 });
      }
    }
    // The arrow board stands where the two roads have moved far enough apart to leave room for it.
    for (const q of b.samples) {
      const m = track.sampleAt(track.main, q.s);
      if (Math.hypot(q.x - m.x, q.z - m.z) < q.half + m.half + 9) continue;
      const x = (q.x + m.x) / 2;
      const z = (q.z + m.z) / 2;
      signs.push({ x, z, y: track.heightAt(x, z), yaw: Math.atan2(q.tx, q.tz) });
      break;
    }
  }
  return { arch, signs, poles, gates: [] };
}

function gates(track: Track): Gate[] {
  const out: Gate[] = [];
  track.routes.forEach((r, i) => {
    const { mark, from } = track.net!.ways[i];
    const last = r.name === 'finish';
    // Only a road that somebody can choose needs one, and the finish.
    if (!last && (mark === 'none' || track.net!.ways.filter((w) => w.from === from).length < 2)) return;
    // It stands at the first place where neither of its feet is on another road.
    const p = last ? r.samples[0] : r.samples.find((q) => q.d > 14 && q.d < 130 && q.solid && !q.deck
      && [-1, 1].every((side) => track.edgeAt(q.x - q.tz * side * (q.half + 1.6), q.z + q.tx * side * (q.half + 1.6)) > 1.1));
    if (p) out.push({ x: p.x, y: p.y, z: p.z, yaw: Math.atan2(p.tx, p.tz), half: p.half + 1.6, mark });
  });
  return out;
}

export function addLandmarkColliders(R: typeof RAPIER, world: RAPIER.World, track: Track, groups: number): void {
  const { arch: first, signs, poles, gates: over } = landmarks(track);
  const turn = (a: number): { x: number; y: number; z: number; w: number } => ({ x: 0, y: Math.sin(a / 2), z: 0, w: Math.cos(a / 2) });
  for (const arch of [first, ...over]) for (const side of [-1, 1]) {
    world.createCollider(R.ColliderDesc.cuboid(0.45, 3.6, 0.45)
      .setTranslation(arch.x + Math.cos(arch.yaw) * arch.half * side, arch.y + 3.2, arch.z - Math.sin(arch.yaw) * arch.half * side)
      .setRotation(turn(arch.yaw)).setCollisionGroups(groups));
  }
  for (const s of signs) {
    world.createCollider(R.ColliderDesc.cuboid(2.2, 1.7, 0.12).setTranslation(s.x, s.y + 1.5, s.z).setRotation(turn(s.yaw)).setCollisionGroups(groups));
  }
  for (const p of poles) {
    world.createCollider(R.ColliderDesc.cylinder(1.6, 0.07).setTranslation(p.x, p.y + 1.6, p.z).setCollisionGroups(groups));
  }
}

/** Everything that looks solid is solid. Bushes can be driven through, and fences break. */
export function addPropColliders(R: typeof RAPIER, world: RAPIER.World, track: Track, props: Prop[], groups: number): void {
  const hulls = Array.from({ length: ROCK_VARIANTS }, (_, i) => rockPoints(i));
  for (const p of props) {
    let desc: RAPIER.ColliderDesc | null = null;
    let lift = 0;
    const shape = shapeOf(track, p.kind);
    if (shape.solid === 'boulder') {
      desc = R.ColliderDesc.convexHull(hulls[p.variant].map((v) => v * p.scale));
    } else if (shape.solid === 'trunk') {
      lift = shape.lift * p.scale;
      desc = R.ColliderDesc.cylinder(shape.half * p.scale, shape.radius * p.scale);
    }
    if (!desc) continue;
    desc
      .setTranslation(p.x, p.y + lift, p.z)
      .setRotation({ x: 0, y: Math.sin(p.yaw / 2), z: 0, w: Math.cos(p.yaw / 2) })
      .setFriction(0.4)
      .setCollisionGroups(groups);
    world.createCollider(desc);
  }
}
