import { beforeAll, expect, test, vi } from 'vitest';
import { Room } from '../src/net/room';
import { address, readMine, readNews, writeMine, writeNews, type News, type Tell } from '../src/net/wire';
import { DT, initPhysics, Race } from '../src/sim/race';
import { trackOf } from '../src/sim/maps';
import type { Track } from '../src/sim/track';

let track: Track;
// Two of these run a lot of physics, which takes a while on a busy machine.
vi.setConfig({ testTimeout: 60_000 });
beforeAll(async () => {
  // Every room picks the same race.
  vi.spyOn(Math, 'random').mockReturnValue(0.42);
  await initPhysics();
  track = trackOf('canyon');
});

/** Somebody presses Start, and everybody is ready at once. */
function begin(room: Room, people: { token: string }[]): void {
  room.hear(people[0].token, { t: 'go' });
  for (const p of people) room.hear(p.token, { t: 'ready' });
  room.tick();
}

/** A room with a clock that the test moves, and people who write down what they are told. */
function meet(kinds: ('jeep' | 'bike' | 'truck')[]) {
  let now = 1000;
  const room = new Room('TEST', 'canyon', () => now);
  const people = kinds.map((kind, i) => {
    const p = {
      token: '', told: [] as Tell[], news: null as News | null,
      send: (d: string | Uint8Array): void => {
        if (typeof d === 'string') p.told.push(JSON.parse(d) as Tell);
        else p.news = readNews(d.slice().buffer as ArrayBuffer);
      },
    };
    p.token = room.join(p.send, kind, undefined, () => `t${i}`)!;
    return p;
  });
  return { room, people, clock: () => now, run: (seconds: number, each: () => void = () => {}) => {
    for (let t = 0; t < seconds; t += 0.05) {
      now += 50;
      each();
      room.tick();
    }
  } };
}

test('a position survives the trip', () => {
  const race = new Race(track, ['jeep'], 4);
  for (let i = 0; i < 500; i++) race.step();
  const r = race.racers[7];
  const got = readNews(address(writeNews(race), 3, 77, 12).buffer as ArrayBuffer);
  expect([got.spell, got.stamp, got.held, got.racers.length]).toEqual([3, 77, 12, 20]);
  const p = r.vehicle.pos;
  const q = got.racers[7].moving.pos;
  expect(Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)).toBeLessThan(0.03);
  expect(got.racers[7].progress).toBeCloseTo(r.progress, 2);
  expect(readMine(writeMine(r, 9, 5, 40))).toMatchObject({ spell: 9, stamp: 5, delay: 40, me: { thrown: !!r.ragdoll } });
  expect(readMine(new Uint8Array(5))).toBeNull();
  race.dispose();
});

test('the server follows a person, drives for them when they go quiet, and gives the wheel back', () => {
  const { room, people: [a], run, clock } = meet(['jeep']);
  begin(room, [a]);
  const start = a.told.find((m) => m.t === 'start')!;
  const own = new Race(track, start.kinds, start.seed);
  const me = own.racers[start.you];
  own.judge = false;
  for (const r of own.racers) r.remote = r !== me;
  let spell = 0;
  let acc = 0;
  const play = (): void => {
    a.news?.racers.forEach((n, i) => i && own.follow(own.racers[i], n.moving, 0));
    for (acc += 0.05; acc >= DT; acc -= DT) own.step();
    room.hear(a.token, writeMine(me, spell, clock(), 0));
  };
  // An own idea of how to drive: the bot's.
  me.bot = true;
  run(9, play);
  const there = a.news!.racers[0].moving.pos;
  const here = me.vehicle.pos;
  expect(me.progress).toBeGreaterThan(40);
  expect(Math.hypot(there.x - here.x, there.z - here.z)).toBeLessThan(2.5);
  expect(a.news!.spell).toBe(0);

  const left = a.news!.racers[0].progress;
  run(6);
  expect(a.news!.spell).toBe(1);
  expect(a.news!.racers[0].progress).toBeGreaterThan(left + 30);

  // What they send from the old place no longer counts, until they have caught up.
  run(0.5, play);
  expect(a.news!.racers[0].progress).toBeGreaterThan(left + 30);
  own.follow(me, a.news!.racers[0].moving, 0, true);
  spell = a.news!.spell;
  const back = a.news!.racers[0].progress;
  run(3, play);
  expect(a.news!.spell).toBe(1);
  expect(a.news!.racers[0].progress).toBeGreaterThan(back);
  own.dispose();
  room.close();
});

