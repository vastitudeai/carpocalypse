import { DOWN, TOP_Z } from '../sim/maps/snowpark';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CLIFF_SIDES, cliffLayers, layerPoint, underCliff, type Cliff } from '../sim/cliffs';
import { noise, rng } from '../sim/noise';
import { rockPoints } from '../sim/props';
import type { Track, World } from '../sim/track';

export const SUN_DIR = new THREE.Vector3(-0.62, 0.52, 0.46).normalize();
export const HAZE = new THREE.Color('#b4d6ea');
const glsl = (v: THREE.Vector3): string => `vec3(${v.x.toFixed(4)}, ${v.y.toFixed(4)}, ${v.z.toFixed(4)})`;

// The haze turns golden towards the sun. This changes the fog of every material at once.
THREE.ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\nvarying float vFogDepth; varying vec3 vFogDir;\n#endif';
THREE.ShaderChunk.fog_vertex = '#ifdef USE_FOG\nvFogDepth = length(mvPosition.xyz); vFogDir = mvPosition.xyz * mat3(viewMatrix);\n#endif';
THREE.ShaderChunk.fog_pars_fragment = '#ifdef USE_FOG\nuniform vec3 fogColor; varying float vFogDepth; varying vec3 vFogDir; uniform float fogNear; uniform float fogFar;\n#endif';
THREE.ShaderChunk.fog_fragment = /* glsl */ `#ifdef USE_FOG
  float fogFactor = smoothstep(fogNear, fogFar, vFogDepth) * 0.92;
  float fogSun = pow(max(dot(normalize(vFogDir), ${glsl(SUN_DIR)}), 0.0), 3.0);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, mix(fogColor, vec3(1.0, 0.84, 0.58), fogSun * 0.85), min(1.0, fogFactor * (1.0 + fogSun * 0.7)));
#endif`;

let tile: THREE.DataTexture | null = null;

/** One small repeating picture that holds soft noise, stone cracks, fine noise and a random value for each stone. */
export function noiseTile(): THREE.DataTexture {
  if (tile) return tile;
  const N = 256;
  const r = rng(11);
  const lattice = (cells: number): ((x: number, y: number) => number) => {
    const v = Float32Array.from({ length: cells * cells }, () => r());
    return (x, y) => {
      const [fx, fy] = [(x / N) * cells, (y / N) * cells];
      const [ix, iy] = [Math.floor(fx), Math.floor(fy)];
      let [u, w] = [fx - ix, fy - iy];
      u = u * u * (3 - 2 * u);
      w = w * w * (3 - 2 * w);
      const at = (a: number, b: number): number => v[(a % cells) + (b % cells) * cells];
      return (at(ix, iy) * (1 - u) + at(ix + 1, iy) * u) * (1 - w) + (at(ix, iy + 1) * (1 - u) + at(ix + 1, iy + 1) * u) * w;
    };
  };
  const [a, b, c, fine] = [lattice(32), lattice(64), lattice(128), lattice(64)];
  const C = 16;
  const pts = Array.from({ length: C * C }, () => [0.15 + r() * 0.7, 0.15 + r() * 0.7, r()]);
  // Half floats, because the bumps come from small differences that bytes would turn into steps.
  const out = new Uint16Array(N * N * 4);
  const put = THREE.DataUtils.toHalfFloat;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const [px, py] = [(x / N) * C, (y / N) * C];
      let [f1, f2, id] = [9, 9, 0];
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          const [cx, cy] = [Math.floor(px) + i, Math.floor(py) + j];
          const p = pts[((cx + C) % C) + ((cy + C) % C) * C];
          const d = Math.hypot(cx + p[0] - px, cy + p[1] - py);
          if (d < f1) [f2, f1, id] = [f1, d, p[2]];
          else if (d < f2) f2 = d;
        }
      }
      const k = (x + y * N) * 4;
      out[k] = put(a(x, y) * 0.55 + b(x, y) * 0.3 + c(x, y) * 0.15);
      out[k + 1] = put(Math.min(1, f2 - f1));
      out[k + 2] = put(fine(x, y));
      out[k + 3] = put(id);
    }
  }
  tile = new THREE.DataTexture(out, N, N, THREE.RGBAFormat, THREE.HalfFloatType);
  tile.wrapS = tile.wrapT = THREE.RepeatWrapping;
  tile.magFilter = THREE.LinearFilter;
  tile.minFilter = THREE.LinearMipmapLinearFilter;
  tile.generateMipmaps = true;
  tile.needsUpdate = true;
  return tile;
}

