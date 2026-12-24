import * as THREE from 'three';
import type { Tell } from './net/wire';
import { livery, buildSeatedRider, buildVehicle, type VehicleModel } from './render/models';
import { MAP_IDS, MAPS, type MapId } from './sim/maps';
import type { Track } from './sim/track';
import { KINDS, SPECS, type VehicleKind } from './sim/vehicle';

type Lobby = Extract<Tell, { t: 'room' }>;
export type Screen = 'home' | 'garage' | 'room';

const ABOUT: Record<VehicleKind, { name: string; line: string; far: number; top: number }> = {
  jeep: { name: 'Jeep', line: 'Does everything well, and shrugs off a bump.', far: 7.4, top: 1.9 },
  bike: { name: 'Dirt bike', line: 'The fastest of all, until something hits you.', far: 5.2, top: 1.7 },
  buggy: { name: 'Buggy', line: 'Quick, light and happy in the air.', far: 7.2, top: 1.6 },
  truck: { name: 'Truck', line: 'Slow to start. Everybody else moves over.', far: 9.6, top: 2.5 },
};
/** How each vehicle compares with the others, from a quarter to a full bar. */
function bars(kind: VehicleKind): number[] {
  return ([(k) => SPECS[k].vmax, (k) => SPECS[k].grip, (k) => Math.log(SPECS[k].mass)] as ((k: VehicleKind) => number)[]).map((of) => {
    const all = KINDS.map(of);
    const [low, high] = [Math.min(...all), Math.max(...all)];
    return 25 + (75 * (of(kind) - low)) / (high - low);
  });
}

const $ = <T extends HTMLElement>(q: string): T => document.querySelector<T>(q)!;
const ease = (t: number): number => 1 - (1 - Math.min(1, t)) ** 3;
const ROW = 4;

/** Darkens the ground under a parked vehicle, where the sun's shadow alone leaves it looking as if it floats. */
const underneath = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -40, color: '#1c0d08' });
{
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const fade = g.createRadialGradient(32, 32, 4, 32, 32, 32);
  fade.addColorStop(0, 'rgb(255 255 255 / .8)');
  fade.addColorStop(0.55, 'rgb(255 255 255 / .55)');
  fade.addColorStop(1, 'rgb(255 255 255 / 0)');
  g.fillStyle = fade;
  g.fillRect(0, 0, 64, 64);
  underneath.map = new THREE.CanvasTexture(c);
}
const flat = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

interface Parked {
  kind: VehicleKind;
  colour: number;
  model: VehicleModel;
  /** Where it rolls to, across the road and along it. */
  lane: number;
  along: number;
  atLane: number;
  atAlong: number;
  name: HTMLElement;
}

/** The screens around a race: the landing page, the garage, and the room where friends meet on the start line. */
export class Menu {
  readonly group = new THREE.Group();
  readonly focus = new THREE.Vector3();
  screen: Screen = 'home';
  /** When this screen opened. */
  since = 0;
  kind: VehicleKind;
  lobby: Lobby | null = null;
  onKind: (kind: VehicleKind) => void = () => {};
  private spot: { x: number; y: number; z: number; tx: number; tz: number };
  private readonly shown: { kind: VehicleKind; model: VehicleModel; from: number; at: number; leaving: boolean }[] = [];
  private spin = 0;
  private far = 7;
  private grid: Parked[] = [];
  private endsAt: number | null = null;
  private readonly at = new THREE.Vector3();

