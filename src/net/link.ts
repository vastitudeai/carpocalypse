import type { MapId } from '../sim/maps';
import type { Race, Racer } from '../sim/race';
import type { VehicleKind } from '../sim/vehicle';
import { readNews, writeMine, type Ask, type News, type Tell } from './wire';

type Lobby = Extract<Tell, { t: 'room' }>;

const SEND_EVERY = 45;
/** After this long without news, the bots drive themselves here until the server is back. */
const SILENCE = 1200;

/** This browser's connection to a room of friends. */
export class Link {
  lobby: Lobby | null = null;
  onRoom: (l: Lobby) => void = () => {};
  onStart: (seed: number, kinds: VehicleKind[], you: number, map: MapId) => void = () => {};
  /** The server has stopped running this race. */
  onEnd: () => void = () => {};
  onNo: (why: 'gone' | 'full' | 'offline') => void = () => {};
  private ws: WebSocket | null = null;
  private wanted = false;
  private code: string | undefined;
  private tries = 0;
  private race: Race | null = null;
  private you = 0;
  private spell = 0;
  private delay = 60;
  private sentAt = 0;
  private newsAt = 0;
  private tickedAt = 0;

  /** `map` is the one that a new room starts with. */
  constructor(private kind: VehicleKind, private readonly map: MapId) {}

  /** Opens a new room, or joins the one with this code. */
  open(code?: string): void {
    this.code = code;
    this.wanted = true;
    this.tries = 0;
    this.dial();
  }

  private dial(): void {
    const ws = (this.ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`));
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      const token = (this.code && sessionStorage.getItem(`room-${this.code}`)) || undefined;
      this.ask({ t: 'join', code: this.code, token, kind: this.kind, map: this.map });
    };
    ws.onmessage = (e) => {
      if (ws !== this.ws) return;
      if (typeof e.data === 'string') this.told(JSON.parse(e.data) as Tell);
      else this.news(readNews(e.data as ArrayBuffer));
    };
    ws.onclose = () => {
      if (ws !== this.ws || !this.wanted) return;
      // Phones drop their connection whenever they change network, so keep trying for a while.
      if (this.tries++ < (this.lobby ? 20 : 1)) setTimeout(() => this.wanted && ws === this.ws && this.dial(), Math.min(3000, 300 * this.tries));
      else this.stop('offline');
    };
  }

  private stop(why: 'gone' | 'full' | 'offline'): void {
    this.shut();
    this.onNo(why);
  }

  private shut(): void {
    this.wanted = false;
    this.lobby = null;
    this.ws?.close();
    this.ws = null;
    this.free();
  }

  private told(m: Tell): void {
    if (m.t === 'room') {
      this.tries = 0;
      this.lobby = m;
      this.code = m.code;
      this.kind = m.kinds[m.you];
      sessionStorage.setItem(`room-${m.code}`, m.token);
      this.onRoom(m);
    } else if (m.t === 'start') {
      this.onStart(m.seed, m.kinds, m.you, m.map);
    } else if (m.t === 'end') {
      this.free();
      this.onEnd();
    } else {
      this.stop(m.why);
    }
  }

  private ask(m: Ask): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  pick(kind: VehicleKind): void {
    this.kind = kind;
    this.ask({ t: 'kind', kind });
  }

  pickMap(map: MapId): void {
    this.ask({ t: 'map', map });
  }

  go(): void {
    this.ask({ t: 'go' });
  }

  ready(): void {
    this.ask({ t: 'ready' });
  }

  /** Back from the race to the room. */
  back(): void {
    this.race = null;
    this.ask({ t: 'back' });
  }

  leave(): void {
    this.ask({ t: 'leave' });
    if (this.code) sessionStorage.removeItem(`room-${this.code}`);
    this.race = null;
    this.shut();
  }

  /** Follows the server in this race from now on. */
  follow(race: Race, you: number): void {
    this.race = race;
    this.you = you;
    this.spell = 0;
    this.newsAt = performance.now();
    race.judge = false;
    for (const r of race.racers) r.remote = r.id !== you;
    race.racers[you].bot = false;
  }

  /** The race goes on here without the server. */
  private free(): void {
    if (!this.race) return;
    this.race.judge = true;
    this.bots(this.race);
    this.race = null;
  }

  private bots(race: Race): void {
    for (const r of race.racers) {
      if (!r.remote) continue;
      r.remote = false;
      r.bot = true;
      r.behind = null;
      r.far = -Infinity;
    }
  }

  private news(n: News): void {
    const { race } = this;
    if (!race || n.racers.length !== race.racers.length) return;
    const now = performance.now();
    this.newsAt = now;
    if (n.stamp) {
      const trip = (now >>> 0) - n.stamp - n.held;
      if (trip >= 0 && trip < 3000) this.delay += (trip / 2 - this.delay) * 0.1;
    }
    const off = n.time + this.delay / 1000 - race.time;
    race.time += Math.abs(off) > 0.3 ? off : off * 0.05;
    // Messages do not arrive evenly, so the age comes from the time that the server wrote on this one. Guessing it from
    // the usual delay makes everybody speed up and slow down with each message.
    const age = Math.min(0.25, Math.max(0, race.time - n.time));
    const { length, startS, net } = race.track;
    // On a one-way map the way there is not a circle, and the road has to be found again as well.
    const jump = (r: Racer, s: News['racers'][number]): void => {
      const { x, y, z } = s.moving.pos;
      r.s = net ? startS + s.progress : (((startS + s.progress) % length) + length) % length;
      if (net) r.route = race.track.locateOn(x, y, z, r.s, race.track.routes.find((q) => r.s >= q.s0 && r.s <= q.s1) ?? r.route).route;
    };
    n.racers.forEach((s, i) => {
      const r = race.racers[i];
      r.place = s.place;
      r.finishedAt = s.finishedAt;
      if (i !== this.you) {
        r.remote = true;
        if (net && Math.abs(r.s - startS - s.progress) > 40) jump(r, s);
        r.progress = s.progress;
        race.follow(r, s.moving, age);
      } else if (n.spell !== this.spell && now - this.tickedAt < 500) {
        // The server drove for a while, so carry on from where it got to. A hidden page waits until it is seen
        // again, because the server keeps driving until then.
        this.spell = n.spell;
        r.progress = s.progress;
        // The place on the lap has to match, or the way there would be counted as well.
        jump(r, s);
        race.follow(r, s.moving, 0, true);
      }
    });
  }

  /** Call this once per frame during a race. */
  tick(): void {
    const { race } = this;
    if (!race) return;
    const now = performance.now();
    this.tickedAt = now;
    if (now - this.newsAt > SILENCE) this.bots(race);
    if (now - this.sentAt < SEND_EVERY || this.ws?.readyState !== WebSocket.OPEN) return;
    this.sentAt = now;
    this.ws.send(writeMine(race.racers[this.you], this.spell, now, this.delay) as Uint8Array<ArrayBuffer>);
  }
}
