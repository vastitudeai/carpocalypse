import { DT, Race } from '../sim/race';
import { isMap, trackOf, type MapId } from '../sim/maps';
import type { VehicleKind } from '../sim/vehicle';
import { address, isKind, PEOPLE, readMine, writeNews, type Ask, type Tell } from './wire';

/** The way back to one browser. The room does not know what kind of connection it is. */
export type Send = (data: string | Uint8Array) => void;

interface Player {
  token: string;
  kind: VehicleKind;
  /** They have picked their vehicle for the next race. */
  ready: boolean;
  send: Send | null;
  /** When the connection was lost. */
  lostAt: number;
  /** Their racer in this race, or -1 when they are not in it. */
  id: number;
  spell: number;
  heardAt: number;
  stamp: number;
  stampAt: number;
  /** How far this clock is ahead of theirs, counting the usual delay, in milliseconds. */
  ahead: number | null;
}

/** How long the server waits before it drives for somebody who has gone quiet. */
const QUIET = 1000;
/** How long the race waits for somebody whose connection was lost. */
const GRACE = 20_000;
/** How long everybody has to pick a vehicle. */
const PICK = 20_000;
const NEWS_EVERY = 3;

/**
 * One group of friends with a game code. The room runs the whole race, with the bots, and decides the places.
 * Each person's own device drives their vehicle. The room has no server code, so it can run anywhere.
 */
export class Room {
  private readonly players: Player[] = [];
  private race: Race | null = null;
  private seed = 0;
  private acc = 0;
  private last = 0;
  private steps = 0;
  private overAt = Infinity;
  /** When the next race starts, once somebody has pressed Start. */
  private goAt: number | null = null;
  private emptyAt: number;

  constructor(readonly code: string, private map: MapId, private readonly now: () => number) {
    this.emptyAt = now();
  }

  /** True when nobody has been here for a minute. */
  get stale(): boolean {
    return this.now() - this.emptyAt > 60_000;
  }

  private tell(p: Player, m: Tell): void {
    p.send?.(JSON.stringify(m));
  }

  private tellRoom(): void {
    const kinds = this.players.map((p) => p.kind);
    const ready = this.players.map((p) => p.ready);
    const left = this.goAt === null ? null : Math.max(0, this.goAt - this.now());
    this.players.forEach((p, you) => this.tell(p, { t: 'room', code: this.code, token: p.token, you, racing: !!this.race, kinds, ready, left, map: this.map }));
  }

  /** Lets somebody in, or back in when they bring the token that they were given before. Returns null when the room is full. */
  join(send: Send, kind: VehicleKind, token: string | undefined, fresh: () => string): string | null {
    let p = this.players.find((q) => q.token === token);
    if (!p) {
      if (this.players.length >= PEOPLE) return null;
      p = { token: fresh(), kind, ready: false, send, lostAt: 0, id: -1, spell: 0, heardAt: 0, stamp: 0, stampAt: 0, ahead: null };
      this.players.push(p);
    }
    // They may have picked another vehicle while the connection was down.
    if (p.id < 0) p.kind = kind;
    p.send = send;
    this.emptyAt = Infinity;
    this.tellRoom();
    if (this.race && p.id >= 0) {
      this.takeWheel(p);
      this.tell(p, { t: 'start', seed: this.seed, kinds: this.kinds, you: p.id, map: this.map });
    } else {
      // A race that they still have on their screen may have ended while they were away.
      this.tell(p, { t: 'end' });
    }
    return p.token;
  }

  private kinds: VehicleKind[] = [];

  /** The connection has gone. They keep their place for a while, in case it comes back. */
  lost(token: string, send: Send): void {
    const p = this.players.find((q) => q.token === token);
    // They may be back already, on a new connection.
    if (!p || p.send !== send) return;
    p.send = null;
    p.lostAt = this.now();
    if (this.players.every((q) => !q.send)) this.emptyAt = this.now();
  }

  hear(token: string, data: Ask | Uint8Array): void {
    const p = this.players.find((q) => q.token === token);
    if (!p) return;
    if (data instanceof Uint8Array) {
      this.move(p, data);
    } else if (data.t === 'kind' && isKind(data.kind)) {
      p.kind = data.kind;
      this.tellRoom();
    } else if (data.t === 'map' && isMap(data.map)) {
      // The map of a race that is on cannot change.
      if (!this.race) this.map = data.map;
      this.tellRoom();
    } else if (data.t === 'go') {
      if (this.race || this.goAt !== null) return;
      this.goAt = this.now() + PICK;
      this.tellRoom();
    } else if (data.t === 'ready') {
      if (this.goAt === null) return;
      p.ready = true;
      this.tellRoom();
    } else if (data.t === 'back' || data.t === 'leave') {
      if (p.id >= 0) {
        this.takeWheel(p);
        p.id = -1;
      }
      if (data.t === 'leave') {
        this.players.splice(this.players.indexOf(p), 1);
        if (this.players.every((q) => !q.send)) this.emptyAt = this.now();
      }
      this.tellRoom();
    }
  }

