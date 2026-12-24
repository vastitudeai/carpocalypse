import '@fontsource/barlow-condensed/latin-600-italic.css';
import '@fontsource/barlow-condensed/latin-800-italic.css';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { Sound } from './audio';
import { Input } from './input';
import { Menu } from './menu';
import { Link } from './net/link';
import { isKind } from './net/wire';
import { Actors } from './render/actors';
import { Director } from './render/director';
import { livery } from './render/models';
import { HAZE, SUN_DIR } from './render/rock';
import { buildStage, type Stage } from './render/stage';
import { DT, initPhysics, Race, type RaceEvent } from './sim/race';
import { isMap, type MapId } from './sim/maps';
import { WATER_Y } from './sim/track';
import { clamp } from './sim/noise';
import { add, rotate, v3 } from './sim/vec';
import type { VehicleKind } from './sim/vehicle';

const NAMES = [
  'You', 'Dusty', 'Marge', 'Skids', 'Big Al', 'Pickles', 'Roxy', 'Wobble', 'Tank', 'Biscuit', 'Turbo Tina', 'Mudge', 'Clutch', 'Nacho', 'Sprocket',
  'Granny', 'Bonk', 'Rusty', 'Pepper', 'Spud',
];
/** People and bots share these names. Only you are called You. */
const nameOf = (id: number): string => (id === mine ? 'You' : id === 0 ? 'Ziggy' : NAMES[id]);
const $ = <T extends HTMLElement>(q: string): T => document.querySelector<T>(q)!;
const input = new Input($('#pad'));
const phone = input.touch;
if (phone) document.body.classList.add('touch');

const renderer = new THREE.WebGLRenderer({ canvas: $<HTMLCanvasElement>('#view'), antialias: phone, powerPreference: 'high-performance' });
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(HAZE, 160, 1250);
const camera = new THREE.PerspectiveCamera(62, 1, 0.3, 2600);
const sun = new THREE.DirectionalLight('#ffd9a0', 4.3);
sun.castShadow = true;
sun.shadow.mapSize.setScalar(phone ? 1024 : 2048);
const span = phone ? 42 : 62;
Object.assign(sun.shadow.camera, { left: -span, right: span, top: span, bottom: -span, near: 10, far: 330 });
sun.shadow.bias = -0.0006;
sun.shadow.normalBias = 0.06;
scene.add(sun, sun.target, new THREE.HemisphereLight('#a4cdff', '#d9793f', 1.15));

