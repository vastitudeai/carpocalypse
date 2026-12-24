import type RAPIER from '@dimforge/rapier3d-compat';
import { BOOST } from './boosts';
import { clamp } from './noise';
import { WATER_Y, type Track } from './track';
import { add, cross, dot, len, mul, norm, rotate, sub, v3, yawQ, type Q4, type V3 } from './vec';

export type VehicleKind = 'jeep' | 'bike' | 'buggy' | 'truck';
export const KINDS: VehicleKind[] = ['jeep', 'bike', 'buggy', 'truck'];

export interface Spec {
  mass: number;
  /** Half size of the solid body. */
  half: V3;
  /** Height of the middle of that box above the vehicle's origin. */
  boxY: number;
  wheelR: number;
  wheelX: number;
  front: number;
  rear: number;
  /** Height of the wheel centres when the vehicle stands still. */
  wheelY: number;
  travel: number;
  accel: number;
  vmax: number;
  grip: number;
  steer: number;
}

export const SPECS: Record<VehicleKind, Spec> = {
  jeep: { mass: 1400, half: v3(0.92, 0.5, 1.85), boxY: 0.32, wheelR: 0.55, wheelX: 0.98, front: 1.3, rear: -1.3, wheelY: -0.42, travel: 0.45, accel: 11.5, vmax: 33, grip: 1.5, steer: 0.55 },
  bike: { mass: 260, half: v3(0.24, 0.42, 0.8), boxY: 0.28, wheelR: 0.42, wheelX: 0.26, front: 0.8, rear: -0.74, wheelY: -0.3, travel: 0.42, accel: 13.5, vmax: 35.5, grip: 1.55, steer: 0.5 },
  buggy: { mass: 950, half: v3(0.85, 0.42, 1.8), boxY: 0.25, wheelR: 0.54, wheelX: 1.08, front: 1.55, rear: -1.35, wheelY: -0.34, travel: 0.55, accel: 12.6, vmax: 34, grip: 1.55, steer: 0.55 },
  truck: { mass: 2700, half: v3(1.1, 0.68, 2.45), boxY: 0.62, wheelR: 0.78, wheelX: 1.25, front: 1.62, rear: -1.62, wheelY: -0.42, travel: 0.55, accel: 10.4, vmax: 31.5, grip: 1.45, steer: 0.5 },
};

export interface Controls {
  throttle: number;
  brake: number;
  /** -1 is left and 1 is right. */
  steer: number;
  handbrake: boolean;
}

export const GRAVITY = 12;
/** Collision groups: the world, the vehicles, and the thrown riders. Riders pass through vehicles. */
export const G_WORLD = (0x0001 << 16) | 0xffff;
export const G_VEHICLE = (0x0002 << 16) | 0x0013;
/** The space around the wheels. It is solid to other vehicles only, so it never catches on the ground. */
const G_WHEELS = (0x0010 << 16) | 0x0012;
export const G_RAGDOLL = (0x0004 << 16) | 0x0001;
const G_WHEEL_RAY = (0x0008 << 16) | 0x0003;

export interface Wheel {
  local: V3;
  front: boolean;
  /** How far the wheel hangs below its mount, for drawing. */
  drop: number;
  spin: number;
  ground: boolean;
}

export class Vehicle {
  readonly spec: Spec;
  readonly body: RAPIER.RigidBody;
  readonly wheels: Wheel[] = [];
  steerAngle = 0;
  /** Speed along the nose. */
  speed = 0;
  grounded = 0;
  airTime = 0;
  /** How hard the last step's collision was, as a change of speed in m/s. */
  impact = 0;
  /** True when that collision came straight from below, with the vehicle the right way up. */
  cleanLanding = false;
  inWater = false;
  mud = 0;
  sliding = 0;
  /** False once a bike has thrown its rider. */
  crewed = true;
  /** A bot that is catching up gets a little more than 1, and one that is far ahead gets a little less. */
  boost = 1;
  /** Seconds of speed left from a boost strip. */
  nitro = 0;
  /** The top speed that the last strip allows, compared with normal. */
  nitroTop = 1;
  up = v3(0, 1, 0);
  fwd = v3(0, 0, 1);
  private expected = v3();

