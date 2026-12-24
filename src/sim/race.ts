import RAPIER from '@dimforge/rapier3d-compat';
import { lerp, rng } from './noise';
import { Bots } from './bots';
import { BOOST, buildBoosts, onBoost, type Boost } from './boosts';
import { addCliffColliders, buildCliffs } from './cliffs';
import { addDeckColliders } from './course';
import { addLandmarkColliders, addPropColliders, buildProps, shapeOf, type Prop } from './props';
import { Ragdoll } from './ragdoll';
import { Track, WATER_Y, type Route, type Sample } from './track';
import { add, len, mul, qmul, sub, v3, type Q4, type V3 } from './vec';
import { G_WORLD, GRAVITY, KINDS, Vehicle, type Controls, type VehicleKind } from './vehicle';

export const DT = 1 / 60;
export const RACERS = 20;
export const LAPS = 3;
const COUNTDOWN = 3.5;

export type RaceEvent =
  | { type: 'impact'; id: number; at: V3; force: number; landing: boolean }
  | { type: 'splash'; id: number; at: V3; force: number }
  | { type: 'thrown'; id: number }
  | { type: 'reset'; id: number }
  | { type: 'boost'; id: number }
  | { type: 'fence'; prop: number; vel: V3 };

/** Where a vehicle is and what its driver is doing. This is what travels between computers. */
export interface Moving {
  pos: V3;
  rot: Q4;
  vel: V3;
  ang: V3;
  controls: Controls;
  /** The rider is off the bike. */
  thrown: boolean;
}

export interface Racer {
  id: number;
  /** A person's controls are set from outside. A bot drives itself. */
  bot: boolean;
  /** Another computer drives this one. It is simulated here too, and `follow` keeps it in the right place. */
  remote: boolean;
  /** The distance and the turn that are still left to make up. */
  behind: { pos: V3; turn: V3 } | null;
  colour: number;
  vehicle: Vehicle;
  controls: Controls;
  /** Position on the lap, 0 to track length. */
  s: number;
  /** Total distance raced from the start line. It is negative on the grid. */
  progress: number;
  route: Route;
  offTrack: number;
  ragdoll: Ragdoll | null;
  finishedAt: number | null;
  place: number;
  wet: boolean;
  /** Time spent stuck, upside down or far from the road. */
  trouble: number;
  /** How close to the limit a bot drives. */
  skill: number;
  lane: number;
  branchPick: number[];
  /** The recent top speed, which fades. It is the speed that a rider flies off at. */
  best: number;
  /** The furthest distance raced since the last reset, and when that was. */
  far: number;
  farAt: number;
}

let ready: Promise<void> | null = null;
export const initPhysics = (): Promise<void> => (ready ??= RAPIER.init());

/** One whole race. It has no browser code, so the same class can run on a server. */
export class Race {
  readonly world: RAPIER.World;
  readonly racers: Racer[] = [];
  readonly props: Prop[];
  readonly boosts: Boost[];
  readonly broken = new Set<number>();
  time = -COUNTDOWN;
  events: RaceEvent[] = [];
  /** False when a server decides the places and the finish. */
  judge = true;
  private readonly rand: () => number;
  private readonly fences: number[];
  private readonly bots: Bots;
  private order: Racer[] = [];