// Glow is left out on phones, because it costs too much there.
let composer: EffectComposer | null = null;
if (!phone) {
  composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }));
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.22, 0.5, 0.92));
  composer.addPass(new OutputPass());
}
const maxRatio = Math.min(devicePixelRatio, phone ? 1.6 : 2);
let ratio = maxRatio;
/** The sharpest picture that this machine has not failed to keep up with. */
let best = maxRatio;
let raised = false;
let drawn = false;
function resize(): void {
  drawn = false;
  const w = innerWidth;
  const h = innerHeight;
  renderer.setPixelRatio(ratio);
  renderer.setSize(w, h, false);
  composer?.setPixelRatio(ratio);
  composer?.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

const sound = new Sound();
$('#mute').addEventListener('click', () => {
  sound.mute(!sound.muted);
  $('#mute').classList.toggle('off', sound.muted);
  // Otherwise the handbrake key would press it again.
  $('#mute').blur();
});

await initPhysics();
const pmrem = new THREE.PMREMGenerator(renderer);
const keptMap = localStorage.getItem('map');
/** The map that is on the screen. */
let stage = setStage(isMap(keptMap) ? keptMap : 'canyon');
function setStage(id: MapId): Stage {
  const s = buildStage(id, phone);
  const env = new THREE.Scene();
  env.add(s.sky);
  scene.environment = pmrem.fromScene(env, 0.02, 1, 3000).texture;
  scene.environmentIntensity = 0.42;
  s.group.add(s.sky);
  scene.add(s.group);
  return s;
}

/** Which racer this player drives. */
let mine = 0;
let link: Link | null = null;
let race: Race | null = null;
let raceSeed = 0;
let actors: Actors | null = null;
let resultsAt = 0;
let current: 'menu' | 'race' | 'results' = 'menu';
let autopilot = false;
/** A test can take over the camera with this. */
let view: (() => void) | null = null;
function mode(m: 'menu' | 'race' | 'results'): void {
  document.body.classList.remove('loading', 'menu', 'race', 'results');
  document.body.classList.add(m);
  current = m;
  if (m === 'results') resultsAt = performance.now();
  input.release();
}

const kept = localStorage.getItem('kind');
const menu = new Menu(stage.track, camera, renderer.domElement, isKind(kept) ? kept : 'jeep');
menu.nameOf = nameOf;
scene.add(menu.group);
menu.onKind = (kind) => {
  localStorage.setItem('kind', kind);
  link?.pick(kind);
};
menu.onMap = (id) => {
  localStorage.setItem('map', id);
  if (link) link.pickMap(id);
  else useMap(id);
};
menu.setMap(stage.id, stage.track);
menu.settle((at) => stage.arrive(at));
/** Changes the map. Whatever race is on the old one ends. */
function useMap(id: MapId): void {
  if (stage.id === id) return;
  clear();
  scene.remove(stage.group);
  stage.dispose();
  stage = setStage(id);
  menu.setMap(id, stage.track);
  menu.settle((at) => stage.arrive(at));
}
menu.onTick = (left) => {
  if (left > 0 && left <= 3 && current === 'menu') sound.beep(0.35);
};

const say = (text: string): void => document.querySelectorAll('.note').forEach((n) => (n.textContent = text));

/** Behind the landing page, a race between bots goes on and on. */
let director: Director | null = null;
function home(): void {
  link?.leave();
  link = null;
  mine = 0;
  say('');
  menu.setLobby(null);
  history.replaceState(null, '', location.pathname);
  if (!director) {
    clear();
    // A phone gets fewer vehicles, which saves its battery.
    race = new Race(stage.track, [], (Math.random() * 1e9) | 0, 999, phone ? 8 : 20);
    // It has been going for a while already.
    race.time = -0.1;
    while (race.time < 4) race.step();
    race.events = [];
    actors = new Actors(race);
    scene.add(actors.group);
    director = new Director(race, actors);
  }
  menu.show('home');
  mode('menu');
}
/** Takes the race off the track. */
function clear(): void {
  sound.drive(null);
  fallen.clear();
  if (actors) scene.remove(actors.group);
  race?.dispose();
  stage.scenery.restore();
  race = actors = director = null;
}

function meet(code?: string): void {
  say('');
  link?.leave();
  link = new Link(menu.kind, stage.id);
  link.onRoom = (l) => {
    history.replaceState(null, '', `?game=${l.code}`);
    const picking = l.left !== null && menu.lobby?.left == null;
    if (picking && current === 'results') {
      clear();
      mode('menu');
    }
    if (current === 'menu') useMap(l.map);
    // In a race this number belongs to the grid, which does not change when somebody leaves.
    if (current === 'menu') mine = l.you;
    const fresh = !menu.lobby;
    menu.setLobby(l);
    if (fresh) menu.show('room');
    if (!picking || current === 'race') return;
    // Somebody has pressed Start, so everybody picks a vehicle now.
    menu.show('garage');
  };
  link.onStart = (seed, kinds, you, map) => {
    // After a lost connection the same race is still on the screen.
    if (!race || director || raceSeed !== seed) {
      useMap(map);
      startRace(kinds[you], { seed, kinds, you });
    }
    link!.follow(race!, you);
  };
  link.onNo = (why) => {
    link = null;
    menu.setLobby(null);
    history.replaceState(null, '', location.pathname);
    if (current === 'menu') home();
    say(why === 'gone' ? 'That game has ended' : why === 'full' ? 'That game is full' : 'The game server is not answering');
  };
  link.open(code);
}
$('#play').addEventListener('click', () => {
  sound.start();
  say('');
  menu.show('garage');
});
$('#race').addEventListener('click', (e) => {
  // It opens under the finger that pressed Start, so the second half of a double click does not count.
  if (link && e.detail && performance.now() - menu.since < 700) return;
  sound.start();
  if (!link) return startRace(menu.kind);
  if (menu.lobby?.left != null) link.ready();
  menu.show('room');
});
$('#back').addEventListener('click', () => {
  if (current === 'menu' && menu.screen === 'garage' && link) menu.show('room');
  else home();
});
$('#meet').addEventListener('click', () => {
  sound.start();
  meet();
});
$<HTMLInputElement>('#join').addEventListener('input', (e) => {
  const box = e.target as HTMLInputElement;
  const code = box.value.toUpperCase().replace(/[^A-Z]/g, '');
  box.value = code;
  if (code.length < 6) return;
  box.value = '';
  box.blur();
  meet(code);
});
$('#start').addEventListener('click', () => {
  sound.start();
  link?.go();
});
$('#code').addEventListener('click', () => {
  // Browsers offer these only on secure pages. The address bar has the same link.
  if (phone && navigator.share) void navigator.share({ url: location.href }).catch(() => {});
  else void navigator.clipboard?.writeText(location.href).then(() => say('Link copied'));
});

let acc = 0;
let shake = 0;
let lastCount = 9;
let camYaw = 0;
let finishAt = 0;
const camPos = new THREE.Vector3();
/** Where the camera wanted to be, and to look, in the last frame. */
const camWas = new THREE.Vector3();
const lookWas = new THREE.Vector3();
const look = new THREE.Vector3();
const focus = new THREE.Vector3();
/** How steeply the road goes down, on a map that goes down a mountain. The camera leans over with it. */
let lean = 0;

/** Phones that allow it are held sideways. The others show a message until they are turned. */
function sideways(): void {
  const turn = screen.orientation as ScreenOrientation & { lock?: (way: string) => Promise<void> };
  void document.documentElement.requestFullscreen?.().then(() => turn.lock?.('landscape')).catch(() => {});
}
// Tapping the message turns the page on a phone that has its rotation locked.
$('#turn').addEventListener('click', sideways);

function startRace(kind: VehicleKind, friends?: { seed: number; kinds: VehicleKind[]; you: number }): void {
  sound.start();
  // Only a tap may ask for the full screen.
  if (phone && navigator.userActivation?.isActive !== false) sideways();
  clear();
  camera.clearViewOffset();
  raceSeed = friends?.seed ?? (Math.random() * 1e9) | 0;
  mine = friends?.you ?? 0;
  race = new Race(stage.track, friends?.kinds ?? [kind], raceSeed);
  actors = new Actors(race);
  scene.add(actors.group);
  menu.group.visible = false;
  lastCount = 9;
  acc = 0;
  finishAt = 0;
  camYaw = Math.atan2(race.racers[mine].vehicle.fwd.x, race.racers[mine].vehicle.fwd.z) + 1.4;
  actors.draw(1, 0);
  actors.focus(mine, focus);
  camPos.copy(focus).add(new THREE.Vector3(0, 9, 0));
  stage.arrive(focus);
  look.copy(focus);
  mode('race');
}
// The button appears under the thumb that was holding the pedal, so only a fresh press counts.
let pressed = false;
$('#again').addEventListener('pointerdown', () => (pressed = performance.now() - resultsAt > 700));
$('#again').addEventListener('click', (e) => {
  if (e.detail && !pressed) return;
  pressed = false;
  if (!link) return startRace(menu.kind);
  clear();
  link.back();
  mine = menu.lobby?.you ?? 0;
  mode('menu');
  menu.show(menu.lobby?.left != null ? 'garage' : 'room');
});
input.onReset = () => {
  if (race && current === 'race' && race.time > 0) race.reset(race.racers[mine]);
};

function heard(e: RaceEvent): number {
  if (director || e.type === 'reset' || e.type === 'fence') return 0;
  const d = actors!.list[e.id].model.root.position.distanceTo(camera.position);
  // Things sound much quieter further away.
  return Math.max(0, 1 - d / 70) ** 2;
}

/** Riders who are still in the air. */
const fallen = new Set<number>();
/** Plays the thump when a flying rider comes down. */
function landings(): void {
  for (const id of fallen) {
    const doll = race!.racers[id].ragdoll;
    const at = doll?.pos;
    if (at && (doll.age < 0.3 || at.y > (stage.track.deckAt(at.x, at.y, at.z) ?? stage.track.heightAt(at.x, at.z)) + 0.75)) continue;
    fallen.delete(id);
    if (at) sound.thump(Math.max(0, 1 - camera.position.distanceTo(at as THREE.Vector3) / 70));
  }
}

function handle(e: RaceEvent): void {
  const { fx, shade, scenery, props } = stage;
  const me = !director && e.type !== 'fence' && e.id === mine;
  if (e.type === 'impact') {
    if (e.landing) sound.land(e.force, heard(e));
    else sound.crash(e.force, heard(e));
    if (e.force > 5) fx.burst(e.at, 6, 4, 3, { kind: 'glow', colour: '#ffcf5a', size: 0.14, life: 0.5, alpha: 1, gravity: 12, grow: 0 });
    if (e.force > 4) fx.burst(e.at, 8, 3, 2, { colour: '#dc9a62', size: 1.1, life: 0.9, alpha: 0.5 });
    if (me) shake = Math.max(shake, Math.min(0.7, e.force * 0.045));
  } else if (e.type === 'splash') {
    const n = Math.min(60, 14 + e.force * 2.2);
    const sun = shade.sun(e.at.x, e.at.y + 1, e.at.z);
    fx.burst(e.at, n, 2 + e.force * 0.28, 2.5 + e.force * 0.3, { kind: 'drop', colour: '#eefbff', size: 0.17, life: 1, alpha: 0.95, gravity: 12, grow: 0, sun });
    fx.burst(e.at, n * 0.6, 1 + e.force * 0.2, 4 + e.force * 0.32, { kind: 'drop', colour: '#8fdcf0', size: 0.11, life: 1.1, alpha: 0.9, gravity: 13, grow: 0, sun });
    fx.burst(e.at, n * 0.5, 1 + e.force * 0.22, 2 + e.force * 0.2, { colour: '#f0fbff', size: 1.3, life: 0.9, alpha: 0.8, gravity: 5, grow: 1.4, sun });
    fx.burst(e.at, 7, 1.5 + e.force * 0.12, 0, { kind: 'foam', colour: '#f2fcff', size: 2.2, life: 2.6, alpha: 0.9, grow: 1.3, sun });
    sound.splash(heard(e));
  } else if (e.type === 'boost') {
    if (me || heard(e) > 0.5) sound.boost(heard(e) * (me ? 1 : 0.4));
    if (me) shake = Math.max(shake, 0.22);
  } else if (e.type === 'thrown') {
    sound.yell(heard(e));
    fallen.add(e.id);
  } else if (e.type === 'fence') {
    scenery.hide(e.prop);
    const p = props[e.prop];
    fx.burst(v3(p.x, p.y + 0.8, p.z), 16, 3, 4, { kind: 'drop', colour: '#a0683d', size: 0.24, life: 1.4, alpha: 1, gravity: 12, grow: 0 });
    if (!director && camera.position.distanceTo(new THREE.Vector3(p.x, p.y, p.z)) < 50) sound.fence(0.8);
  }
}

/** Dust, mud and spray from the back wheels of anybody near the camera. */
function trail(dt: number): void {
  if (!race) return;
  const { fx, shade, track } = stage;
  for (const r of race.racers) {
    const v = r.vehicle;
    const pos = v.pos;
    const speed = Math.abs(v.speed);
    if (v.nitro > 0 && camera.position.distanceToSquared(pos as THREE.Vector3) < 90 ** 2) {
      // Blue flames from the back.
      const lv = v.body.linvel();
      const out = v3(lv.x - v.fwd.x * 9, lv.y, lv.z - v.fwd.z * 9);
      const n = Math.ceil(dt * 150);
      for (let i = 0; i < n; i++) {
        const side = v.kind === 'bike' ? 0 : (i % 2 ? 0.5 : -0.5) * v.spec.half.x;
        const tail = add(pos, rotate(v.rot, v3(side, v.spec.boxY - 0.15, -v.spec.half.z - 0.2 - Math.random() * 0.9)));
        fx.emit(tail, out, { kind: 'glow', colour: i % 2 ? '#2a7dff' : '#59d4ff', size: 0.95, life: 0.26, alpha: 1, spread: 0.6, grow: -0.6 });
        fx.emit(tail, out, { kind: 'glow', colour: '#f2fdff', size: 0.5, life: 0.16, alpha: 1, spread: 0.3, grow: -0.5 });
      }
    }
    if (speed < 5 || !v.grounded || camera.position.distanceToSquared(pos as THREE.Vector3) > (phone ? 60 : 130) ** 2) continue;
    const wheel = v.wheels[2 + Math.floor(Math.random() * 2)];
    if (!wheel.ground) continue;
    const p = add(pos, rotate(v.rot, v3(wheel.local.x, wheel.local.y - v.spec.wheelR * 0.8, wheel.local.z - 0.2)));
    const back = v3(-v.fwd.x * speed * 0.16, 0.9 + speed * 0.03, -v.fwd.z * speed * 0.16);
    const rate = (r.id === mine ? 60 : 34) * (0.35 + speed / 32 + v.sliding);
    if (Math.random() > rate * dt) continue;
    const sun = shade.sun(p.x, p.y + 0.8, p.z);
    if (v.inWater) {
      p.y = WATER_Y + 0.1;
      // Water is thrown out to both sides, with mist behind and a trail of foam left on the surface.
      for (const s of [-1, 1]) {
        const wide = speed * (0.12 + Math.random() * 0.22) * s;
        const from = add(p, v3(v.fwd.z * s * 0.4, 0, -v.fwd.x * s * 0.4));
        const out = v3(v.fwd.x * speed * 0.25 + v.fwd.z * wide, 1.8 + speed * 0.16 * Math.random(), v.fwd.z * speed * 0.25 - v.fwd.x * wide);
        fx.emit(from, out, { kind: 'drop', colour: '#eefbff', size: 0.13, life: 0.8, alpha: 0.95, gravity: 12, grow: 0, sun });
        fx.emit(from, out, { kind: 'drop', colour: '#8fdcf0', size: 0.09, life: 0.8, alpha: 0.9, gravity: 12, spread: 1.6, grow: 0, sun });
        fx.emit(from, out, { colour: '#f0fbff', size: 0.8, life: 0.7, alpha: 0.75, gravity: 7, grow: 1.6, sun });
      }
      if (Math.random() < 0.4) fx.emit(v3(p.x, WATER_Y + 0.03, p.z), v3(0, 0, 0), { kind: 'foam', colour: '#f2fcff', size: 1.5, life: 2.4, alpha: 0.85, grow: 1.2, sun });
    } else if (v.mud > 0.4) {
      const up = v3(back.x, 3.4 + speed * 0.08, back.z);
      for (let i = 0; i < 2; i++) fx.emit(p, up, { kind: 'drop', colour: i ? '#5d3419' : '#7a4825', size: 0.15, life: 0.8, alpha: 1, gravity: 13, spread: 1.5, grow: 0, sun });
      fx.emit(p, back, { colour: '#8a5a36', size: 0.8, life: 0.7, alpha: 0.4, sun });
    } else if (track.map.net) {
      // Snow flies up in a white cloud with lumps in it, and slush in brown drops.
      const soft = 1 - Math.min(1, v.mud * 2.4);
      const icy = track.surfaceAt(pos.x, pos.z) === 'ice';
      fx.emit(p, back, { colour: soft > 0.5 ? '#dfe9f6' : '#b9a898', size: icy ? 0.6 : 0.8 + v.sliding * 0.5, life: icy ? 0.6 : 0.9, alpha: icy ? 0.2 : 0.32, grow: 2.2, sun });
      if (Math.random() < 0.6) fx.emit(p, v3(back.x, 2.4 + speed * 0.08, back.z), { kind: 'drop', colour: soft > 0.5 ? '#ffffff' : '#8d7763', size: 0.13, life: 0.8, alpha: 1, gravity: 12, spread: 1.5, grow: 0, sun });
    } else {
      const green = track.maskAt(pos.x, pos.z, 0) < 0.3 && track.maskAt(pos.x, pos.z, 2) > 0.5;
      fx.emit(p, back, { colour: green ? '#c9bd84' : '#efb986', size: 1.1 + v.sliding * 0.6, life: 1.7, alpha: 0.42, grow: 3.2, sun });
      // Loose dirt that the tyres kick up.
      if (Math.random() < 0.35) fx.emit(p, v3(back.x, 2.2 + speed * 0.07, back.z), { kind: 'drop', colour: green ? '#6d5a2c' : '#a85f33', size: 0.1, life: 0.8, alpha: 1, gravity: 12, spread: 1.3, grow: 0, sun });
    }
  }
}

const map = $<HTMLCanvasElement>('#map');
const pen = map.getContext('2d')!;
const mapX = (x: number): number => ((x + 345) / 690) * 284 + 8;
const mapY = (z: number): number => ((z + 225) / 460) * 200 + 8;
function drawMap(): void {
  const { track } = stage;
  pen.clearRect(0, 0, 300, 220);
  if (track.net) return drawWay();
  pen.lineJoin = pen.lineCap = 'round';
  for (const [w, c] of [[12, 'rgba(60,20,5,.55)'], [7, '#fff']] as const) {
    for (const r of [track.main, ...track.branches]) {
      pen.beginPath();
      r.samples.forEach((p, i) => (i ? pen.lineTo(mapX(p.x), mapY(p.z)) : pen.moveTo(mapX(p.x), mapY(p.z))));
      if (r.closed) pen.closePath();
      pen.lineWidth = r.closed ? w : w - 3;
      pen.strokeStyle = c;
      pen.stroke();
    }
  }
  for (const r of [...race!.racers].reverse()) {
    const p = r.vehicle.pos;
    pen.beginPath();
    pen.arc(mapX(p.x), mapY(p.z), r.id === mine ? 8.5 : 5, 0, 7);
    pen.fillStyle = livery(r.colour).paint;
    pen.fill();
    pen.lineWidth = r.id === mine ? 3.5 : 1.5;
    pen.strokeStyle = r.id === mine ? '#1c1c20' : 'rgba(60,20,5,.7)';
    pen.stroke();
  }
}

const POSTS = { none: '#fff', red: '#ff3b30', black: '#23242a', park: '#ff8a1f', cut: '#ffd21f' };
/** A one-way map is too long to show whole, so this shows the roads ahead, with the finish at the top. */
function drawWay(): void {
  const { track } = stage;
  const me = race!.racers[mine].vehicle.pos;
  const [k, midX, low] = [0.3, 150, 182];
  // Down the mountain is up on this picture, so left and right change places as well.
  const x = (p: { x: number }): number => midX - (p.x - me.x) * k;
  const y = (p: { z: number }): number => low - (p.z - me.z) * k;
  for (const [w, own] of [[11, false], [6, true]] as const) {
    track.routes.forEach((r, i) => {
      pen.beginPath();
      let on = false;
      for (let j = 0; j < r.samples.length; j += 4) {
        const p = r.samples[Math.min(r.samples.length - 1, j)];
        const near = Math.abs(p.z - me.z - 250) < 420;
        if (near) on ? pen.lineTo(x(p), y(p)) : pen.moveTo(x(p), y(p));
        on = near;
      }
      const { mark } = track.net!.ways[i];
      pen.lineWidth = mark === 'cut' ? w - 3 : w;
      pen.strokeStyle = own ? POSTS[mark] : mark === 'black' ? '#fff' : 'rgba(20,40,70,.6)';
      pen.stroke();
    });
  }
  for (const r of [...race!.racers].reverse()) {
    const p = r.vehicle.pos;
    if (Math.abs(p.z - me.z - 250) > 430) continue;
    pen.beginPath();
    pen.arc(x(p), y(p), r.id === mine ? 8.5 : 5, 0, 7);
    pen.fillStyle = livery(r.colour).paint;
    pen.fill();
    pen.lineWidth = r.id === mine ? 3.5 : 1.5;
    pen.strokeStyle = r.id === mine ? '#1c1c20' : 'rgba(20,40,70,.8)';
    pen.stroke();
  }
}

const nth = (n: number): string => (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
const clock = (t: number): string => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
const set = (q: string, html: string): void => {
  const e = $(q);
  if (e.innerHTML !== html) e.innerHTML = html;
};

function hud(): void {
  const r = race!;
  const me = r.racers[mine];
  set('#place', `${me.place}<small>${nth(me.place)}</small>`);
  const { track } = stage;
  const left = Math.max(0, track.distance(r.laps) - me.progress);
  set('#lap', track.net ? `${(left / 1000).toFixed(1)} km` : `${Math.min(r.laps, Math.max(1, Math.floor(me.progress / track.length) + 1))}/${r.laps}`);
  set('#speed', `${Math.round(Math.abs(me.vehicle.speed) * 3.6)}<small> km/h</small>`);
  const count = Math.ceil(-r.time);
  if (count !== lastCount && count <= 3 && count >= 0) {
    if (count) sound.beep();
    else sound.go();
    lastCount = count;
  }
  set('#big', r.time < 0 && count <= 3 ? String(count) : r.time < 0.9 && r.time >= 0 ? 'Go!' : me.finishedAt !== null ? `${me.place}${nth(me.place)}` : '');
  drawMap();
}

function results(): void {
  const list = $('#results ol');
  list.innerHTML = '';
  for (const r of race!.standings) {
    const li = document.createElement('li');
    li.className = r.id === mine ? 'me' : '';
    const dot = document.createElement('i');
    dot.style.background = livery(r.colour).paint;
    const cells = [String(r.place), nameOf(r.id), r.finishedAt === null ? '' : clock(r.finishedAt)].map((t) => {
      const s = document.createElement('span');
      s.textContent = t;
      return s;
    });
    li.append(cells[0], dot, cells[1], cells[2]);
    list.append(li);
  }
}

/**
 * Moves `at` towards something that went from `was` to `now` during this frame. The distance it stays behind is the same
 * for short and long frames. Otherwise everything on the screen would jump whenever the frames are uneven.
 */
function chase(at: number, was: number, now: number, rate: number, dt: number): number {
  if (dt <= 0) return at;
  const lag = (now - was) / dt / rate;
  return now - lag - (was - at - lag) * Math.exp(-rate * dt);
}

function moveCamera(dt: number): void {
  const portrait = innerWidth < innerHeight;
  if (current === 'menu') {
    if (menu.screen !== 'home') {
      menu.frame(dt);
      focus.copy(menu.focus);
    } else if (director) {
      director.frame(camera, dt);
      focus.copy(director.focus);
      // The title is on the left, so the vehicles are a little to the right.
      if (portrait) camera.setViewOffset(innerWidth, innerHeight, 0, -innerHeight * 0.1, innerWidth, innerHeight);
      else camera.setViewOffset(innerWidth, innerHeight, -innerWidth * 0.17, 0, innerWidth, innerHeight);
    }
    camera.updateProjectionMatrix();
    return;
  }
  if (!race || !actors) return;
  const me = race.racers[mine];
  const v = me.vehicle;
  actors.focus(mine, focus);
  const flying = !!me.ragdoll;
  const lv = v.body.linvel();
  const fast = Math.hypot(lv.x, lv.z);
  if (!flying) {
    // Follow where the vehicle is going, mixed with where it points, so that slides look good.
    const nose = Math.atan2(v.fwd.x, v.fwd.z);
    let want = nose;
    if (fast > 6 && v.speed > 0) {
      const go = Math.atan2(lv.x, lv.z);
      want = nose + Math.atan2(Math.sin(go - nose), Math.cos(go - nose)) * 0.45;
    }
    camYaw += Math.atan2(Math.sin(want - camYaw), Math.cos(want - camYaw)) * (1 - Math.exp(-5.5 * dt));
  }
  if (me.finishedAt !== null) camYaw += dt * 0.7;
  const size = { jeep: 6.9, buggy: 6.7, truck: 9, bike: 5.4 }[v.kind] + (portrait ? 3 : 0);
  const back = size + fast * 0.05;
  if (stage.track.net && !flying && v.grounded) lean += (clamp(-v.fwd.y, 0, 0.5) - lean) * (1 - Math.exp(-3 * dt));
  if (!stage.track.net) lean = 0;
  const target = new THREE.Vector3(focus.x - Math.sin(camYaw) * back, focus.y + size * 0.4 + 0.3 + back * lean * 2.3, focus.z - Math.cos(camYaw) * back);
  // Stick to the vehicle along the ground, and follow it up and down more slowly, so that jumps feel high.
  const k = flying ? 3.5 : 16;
  const ahead = new THREE.Vector3(focus.x + Math.sin(camYaw) * 4, focus.y + size * 0.17 - 7 * lean, focus.z + Math.cos(camYaw) * 4);
  // After a respawn there is no path to follow.
  if (camWas.distanceToSquared(target) > 100) {
    camWas.copy(target);
    lookWas.copy(ahead);
  }
  camPos.x = chase(camPos.x, camWas.x, target.x, k, dt);
  camPos.z = chase(camPos.z, camWas.z, target.z, k, dt);
  camPos.y = chase(camPos.y, camWas.y, target.y, 6.5, dt);
  camWas.copy(target);
  camPos.y = Math.max(camPos.y, stage.track.heightAt(camPos.x, camPos.z) + 1.1, WATER_Y + 0.8);
  look.set(chase(look.x, lookWas.x, ahead.x, 18, dt), chase(look.y, lookWas.y, ahead.y, 18, dt), chase(look.z, lookWas.z, ahead.z, 18, dt));
  lookWas.copy(ahead);
  camera.position.copy(camPos);
  shake *= Math.max(0, 1 - dt * 6);
  camera.position.x += (Math.random() - 0.5) * shake;
  camera.position.y += (Math.random() - 0.5) * shake;
  camera.lookAt(look);
  const fov = (portrait ? 74 : 60) + Math.min(16, fast * 0.42) + (v.nitro > 0 ? 13 : 0);
  camera.fov += (fov - camera.fov) * Math.min(1, dt * 4);
  camera.updateProjectionMatrix();
}

/** The shadow box follows the action in whole steps, which stops the shadow edges from shimmering. */
function light(): void {
  const step = (span * 2) / sun.shadow.mapSize.x * 8;
  tmp.set(Math.round(focus.x / step) * step, Math.round(focus.y / step) * step, Math.round(focus.z / step) * step);
  sun.target.position.copy(tmp);
  sun.position.copy(tmp).addScaledVector(SUN_DIR, 170);
}
const paint = (): void => (composer ? composer.render() : renderer.render(scene, camera));

let last = performance.now();
/** The landing page is one still picture on a slow machine, and for people who ask for less movement. */
let still = matchMedia('(prefers-reduced-motion: reduce)').matches;
let slow = 0;
let quick = 0;
let clockT = 0;
const tmp = new THREE.Vector3();

function frame(now: number): void {
  requestAnimationFrame(frame);
  const real = (now - last) / 1000;
  const dt = Math.min(0.1, real);
  last = now;
  const landing = current === 'menu' && menu.screen === 'home';
  if (landing && still && drawn) return;
  drawn = landing;
  clockT += dt;

  menu.group.visible = current === 'menu' && menu.screen !== 'home';
  if (actors) actors.group.visible = !menu.group.visible;
  if (current === 'menu' && race && actors) {
    if (menu.screen === 'home' && !(phone && innerWidth < innerHeight)) {
      acc += dt;
      while (acc >= DT) {
        race.step();
        actors.capture();
        acc -= DT;
      }
      actors.draw(acc / DT, dt);
      for (const e of race.events) handle(e);
      race.events = [];
      trail(dt);
      // A one-way map comes to an end, so the race behind the landing page starts again.
      if (director && stage.track.net && race.racers.some((r) => r.finishedAt !== null)) {
        clear();
        home();
      }
    }
  } else if (race && actors) {
    // The race waits while a phone is upright, unless there are friends in it.
    const upright = phone && innerWidth < innerHeight;
    if (!upright || link) acc += dt;
    const me = race.racers[mine];
    input.read(dt, me.controls);
    if (autopilot) me.bot = true;
    while (acc >= DT) {
      race.step();
      actors.capture();
      acc -= DT;
    }
    link?.tick();
    actors.draw(acc / DT, dt);
    for (const e of race.events) handle(e);
    race.events = [];
    trail(dt);
    hud();
    landings();
    const v = me.vehicle;
    sound.drive(current !== 'race' || me.ragdoll || upright ? null : {
      kind: v.kind, speed: v.speed, throttle: race.time < 0 ? input.throttle : me.controls.throttle, brake: me.controls.brake,
      sliding: v.sliding, grounded: v.grounded > 0, surface: v.inWater ? 'water' : stage.track.net ? stage.track.surfaceAt(v.pos.x, v.pos.z) : v.mud > 0.4 ? 'mud' : 'dirt',
    }, dt);
    if (me.finishedAt !== null) {
      finishAt ||= race.time;
      if (race.time - finishAt > 4) {
        if (current === 'race') mode('results');
        results();
      }
    }
  }
  moveCamera(dt);
  view?.();
  // Mist hangs where the waterfall lands.
  const { foot, fx } = stage;
  if (foot && camera.position.distanceToSquared(foot as THREE.Vector3) < 170 ** 2 && Math.random() < dt * 14) {
    fx.emit(add(foot, v3((Math.random() - 0.5) * 13, 0.4, Math.random() * 3)), v3(0, 1.6, 1.4), { colour: '#f4fcff', size: 4, life: 3, alpha: 0.42, grow: 1.4 });
  }
  stage.tick(clockT, dt, camera);
  light();
  paint();

  // Drop the resolution a little when the machine cannot keep up, and raise it again when it can.
  if (real < 0.25) {
    // One slow frame in four is enough to look jerky.
    slow = real > 1 / 45 ? slow + 3 : Math.max(0, slow - 1);
    quick = real < 1 / 55 ? quick + 1 : 0;
    if (slow > 80 && landing && ratio <= 0.75) still = true;
    if (slow > 80 && ratio > 0.75) {
      ratio = Math.max(0.75, ratio * 0.85);
      if (raised) best = ratio;
      raised = false;
      slow = quick = 0;
      resize();
    } else if (quick > 900 && ratio < best) {
      ratio = Math.min(best, ratio * 1.1);
      raised = true;
      quick = 0;
      resize();
    }
  }
}
if (import.meta.env.DEV) {
  // Lets a test drive the game from outside.
  Object.assign(window, {
    game: {
      startRace, useMap, get stage() { return stage; }, menu, get director() { return director; }, look: (f: typeof view) => (view = f), get race() { return race; }, get info() { return renderer.info.render; }, get ratio() { return ratio; }, camera, scene,
      auto: (on: boolean) => (autopilot = on),
    },
  });
}
menu.pictures(() => {
  camera.aspect = 1.6;
  camera.clearViewOffset();
  camera.updateProjectionMatrix();
  focus.copy(menu.focus);
  light();
  renderer.setPixelRatio(1);
  renderer.setSize(240, 150, false);
  composer?.setPixelRatio(1);
  composer?.setSize(240, 150);
  paint();
  return renderer.domElement.toDataURL('image/jpeg', 0.85);
});
resize();
// A link from a friend goes straight to their game.
const invited = new URLSearchParams(location.search).get('game');
home();
requestAnimationFrame(frame);
if (invited) meet(invited);
sound.preload();
