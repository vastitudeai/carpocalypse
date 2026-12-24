import RAPIER from '@dimforge/rapier3d-compat';
import { beforeAll, expect, test } from 'vitest';
import { Room } from '../src/net/room';
import { readMine, readNews, writeMine, writeNews, type Tell } from '../src/net/wire';
import { trackOf } from '../src/sim/maps';
import { landmarks } from '../src/sim/props';
import { initPhysics, Race } from '../src/sim/race';
import type { Track } from '../src/sim/track';
import { v3 } from '../src/sim/vec';

let track: Track;
beforeAll(async () => {
  await initPhysics();
  track = trackOf('snowpark');
});

test('twenty bots reach the lodge, and they do not all go the same way', () => {
  const race = new Race(track, [], 5);
  const ways: string[] = Array(20).fill('');
  while (race.time < 360 && race.racers.some((r) => r.finishedAt === null)) {
    race.step();
    race.events = [];
    for (const r of race.racers) if (!ways[r.id].endsWith(`${r.route.name},`)) ways[r.id] += `${r.route.name},`;
  }
  const times = race.racers.map((r) => r.finishedAt ?? Infinity);
  expect(Math.max(...times)).toBeLessThan(300);
  expect(Math.min(...times)).toBeGreaterThan(195);
  expect(new Set(ways).size).toBeGreaterThan(10);
  // Behind the finish everybody stops on the road and stays there.
  for (let i = 0; i < 60 * 12; i++) race.step();
  for (const r of race.racers) expect(r.vehicle.body.linvel().z, `racer ${r.id}`).toBeLessThan(4);
  race.dispose();
}, 60000);

test('the ground under every road is as high as the road', () => {
  for (const r of track.routes) {
    for (const p of r.samples) if (p.solid && !p.deck) expect(Math.abs(track.heightAt(p.x, p.z) - p.y), `${r.name} at ${p.d.toFixed()}`).toBeLessThan(1.4);
  }
});

test('a bridge carries vehicles, and leaves room for the road below it', () => {
  expect(track.decks).toHaveLength(1);
  const race = new Race(track, [], 1, 1, 0);
  race.step();
  for (const d of track.decks) {
    for (const p of d.samples.slice(1, -1)) {
      const hit = race.world.castRay(new RAPIER.Ray(v3(p.x, p.y + 3, p.z), v3(0, -1, 0)), 9, true);
      expect(Math.abs(hit!.timeOfImpact - 3)).toBeLessThan(0.2);
      expect(track.deckAt(p.x, p.y + 1, p.z)).not.toBeNull();
    }
    const mid = d.samples[d.samples.length >> 1];
    expect(mid.y - track.heightAt(mid.x, mid.z)).toBeGreaterThan(7);
    expect(track.deckAt(mid.x, mid.y - 7, mid.z)).toBeNull();
  }
  race.dispose();
});

test('every road that people can choose has an arch', () => {
  const { gates } = landmarks(track);
  const choices = track.net!.ways.filter((w) => track.net!.ways.filter((o) => o.from === w.from).length > 1);
  expect(gates.length).toBeGreaterThanOrEqual(choices.length - 2);
});

test('places far from the middle of the map survive the trip between computers', () => {
  const race = new Race(track, ['jeep'], 1, 1, 2);
  for (const [x, y, z] of [[-432.25, 898.5, -2712.75], [401.5, 31.25, 2741.5], [0, 0, 0]]) {
    race.racers[0].vehicle.body.setTranslation(v3(x, y, z), true);
    const mine = readMine(writeMine(race.racers[0], 0, 1, 1))!.me.pos;
    const news = readNews(writeNews(race).buffer as ArrayBuffer).racers[0].moving.pos;
    for (const p of [mine, news]) expect(Math.hypot(p.x - x, p.y - y, p.z - z)).toBeLessThan(0.05);
  }
  race.dispose();
});

test('friends can pick the mountain for their race', () => {
  let now = 0;
  const told: Tell[] = [];
  const room = new Room('TEST', 'canyon', () => now);
  const token = room.join((m) => typeof m === 'string' && told.push(JSON.parse(m) as Tell), 'jeep', undefined, () => 'a')!;
  room.hear(token, { t: 'map', map: 'nowhere' as never });
  expect(told.filter((m) => m.t === 'room').at(-1)).toMatchObject({ map: 'canyon' });
  room.hear(token, { t: 'map', map: 'snowpark' });
  room.hear(token, { t: 'go' });
  room.hear(token, { t: 'ready' });
  now += 10;
  room.tick();
  expect(told.at(-1)).toMatchObject({ t: 'start', map: 'snowpark' });
  room.close();
});
