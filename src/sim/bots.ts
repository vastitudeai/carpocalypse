import { clamp } from './noise';
import type { Race, Racer } from './race';
import type { Sample } from './track';

/** Drives everybody who has no person at the wheel. */
export class Bots {
  constructor(private readonly race: Race, private readonly rand: () => number) {}

  pickBranches(r: Racer): void {
    const heavy = r.vehicle.kind === 'truck' ? 0.3 : 0.55;
    const { net } = this.race.track;
    if (net) {
      // For every place, the number of the road to take from there.
      r.branchPick = Object.keys(net.places).map((name) => {
        const out = net.ways.filter((w) => w.from === name);
        const like = out.map((w) => (w.pull ?? 1) * (w.mark === 'cut' && r.vehicle.kind === 'truck' ? 0.6 : 1));
        let pick = this.rand() * like.reduce((a, b) => a + b, 0);
        return Math.max(0, like.findIndex((l) => (pick -= l) < 0));
      });
      return;
    }
    r.branchPick = this.race.track.branches.map(() => (this.rand() < heavy ? 1 : 0));
  }

  /** The point on the road that a bot aims for. */
  private aim(r: Racer, s: number): Sample {
    const { track } = this.race;
    if (track.net) return track.ahead(r.route, r.s, s - r.s, r.branchPick);
    const w = ((s % track.length) + track.length) % track.length;
    for (let i = 0; i < track.branches.length; i++) {
      const b = track.branches[i];
      const on = r.route === b || (r.branchPick[i] && r.route === track.main);
      if (on && w >= b.s0 && w <= b.s1) return track.sampleAt(b, w);
    }
    return track.sampleAt(track.main, w);
  }

  drive(r: Racer): void {
    const v = r.vehicle;
    const pos = v.pos;
    const speed = Math.max(0, v.speed);
    const look = 7 + speed * 0.55;
    const target = this.aim(r, r.s + look);

    // Move over for anybody slower who is just ahead.
    let push = 0;
    for (const o of this.race.racers) {
      if (o === r) continue;
      const q = o.vehicle.pos;
      const dx = q.x - pos.x;
      const dz = q.z - pos.z;
      const ahead = dx * v.fwd.x + dz * v.fwd.z;
      if (ahead < 0 || ahead > 6 + speed * 0.7 || Math.abs(q.y - pos.y) > 4) continue;
      const side = dx * -v.fwd.z + dz * v.fwd.x;
      if (Math.abs(side) < 3 && o.vehicle.speed < speed + 1) push += (side > 0 ? -1 : 1) * (3 - Math.abs(side)) * 1.3;
    }
    // Bots go for about a third of the strips, and for different ones on each lap. They land in the middle of the road.
    let line = v.nitro > 0 ? 0 : r.lane;
    const lap = Math.floor(r.progress / this.race.track.length);
    this.race.boosts.forEach((b, i) => {
      const gap = b.s - r.s;
      const mine = this.race.track.net ? b.route === r.route : gap > -4 && gap < 60 && this.aim(r, b.s) === this.race.track.sampleAt(b.route, b.s);
      if (gap > -4 && gap < 60 && mine && (r.id * 7 + i * 3 + lap * 5) % 11 < 4) line = b.lane;
    });
    const lane = clamp(line + push, -target.half + 2.2, target.half - 2.2);
    const tx = target.x - target.tz * lane - pos.x;
    const tz = target.z + target.tx * lane - pos.z;
    const ahead = tx * v.fwd.x + tz * v.fwd.z;
    const side = tx * -v.fwd.z + tz * v.fwd.x;
    const angle = Math.atan2(side, ahead);
    const c = r.controls;
    c.steer = clamp(angle * 2.6, -1, 1);
    const limit = this.aim(r, r.s + speed * 0.35).vmax * r.skill;
    c.throttle = speed < limit ? 1 : 0;
    c.brake = speed > limit + 2.5 ? clamp((speed - limit) / 7, 0.2, 1) : 0;
    if (Math.abs(angle) > 1.3 && speed > 8) c.brake = 0.6;
    c.handbrake = false;
    if (!v.grounded) {
      c.throttle = 0.5;
      c.brake = 0;
      c.steer = 0;
    }
    if (r.trouble > 1.1 && r.trouble < 2.3 && v.grounded) {
      // Back away from whatever we are stuck on.
      c.throttle = 0;
      c.brake = 1;
      c.steer = -Math.sign(angle || 1);
    }
  }

  /** Bots ease off when they are far ahead of the people and push when they are far behind. */
  help(): void {
    const { racers } = this.race;
    const lead = racers.reduce((m, r) => (r.bot ? m : Math.max(m, r.progress)), -Infinity);
    if (lead === -Infinity) return;
    for (const r of racers) if (r.bot) r.vehicle.boost = 1 - clamp((r.progress - lead) / 260, -0.07, 0.1);
  }
}