/** Sandstone: rounded blocks in warm layers, with deep joints between them and pale, sunny tops. */
export const ROCK_GLSL = /* glsl */ `
uniform sampler2D uTile;
float fb(vec2 p){ return texture2D(uTile, p / 32.0).r; }
float vn(vec2 p){ return texture2D(uTile, p / 64.0).b; }
vec2 stones(vec2 p){ return texture2D(uTile, p / 16.0).ga; }
vec3 rockColour(vec3 w, vec3 n, out float hgt){
  // Most walls face one way or the other, so one side view is enough. The other is mixed in with a little noise.
  float side = step(0.5 + (texture2D(uTile, w.xz * 0.02).b - 0.5) * 0.16, abs(n.x) / (abs(n.x) + abs(n.z) + 0.001));
  vec2 wall = mix(w.xy, w.zy, side);
  float up = smoothstep(0.45, 0.85, n.y);
  float warp = (fb(w.xz * 0.05) - 0.5) * 7.0;
  float y = w.y + warp;
  float bands = vn(vec2(y * 0.36, 3.7));
  float thin = vn(vec2(y * 1.25, 19.1));
  // Tall, uneven joints. They come and go, so that broad smooth faces are left between them.
  float bend = fb(wall * 0.22) * 1.6;
  vec2 c = stones(mix(vec2(wall.x * 0.11, y * 0.075), w.xz * 0.12, step(0.65, n.y)) + vec2(bend, 0.0));
  float some = smoothstep(0.42, 0.62, fb(wall * vec2(0.13, 0.2) + 5.0));
  float joint = (1.0 - smoothstep(0.01, 0.10, c.x)) * some;
  float seam = (1.0 - smoothstep(0.0, 0.1, abs(thin - 0.5))) * (1.0 - up) * smoothstep(0.35, 0.65, vn(w.xz * 0.21 + 3.0));
  float grain = fb(wall * 0.9);
  vec3 col = mix(vec3(0.74,0.26,0.10), vec3(0.97,0.50,0.22), smoothstep(0.2, 0.8, bands * 0.65 + grain * 0.35));
  col = mix(col, vec3(0.86,0.36,0.20), (thin - 0.5) * 0.5 + 0.1);
  col *= 0.93 + 0.14 * c.y;
  col = mix(col, vec3(1.0,0.68,0.40), up * (0.55 + 0.35 * grain));
  col *= mix(vec3(1.0), vec3(0.50,0.34,0.32), joint * 0.75);
  col *= mix(vec3(1.0), vec3(0.66,0.50,0.46), seam * 0.6);
  hgt = -joint * 0.2 + smoothstep(0.0, 0.4, c.x) * 0.15 - seam * 0.04 + bands * 0.3 + grain * 0.35;
  return col;
}
// Tilts the light from a height in metres, measured between neighbouring pixels. It fades out far away.
vec3 dent(vec3 pos, vec3 n, float hgt, float amount){
  vec3 sx = dFdx(pos), sy = dFdy(pos);
  vec3 r1 = cross(sy, n), r2 = cross(n, sx);
  float det = dot(sx, r1);
  amount *= 1.0 - smoothstep(60.0, 190.0, length(pos));
  vec3 g = sign(det) * (dFdx(hgt) * r1 + dFdy(hgt) * r2) * amount;
  return normalize(abs(det) * n - g);
}
`;

/** Adds the baked shade: `vL.x` is how much sun arrives, and `vL.y` is how open the sky is. */
export function shadeWith(s: { fragmentShader: string; uniforms: Record<string, THREE.IUniform> }): void {
  s.uniforms.uTile = { value: noiseTile() };
  s.fragmentShader = s.fragmentShader
    .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.directDiffuse *= vL.x; reflectedLight.directSpecular *= vL.x; reflectedLight.indirectDiffuse *= vL.y; reflectedLight.indirectSpecular *= vL.y;');
}

