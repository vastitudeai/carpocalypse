import { RACERS, type Moving, type Race, type Racer } from '../sim/race';
import type { MapId } from '../sim/maps';
import { KINDS, type VehicleKind } from '../sim/vehicle';

/** How many people can share a race, which is everybody on the grid. Each has a colour of their own. */
export const PEOPLE = RACERS;
export const isKind = (k: unknown): k is VehicleKind => KINDS.includes(k as VehicleKind);

/** What a browser asks for. */
export type Ask =
  | { t: 'join'; code?: string; token?: string; kind: VehicleKind; map?: MapId }
  | { t: 'kind'; kind: VehicleKind }
  | { t: 'map'; map: MapId }
  /** Starts the countdown, in which everybody picks a vehicle. */
  | { t: 'go' }
  | { t: 'ready' }
  | { t: 'back' }
  | { t: 'leave' };

/** What the server says. Positions travel separately, as bytes. `left` is how many milliseconds remain of the countdown. */
export type Tell =
  | { t: 'room'; code: string; token: string; you: number; racing: boolean; kinds: VehicleKind[]; ready: boolean[]; left: number | null; map: MapId }
  | { t: 'start'; seed: number; kinds: VehicleKind[]; you: number; map: MapId }
  | { t: 'end' }
  | { t: 'no'; why: 'gone' | 'full' };

const STATE = 33;
const EACH = STATE + 9;
const HEAD = 12;
const clip = (v: number, k: number, max: number): number => Math.max(-max, Math.min(max, Math.round(v * k)));

function putMoving(v: DataView, o: number, r: Racer): void {
  const { body } = r.vehicle;
  const [p, q, l, a, c] = [body.translation(), body.rotation(), body.linvel(), body.angvel(), r.controls];
  // A place takes three bytes: two here, and the highest one at the end. That is enough for 130 km.
  [p.x, p.y, p.z].forEach((n, i) => {
    const far = clip(n, 64, 0x7fffff);
    v.setInt16(o + i * 2, far);
    v.setInt8(o + 30 + i, far >> 16);
  });
  [q.x * 32767, q.y * 32767, q.z * 32767, q.w * 32767, l.x * 200, l.y * 200, l.z * 200, a.x * 1000, a.y * 1000, a.z * 1000]
    .forEach((n, i) => v.setInt16(o + 6 + i * 2, clip(n, 1, 32767)));
  v.setInt8(o + 26, clip(c.steer, 127, 127));
  v.setUint8(o + 27, clip(c.throttle, 255, 255));
  v.setUint8(o + 28, clip(c.brake, 255, 255));
  v.setUint8(o + 29, (c.handbrake ? 1 : 0) | (r.ragdoll ? 2 : 0));
}

function getMoving(v: DataView, o: number): Moving {
  const n = (i: number, k: number): number => v.getInt16(o + i * 2) / k;
  const far = (i: number): number => ((v.getInt8(o + 30 + i) << 16) | v.getUint16(o + i * 2)) / 64;
  const q = [n(3, 1), n(4, 1), n(5, 1), n(6, 1)];
  const l = Math.hypot(...q);
  const f = v.getUint8(o + 29);
  return {
    pos: { x: far(0), y: far(1), z: far(2) },
    rot: l ? { x: q[0] / l, y: q[1] / l, z: q[2] / l, w: q[3] / l } : { x: 0, y: 0, z: 0, w: 1 },
    vel: { x: n(7, 200), y: n(8, 200), z: n(9, 200) },
    ang: { x: n(10, 1000), y: n(11, 1000), z: n(12, 1000) },
    controls: { steer: v.getInt8(o + 26) / 127, throttle: v.getUint8(o + 27) / 255, brake: v.getUint8(o + 28) / 255, handbrake: !!(f & 1) },
    thrown: !!(f & 2),
  };
}

export interface Mine {
  /** Which spell of driving this belongs to. The server starts a new one whenever it takes the wheel. */
  spell: number;
  /** The browser's clock, which the server sends back so that the delay can be measured. */
  stamp: number;
  /** How long the message takes to arrive, in milliseconds. */
  delay: number;
  me: Moving;
}

export function writeMine(r: Racer, spell: number, stamp: number, delay: number): Uint8Array {
  const v = new DataView(new ArrayBuffer(8 + STATE));
  v.setUint8(0, 2);
  v.setUint8(1, spell);
  v.setUint32(2, stamp >>> 0);
  v.setUint16(6, Math.min(65535, Math.max(0, delay)));
  putMoving(v, 8, r);
  return new Uint8Array(v.buffer);
}

export function readMine(b: Uint8Array): Mine | null {
  if (b.byteLength !== 8 + STATE || b[0] !== 2) return null;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { spell: v.getUint8(1), stamp: v.getUint32(2), delay: v.getUint16(6), me: getMoving(v, 8) };
}

export interface News {
  spell: number;
  time: number;
  stamp: number;
  /** How long the server held on to that stamp, in milliseconds. */
  held: number;
  racers: { moving: Moving; progress: number; finishedAt: number | null; place: number }[];
}

/** Everybody's position. Only the first few bytes differ between the people in a room, and `address` fills those in. */
export function writeNews(race: Race): Uint8Array {
  const v = new DataView(new ArrayBuffer(HEAD + race.racers.length * EACH));
  v.setUint8(0, 1);
  v.setFloat32(2, race.time);
  race.racers.forEach((r, i) => {
    const o = HEAD + i * EACH;
    putMoving(v, o, r);
    v.setFloat32(o + STATE, r.progress);
    v.setFloat32(o + STATE + 4, r.finishedAt ?? -1);
    v.setUint8(o + STATE + 8, r.place);
  });
  return new Uint8Array(v.buffer);
}

export function address(news: Uint8Array, spell: number, stamp: number, held: number): Uint8Array {
  const b = news.slice();
  const v = new DataView(b.buffer);
  v.setUint8(1, spell);
  v.setUint32(6, stamp);
  v.setUint16(10, Math.min(65535, held));
  return b;
}

export function readNews(b: ArrayBuffer): News {
  const v = new DataView(b);
  const racers: News['racers'] = [];
  for (let o = HEAD; o + EACH <= b.byteLength; o += EACH) {
    const end = v.getFloat32(o + STATE + 4);
    racers.push({ moving: getMoving(v, o), progress: v.getFloat32(o + STATE), finishedAt: end < 0 ? null : end, place: v.getUint8(o + STATE + 8) });
  }
  return { spell: v.getUint8(1), time: v.getFloat32(2), stamp: v.getUint32(6), held: v.getUint16(10), racers };
}