  constructor(private track: Track, private readonly camera: THREE.PerspectiveCamera, view: HTMLElement, kind: VehicleKind) {
    this.kind = kind;
    this.spot = track.sampleAt(track.main, track.startS + 14);
    this.far = ABOUT[kind].far;
    for (const k of KINDS) {
      const b = document.createElement('button');
      b.dataset.kind = k;
      b.ariaLabel = ABOUT[k].name;
      b.addEventListener('click', () => this.pick(k));
      $('#picks').append(b);
    }
    for (const id of MAP_IDS) {
      const b = document.createElement('button');
      b.dataset.map = id;
      b.textContent = MAPS[id].name;
      b.addEventListener('click', () => this.onMap(id));
      $('#maps').append(b);
    }
    let down = 0;
    view.addEventListener('pointerdown', (e) => (down = e.clientX));
    const open = (): boolean => document.body.classList.contains('menu');
    view.addEventListener('pointerup', (e) => {
      if (!open()) return;
      const far = e.clientX - down;
      if (this.screen === 'garage' && Math.abs(far) > 40) this.next(far < 0 ? 1 : -1);
      else if (this.screen === 'room' && Math.abs(far) < 10 && this.hits(e)) this.show('garage');
    });
    addEventListener('keydown', (e) => {
      if (this.screen !== 'garage' || !open()) return;
      if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') this.next(e.code === 'ArrowRight' ? 1 : -1);
    });
    this.write();
  }

  onMap: (id: MapId) => void = () => {};
  /** Moves everything to the start line of another map. */
  setMap(id: MapId, track: Track): void {
    this.track = track;
    this.spot = track.sampleAt(track.main, track.startS + 14);
    for (const b of document.querySelectorAll<HTMLElement>('#maps button')) b.ariaPressed = String(b.dataset.map === id);
    document.body.dataset.map = id;
  }

  /** Calls back with the place that the menu looks at. */
  settle(f: (at: THREE.Vector3) => void): void {
    f(this.focus.set(this.spot.x, this.spot.y, this.spot.z));
  }

  /** Takes a small picture of each vehicle for the buttons. */
  pictures(take: () => string): void {
    for (const b of document.querySelectorAll<HTMLElement>('#picks button')) {
      const kind = b.dataset.kind as VehicleKind;
      const model = this.build(kind, 0);
      this.stand(model, 0, 0, 0.65, kind);
      this.group.add(model.root);
      this.aim(ABOUT[kind].far * 0.92, 0);
      b.style.backgroundImage = `url(${take()})`;
      this.group.remove(model.root);
    }
  }