test('a vehicle moves evenly when its messages arrive unevenly', () => {
  const { room, people: [a], run, clock } = meet(['jeep']);
  begin(room, [a]);
  const start = a.told.find((m) => m.t === 'start')!;
  const own = new Race(track, start.kinds, start.seed);
  const me = own.racers[start.you];
  me.bot = true;
  const post: { at: number; data: Uint8Array }[] = [];
  const paces: number[] = [];
  let acc = 0;
  let n = 0;
  let old = a.news?.racers[0].moving.pos;
  run(10, () => {
    for (acc += 0.05; acc >= DT; acc -= DT) own.step();
    // They send ten messages a second, and every other one is held up on the way.
    if (n++ % 2 === 0) post.push({ at: clock() + (n % 4 === 1 ? 50 : 0), data: writeMine(me, 0, clock(), 25) });
    while (post.length && post[0].at <= clock()) room.hear(a.token, post.shift()!.data);
    const pos = a.news?.racers[0].moving.pos;
    if (pos && old && n > 140) paces.push(Math.hypot(pos.x - old.x, pos.z - old.z) / 0.05);
    old = pos;
  });
  const uneven = paces.slice(1).map((p, i) => Math.abs(p - paces[i]) / Math.max(5, paces[i])).sort((x, y) => x - y);
  expect(Math.max(...paces)).toBeGreaterThan(8);
  expect(uneven[Math.floor(uneven.length * 0.8)]).toBeLessThan(0.15);
  own.dispose();
  room.close();
});

test('people can leave, come back, and race again', () => {
  const { room, people: [a, b], run } = meet(['jeep', 'truck']);
  begin(room, [a, b]);
  run(1);
  room.lost(b.token, b.send);
  b.told.length = 0;
  expect(room.join(b.send, 'truck', b.token, () => 'new')).toBe(b.token);
  expect(b.told.map((m) => m.t)).toEqual(['room', 'start']);
  // When everybody has gone back to the room, the next race can start.
  for (const p of [a, b]) room.hear(p.token, { t: 'back' });
  run(0.2);
  expect(a.told.at(-1)).toMatchObject({ t: 'room', racing: false, kinds: ['jeep', 'truck'] });
  room.hear(b.token, { t: 'leave' });
  expect(a.told.at(-1)).toMatchObject({ kinds: ['jeep'], you: 0 });
  begin(room, [a]);
  expect(a.told.filter((m) => m.t === 'start')).toHaveLength(2);
  expect(b.told.at(-1)).not.toMatchObject({ t: 'start' });
  room.lost(a.token, a.send);
  expect(room.stale).toBe(false);
  run(61);
  expect(room.stale).toBe(true);
  room.close();
});

test('a race waits for somebody whose connection was lost', () => {
  const { room, people: [a, b], run } = meet(['jeep', 'truck']);
  begin(room, [a, b]);
  run(1);
  room.hear(b.token, { t: 'back' });
  room.lost(a.token, a.send);
  run(5);
  a.told.length = 0;
  expect(room.join(a.send, 'jeep', a.token, () => 'new')).toBe(a.token);
  expect(a.told.map((m) => m.t)).toEqual(['room', 'start']);
  // If they stay away for longer, the others can race again, and they hear that theirs is over.
  room.lost(a.token, a.send);
  run(21);
  expect(b.told.at(-1)).toMatchObject({ t: 'room', racing: false });
  a.told.length = 0;
  room.join(a.send, 'jeep', a.token, () => 'new');
  expect(a.told.map((m) => m.t)).toEqual(['room', 'end']);
  room.close();
});

test('everybody has a while to pick a vehicle, and the race starts early once all are ready', () => {
  const { room, people: [a, b], run } = meet(['jeep', 'truck']);
  const started = (): number => b.told.filter((m) => m.t === 'start').length;
  room.hear(a.token, { t: 'go' });
  expect(b.told.at(-1)).toMatchObject({ t: 'room', left: 20_000, ready: [false, false] });
  room.hear(a.token, { t: 'ready' });
  run(5);
  expect(started()).toBe(0);
  room.hear(b.token, { t: 'kind', kind: 'bike' });
  expect(b.told.at(-1)).toMatchObject({ ready: [true, false], kinds: ['jeep', 'bike'] });
  run(14);
  expect(started()).toBe(0);
  // Somebody whose connection was lost just now is in the race all the same.
  room.lost(a.token, a.send);
  run(1.5);
  expect(b.told.filter((m) => m.t === 'start').at(-1)).toMatchObject({ kinds: ['jeep', 'bike'], you: 1 });
  for (const p of [a, b]) room.hear(p.token, { t: 'back' });
  run(0.2);
  // They picked something else while they were away.
  room.join(a.send, 'truck', a.token, () => 'new');
  expect(b.told.at(-1)).toMatchObject({ racing: false, left: null, ready: [false, false], kinds: ['truck', 'bike'] });
  begin(room, [a, b]);
  expect(started()).toBe(2);
  room.close();
});

test('twenty people can race with no bots, and nobody else fits', () => {
  const { room, people, run } = meet(Array(20).fill('jeep') as 'jeep'[]);
  expect(room.join(() => {}, 'jeep', undefined, () => 'x')).toBeNull();
  begin(room, people);
  run(0.5);
  expect(people[19].told.find((m) => m.t === 'start')).toMatchObject({ you: 19 });
  const at = people[0].news!.racers.map((r) => r.moving.pos);
  // Everybody starts in a place of their own.
  for (const [i, p] of at.entries()) for (const q of at.slice(i + 1)) expect(Math.hypot(p.x - q.x, p.z - q.z)).toBeGreaterThan(3);
  room.close();
});