  private start(): void {
    this.goAt = null;
    for (const p of this.players) p.ready = false;
    this.seed = (Math.random() * 1e9) | 0;
    this.kinds = this.players.map((p) => p.kind);
    this.race = new Race(trackOf(this.map), this.kinds, this.seed);
    this.last = this.now();
    this.acc = this.steps = 0;
    this.overAt = this.last + 12 * 60_000;
    this.tellRoom();
    this.players.forEach((p, id) => {
      Object.assign(p, { id, spell: 0, heardAt: this.last, stamp: 0, stampAt: this.last });
      this.race!.racers[id].remote = true;
      this.tell(p, { t: 'start', seed: this.seed, kinds: this.kinds, you: id, map: this.map });
    });
  }

  private drop(gone: (p: Player) => boolean): boolean {
    const n = this.players.length;
    for (let i = n - 1; i >= 0; i--) if (gone(this.players[i])) this.players.splice(i, 1);
    return this.players.length < n;
  }

  /** The server drives for them, and a new spell begins. What they send counts again once they have caught up with it. */
  private takeWheel(p: Player): void {
    const r = this.race?.racers[p.id];
    if (!r) return;
    p.spell = (p.spell + 1) % 256;
    r.remote = false;
    r.bot = true;
    r.behind = null;
    r.trouble = 0;
    r.far = -Infinity;
  }

  private move(p: Player, data: Uint8Array): void {
    const r = this.race?.racers[p.id];
    const m = readMine(data);
    if (!r || !m) return;
    p.stamp = m.stamp;
    p.stampAt = this.now();
    if (m.spell !== p.spell) return;
    p.heardAt = p.stampAt;
    // A message that took longer than usual is older by that much.
    const ahead = p.stampAt - m.stamp;
    if (p.ahead === null || Math.abs(ahead - p.ahead) > 1000) p.ahead = ahead;
    const late = ahead - p.ahead;
    p.ahead += late * 0.05;
    r.remote = true;
    r.bot = false;
    this.race!.follow(r, m.me, Math.min(0.25, Math.max(0, m.delay + late) / 1000));
  }

  /** Call this often. It runs as many steps of the race as the clock asks for. */
  tick(): void {
    const now = this.now();
    if (!this.race) {
      if (this.drop((p) => !p.send && now - p.lostAt > 10_000)) this.tellRoom();
      if (this.goAt === null) return;
      const here = this.players.filter((p) => p.send);
      if (!here.length) this.goAt = null;
      else if (now >= this.goAt || here.every((p) => p.ready)) this.start();
      return;
    }
    // After a long pause the race carries on from where it was.
    this.acc = Math.min(0.25, this.acc + (now - this.last) / 1000);
    this.last = now;
    const { race } = this;
    while (this.acc >= DT) {
      this.acc -= DT;
      race.step();
      race.events = [];
      if (++this.steps % NEWS_EVERY === 0) this.news();
    }
    for (const p of this.players) if (p.id >= 0 && race.racers[p.id].remote && now - p.heardAt > QUIET) this.takeWheel(p);

    // The room is free for the next race soon after the last person finishes, or a while after the first one does.
    const here = this.players.filter((p) => p.id >= 0 && (p.send || now - p.lostAt < GRACE));
    const done = here.filter((p) => race.racers[p.id].finishedAt !== null);
    if (!here.length && this.players.some((p) => p.send)) this.overAt = now;
    else if (done.length) this.overAt = Math.min(this.overAt, now + (done.length === here.length ? 15_000 : 120_000));
    if (now >= this.overAt) this.end();
  }

  private news(): void {
    const all = writeNews(this.race!);
    const now = this.now();
    for (const p of this.players) if (p.send && p.id >= 0) p.send(address(all, p.spell, p.stamp, now - p.stampAt));
  }

  private end(): void {
    for (const p of this.players) {
      if (p.id >= 0) this.tell(p, { t: 'end' });
      p.id = -1;
    }
    this.close();
    this.tellRoom();
  }

  close(): void {
    this.race?.dispose();
    this.race = null;
  }
}