  show(screen: Screen): void {
    this.screen = screen;
    this.since = performance.now();
    document.body.dataset.screen = screen;
    if (screen === 'garage') this.park(0);
    // The picture dips for a moment, which hides the jump to another place.
    const dip = $('#dip');
    dip.getAnimations().forEach((a) => a.cancel());
    dip.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 420, easing: 'ease-out' });
    this.write();
  }

  pick(kind: VehicleKind, way = Math.sign(KINDS.indexOf(kind) - KINDS.indexOf(this.kind))): void {
    if (kind === this.kind) return;
    this.kind = kind;
    this.park(way);
    this.write();
    this.onKind(kind);
  }

  private next(way: number): void {
    this.pick(KINDS[(KINDS.indexOf(this.kind) + way + KINDS.length) % KINDS.length], way);
  }

  private get colour(): number {
    return this.lobby?.you ?? 0;
  }

  private build(kind: VehicleKind, colour: number): VehicleModel {
    const model = buildVehicle(kind, colour);
    if (kind === 'bike') model.tilt.add(buildSeatedRider(colour));
    const s = SPECS[kind];
    const dark = new THREE.Mesh(flat, underneath);
    dark.scale.set((s.wheelX + s.wheelR) * 2.5, 1, (s.front + s.wheelR) * 2.6);
    dark.position.y = s.wheelY - s.wheelR + 0.02;
    model.root.add(dark);
    return model;
  }

  /** Puts a vehicle on the road, `lane` metres across from the middle and `along` metres past the usual place. */
  private stand(model: VehicleModel, lane: number, along: number, yaw: number, kind: VehicleKind): void {
    const { spot } = this;
    const x = spot.x - spot.tz * lane + spot.tx * along;
    const z = spot.z + spot.tx * lane + spot.tz * along;
    const s = SPECS[kind];
    model.root.position.set(x, this.track.heightAt(x, z) + s.wheelR - s.wheelY, z);
    model.root.rotation.y = Math.atan2(spot.tx, spot.tz) + yaw;
  }

  /** Brings the picked vehicle into the garage, and sends the one before it out on the other side. */
  private park(way: number): void {
    for (const s of this.shown) if (way && !s.leaving) Object.assign(s, { leaving: true, from: -way, at: performance.now() });
    if (!way) for (const s of this.shown.splice(0)) this.group.remove(s.model.root);
    const model = this.build(this.kind, this.colour);
    this.group.add(model.root);
    this.shown.push({ kind: this.kind, model, from: way, at: performance.now(), leaving: false });
  }

  /** Points the camera at the vehicle on the start line. `right` is how far it moves off the middle of the screen. */
  private aim(far: number, right: number, down = 0): void {
    const { spot, camera } = this;
    const yaw = Math.atan2(spot.tx, spot.tz) + 0.12;
    this.focus.set(spot.x, spot.y, spot.z);
    camera.position.set(spot.x + Math.sin(yaw) * far, spot.y + 1.75, spot.z + Math.cos(yaw) * far);
    camera.lookAt(spot.x, spot.y + 1, spot.z);
    camera.fov = 34;
    const [w, h] = [innerWidth, innerHeight];
    camera.setViewOffset(w, h, -w * right, -h * down, w, h);
  }

  setLobby(l: Lobby | null): void {
    const before = this.lobby;
    this.lobby = l;
    this.endsAt = l?.left == null ? null : performance.now() + l.left;
    if (l) {
      const repaint = before?.you !== l.you && this.screen === 'garage';
      this.lineUp(l);
      if (repaint) this.park(0);
    } else {
      for (const p of this.grid) {
        this.group.remove(p.model.root);
        p.name.remove();
      }
      this.grid = [];
    }
    this.write();
  }

  /** You are at the end of the front row on your own screen. The others keep the order in which they came. */
  private lineUp(l: Lobby): void {
    const front = Math.min(ROW, l.kinds.length);
    const others = l.kinds.map((_, i) => i).filter((i) => i !== l.you);
    const order = [...others.slice(0, front - 1), l.you, ...others.slice(front - 1)];
    const old = this.grid;
    this.grid = order.map((id, i) => {
      const row = Math.floor(i / ROW);
      const n = Math.min(ROW, order.length - row * ROW);
      const kind = l.kinds[id];
      const lane = (n / 2 - 0.5 - (i % ROW)) * (row ? 4.3 : 3.9) + (row % 2 ? 1.6 : 0);
      const along = -row * 6;
      const was = old.find((p) => p.colour === id);
      const name = was?.name ?? document.createElement('span');
      if (was && was.kind === kind) return Object.assign(was, { lane, along });
      const model = this.build(kind, id);
      if (was) this.group.remove(was.model.root);
      this.group.add(model.root);
      return { kind, colour: id, model, lane, along, atLane: was?.atLane ?? lane, atAlong: was?.atAlong ?? along - 14, name };
    });
    for (const p of old) {
      if (this.grid.some((q) => q.colour === p.colour)) continue;
      this.group.remove(p.model.root);
      p.name.remove();
    }
  }

  nameOf: (id: number) => string = String;

  /** Writes everything that does not change from frame to frame. */
  private write(): void {
    const about = ABOUT[this.kind];
    $('#about h2').textContent = about.name;
    $('#about p').textContent = about.line;
    document.querySelectorAll<HTMLElement>('#about u').forEach((u, i) => u.style.setProperty('--w', `${bars(this.kind)[i]}%`));
    for (const b of document.querySelectorAll<HTMLElement>('#picks button')) b.ariaPressed = String(b.dataset.kind === this.kind);
    const l = this.lobby;
    $('#race').textContent = l ? 'Ready' : 'Race';
    if (!l) return;
    const picking = l.left !== null;
    $('#code').textContent = l.code;
    const start = $<HTMLButtonElement>('#start');
    start.disabled = l.racing;
    start.textContent = l.racing ? 'Racing' : 'Start';
    start.hidden = picking;
    const rest = this.grid.slice(ROW).map((p) => {
      const li = document.createElement('li');
      const dot = document.createElement('i');
      dot.style.background = livery(p.colour).paint;
      li.classList.toggle('wait', picking && !l.ready[p.colour]);
      li.append(dot, this.nameOf(p.colour));
      return li;
    });
    $('#others').replaceChildren(...rest);
    $('#others').classList.toggle('crowd', rest.length > 8);
    $('#names').replaceChildren(...this.grid.slice(0, ROW).map((p) => {
      const waits = picking && !l.ready[p.colour];
      const me = p.colour === l.you;
      p.name.textContent = `${this.nameOf(p.colour)}${waits && !me ? '…' : ''}`;
      p.name.className = me ? 'me' : waits ? 'wait' : '';
      return p.name;
    }));
  }

  private hits(e: PointerEvent): boolean {
    const mine = this.grid.find((p) => p.colour === this.lobby?.you);
    if (!mine) return false;
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2), this.camera);
    return ray.intersectObject(mine.model.root, true).length > 0;
  }

  /** Call this once per frame, except on the landing page, where the race behind it has the camera. */
  frame(dt: number): void {
    const now = performance.now();
    const portrait = innerWidth < innerHeight;
    this.count(now);
    for (const s of this.shown) s.model.root.visible = this.screen === 'garage';
    for (const p of this.grid) p.model.root.visible = this.screen === 'room';
    if (this.screen === 'garage') {
      this.spin += dt * 0.35;
      this.far += (ABOUT[this.kind].far * (portrait ? 1.5 : 1) - this.far) * Math.min(1, dt * 7);
      for (const s of [...this.shown]) {
        const t = ease((now - s.at) / 450);
        const away = s.from * (s.leaving ? t : 1 - t) * 11;
        this.stand(s.model, away, 0, 0.75 + this.spin, s.kind);
        if (s.leaving && t >= 1) {
          this.group.remove(s.model.root);
          this.shown.splice(this.shown.indexOf(s), 1);
        }
      }
      this.aim(this.far, portrait ? 0 : 0.2, portrait ? 0.12 : 0.02);
      return;
    }
    const { spot, camera } = this;
    for (const p of this.grid) {
      const k = Math.min(1, dt * 3.2);
      p.atLane += (p.lane - p.atLane) * k;
      const move = (p.along - p.atAlong) * k;
      p.atAlong += move;
      for (const w of p.model.wheels) w.spin.rotation.x += move / SPECS[p.kind].wheelR;
      this.stand(p.model, p.atLane, p.atAlong, -0.32, p.kind);
    }
    const rows = Math.ceil(this.grid.length / ROW);
    const yaw = Math.atan2(spot.tx, spot.tz);
    const far = Math.max(14.5, portrait ? 19 / camera.aspect : 0);
    camera.position.set(spot.x + Math.sin(yaw) * far, spot.y + 2.1 + Math.min(4, (rows - 1) * 1.6), spot.z + Math.cos(yaw) * far);
    camera.lookAt(spot.x, spot.y + 1.9, spot.z);
    camera.fov = 44;
    // The list of names is on the left, so a big group moves over.
    camera.setViewOffset(innerWidth, innerHeight, this.grid.length > ROW && !portrait ? -innerWidth * 0.07 : 0, 0, innerWidth, innerHeight);
    this.focus.set(spot.x, spot.y, spot.z);
    camera.updateMatrixWorld();
    for (const p of this.grid.slice(0, ROW)) {
      this.at.copy(p.model.root.position);
      this.at.y += ABOUT[p.kind].top;
      this.at.project(camera);
      p.name.style.translate = `calc(${((this.at.x * 0.5 + 0.5) * innerWidth).toFixed(1)}px - 50%) calc(${((0.5 - this.at.y * 0.5) * innerHeight).toFixed(1)}px - 100%)`;
    }
  }

  private secs = -1;
  onTick: (left: number) => void = () => {};
  private count(now: number): void {
    const left = this.endsAt === null ? -1 : Math.max(0, Math.ceil((this.endsAt - now) / 1000));
    if (left === this.secs) return;
    this.secs = left;
    const time = $('#time');
    time.textContent = left < 0 ? '' : String(left);
    time.classList.toggle('hot', left <= 5);
    if (left >= 0) this.onTick(left);
  }
}
