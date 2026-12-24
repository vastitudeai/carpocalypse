import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { rng } from '../sim/noise';
import { BOOST, buildBoosts } from '../sim/boosts';
import type { Cliff } from '../sim/cliffs';
import { landmarks, type Prop, type PropKind } from '../sim/props';
import { WATER_Y, type Track } from '../sim/track';
import type { V3 } from '../sim/vec';
import { Kit } from './kit';
import { blades, plantGeometry, plantMaterial } from './plants';
import { boulderGeometry, cliffGeometry, noiseTile, ROCK_GLSL, rockMaterial, Shade, shadeWith, SUN_DIR, withLight } from './rock';

/** The ground. It is drawn from the same heights that the physics uses, so wheels touch what you see. */
export function buildGround(track: Track, shade: Shade): THREE.Group {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 });
  mat.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aMask; attribute float aAcross; attribute vec2 aLight; varying vec2 vL; varying float vA; varying vec4 vMask; varying vec3 vW; varying vec3 vN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMask = aMask; vL = aLight; vA = aAcross; vW = position; vN = normal;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vA; varying vec2 vL; varying vec4 vMask; varying vec3 vW; varying vec3 vN;\nfloat h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }\n${ROCK_GLSL}`)
      .replace('#include <color_fragment>', /* glsl */ `
        vec2 p = vW.xz;
        float n1 = fb(p * 0.35), n2 = fb(p * 1.7), big = fb(p * 0.045);
        vec3 sand = mix(vec3(0.80,0.31,0.11), vec3(0.96,0.52,0.22), n1*0.6 + big*0.5);
        vec3 grass = mix(vec3(0.25,0.47,0.07), vec3(0.55,0.70,0.13), n2*0.55 + big*0.5);
        float g = smoothstep(0.42, 0.62, vMask.z + (n1 - 0.5) * 0.55 + (n2 - 0.5) * 0.25);
        vec3 col = mix(sand, grass, g * 0.93);

        // Bare rock on anything steep.
        float steep = 1.0 - normalize(vN).y;
        float hgt;
        vec3 rock = rockColour(vW, normalize(vN), hgt);
        float r = smoothstep(0.2, 0.34, steep + (n2 - 0.5) * 0.12);
        col = mix(col, rock, r);

        // Packed dirt road, with two darker worn lines and loose edges.
        float road = smoothstep(0.35, 0.6, vMask.x + (n1 - 0.5) * 0.4);
        vec3 dirt = mix(vec3(0.80,0.44,0.21), vec3(0.97,0.65,0.37), n1 * 0.7 + n2 * 0.3);
        dirt *= 0.86 + 0.24 * vn(p * 5.0);
        // Worn wheel lines, which wander a little, and a ridge of loose dirt between them.
        float wob = (fb(p * 0.07) - 0.5) * 2.6;
        float ruts = 0.0;
        for (int i = 0; i < 4; i++) { float c = 0.9 + float(i) * 2.15; ruts = max(ruts, 1.0 - smoothstep(0.22, 0.72, abs(abs(vA + wob * 0.5) - c))); }
        float tread = 0.72 + 0.28 * step(0.45, vn(p * 6.5));
        dirt = mix(dirt, dirt * vec3(0.70,0.60,0.52), ruts * tread * (0.45 + 0.55 * n1));
        dirt = mix(dirt, vec3(1.0,0.74,0.46), (1.0 - ruts) * smoothstep(0.62, 0.8, n2) * 0.5);
        // Scattered stones.
        vec2 sc = p * 1.9; vec2 cell = floor(sc); vec2 o = vec2(h21(cell), h21(cell + 9.7)) * 0.6 + 0.2;
        float st = step(0.86, h21(cell + 3.3)) * (1.0 - smoothstep(0.12, 0.2, length(fract(sc) - o)));
        col = mix(col, dirt, road * (1.0 - r * 0.6));
        col = mix(col, mix(vec3(0.62,0.30,0.16), vec3(0.98,0.70,0.46), h21(cell)), st * (1.0 - r) * (1.0 - g) * 0.85);
        float mud = smoothstep(0.35, 0.65, vMask.y + (n1 - 0.5) * 0.35);
        vec3 mudc = mix(vec3(0.27,0.13,0.06), vec3(0.50,0.27,0.13), n2) * (1.0 - ruts * 0.35);
        float puddle = mud * smoothstep(0.6, 0.68, fb(p * 0.16 + 4.0));
        col = mix(col, mudc, mud);
        col = mix(col, vec3(0.30,0.55,0.74), puddle * 0.8);

        // Wet sand beside the river, and a pale river bed below it.
        col = mix(col, vec3(0.80,0.60,0.36), vMask.w * (1.0 - r) * 0.85);
        diffuseColor.rgb = pow(col, vec3(1.45));
      `)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.12, puddle); roughnessFactor = mix(roughnessFactor, 0.5, mud * (1.0 - puddle));')
      .replace('#include <normal_fragment_maps>', /* glsl */ `
        float e = 0.22;
        float b0 = fb(p * 1.3), bx = fb((p + vec2(e, 0.0)) * 1.3), bz = fb((p + vec2(0.0, e)) * 1.3);
        vec3 wn = vec3(b0 - bx, 0.0, b0 - bz) * 0.9 * (1.0 - puddle) * (1.0 - r);
        normal = normalize(normal + (viewMatrix * vec4(wn, 0.0)).xyz);
        normal = dent(-vViewPosition, normal, hgt, r * 0.4);
      `);
    shadeWith(s);
  };
  const group = new THREE.Group();
  const C = 58;
  const at = (ix: number, iz: number): number => track.heights[ix * (track.world.nz + 1) + iz];
  for (let cx = 0; cx < track.world.nx; cx += C) {
    for (let cz = 0; cz < track.world.nz; cz += C) {
      const w = Math.min(C, track.world.nx - cx);
      const h = Math.min(C, track.world.nz - cz);
      const pos: number[] = [];
      const nor: number[] = [];
      const mask: number[] = [];
      const across: number[] = [];
      const light: number[] = [];
      const idx: number[] = [];
      for (let i = 0; i <= w; i++) {
        for (let j = 0; j <= h; j++) {
          const ix = cx + i;
          const iz = cz + j;
          pos.push(ix * track.world.cell - track.world.halfX, at(ix, iz), iz * track.world.cell - track.world.halfZ);
          const hx = at(Math.min(track.world.nx, ix + 1), iz) - at(Math.max(0, ix - 1), iz);
          const hz = at(ix, Math.min(track.world.nz, iz + 1)) - at(ix, Math.max(0, iz - 1));
          const l = Math.hypot(hx, 4, hz);
          nor.push(-hx / l, 4 / l, -hz / l);
          const k = (ix * (track.world.nz + 1) + iz) * 4;
          mask.push(track.masks[k], track.masks[k + 1], track.masks[k + 2], track.masks[k + 3]);
          across.push(track.across[k / 4]);
          const [x, y, z] = pos.slice(-3);
          light.push(shade.sun(x, y + 0.5, z), shade.sky(x, y, z));
          if (i < w && j < h) {
            const a = i * (h + 1) + j;
            const b = a + h + 1;
            // This is the same diagonal that the physics uses for each square.
            idx.push(a, a + 1, b, b, a + 1, b + 1);
          }
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      geo.setAttribute('aMask', new THREE.Float32BufferAttribute(mask, 4));
      geo.setAttribute('aLight', new THREE.Float32BufferAttribute(light, 2));
      geo.setAttribute('aAcross', new THREE.Float32BufferAttribute(across, 1));
      geo.setIndex(idx);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true;
      mesh.castShadow = true;
      group.add(mesh);
    }
  }
  return group;
}

/** Blue sky, puffy clouds and far-off mesas, so that the canyon does not end at its walls. */
export function buildSky(mesa = true): THREE.Group {
  const g = new THREE.Group();
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(1500, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, uniforms: { uSun: { value: SUN_DIR } },
      vertexShader: 'varying vec3 vD; void main(){ vD = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: /* glsl */ `
        varying vec3 vD; uniform vec3 uSun;
        void main(){ vec3 d = normalize(vD); float h = max(d.y, 0.0);
          vec3 c = mix(vec3(0.62,0.83,0.95), vec3(0.04,0.33,0.86), pow(smoothstep(0.0, 0.62, h), 0.72));
          float low = pow(max(dot(normalize(vec3(d.x, 0.0, d.z)), normalize(vec3(uSun.x, 0.0, uSun.z))), 0.0), 2.0) * (1.0 - smoothstep(0.0, 0.5, h));
          c = mix(c, vec3(1.0,0.86,0.62), low * 0.75);
          float s = max(dot(d, uSun), 0.0);
          c += vec3(1.0,0.82,0.5) * (pow(s, 7.0) * 0.16 + pow(s, 90.0) * 0.5) + vec3(1.0,0.95,0.8) * smoothstep(0.9988, 0.9994, s) * 2.0;
          gl_FragColor = vec4(c, 1.0);
          #include <colorspace_fragment>
        }`,
    }),
  );
  g.add(sky);
  const r = rng(5);
  const puffs: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2 + r() * 0.2;
    const d = 850 + r() * 350;
    const base = 190 + r() * 210;
    const size = 26 + r() * 34;
    for (let k = 0; k < 9; k++) {
      const t = (k / 8) * 2 - 1;
      const s = size * (1 - Math.abs(t) * 0.55) * (0.7 + r() * 0.5);
      puffs.push(new THREE.IcosahedronGeometry(1, 3).scale(s * 1.25, s * 0.62, s).translate(
        Math.cos(a) * d - Math.sin(a) * t * size * 3, base + s * 0.35 + r() * 8, Math.sin(a) * d + Math.cos(a) * t * size * 3,
      ));
    }
  }
  const clouds = new THREE.Mesh(
    mergeGeometries(puffs),
    new THREE.ShaderMaterial({
      uniforms: { uSun: { value: SUN_DIR } },
      vertexShader: 'varying vec3 vN; void main(){ vN = normal; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `varying vec3 vN; uniform vec3 uSun; void main(){ vec3 n = normalize(vN); float l = smoothstep(-0.7, 0.8, dot(n, uSun) * 0.6 + n.y * 0.5);
        gl_FragColor = vec4(mix(vec3(0.66,0.80,0.93), vec3(1.0), l), 1.0);
        #include <colorspace_fragment>
      }`,
    }),
  );
  g.add(clouds);
  if (!mesa) return g;
  // Each far-off mesa is a few of the same stone stacks, at a huge size.
  const mesas: THREE.BufferGeometry[] = [];
  const stacks = Array.from({ length: 6 }, (_, i) => cliffGeometry(i, true));
  const put = (x: number, y: number, z: number, w: number, h: number, yaw: number, v: number, depth = w): void => {
    mesas.push(stacks[v % 6].clone().scale(w, h / 2, depth).rotateY(yaw).translate(x, y + h / 2, z));
  };
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2 + r() * 0.15;
    const d = 640 + r() * 420;
    const [x, z] = [Math.cos(a) * d, Math.sin(a) * d];
    const w = 45 + r() * 75;
    const h = 60 + r() * 110;
    // A skirt of fallen stone, the mesa itself, and smaller towers beside it.
    mesas.push(new THREE.CylinderGeometry(w * 1.02, w * 1.9, h * 0.34, 20, 1).deleteAttribute('uv').translate(x, h * 0.17 - 12, z));
    put(x, h * 0.1, z, w, h, r() * 6, i);
    for (let k = 0; k < 3; k++) {
      const b = r() * 6.3;
      const f = 0.22 + r() * 0.35;
      put(x + Math.cos(b) * w * 1.25, -12, z + Math.sin(b) * w * 1.25, w * f, h * (0.55 + r() * 0.8), r() * 6, i + k + 1);
    }
  }
  for (const m of mesas) if (!m.attributes.color) m.setAttribute('color', new THREE.BufferAttribute(new Float32Array(m.attributes.position.count * 3).fill(0.92), 3));
  const far = new THREE.Mesh(mergeGeometries(mesas), rockMaterial(0.16, true));
  g.add(far);
  const plain = new THREE.Mesh(new THREE.RingGeometry(300, 1500, 40).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#cf6a35', roughness: 1 }));
  plain.position.y = -12;
  g.add(plain);
  return g;
}

/** All the scenery, drawn in batches. Each batch covers one patch of land, so anything out of view is skipped. */
export function buildScenery(props: Prop[], shade: Shade, light: boolean, few = false): { group: THREE.Group; hide: (index: number) => void; restore: () => void; tick: (t: number) => void } {
  const group = new THREE.Group();
  const wind = { value: 0 };
  const mat = plantMaterial(wind);
  const stone = rockMaterial(1, false, few);
  const patch = light ? 200 : 160;
  const where = new Map<number, { mesh: THREE.InstancedMesh; slot: number }>();
  const batches = new Map<string, number[]>();
  props.forEach((p, i) => {
    // Phones draw fewer kinds of tree and bush, in bigger batches.
    const v = p.kind === 'fence' ? 0 : light && p.kind !== 'rock' ? (p.variant === 4 ? 4 : 2 + (p.variant % 2)) : p.variant;
    const key = `${p.kind}|${few ? (p.kind.startsWith('post-') ? 0 : v % 2) : v}|${Math.floor(p.x / patch)}|${Math.floor(p.z / patch)}`;
    batches.get(key)?.push(i) ?? batches.set(key, [i]);
  });
  const geos = new Map<string, THREE.BufferGeometry>();
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  for (const [key, list] of batches) {
    const [kind, v] = key.split('|');
    const gk = `${kind}|${v}`;
    if (!geos.has(gk)) geos.set(gk, kind === 'rock' ? boulderGeometry(Number(v), light) : plantGeometry(kind as PropKind, Number(v), light));
    const lit = list.flatMap((i) => [shade.sun(props[i].x, props[i].y + 1.5, props[i].z), shade.sky(props[i].x, props[i].y + 1, props[i].z)]);
    const mesh = new THREE.InstancedMesh(withLight(geos.get(gk)!, lit), kind === 'rock' ? stone : mat, list.length);
    list.forEach((i, slot) => {
      const p = props[i];
      m.compose(new THREE.Vector3(p.x, p.y, p.z), q.setFromAxisAngle(up, p.yaw), new THREE.Vector3(p.scale, p.scale, p.scale));
      mesh.setMatrixAt(slot, m);
      where.set(i, { mesh, slot });
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
  const hidden = new Map<number, THREE.Matrix4>();
  return {
    group,
    tick: (t) => (wind.value = t),
    restore: () => {
      for (const [i, old] of hidden) {
        const w = where.get(i)!;
        w.mesh.setMatrixAt(w.slot, old);
        w.mesh.instanceMatrix.needsUpdate = true;
      }
      hidden.clear();
    },
    hide: (i) => {
      const w = where.get(i);
      if (!w || hidden.has(i)) return;
      const old = new THREE.Matrix4();
      w.mesh.getMatrixAt(w.slot, old);
      hidden.set(i, old);
      w.mesh.setMatrixAt(w.slot, m.makeScale(0, 0, 0));
      w.mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

/** Lets a batch of plants stand in the baked shade of a wall. */
/** The stone stacks along the canyon walls. */
export function buildCliffScenery(cliffs: Cliff[], shade: Shade, light: boolean): THREE.Group {
  const group = new THREE.Group();
  const mat = rockMaterial();
  const batches = new Map<string, Cliff[]>();
  for (const c of cliffs) {
    const key = `${c.variant}|${Math.floor(c.x / 200)}|${Math.floor(c.z / 200)}`;
    batches.get(key)?.push(c) ?? batches.set(key, [c]);
  }
  const geos = Array.from({ length: 6 }, (_, v) => cliffGeometry(v, light));
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  for (const list of batches.values()) {
    const lit = list.flatMap((c) => {
      // Look from the front face, which is the side that people see.
      const [x, z] = [c.x + Math.sin(c.yaw) * c.sz, c.z + Math.cos(c.yaw) * c.sz];
      const sun = [-0.4, 0.2, 0.8].reduce((n, t) => n + shade.sun(x, c.y + c.sy * t, z, 3) / 3, 0);
      return [sun, 0.35 + 0.65 * shade.sky(x, c.y + c.sy * 0.2, z)];
    });
    const mesh = new THREE.InstancedMesh(withLight(geos[list[0].variant], lit), mat, list.length);
    list.forEach((c, i) => mesh.setMatrixAt(i, m.compose(new THREE.Vector3(c.x, c.y, c.z), q.setFromAxisAngle(up, c.yaw), new THREE.Vector3(c.sx, c.sy, c.sz))));
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
  }
  return group;
}

/** Grass tufts, flowers and pebbles. They are too small to matter to a wheel, so they are only for show. */
export function buildClutter(track: Track, amount: number, reach: number): { group: THREE.Group; tick: (eye: THREE.Vector3) => void } {
  const r = rng(321);
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide });
  const paint = (g: THREE.BufferGeometry, low: string, high: string, h: number): THREE.BufferGeometry => {
    const p = g.attributes.position;
    const c = new THREE.Color();
    const col = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) c.set(low).lerp(new THREE.Color(high), Math.min(1, Math.max(0, p.getY(i) / h))).toArray(col, i * 3);
    g.deleteAttribute('uv');
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  };
  const tuft = blades(13, 0.75, 0.035, 0.75, '#4f8a16', '#cfe650', 4);
  const spikes = blades(26, 0.95, 0.04, 0.85, '#4c9420', '#c4ee58', 9);
  const pebble = paint(new THREE.IcosahedronGeometry(0.17, 0).scale(1.2, 0.7, 1), '#a4492a', '#f0a874', 0.12);
  const spots: Record<'grass' | 'stone' | 'spikes', THREE.Matrix4[]> = { grass: [], stone: [], spikes: [] };
  const put = (kind: keyof typeof spots, x: number, z: number, s: number): void => {
    spots[kind].push(new THREE.Matrix4().compose(
      new THREE.Vector3(x, track.heightAt(x, z), z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), r() * 6.3), new THREE.Vector3(s, s, s),
    ));
  };
  // Pebbles and spiky plants along the water's edge.
  for (let i = 0; i < (track.river.length ? amount * 0.6 : 0); i++) {
    const p = track.river[Math.floor(r() * track.river.length)];
    const [x, z] = [p.x + (r() - 0.5) * 60, p.z + (r() - 0.5) * 60];
    if (Math.abs(x) > track.world.halfX - 4 || Math.abs(z) > track.world.halfZ - 4) continue;
    const over = track.heightAt(x, z) - WATER_Y;
    if (over < -0.25 || over > 1.3 || track.maskAt(x, z, 0) > 0.3) continue;
    if (over > 0.05 && r() < 0.14) put('spikes', x, z, 0.8 + r() * 0.8);
    else if (r() < 0.75) put('stone', x, z, 0.6 + r() * r() * 2.4);
  }
  for (let i = 0; i < amount * 6 && spots.grass.length + spots.stone.length < amount * 1.2; i++) {
    const p = track.main.samples[Math.floor(r() * track.main.samples.length)];
    const from = r() < 0.35 ? track.branches[Math.floor(r() * track.branches.length)] : null;
    const q = from ? from.samples[Math.floor(r() * from.samples.length)] : p;
    const side = (r() < 0.5 ? -1 : 1) * (q.half - 1.5 + r() * r() * 34);
    const x = q.x - q.tz * side + (r() - 0.5) * 3;
    const z = q.z + q.tx * side + (r() - 0.5) * 3;
    if (Math.abs(x) > track.world.halfX - 4 || Math.abs(z) > track.world.halfZ - 4) continue;
    const y = track.heightAt(x, z);
    if (y < WATER_Y + 0.2 || Math.abs(track.heightAt(x + 1.5, z) - y) > 1.4 || Math.abs(track.heightAt(x, z + 1.5) - y) > 1.4) continue;
    const green = track.maskAt(x, z, 2) > 0.5;
    const road = track.maskAt(x, z, 0);
    if (green && road > 0.4) continue;
    const s = green ? 0.8 + r() * 0.9 : 0.5 + r() * 1.3;
    put(green ? 'grass' : 'stone', x, z, s);
  }
  for (const [geo, list] of [[tuft, spots.grass], [spikes, spots.spikes], [pebble, spots.stone]] as const) {
    // Split into patches, so that the ones behind the camera cost nothing.
    const patches = new Map<string, THREE.Matrix4[]>();
    for (const m of list) {
      const key = `${Math.floor(m.elements[12] / 100)},${Math.floor(m.elements[14] / 100)}`;
      patches.get(key)?.push(m) ?? patches.set(key, [m]);
    }
    for (const ms of patches.values()) {
      const mesh = new THREE.InstancedMesh(geo, mat, ms.length);
      ms.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      group.add(mesh);
    }
  }
  return {
    group,
    tick: (eye) => {
      for (const c of group.children as THREE.InstancedMesh[]) c.visible = c.boundingSphere!.distanceToPoint(eye) < reach;
    },
  };
}

/** The boost strips: bright blue arrows that run along the road. They follow the ground, so that they never float. */
export function buildStrips(track: Track): { group: THREE.Group; tick: (t: number) => void } {
  const parts = buildBoosts(track).map((b) => {
    const g = new THREE.PlaneGeometry(BOOST.half * 2, BOOST.length, 8, 26);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const [side, along] = [p.getX(i), p.getY(i)];
      const x = b.x + b.tx * along - b.tz * side;
      const z = b.z + b.tz * along + b.tx * side;
      p.setXYZ(i, x, track.heightAt(x, z) + 0.09, z);
    }
    g.deleteAttribute('normal');
    return g;
  });
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { uT: { value: 0 } },
    vertexShader: 'varying vec2 vU; void main(){ vU = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */ `varying vec2 vU; uniform float uT;
      void main(){
        float x = abs(vU.x - 0.5) * 2.0;
        float a = fract(vU.y * 4.0 + x * 0.5 - uT * 2.2);
        float arrow = smoothstep(0.42, 0.5, a) * (1.0 - smoothstep(0.88, 0.96, a)) * (1.0 - smoothstep(0.74, 0.8, x));
        float rim = smoothstep(0.86, 0.92, x);
        vec3 c = mix(vec3(0.0,0.16,0.55), vec3(0.1,1.0,1.9), arrow);
        c = mix(c, vec3(1.0,1.9,2.2), max(rim, arrow * smoothstep(0.7, 0.9, a)));
        gl_FragColor = vec4(c, 0.72 + 0.28 * max(arrow, rim));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(mergeGeometries(parts), mat);
  mesh.renderOrder = 1;
  // A curtain of light along both edges, because a flat strip is hard to see from behind a vehicle.
  const curtains = buildBoosts(track).flatMap((b) => [-1, 1].map((edge) => {
    const g = new THREE.PlaneGeometry(BOOST.length, 1, 13, 1);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const [along, up] = [p.getX(i), p.getY(i) + 0.5];
      const x = b.x + b.tx * along - b.tz * edge * BOOST.half;
      const z = b.z + b.tz * along + b.tx * edge * BOOST.half;
      p.setXYZ(i, x, track.heightAt(x, z) + 0.05 + up * 2.1, z);
    }
    g.deleteAttribute('normal');
    return g;
  }));
  const glow = new THREE.Mesh(mergeGeometries(curtains), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: mat.uniforms,
    vertexShader: mat.vertexShader,
    fragmentShader: /* glsl */ `varying vec2 vU; uniform float uT;
      void main(){
        float ends = smoothstep(0.0, 0.08, vU.x) * smoothstep(1.0, 0.92, vU.x);
        float pulse = 0.75 + 0.25 * sin(vU.x * 16.0 - uT * 13.0);
        gl_FragColor = vec4(mix(vec3(0.7,1.2,1.4), vec3(0.05,0.65,1.3), smoothstep(0.0, 0.35, vU.y)), pow(1.0 - vU.y, 1.7) * 0.85 * ends * pulse);
        #include <colorspace_fragment>
      }`,
  }));
  glow.renderOrder = 2;
  const group = new THREE.Group();
  group.add(mesh, glow);
  return { group, tick: (t) => (mat.uniforms.uT.value = t) };
}