  constructor(
    private readonly R: typeof RAPIER,
    private readonly world: RAPIER.World,
    private readonly track: Track,
    readonly kind: VehicleKind,
    pos: V3,
    yaw: number,
  ) {
    const s = (this.spec = SPECS[kind]);
    this.body = world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(pos.x, pos.y, pos.z)
        .setRotation(yawQ(yaw))
        .setAngularDamping(kind === 'bike' ? 2.2 : 1.1)
        .setLinearDamping(0.02)
        .setCcdEnabled(true)
        .setCanSleep(false),
    );
    const w = s.half.x * 2;
    const h = s.half.y * 2;
    const l = s.half.z * 2;
    const m = s.mass / 12;
    world.createCollider(
      R.ColliderDesc.roundCuboid(s.half.x - 0.12, s.half.y - 0.12, s.half.z - 0.12, 0.12)
        .setTranslation(0, s.boxY, 0)
        .setFriction(0.25)
        .setRestitution(0.15)
        .setCollisionGroups(G_VEHICLE)
        .setMassProperties(
          s.mass,
          v3(0, kind === 'bike' ? 0 : -0.12, 0),
          v3(m * (h * h + l * l) * 1.3, m * (w * w + l * l) * 1.15, m * (w * w + h * h) * 1.9),
          { x: 0, y: 0, z: 0, w: 1 },
        ),
      this.body,
    );
    if (kind !== 'bike') {
      world.createCollider(
        R.ColliderDesc.cuboid(s.wheelX + 0.16, s.wheelR * 0.72, (s.front - s.rear) / 2 + s.wheelR * 0.85)
          .setTranslation(0, s.wheelY + 0.1, (s.front + s.rear) / 2)
          .setDensity(0)
          .setFriction(0.2)
          .setRestitution(0.15)
          .setCollisionGroups(G_WHEELS),
        this.body,
      );
    }
    for (const front of [true, false]) {
      for (const side of [1, -1]) {
        this.wheels.push({ local: v3(side * s.wheelX, s.wheelY, front ? s.front : s.rear), front, drop: 0, spin: 0, ground: false });
      }
    }
  }

  get pos(): V3 {
    return this.body.translation();
  }

  get rot(): Q4 {
    return this.body.rotation();
  }

  place(pos: V3, yaw: number, speed: number): void {
    this.body.setTranslation(pos, true);
    this.body.setRotation(yawQ(yaw), true);
    this.body.setLinvel(v3(Math.sin(yaw) * speed, 0, Math.cos(yaw) * speed), true);
    this.body.setAngvel(v3(), true);
    this.expected = this.body.linvel();
    this.steerAngle = 0;
    this.airTime = 0;
    this.nitro = 0;
    this.impact = 0;
    this.crewed = true;
  }

  /** Runs before the physics step and turns the controls into forces. */
  step(dt: number, c: Controls): void {
    const { spec, body, R } = this;
    const s = spec;
    const pos = body.translation();
    const q = body.rotation();
    const vel = body.linvel();
    const ang = body.angvel();
    const up = (this.up = rotate(q, v3(0, 1, 0)));
    const fwd = (this.fwd = rotate(q, v3(0, 0, 1)));
    const left = rotate(q, v3(1, 0, 0));
    this.speed = dot(vel, fwd);
    const bike = this.kind === 'bike';
    const ctl: Controls = this.crewed ? c : { throttle: 0, brake: 0, steer: 0, handbrake: false };

    // Less steering at speed, so that a tap on a keyboard does not spin the vehicle round.
    const maxSteer = s.steer / (1 + (Math.abs(this.speed) / 17) ** 1.6);
    const target = -ctl.steer * maxSteer;
    this.steerAngle += clamp(target - this.steerAngle, -3.2 * dt, 3.2 * dt);

    const depth = WATER_Y - (pos.y + s.wheelY - s.wheelR);
    this.inWater = depth > 0.15 && this.track.heightAt(pos.x, pos.z) < WATER_Y;
    const deck = this.track.deckAt(pos.x, pos.y, pos.z) !== null;
    const road = deck ? 1 : this.track.maskAt(pos.x, pos.z, 0);
    this.mud = deck ? 0 : this.track.maskAt(pos.x, pos.z, 1);
    const hold = this.track.map.grip?.(pos.x, pos.z) ?? 1;
    const gripMul = (1 - this.mud * 0.24 - (this.inWater ? 0.12 : 0)) * hold;

    const perWheel = s.mass / 4;
    const k = perWheel * 105;
    const damp = perWheel * 2 * 0.5 * Math.sqrt(105);
    const full = s.travel + s.wheelR;
    const sag = GRAVITY / 105;
    this.nitro = Math.max(0, this.nitro - dt);
    this.grounded = 0;
    this.sliding = 0;
    let normal = v3();

    for (const w of this.wheels) {
      const mount = add(pos, rotate(q, v3(w.local.x, w.local.y + s.travel - sag, w.local.z)));
      const hit = this.world.castRayAndGetNormal(
        new R.Ray(mount, mul(up, -1)), full, true, undefined, G_WHEEL_RAY, undefined, body,
      );
      w.ground = false;
      if (!hit || dot(hit.normal, up) < 0.2) {
        w.drop += (s.travel - w.drop) * Math.min(1, dt * 10);
        w.spin += (this.speed / s.wheelR) * dt;
        continue;
      }
      const dist = hit.timeOfImpact;
      w.drop = Math.max(0, dist - s.wheelR);
      w.ground = true;
      this.grounded++;
      const n = hit.normal;
      normal = add(normal, n);
      const contact = add(mount, mul(up, -dist));
      const arm = sub(contact, pos);
      const pv = add(vel, cross(ang, arm));
      const load = clamp(k * (full - dist) - damp * dot(pv, up), 0, perWheel * 75);
      body.applyImpulseAtPoint(mul(up, load * dt), contact, true);

      const a = w.front ? this.steerAngle : 0;
      let f = add(mul(fwd, Math.cos(a)), mul(left, Math.sin(a)));
      f = norm(sub(f, mul(n, dot(f, n))));
      const side = cross(n, f);
      const vf = dot(pv, f);
      const vs = dot(pv, side);
      w.spin += (vf / s.wheelR) * dt;

      let mu = s.grip * gripMul;
      if (ctl.handbrake && !w.front) mu *= 0.45;
      const limit = mu * Math.max(load, perWheel * 4) * dt;
      const top = s.vmax * this.boost * (1 - this.mud * 0.12);
      let drive = 0;
      if (ctl.throttle > 0) {
        drive = ctl.throttle * s.accel * this.boost * Math.max(0, 1 - Math.max(0, vf / top) ** 3);
      }
      if (this.nitro > 0 && vf > 0) drive += BOOST.push * clamp((s.vmax * this.nitroTop - vf) / 4, 0, 1);
      if (ctl.brake > 0) drive -= vf > 0.8 ? ctl.brake * 15 : ctl.brake * 7 * Math.max(0, 1 + vf / 9);
      if (ctl.throttle === 0 && ctl.brake === 0) drive -= clamp(vf * 0.5, -1.6, 1.6);
      drive -= clamp(vf, -1, 1) * (0.25 + (1 - road) * 2.2 + this.mud * 0.7);
      let jf = drive * perWheel * dt;
      let js = -vs * perWheel * 0.42;
      const total = Math.hypot(jf, js);
      if (total > limit) {
        // Keep most of the drive when the tyres let go, so that a slide feels lively instead of dead.
        js *= limit / total;
        jf *= Math.max(limit / total, 0.6);
        this.sliding = Math.max(this.sliding, clamp(Math.abs(vs) / 5, 0, 1));
      }
      // Pushing sideways nearer the centre of mass stops the vehicle rolling over in every bend.
      const at = add(contact, mul(up, -dot(arm, up) * 0.9));
      body.applyImpulseAtPoint(add(mul(f, jf), mul(side, js)), at, true);
    }

    this.airTime = this.grounded ? 0 : this.airTime + dt;
    const av = body.angvel();
    if (this.crewed) {
      if (bike) {
        // The rider keeps the bike upright.
        const want = this.grounded ? norm(add(norm(normal), v3(0, 0.6, 0))) : v3(0, 1, 0);
        const err = cross(up, want);
        const roll = dot(err, fwd);
        const rollRate = dot(av, fwd);
        const pitch = dot(err, left);
        const pitchRate = dot(av, left);
        let dw = mul(fwd, clamp(roll * 90 - rollRate * 14, -60, 60) * dt);
        if (!this.grounded) {
          const lean = (ctl.brake - ctl.throttle * 0.15) * 2.4;
          dw = add(dw, mul(left, (pitch * 7 - pitchRate * 3 - lean) * dt));
        } else {
          dw = add(dw, mul(left, clamp(pitch * 14 - pitchRate * 3, -20, 20) * dt));
        }
        body.setAngvel(add(body.angvel(), dw), true);
      } else if (!this.grounded && this.airTime > 0.12) {
        // In the air a car slowly levels itself, and the steering turns it a little.
        const dir = norm(v3(fwd.x, clamp(vel.y / 60, -0.25, 0.1), fwd.z));
        const err = add(cross(up, v3(0, 1, 0)), mul(cross(fwd, dir), 0.8));
        body.setAngvel(add(av, mul(sub(mul(err, 3.2), mul(av, 0.9)), dt)), true);
      }
      if (this.grounded >= 2) {
        // A gentle push towards the turn that the driver asked for.
        const wanted = clamp((this.speed * Math.tan(this.steerAngle)) / (s.front - s.rear), -2.2, 2.2);
        const yawRate = dot(body.angvel(), up);
        body.setAngvel(add(body.angvel(), mul(up, (wanted - yawRate) * Math.min(1, dt * (ctl.handbrake ? 1.5 : 5) * hold))), true);
      }
    }
    if (this.inWater) {
      const drag = clamp(depth, 0, 1.6) * 0.42 * dt;
      const v = body.linvel();
      body.setLinvel(v3(v.x * (1 - drag), v.y * (1 - drag * 0.6), v.z * (1 - drag)), true);
    }
    this.expected = body.linvel();
  }

  /** Runs after the physics step. Whatever speed changed beyond our own forces came from hitting something. */
  after(dt: number): void {
    const v = this.body.linvel();
    const hit = sub(v, v3(this.expected.x, this.expected.y - GRAVITY * dt, this.expected.z));
    this.impact = len(hit);
    this.cleanLanding = this.up.y > 0.75 && hit.y > this.impact * 0.75;
  }
}