export function rockMaterial(size = 1, local = false, snowy = false): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 });
  m.customProgramCacheKey = () => `rock${size}${local}${snowy}`;
  m.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vW; varying vec3 vN; varying vec2 vL;\n#ifdef USE_INSTANCING\nattribute vec2 aLight;\n#endif')
      .replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
        vec4 wp = vec4(transformed, 1.0); vec3 wn = objectNormal; vL = vec2(1.0);
        #ifdef USE_INSTANCING
          mat3 turn = mat3(instanceMatrix);
          wp = instanceMatrix * wp; vL = aLight;
          wn = turn * (wn / vec3(dot(turn[0], turn[0]), dot(turn[1], turn[1]), dot(turn[2], turn[2])));
        #endif
        ${local ? '' : 'wp = modelMatrix * wp;'}
        vW = wp.xyz * ${size.toFixed(3)}; vN = wn;`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vW; varying vec3 vN; varying vec2 vL;\n${ROCK_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\nfloat hgt; vec3 stone = rockColour(vW, normalize(vN), hgt);${snowy ? /* glsl */ `
        // Grey stone, with snow on top for as long as the ground is white.
        stone = mix(vec3(0.26,0.24,0.25), vec3(0.70,0.64,0.60), smoothstep(0.2, 0.7, dot(stone, vec3(0.4, 0.4, 0.2))));
        stone = mix(stone, vec3(0.80,0.86,0.94), smoothstep(0.45, 0.7, normalize(vN).y + (fb(vW.xz * 1.3) - 0.5) * 0.4) * (1.0 - smoothstep(${(TOP_Z + 0.67 / DOWN).toFixed(1)}, ${(TOP_Z + 0.83 / DOWN).toFixed(1)}, vW.z)));` : ''}
        diffuseColor.rgb *= pow(stone, vec3(1.45));`)
      .replace('#include <normal_fragment_maps>', 'normal = dent(-vViewPosition, normal, hgt, 0.9);');
    shadeWith(s);
  };
  return m;
}

/** The drawn shape of a stack. It uses the same layers as the colliders, with more points. */
export function cliffGeometry(variant: number, light: boolean): THREE.BufferGeometry {
  const cols = light ? 14 : CLIFF_SIDES;
  // Each row is a place up the side of the layer, how far out it is, and how dark the crevice is there.
  const rows: [t: number, out: number, shade: number][] = light
    ? [[0, 0.5, 0.35], [0, 1, 0.5], [0.2, 1, 0.95], [0.8, 1, 1], [1, 1, 1], [1, 0.5, 0.8]]
    : [[0, 0.5, 0.35], [0, 1, 0.45], [0.09, 1, 0.75], [0.35, 1, 1], [0.8, 1, 1], [0.95, 1, 1.04], [1, 0.97, 1.04], [1, 0.5, 0.8]];
  const parts = cliffLayers(variant).map((l) => {
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    rows.forEach(([t, out, shade], j) => {
      for (let i = 0; i < cols; i++) {
        const [x, y, z] = layerPoint(l, (i / cols) * Math.PI * 2, t);
        pos.push(l.ox + (x - l.ox) * out, y, l.oz + (z - l.oz) * out);
        col.push(shade, shade, shade);
        if (j === rows.length - 1) continue;
        const [a, b] = [j * cols + i, j * cols + ((i + 1) % cols)];
        idx.push(a, a + cols, b, b, a + cols, b + cols);
      }
    });
    // Close the top.
    pos.push(l.ox, l.y1, l.oz);
    col.push(0.7, 0.7, 0.7);
    const mid = rows.length * cols;
    for (let i = 0; i < cols; i++) idx.push(mid - cols + i, mid, mid - cols + ((i + 1) % cols));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  });
  return mergeGeometries(parts);
}