/** The start arch, the flags on the big jumps, the stone arch and the waterfall. */
export function buildDressing(track: Track): { group: THREE.Group; foot: V3; tick: (t: number) => void } {
  const group = new THREE.Group();
  const marks = landmarks(track);
  const k = new Kit();
  const W = marks.arch.half;
  for (const x of [-W, W]) {
    k.box([0.9, 7.2, 0.9], [x, 3.2, 0], '#8a5630', 'matte', [0, 0, 0], 0.1);
    k.box([1.3, 0.7, 1.3], [x, 0.2, 0], '#6d4124');
  }
  const n = 24;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < 3; j++) {
      const t0 = (i + 0.5) / n;
      const x = (t0 * 2 - 1) * W;
      const y = 6.4 + Math.sin(t0 * Math.PI) * 1.7 + j * 0.72;
      k.box([(W * 2) / n + 0.02, 0.74, 0.5], [x, y, 0], (i + j) % 2 ? '#e8352c' : '#fbf6ec', 'paint', [0, 0, 0], 0.02);
    }
  }
  const arch = k.build();
  arch.position.set(marks.arch.x, marks.arch.y, marks.arch.z);
  arch.rotation.y = marks.arch.yaw;
  group.add(arch);
  // A chequered line on the ground.
  const line = new Kit();
  for (let i = 0; i < 20; i++) for (let j = 0; j < 2; j++) line.box([1, 0.04, 1], [i - 9.5, 0, j - 0.5], (i + j) % 2 ? '#2b2a2b' : '#fbf6ec', 'matte', [0, 0, 0], 0.01);
  const lm = line.build(false);
  lm.position.copy(arch.position).y += 0.1;
  lm.rotation.y = arch.rotation.y;
  group.add(lm);

  // Flags mark both sides of a take-off, and arrow boards show where the road splits.
  const flagMat = new THREE.MeshStandardMaterial({ color: '#ffd21f', side: THREE.DoubleSide, roughness: 0.7 });
  const flags: THREE.Mesh[] = [];
  const flagGeo = new THREE.PlaneGeometry(1.5, 0.95, 8, 1).translate(0.75, 0, 0);
  for (const p of marks.poles) {
    const pole = new Kit().cyl(0.07, 3.2, [0, 1.6, 0], '#fbf6ec', 'paint').build();
    pole.position.set(p.x, p.y, p.z);
    const flag = new THREE.Mesh(flagGeo.clone(), flagMat);
    flag.position.y = 2.7;
    pole.add(flag);
    flags.push(flag);
    group.add(pole);
  }
  for (const s of marks.signs) {
    const sign = new Kit();
    for (const x of [-1.7, 1.7]) sign.box([0.22, 3, 0.22], [x, 1.1, 0], '#8a5630');
    sign.box([4.4, 1.5, 0.16], [0, 2.4, 0], '#ffc414', 'paint');
    for (const side of [-1, 1]) for (const up of [-1, 1]) for (const o of [0, 0.62]) {
      sign.box([0.62, 0.2, 0.06], [side * (0.83 + o), 2.4 + up * 0.2, -0.1], '#2b2a2b', 'matte', [0, 0, side * up * -0.75], 0.02);
    }
    const mesh = sign.build();
    mesh.position.set(s.x, s.y, s.z);
    mesh.rotation.y = s.yaw;
    group.add(mesh);
  }

  // The river pours off the plateau.
  const top = 44;
  const fall = new THREE.ShaderMaterial({
    transparent: true, side: THREE.DoubleSide, depthWrite: false, uniforms: { uT: { value: 0 }, uTile: { value: noiseTile() } },
    vertexShader: 'varying vec2 vU; void main(){ vU = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */ `varying vec2 vU; uniform float uT; uniform sampler2D uTile;
      void main(){
        // Two sheets of water fall at different speeds, and break up into white as they drop.
        float y = pow(1.0 - vU.y, 0.7);
        float a = texture2D(uTile, vec2(vU.x * 0.42, -y * 0.20 + uT * 0.16)).r, b = texture2D(uTile, vec2(vU.x * 0.95 + 0.3, -y * 0.16 + uT * 0.25)).b;
        float s = a * 0.55 + b * 0.45;
        float side = min(vU.x, 1.0 - vU.x) * 2.0;
        vec3 c = mix(vec3(0.05, 0.42, 0.66), vec3(0.28, 0.74, 0.88), smoothstep(0.25, 0.55, s));
        c = mix(c, vec3(0.96, 1.0, 1.0), smoothstep(0.50, 0.68, s + y * 0.16));
        gl_FragColor = vec4(c, smoothstep(0.0, 0.10, side - (s - 0.35) * 0.35) * smoothstep(0.0, 0.03, vU.y + s * 0.02));
        #include <colorspace_fragment>
      }`,
  });
  const edgeZ = ((): number => {
    for (let z = -100; z > -190; z -= 2) if (track.heightAt(195, z) > 30) return z;
    return -140;
  })();
  const y1 = Math.min(top, track.heightAt(195, edgeZ - 8) + 1);
  const curve = new THREE.PlaneGeometry(15, 1, 1, 14);
  const cp = curve.attributes.position;
  for (let i = 0; i < cp.count; i++) {
    const t = cp.getY(i) + 0.5;
    cp.setXYZ(i, cp.getX(i) + 195, 1 + (y1 - 1) * t, edgeZ + 16 - 20 * t * t * t);
  }
  const water = new THREE.Mesh(curve, fall);
  water.renderOrder = 2;
  group.add(water);

  return {
    group,
    foot: { x: 195, y: WATER_Y, z: edgeZ + 16 },
    tick: (t) => {
      fall.uniforms.uT.value = t;
      flags.forEach((f, i) => {
        const p = f.geometry.attributes.position;
        for (let v = 0; v < p.count; v++) p.setZ(v, Math.sin(t * 7 + i - p.getX(v) * 3) * 0.16 * p.getX(v));
        p.needsUpdate = true;
      });
    },
  };
}