  constructor(
    readonly track: Track,
    /** The vehicle that each person picked. Bots fill the rest of the grid. */
    people: VehicleKind[],
    seed = 1,
    readonly laps = LAPS,
    count = RACERS,
  ) {
    this.rand = rng(seed);
    this.bots = new Bots(this, this.rand);
    this.world = new RAPIER.World(v3(0, -GRAVITY, 0));
    this.world.timestep = DT;
    const { halfX, halfZ, nx, nz } = track.world;
    this.world.createCollider(
      RAPIER.ColliderDesc.heightfield(nz, nx, track.heights, v3(halfX * 2, 1, halfZ * 2))
        .setFriction(0.5)
        .setCollisionGroups(G_WORLD),
    );
    for (const [x, z, hx, hz] of [[2 - halfX, 0, 1, halfZ], [halfX - 2, 0, 1, halfZ], [0, 2 - halfZ, halfX, 1], [0, halfZ - 2, halfX, 1]]) {
      this.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, track.net ? 900 : 200, hz).setTranslation(x, 0, z).setCollisionGroups(G_WORLD));
    }
    this.props = buildProps(track);
    this.boosts = buildBoosts(track);
    addPropColliders(RAPIER, this.world, track, this.props, G_WORLD);
    addLandmarkColliders(RAPIER, this.world, track, G_WORLD);
    addDeckColliders(RAPIER, this.world, track.decks, G_WORLD);
    addCliffColliders(RAPIER, this.world, buildCliffs(track), G_WORLD);
    this.fences = this.props.flatMap((p, i) => (shapeOf(track, p.kind).solid === 'breaks' ? [i] : []));

    // People start in the middle of the grid, so there is somebody to chase and somebody behind.
    const slots = Array.from({ length: count }, (_, i) => i);
    const mid = Math.floor(count * 0.6);
    for (let id = 0; id < count; id++) {
      const person = id < people.length;
      const slot = person ? slots.splice(Math.min(mid - id, slots.length - 1), 1)[0] : slots.shift()!;
      const kind = person ? people[id] : KINDS[Math.floor(this.rand() * 4)];
      const row = Math.floor(slot / 4);
      const lane = ((slot % 4) - 1.5) * 4;
      const s = (track.startS - 5 - row * 7.5 + track.length) % track.length;
      const p = track.sampleAt(track.main, s);
      const at = this.roadPoint(p, lane, 1.1);
      const vehicle = new Vehicle(RAPIER, this.world, track, kind, at, Math.atan2(p.tx, p.tz));
      this.racers.push({
        id, bot: !person, remote: false, behind: null, colour: person || people.length > 9 ? id : people.length + ((id - people.length) % (10 - people.length)), vehicle, controls: { throttle: 0, brake: 0, steer: 0, handbrake: false },
        s, progress: -5 - row * 7.5, route: track.main, offTrack: 0, ragdoll: null, finishedAt: null, place: slot + 1,
        wet: false, trouble: 0, skill: 0.9 + this.rand() * 0.13, lane: lane * 0.9, branchPick: [], best: 0, far: -Infinity, farAt: 0,
      });
    }
    for (const r of this.racers) this.bots.pickBranches(r);
    this.order = [...this.racers].sort((a, b) => a.place - b.place);
  }

  private roadPoint(p: Sample, lane: number, lift: number): V3 {
    const x = p.x - p.tz * lane;
    const z = p.z + p.tx * lane;
    return v3(x, this.track.roadY(p, x, z) + lift, z);
  }

  private throwRider(r: Racer): void {
    if (r.ragdoll || r.vehicle.kind !== 'bike') return;
    const v = r.vehicle;
    // The rider keeps going at the speed the bike had, and pops up a bit, because that is funnier.
    const vel = add(mul(v.fwd, Math.min(30, Math.max(6, r.best))), v3(0, 5.5, 0));
    r.ragdoll = new Ragdoll(RAPIER, this.world, add(v.pos, v3(0, 0.15, 0)), v.rot, vel, this.time * 60 + r.id);
    v.crewed = false;
    this.events.push({ type: 'thrown', id: r.id });
  }

  /** Puts a racer back on the road just behind where they left it. */
  reset(r: Racer): void {
    r.ragdoll?.remove();
    r.ragdoll = null;
    const { track } = this;
    let route = r.route;
    let s = r.s - 6;
    if (!track.net && route !== track.main && s <= route.s0) route = track.main;
    let p = track.net ? track.ahead(route, r.s, -6, r.branchPick) : track.sampleAt(route, s);
    if (!p.solid && track.net) {
      let d = 0;
      while (!p.solid) p = track.ahead(route, r.s, (d += 2), r.branchPick);
      p = track.ahead(route, r.s, d + 14, r.branchPick);
    } else if (!p.solid) {
      // They fell into a jump, so put them down safely on the far side of it.
      while (!p.solid) p = track.sampleAt(route, (s += 2));
      p = track.sampleAt(route, s + 14);
    }
    // Look for a lane with nobody in it.
    let at = this.roadPoint(p, 0, 1.2);
    for (const lane of [0, 4, -4, 6.5, -6.5, 2, -2]) {
      at = this.roadPoint(p, lane, 1.2);
      if (this.racers.every((o) => o === r || len(add(o.vehicle.pos, mul(at, -1))) > 4.2)) break;
    }
    r.vehicle.place(at, Math.atan2(p.tx, p.tz), 9);
    r.trouble = 0;
    r.offTrack = 0;
    r.far = -Infinity;
    this.events.push({ type: 'reset', id: r.id });
  }

  /** Brings a remote vehicle to where its own computer says it is. `age` is how old that news is, in seconds. */
  follow(r: Racer, m: Moving, age: number, jump = false): void {
    const { body } = r.vehicle;
    if (m.thrown && !r.ragdoll) this.throwRider(r);
    if (!m.thrown && r.ragdoll) {
      r.ragdoll.remove();
      r.ragdoll = null;
      r.vehicle.crewed = true;
    }
    Object.assign(r.controls, m.controls);
    // It has moved on since the message was sent.
    const pos = sub(add(m.pos, mul(m.vel, age)), body.translation());
    const q = body.rotation();
    let d = qmul(m.rot, { x: -q.x, y: -q.y, z: -q.z, w: q.w });
    if (d.w < 0) d = { x: -d.x, y: -d.y, z: -d.z, w: -d.w };
    const turn = add(mul(v3(d.x, d.y, d.z), 2), mul(m.ang, age));
    if (jump || len(pos) > 5 || d.w < 0.8) {
      body.setTranslation(m.pos, true);
      body.setRotation(m.rot, true);
      body.setLinvel(m.vel, true);
      body.setAngvel(m.ang, true);
      r.behind = null;
      return;
    }
    // The speed changes at once, and the distance is made up over the next few steps, so that nothing jumps.
    const mix = (a: V3, b: V3): V3 => add(mul(a, 0.5), mul(b, 0.5));
    body.setLinvel(mix(body.linvel(), m.vel), true);
    body.setAngvel(mix(body.angvel(), m.ang), true);
    r.behind = { pos, turn };
  }

  private catchUp(r: Racer): void {
    const { behind } = r;
    if (!behind) return;
    const { body } = r.vehicle;
    const part = 0.14;
    body.setTranslation(add(body.translation(), mul(behind.pos, part)), true);
    const t = mul(behind.turn, part / 2);
    const q = qmul({ x: t.x, y: t.y, z: t.z, w: 1 }, body.rotation());
    const l = Math.hypot(q.x, q.y, q.z, q.w);
    body.setRotation({ x: q.x / l, y: q.y / l, z: q.z / l, w: q.w / l }, true);
    behind.pos = mul(behind.pos, 1 - part);
    behind.turn = mul(behind.turn, 1 - part);
  }

  step(): void {
    const { track } = this;
    this.time += DT;
    const go = this.time >= 0;
    this.bots.help();
    for (const r of this.racers) {
      const v = r.vehicle;
      if (r.remote) this.catchUp(r);
      else if (r.bot || r.finishedAt !== null) this.bots.drive(r);
      if (!go) {
        r.controls.throttle = 0;
        r.controls.brake = 0;
        r.controls.steer = 0;
      }
      if (r.finishedAt !== null && !r.remote) r.controls.throttle *= 0.55;
      if (track.net && r.finishedAt !== null && !r.remote && r.s > track.length - 14 - r.place * 7) {
        // The road ends behind the finish, so they stop there, one behind the other.
        Object.assign(r.controls, { throttle: 0, brake: v.speed > 1.5 ? 1 : 0, handbrake: true });
      }
      v.step(DT, go ? r.controls : { ...r.controls, handbrake: false });
      r.ragdoll?.step(DT);
    }
    this.world.step();
    for (const r of this.racers) {
      const v = r.vehicle;
      v.after(DT);
      const pos = v.pos;
      if (v.impact > 2.2) this.events.push({ type: 'impact', id: r.id, at: pos, force: v.impact, landing: v.cleanLanding });
      if (!r.remote && v.crewed && v.kind === 'bike' && this.time > 1 && (v.impact > (v.cleanLanding ? 16 : 8) || v.up.y < 0.25)) this.throwRider(r);
      r.best = Math.max(r.best * 0.96, len(v.body.linvel()));
      if (v.inWater && !r.wet) this.events.push({ type: 'splash', id: r.id, at: v3(pos.x, WATER_Y, pos.z), force: r.best });
      r.wet = v.inWater;
      const strip = v.crewed && v.grounded ? this.boosts.find((b) => onBoost(b, pos.x, pos.z, v.fwd.x, v.fwd.z)) : undefined;
      if (strip) {
        if (v.nitro < BOOST.seconds / 2) this.events.push({ type: 'boost', id: r.id });
        v.nitro = BOOST.seconds;
        // A bike is light and fast already, so it gets less. Otherwise it flies past the landings.
        v.nitroTop = 1 + (strip.top - 1) * (v.kind === 'bike' ? BOOST.bike : 1);
      }

      const near = track.net ? track.locateOn(pos.x, pos.y, pos.z, r.s, r.route, 60, r.bot ? r.branchPick : undefined) : track.locate(pos.x, pos.y, pos.z, r.s);
      if (!r.ragdoll) {
        let ds = near.p.s - r.s;
        if (!track.net && ds > track.length / 2) ds -= track.length;
        if (!track.net && ds < -track.length / 2) ds += track.length;
        const lap = Math.floor(r.progress / track.length);
        r.progress += ds;
        r.s = near.p.s;
        r.route = near.route;
        if (Math.floor(r.progress / track.length) > lap) this.bots.pickBranches(r);
        if (this.judge && r.finishedAt === null && r.progress >= track.distance(this.laps)) r.finishedAt = this.time;
      }
      r.offTrack = near.dist - near.p.half;

      if (r.progress > r.far + 1) {
        r.far = r.progress;
        r.farAt = this.time;
      }

      if (go && !r.remote) {
        // A bot can also be stuck while it moves, by driving forwards and backwards in the same place.
        if (r.bot && !r.ragdoll && this.time - Math.max(0, r.farAt) > 9) r.trouble = 99;
        const upsideDown = v.up.y < 0.3 && len(v.body.linvel()) < 4;
        // A one-way map has a drop beside most splits. Nobody drives out of it, so they are put back sooner.
        const fallen = !!track.net && r.offTrack > -1 && pos.y < near.p.y - 5.5;
        const lost = r.offTrack > 26 || fallen || pos.y < near.p.y - 14;
        // A person counts as stuck only beside the road, with a pedal down and nothing happening.
        const trying = r.controls.throttle > 0.3 || r.controls.brake > 0.3;
        const stuck = this.time > 2 && (r.bot ? Math.abs(v.speed) < 1.5 : r.offTrack > 1 && trying && len(v.body.linvel()) < 1);
        r.trouble = upsideDown || lost || stuck || r.trouble > 9 ? r.trouble + DT : r.bot && r.trouble > 1.1 && r.trouble < 2.3 ? r.trouble + DT : 0;
        // Whoever has stopped behind the finish may stay there.
        if (track.net && r.finishedAt !== null) r.trouble = 0;
        if (r.ragdoll ? r.ragdoll.age > (r.bot ? 3.5 : 3) : r.trouble > (fallen ? 1.3 : r.bot ? 3.2 : 2.4)) this.reset(r);
      }
      for (const i of this.fences) {
        const f = this.props[i];
        if (Math.abs(f.x - pos.x) > 3 || Math.abs(f.z - pos.z) > 3 || this.broken.has(i)) continue;
        // On a bridge, the posts of the road below are out of reach.
        if (track.decks.length && Math.abs(f.y - pos.y) > 3) continue;
        const reach = v.spec.half.x + 0.5;
        const dx = f.x - pos.x;
        const dz = f.z - pos.z;
        const along = dx * v.fwd.x + dz * v.fwd.z;
        const side = dx * -v.fwd.z + dz * v.fwd.x;
        if (Math.abs(along) < v.spec.half.z + 0.6 && Math.abs(side) < reach) {
          this.broken.add(i);
          this.events.push({ type: 'fence', prop: i, vel: v.body.linvel() });
          const lv = v.body.linvel();
          const keep = lerp(0.97, 0.992, Math.min(1, v.spec.mass / 2500));
          v.body.setLinvel(v3(lv.x * keep, lv.y, lv.z * keep), true);
        }
      }
    }
    if (!this.judge) {
      this.order.sort((a, b) => a.place - b.place);
      return;
    }
    this.order.sort((a, b) =>
      a.finishedAt !== null || b.finishedAt !== null
        ? (a.finishedAt ?? Infinity) - (b.finishedAt ?? Infinity)
        : b.progress - a.progress,
    );
    this.order.forEach((r, i) => (r.place = i + 1));
  }

  get standings(): readonly Racer[] {
    return this.order;
  }

  dispose(): void {
    this.world.free();
  }
}