/** A boulder. It is the collider's shape with its corners worn smooth. */
export function boulderGeometry(variant: number, light: boolean): THREE.BufferGeometry {
  const pts = rockPoints(variant);
  const ball = new THREE.SphereGeometry(1, light ? 12 : 20, light ? 8 : 14);
  const p = ball.attributes.position;
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    // A weighted mean of the nearby collider points gives a worn version of the same boulder.
    let [sum, far] = [0, 0];
    for (let k = 0; k < pts.length; k += 3) {
      const l = Math.hypot(pts[k], pts[k + 1], pts[k + 2]);
      const w = Math.max(0, (pts[k] * x + pts[k + 1] * y + pts[k + 2] * z) / l) ** 14;
      sum += w;
      far += w * l;
    }
    const f = (far / sum) * (1 + noise(x * 2.3 + variant * 5, z * 2.3 + y * 1.7) * 0.04) * 0.98;
    p.setXYZ(i, x * f, y * f, z * f);
    const shade = 0.62 + 0.4 * Math.min(1, Math.max(0, y * 1.1 + 0.55));
    col.set([shade, shade, shade], i * 3);
  }
  ball.deleteAttribute('uv');
  ball.setAttribute('color', new THREE.BufferAttribute(col, 3));
  ball.computeVertexNormals();
  // The first and last points of every ring are the same place, so they share a normal.
  const cols = (light ? 12 : 20) + 1;
  const n = ball.attributes.normal;
  const v = new THREE.Vector3();
  const w = new THREE.Vector3();
  for (let i = 0; i < n.count; i += cols) {
    v.fromBufferAttribute(n, i).add(w.fromBufferAttribute(n, i + cols - 1)).normalize();
    n.setXYZ(i, v.x, v.y, v.z);
    n.setXYZ(i + cols - 1, v.x, v.y, v.z);
  }
  return ball;
}

/** Works out once, while loading, where the walls block the sun and the sky. The live shadows cover only the nearby ground. */
export class Shade {
  private readonly top: Float32Array;
  private readonly world: World;

  constructor(track: Track, cliffs: Cliff[]) {
    this.world = track.world;
    this.top = track.heights.slice();
    for (const c of cliffs) {
      const R = Math.ceil((Math.max(c.sx, c.sz) * 1.5) / this.world.cell);
      const ci = Math.round((c.x + this.world.halfX) / this.world.cell);
      const cj = Math.round((c.z + this.world.halfZ) / this.world.cell);
      for (let i = Math.max(0, ci - R); i <= Math.min(this.world.nx, ci + R); i++) {
        for (let j = Math.max(0, cj - R); j <= Math.min(this.world.nz, cj + R); j++) {
          if (!underCliff(c, i * this.world.cell - this.world.halfX, j * this.world.cell - this.world.halfZ, -0.5)) continue;
          const k = i * (this.world.nz + 1) + j;
          this.top[k] = Math.max(this.top[k], c.y + c.sy * 0.95);
        }
      }
    }
  }

  private at(x: number, z: number): number {
    const i = Math.round((x + this.world.halfX) / this.world.cell);
    const j = Math.round((z + this.world.halfZ) / this.world.cell);
    return i < 0 || j < 0 || i > this.world.nx || j > this.world.nz ? -99 : this.top[i * (this.world.nz + 1) + j];
  }

  /** How much sun reaches a point, from 0 to 1. `skip` is how far to go before looking for walls. */
  sun(x: number, y: number, z: number, skip = 3): number {
    const flat = Math.hypot(SUN_DIR.x, SUN_DIR.z);
    const [dx, dz, up] = [SUN_DIR.x / flat, SUN_DIR.z / flat, SUN_DIR.y / flat];
    let open = 1;
    for (let d = skip; d < 110 && open > 0; d += 1.8 + d * 0.03) {
      const clear = y + d * up - this.at(x + dx * d, z + dz * d);
      open = Math.min(open, 0.5 + clear / (0.8 + d * 0.09));
    }
    return Math.max(0, open);
  }

  sky(x: number, y: number, z: number): number {
    let sum = 0;
    for (let i = 0; i < 8; i++) {
      const [dx, dz] = [Math.cos(i * 0.785), Math.sin(i * 0.785)];
      let rise = 0;
      for (const d of [3, 7, 15, 30]) rise = Math.max(rise, (this.at(x + dx * d, z + dz * d) - y) / d);
      sum += rise / Math.hypot(1, rise);
    }
    return 1 - (sum / 8) * 0.85;
  }
}

/** Gives every copy in a batch its own shade, while the shape itself stays shared. */
export function withLight(geo: THREE.BufferGeometry, light: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  for (const [k, a] of Object.entries(geo.attributes)) g.setAttribute(k, a);
  g.setIndex(geo.index);
  g.setAttribute('aLight', new THREE.InstancedBufferAttribute(new Float32Array(light), 2));
  return g;
}
