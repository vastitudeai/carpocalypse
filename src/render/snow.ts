import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm, noise, rng } from '../sim/noise';
import { DOWN, TOP_Z } from '../sim/maps/snowpark';
import { landmarks } from '../sim/props';
import type { Track } from '../sim/track';
import { Kit } from './kit';
import { buildSky } from './land';
import { ROCK_GLSL, shadeWith, type Shade } from './rock';

/** Snow, ice, slush, mud and grass. What lies where depends on how far down the mountain it is. */
function groundMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0 });
  mat.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aMask; attribute float aAcross; attribute vec2 aLight; varying vec2 vL; varying float vA; varying vec4 vMask; varying vec3 vW; varying vec3 vN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMask = aMask; vL = aLight; vA = aAcross; vW = position; vN = normal;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying float vA; varying vec2 vL; varying vec4 vMask; varying vec3 vW; varying vec3 vN;\n${ROCK_GLSL}`)
      .replace('#include <color_fragment>', /* glsl */ `
        vec2 p = vW.xz;
        float n1 = fb(p * 0.35), n2 = fb(p * 1.7), big = fb(p * 0.045);
        float v = (p.y - ${TOP_Z.toFixed(2)}) * ${(DOWN * 5200).toFixed(5)};
        float steep = 1.0 - normalize(vN).y;
        // The snow breaks up into patches before it is gone.
        float thaw = smoothstep(3650.0, 4650.0, v);
        float snow = 1.0 - smoothstep(-0.12, 0.12, thaw * 1.3 - 0.15 - (big * 0.6 + n1 * 0.4) - 0.02);
        snow = mix(snow, 1.0, 1.0 - smoothstep(3500.0, 3850.0, v));
        float ice = smoothstep(2150.0, 2500.0, v) * (1.0 - smoothstep(3500.0, 3800.0, v));
        vec3 white = mix(vec3(0.66,0.76,0.88), vec3(0.84,0.88,0.93), n1 * 0.6 + big * 0.5);
        vec3 grass = mix(vec3(0.24,0.44,0.09), vec3(0.52,0.67,0.16), n2 * 0.5 + big * 0.5);
        vec3 earth = mix(vec3(0.40,0.27,0.17), vec3(0.55,0.40,0.26), n1);
        vec3 bare = mix(earth, grass, smoothstep(0.3, 0.6, vMask.z + (n1 - 0.5) * 0.5));
        vec3 col = mix(bare, white, snow);

        // Grey rock on anything steep, with snow on its ledges.
        float hgt;
        vec3 red = rockColour(vW, normalize(vN), hgt);
        float tone = dot(red, vec3(0.4, 0.4, 0.2));
        vec3 rock = mix(vec3(0.24,0.22,0.23), vec3(0.68,0.62,0.58), smoothstep(0.2, 0.7, tone));
        float r = smoothstep(0.24, 0.36, steep + (n2 - 0.5) * 0.14);
        col = mix(col, rock, r);

        // The road: rolled snow with fine lines, then blue ice, then brown slush and mud.
        float road = smoothstep(0.35, 0.6, vMask.x + (n1 - 0.5) * 0.3);
        float lines = 0.5 + 0.5 * sin(vA * 11.0);
        float wob = (fb(p * 0.07) - 0.5) * 2.6;
        float ruts = 0.0;
        for (int i = 0; i < 4; i++) { float c = 0.9 + float(i) * 2.15; ruts = max(ruts, 1.0 - smoothstep(0.25, 0.8, abs(abs(vA + wob * 0.5) - c))); }
        vec3 rolled = mix(vec3(0.47,0.60,0.78), vec3(0.62,0.72,0.86), n1 * 0.6 + lines * 0.3);
        rolled = mix(rolled, vec3(0.36,0.48,0.67), ruts * 0.6);
        float sheet = ice * smoothstep(0.36, 0.56, fb(p * 0.11 + 7.0));
        rolled = mix(rolled, mix(vec3(0.20,0.56,0.78), vec3(0.45,0.78,0.90), n2), sheet * 0.85);
        vec3 slush = mix(vec3(0.44,0.35,0.28), vec3(0.72,0.68,0.66), smoothstep(0.35, 0.7, n1 * 0.6 + n2 * 0.4));
        vec3 mud = mix(vec3(0.27,0.16,0.09), vec3(0.50,0.33,0.20), n2);
        vec3 wetRoad = mix(slush, mud, smoothstep(3900.0, 4500.0, v)) * (1.0 - ruts * 0.3);
        float melt = smoothstep(3500.0, 3950.0, v + (n1 - 0.5) * 500.0);
        vec3 way = mix(rolled, wetRoad, melt);
        col = mix(col, way, road * (1.0 - r * 0.5));
        float puddle = road * melt * smoothstep(0.58, 0.66, fb(p * 0.16 + 4.0));
        col = mix(col, vec3(0.42,0.52,0.60), puddle * 0.7);

        // A lake that is frozen over.
        float lake = smoothstep(0.4, 0.8, vMask.w) * (1.0 - r);
        vec2 crack = stones(p * 0.35);
        col = mix(col, mix(vec3(0.85,0.97,1.0), mix(vec3(0.03,0.42,0.58), vec3(0.16,0.68,0.78), n1), smoothstep(0.02, 0.10, crack.x)), lake);
        diffuseColor.rgb = pow(col, vec3(1.45));
      `)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix(roughnessFactor, 0.16, max(puddle, max(lake, sheet * road * (1.0 - melt))));')
      .replace('#include <normal_fragment_maps>', /* glsl */ `
        float e = 0.22;
        float b0 = fb(p * 1.3), bx = fb((p + vec2(e, 0.0)) * 1.3), bz = fb((p + vec2(0.0, e)) * 1.3);
        vec3 wn = vec3(b0 - bx, 0.0, b0 - bz) * 0.7 * (1.0 - max(puddle, lake)) * (1.0 - r);
        normal = normalize(normal + (viewMatrix * vec4(wn, 0.0)).xyz);
        normal = dent(-vViewPosition, normal, hgt, r * 0.4);
      `);
    shadeWith(s);
  };
  return mat;
}

/** How many squares of ground one tile has each way, and how many of them the coarse version joins into one. */
const TILE = 50;
const COARSE = 5;

/**
 * The ground of a big map, in tiles. Every tile has a coarse version, and the tiles near the camera get a fine one while
 * the camera moves along. So a long map costs no more to draw than a small one.
 */
export function buildTiles(track: Track, shade: Shade, reach: number): { group: THREE.Group; tick: (eye: THREE.Vector3, all?: boolean) => void } {
  const { nx, nz, cell, halfX, halfZ } = track.world;
  const mat = groundMaterial();
  const group = new THREE.Group();
  const at = (ix: number, iz: number): number => track.heights[Math.min(nx, Math.max(0, ix)) * (nz + 1) + Math.min(nz, Math.max(0, iz))];
  const make = (cx: number, cz: number, step: number): THREE.Mesh => {
    const [w, h] = [Math.min(TILE, nx - cx) / step, Math.min(TILE, nz - cz) / step];
    const skirt = step > 1 ? 1 : 0;
    const [cols, rows] = [w + 1 + skirt * 2, h + 1 + skirt * 2];
    const n = cols * rows;
    const [pos, nor, mask, light, across] = [3, 3, 4, 2, 1].map((k) => new Float32Array(n * k));
    const idx = new Uint16Array((cols - 1) * (rows - 1) * 6);
    let q = 0;
    for (let a = 0; a < cols; a++) {
      for (let b = 0; b < rows; b++) {
        const i = a * rows + b;
        const [ia, ib] = [Math.min(w, Math.max(0, a - skirt)), Math.min(h, Math.max(0, b - skirt))];
        const [ix, iz] = [cx + ia * step, cz + ib * step];
        // The coarse version hangs down at its edges, which hides the cracks between tiles.
        const low = skirt && (a === 0 || b === 0 || a === cols - 1 || b === rows - 1) ? 7 : 0;
        const [x, y, z] = [ix * cell - halfX, at(ix, iz), iz * cell - halfZ];
        pos.set([x, y - low, z], i * 3);
        const [gx, gz] = [(at(ix + step, iz) - at(ix - step, iz)) / step, (at(ix, iz + step) - at(ix, iz - step)) / step];
        const l = Math.hypot(gx, cell * 2, gz);
        nor.set([-gx / l, (cell * 2) / l, -gz / l], i * 3);
        const k = ix * (nz + 1) + iz;
        mask.set(track.masks.subarray(k * 4, k * 4 + 4), i * 4);
        across[i] = track.across[k];
        light[i * 2] = shade.sun(x, y + 0.5, z);
        light[i * 2 + 1] = shade.sky(x, y, z);
        if (a < cols - 1 && b < rows - 1) {
          const c = i + rows;
          // This is the same diagonal that the physics uses for each square.
          for (const t of [i, i + 1, c, c, i + 1, c + 1]) idx[q++] = t;
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    for (const [name, list, size] of [['position', pos, 3], ['normal', nor, 3], ['aMask', mask, 4], ['aLight', light, 2], ['aAcross', across, 1]] as const) {
      geo.setAttribute(name, new THREE.BufferAttribute(list, size));
    }
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.castShadow = step === 1 && reach > 200;
    group.add(mesh);
    return mesh;
  };
  const tiles: { cx: number; cz: number; x: number; z: number; coarse: THREE.Mesh; fine: THREE.Mesh | null }[] = [];
  for (let cx = 0; cx < nx; cx += TILE) {
    for (let cz = 0; cz < nz; cz += TILE) {
      tiles.push({ cx, cz, x: (cx + TILE / 2) * cell - halfX, z: (cz + TILE / 2) * cell - halfZ, coarse: make(cx, cz, COARSE), fine: null });
    }
  }
  const half = (TILE * cell) / 2;
  return {
    group,
    tick: (eye, all = false) => {
      const far = (t: { x: number; z: number }): number => Math.hypot(Math.max(0, Math.abs(t.x - eye.x) - half), Math.max(0, Math.abs(t.z - eye.z) - half));
      let next: (typeof tiles)[number] | null = null;
      for (const t of tiles) {
        const d = far(t);
        if (t.fine && d > reach + 90) {
          group.remove(t.fine);
          t.fine.geometry.dispose();
          t.fine = null;
          t.coarse.visible = true;
        } else if (!t.fine && d < reach) {
          if (all) {
            t.fine = make(t.cx, t.cz, 1);
            t.coarse.visible = false;
          } else if (!next || d < far(next)) next = t;
        }
      }
      // One tile for each frame is enough to keep up with the fastest vehicle, and it causes no hitch.
      if (next) {
        next.fine = make(next.cx, next.cz, 1);
        next.coarse.visible = false;
      }
    },
  };
}

/** Blue sky with a ring of white mountains a long way off. It stays around the camera. */
export function buildAlps(): THREE.Group {
  const g = buildSky(false);
  const r = rng(8);
  const parts: THREE.BufferGeometry[] = [];
  const c = new THREE.Color();
  for (let i = 0; i < 34; i++) {
    const a = (i / 34) * Math.PI * 2 + r() * 0.12;
    const d = 1080 + r() * 260;
    const [w, h] = [150 + r() * 130, 170 + r() * 210];
    const cone = new THREE.ConeGeometry(w, h, 22, 10, true).toNonIndexed();
    const p = cone.attributes.position;
    const col = new Float32Array(p.count * 3);
    for (let k = 0; k < p.count; k++) {
      const [x, y, z] = [p.getX(k), p.getY(k), p.getZ(k)];
      const t = y / h + 0.5;
      const rough = 1 + noise(x * 0.03 + i * 9, z * 0.03 + y * 0.02) * 0.34;
      p.setXYZ(k, x * rough, y + fbm(x * 0.03 + i, z * 0.03) * 34 * (1 - t), z * rough);
      c.set('#6d8fbd').lerp(new THREE.Color('#dbe8f6'), THREE.MathUtils.smoothstep(t + noise(x * 0.05, y * 0.05) * 0.2, 0.22, 0.42)).toArray(col, k * 3);
    }
    cone.deleteAttribute('uv');
    cone.setAttribute('color', new THREE.BufferAttribute(col, 3));
    cone.computeVertexNormals();
    parts.push(cone.translate(Math.cos(a) * d, h / 2 - 190, Math.sin(a) * d));
  }
  g.add(new THREE.Mesh(mergeGeometries(parts), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true, fog: false })));
  const valley = new THREE.Mesh(new THREE.CircleGeometry(1480, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#bcd2e4' }));
  valley.position.y = -420;
  g.add(valley);
  return g;
}

const MARK = { none: '#ff7a12', red: '#ee2a22', black: '#1d1e24', park: '#ff7a12', cut: '#ffd21f' };

/** The start and the finish, a coloured arch over every road that people can choose, and the wooden bridges. */
export function buildPiste(track: Track): THREE.Group {
  const group = new THREE.Group();
  const { arch, gates } = landmarks(track);
  for (const g of [{ ...arch, mark: 'none' as const }, ...gates]) {
    const k = new Kit();
    const W = g.half;
    const colour = MARK[g.mark];
    const line = g.mark === 'none';
    for (const x of [-W, W]) {
      k.box([0.9, 7.2, 0.9], [x, 3.2, 0], '#8a5630', 'matte', [0, 0, 0], 0.1);
      k.box([1.5, 2, 1.5], [x, 0.7, 0], colour, 'paint', [0, 0, 0], 0.3);
    }
    if (line) {
      const n = Math.round(W * 2);
      for (let i = 0; i < n; i++) for (let j = 0; j < 2; j++) k.box([(W * 2) / n, 0.8, 0.5], [((i + 0.5) / n) * W * 2 - W, 6.3 + j * 0.8, 0], (i + j) % 2 ? '#23242a' : '#ffffff', 'paint', [0, 0, 0], 0.02);
    } else k.box([W * 2 + 1.4, 1.7, 0.6], [0, 6.7, 0], colour, 'paint', [0, 0, 0], 0.12);
    k.box([W * 2 + 1.8, 0.3, 1], [0, line ? 7.75 : 7.7, 0], '#f6faff', 'matte', [0, 0, 0], 0.12);
    const mesh = k.build();
    mesh.position.set(g.x, g.y, g.z);
    mesh.rotation.y = g.yaw;
    group.add(mesh);
  }
  for (const d of track.decks) {
    const w = d.samples[0].half + 0.6;
    // The outline of the bridge, seen along the road, and the colour of each side of it.
    const line: [number, number, string][] = [[-w, -0.9, '#8a5630'], [-w, 0.9, '#f1f6fc'], [-w + 0.4, 0.9, '#a5693c'], [-w + 0.4, 0, '#d9e6f4'], [w - 0.4, 0, '#a5693c'], [w - 0.4, 0.9, '#f1f6fc'], [w, 0.9, '#8a5630'], [w, -0.9, '#6d4124']];
    const [pos, col]: [number[], number[]] = [[], []];
    for (let i = 1; i < d.samples.length; i++) {
      line.forEach(([side, up, colour], j) => {
        const [side2, up2] = line[(j + 1) % line.length];
        const point = (p: (typeof d.samples)[number], s: number, u: number): number[] => [p.x - p.tz * s, p.y + u + (u === 0 ? 0.02 : 0), p.z + p.tx * s];
        const [a, b, c, e] = [point(d.samples[i - 1], side, up), point(d.samples[i], side, up), point(d.samples[i - 1], side2, up2), point(d.samples[i], side2, up2)];
        pos.push(...a, ...b, ...c, ...c, ...b, ...e);
        const tint = new THREE.Color(colour).multiplyScalar(i % 2 ? 1 : 0.94);
        for (let q = 0; q < 6; q++) col.push(tint.r, tint.g, tint.b);
      });
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide }));
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
    const legs = new Kit();
    for (const p of d.piers) legs.cyl(0.55, p.high - p.low, [p.x, (p.low + p.high) / 2, p.z], '#7d4d2a');
    if (d.piers.length) group.add(legs.build());
  }
  return group;
}
