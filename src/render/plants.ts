import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { rng } from '../sim/noise';
import type { PropKind } from '../sim/props';
import { Kit } from './kit';
import { shadeWith, SUN_DIR } from './rock';

const SIZE = 256;

/** A sprig of leaves on the left half and a sprig of needles on the right half. The colour is only light and dark, and the plant adds the rest. */
function sprigs(): THREE.DataTexture {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [SIZE * 2, SIZE];
  const pen = canvas.getContext('2d', { willReadFrequently: true })!;
  const draw = (alpha: boolean): Uint8ClampedArray => {
    const r = rng(41);
    pen.fillStyle = alpha ? '#000' : '#b0b0b0';
    pen.fillRect(0, 0, SIZE * 2, SIZE);
    const leaf = (x: number, y: number, a: number, l: number, w: number, tone: number): void => {
      pen.save();
      pen.translate(x, y);
      pen.rotate(a);
      const side = (from: number, to: number, v: number): void => {
        pen.fillStyle = alpha ? '#fff' : `rgb(${v},${v},${v})`;
        pen.beginPath();
        pen.moveTo(0, 0);
        pen.quadraticCurveTo(l * 0.45, w * from, l, 0);
        pen.quadraticCurveTo(l * 0.45, w * to, 0, 0);
        pen.fill();
      };
      // One half of every leaf is a little darker, which reads as a fold.
      side(-1, 1, tone);
      side(0, 1, tone * 0.84);
      pen.restore();
    };
    // Outer leaves first, so that the inner ones lie on top.
    for (let i = 0; i < 46; i++) {
      const out = 1 - i / 46;
      const a = i * 2.39996;
      const d = Math.sqrt(out) * SIZE * 0.33;
      leaf(SIZE / 2 + Math.cos(a) * d, SIZE / 2 + Math.sin(a) * d, a + (r() - 0.5) * 1.5, SIZE * (0.15 + r() * 0.05), SIZE * 0.085, 150 + r() * 60 + (1 - out) * 40);
    }
    for (let i = 0; i < 60; i++) {
      const t = i / 60;
      const y = SIZE * (0.05 + t * 0.62);
      const wide = Math.sin(Math.min(1, t * 1.5 + 0.12) * 1.57) * SIZE * 0.42;
      for (const s of [-1, 1]) leaf(SIZE * 1.5, y, Math.PI / 2 - s * (0.75 + r() * 0.3), wide * (0.8 + r() * 0.3), SIZE * 0.028, 140 + r() * 90);
    }
    return pen.getImageData(0, 0, SIZE * 2, SIZE).data;
  };
  const tone = draw(false);
  const cut = draw(true);
  const out = new Uint8Array(tone.length);
  for (let i = 0; i < out.length; i += 4) {
    out[i] = out[i + 1] = out[i + 2] = tone[i];
    out[i + 3] = cut[i];
  }
  // Wood, stems and the like read this one white corner.
  for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) out.fill(255, (y * SIZE * 2 + x) * 4, (y * SIZE * 2 + x) * 4 + 4);
  const t = new THREE.DataTexture(out, SIZE * 2, SIZE);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/** Leaves, wood and cactus skin. Leaves sway, and glow when the sun is behind them. */
export function plantMaterial(wind: THREE.IUniform<number>): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, map: sprigs(), alphaTest: 0.5, side: THREE.DoubleSide });
  m.onBeforeCompile = (s) => {
    s.uniforms.uT = wind;
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec2 aLight; attribute float aLeaf; varying vec2 vL; varying float vLeaf; uniform float uT;')
      .replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
        vL = aLight; vLeaf = aLeaf;
        float sway = instanceMatrix[3].x * 0.21 + instanceMatrix[3].z * 0.17;
        transformed.xz += (vec2(sin(uT * 1.3 + sway), cos(uT * 1.1 + sway)) * 0.012 * position.y
          + vec2(sin(uT * 3.7 + position.y * 3.0 + position.x * 5.0), cos(uT * 3.1 + position.z * 5.0)) * 0.03) * aLeaf;`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vL; varying float vLeaf;')
      // Small far-off leaves would wear away to nothing, so they get a little fatter instead.
      .replace('#include <map_fragment>', /* glsl */ `#include <map_fragment>
        vec2 px = max(abs(dFdx(vMapUv)), abs(dFdy(vMapUv))) * vec2(${SIZE * 2}.0, ${SIZE}.0);
        diffuseColor.a *= 1.0 + max(0.0, log2(max(max(px.x, px.y), 1e-3))) * 0.28;`)
      // Leaves are lit as part of the whole crown, whichever way each one is turned.
      .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);')
      .replace('#include <lights_fragment_end>', /* glsl */ `#include <lights_fragment_end>
        vec3 toSun = normalize((viewMatrix * vec4(${SUN_DIR.toArray().map((v) => v.toFixed(4)).join(', ')}, 0.0)).xyz);
        reflectedLight.directDiffuse += diffuseColor.rgb * vec3(1.0, 0.95, 0.5) * vLeaf * pow(max(dot(normalize(vViewPosition), -toSun), 0.0), 3.0) * 0.9;`);
    shadeWith(s);
  };
  return m;
}

type Pt = [number, number, number];

/** Collects the leaves of one plant. */
class Leaves {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly uv: number[] = [];
  private readonly col: number[] = [];

  /** One sprig. `d` is the way out of the crown, and `face` is the way the sprig is turned. */
  sprig(at: THREE.Vector3, d: THREE.Vector3, face: THREE.Vector3, up: THREE.Vector3, w: number, h: number, colour: THREE.Color, needles: boolean): void {
    const x = new THREE.Vector3().crossVectors(up, face).normalize();
    const y = new THREE.Vector3().crossVectors(face, x).normalize();
    const v = (a: number, b: number): void => {
      const p = at.clone().addScaledVector(x, a * w).addScaledVector(y, b * h);
      this.pos.push(p.x, p.y, p.z);
      this.nor.push(d.x, d.y, d.z);
      this.uv.push((needles ? 0.75 : 0.25) + a * 0.488, 0.5 + b * 0.976);
      this.col.push(colour.r, colour.g, colour.b);
    };
    for (const [a, b] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]) v(a, b);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aLeaf', new THREE.Float32BufferAttribute(new Float32Array(this.pos.length / 3).fill(1), 1));
    return g;
  }
}

/** Gives wood and stems the attributes that the leaves have. */
function plain(g: THREE.BufferGeometry, leaf = 0): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(n * 2).fill(0.005), 2));
  g.setAttribute('aLeaf', new THREE.Float32BufferAttribute(new Float32Array(n).fill(leaf), 1));
  return g;
}

interface Crown { balls: { at: Pt; r: number }[]; mid: Pt; tall: number; dark: string; light: string; count: number; size: number; flat: number; seed: number }

/** A crown made of leafy balls. Each has a dark middle, so that no sky shows through it, and sprigs all over the outside. */
function crown(out: THREE.BufferGeometry[], o: Crown): void {
  const r = rng(o.seed * 17 + 5);
  const [dark, light] = [new THREE.Color(o.dark), new THREE.Color(o.light)];
  const inner = new Kit();
  const leaves = new Leaves();
  const mid = new THREE.Vector3(...o.mid);
  for (const b of o.balls) {
    inner.add(new THREE.IcosahedronGeometry(b.r * 0.74, 1).scale(1, o.flat, 1).translate(...b.at), dark.clone().multiplyScalar(0.62));
    for (let i = 0; i < o.count; i++) {
      const y = 1 - (2 * (i + 0.5)) / o.count;
      const a = i * 2.39996 + r() * 0.8;
      const q = Math.sqrt(1 - y * y);
      const d = new THREE.Vector3(Math.cos(a) * q, y, Math.sin(a) * q);
      const at = d.clone().multiply(new THREE.Vector3(1, o.flat, 1)).multiplyScalar(b.r * (0.78 + r() * 0.16)).add(new THREE.Vector3(...b.at));
      // Sprigs that ended up deep inside a neighbour would never be seen.
      if (o.balls.some((c) => c !== b && at.distanceTo(new THREE.Vector3(...c.at)) < c.r * 0.6)) continue;
      const from = at.clone().sub(mid).normalize();
      const face = d.clone().add(new THREE.Vector3(r() - 0.5, r() - 0.3, r() - 0.5).multiplyScalar(1.3)).normalize();
      const up = new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize();
      const high = Math.min(1, Math.max(0, 0.5 + (at.y - mid.y) / o.tall * 0.75 + d.y * 0.18 + (r() - 0.5) * 0.35));
      const s = o.size * (0.8 + r() * 0.45);
      leaves.sprig(at, from.lerp(d, 0.45).normalize(), face, up, s, s, dark.clone().lerp(light, high), false);
    }
  }
  for (const m of inner.build().children) out.push(plain((m as THREE.Mesh).geometry));
  out.push(leaves.build());
}

/** A stem with ribs down its length and a round end. */
function ribbed(pts: Pt[], radius: number, dark: string, light: string, phone: boolean): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)), false, 'centripetal');
  const [rows, cols] = phone ? [10, 14] : [14, 20];
  const g = new THREE.TubeGeometry(curve, rows, 1, cols);
  const p = g.attributes.position;
  const col: number[] = [];
  const [a, b] = [new THREE.Color(dark), new THREE.Color(light)];
  const end = radius * 1.3 / curve.getLength();
  for (let i = 0; i <= rows; i++) {
    // The last rows are pushed together to make the round end.
    const t = i < rows - 5 ? (i / (rows - 5)) * (1 - end) : 1 - end + end * Math.sin(((i - rows + 5) / 5) * 1.5708);
    const c = curve.getPointAt(Math.min(1, t));
    const was = curve.getPointAt(i / rows);
    const thin = t > 1 - end ? Math.sqrt(Math.max(0, 1 - ((t - 1 + end) / end) ** 2)) : 1;
    for (let j = 0; j <= cols; j++) {
      const k = i * (cols + 1) + j;
      const rib = j % 2 ? 0.84 : 1.04;
      const f = radius * thin * rib;
      p.setXYZ(k, c.x + (p.getX(k) - was.x) * f, c.y + (p.getY(k) - was.y) * f, c.z + (p.getZ(k) - was.z) * f);
      a.clone().lerp(b, (j % 2 ? 0.05 : 0.7) + (1 - thin) * 0.3).toArray(col, k * 3);
    }
  }
  g.deleteAttribute('uv');
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return plain(g.toNonIndexed());
}

export function plantGeometry(kind: PropKind, variant: number, phone: boolean): THREE.BufferGeometry {
  const out: THREE.BufferGeometry[] = [];
  const k = new Kit();
  const r = rng(variant * 31 + kind.length);
  const some = phone ? 0.55 : 1;
  const big = phone ? 1.28 : 1;
  if (kind === 'tree') {
    const bark = '#8a5a36';
    k.cyl(0.36, 3.2, [0, 1.3, 0], bark, 'matte', [0, 0, 0], 9, 0.21);
    const [dark, light] = [['#3c7a12', '#b9e03a'], ['#4d8a12', '#d3ea48'], ['#2c7424', '#93d440'], ['#5a8a10', '#e6ee48'], ['#b8500c', '#ffc62e'], ['#1f6e34', '#74d05a']][variant];
    const balls: Crown['balls'] = [{ at: [0, 5.2, 0], r: 1.65 }];
    const n = 5 + (variant % 2);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + r() * 0.8;
      const far = 1.45 + r() * 0.65;
      const at: Pt = [Math.cos(a) * far, 3.75 + r() * 1.25, Math.sin(a) * far];
      balls.push({ at, r: 0.95 + r() * 0.4 });
      const [low, bend, top] = [new THREE.Vector3(0, 2 + r() * 0.5, 0), new THREE.Vector3(at[0] * 0.45, 3.1, at[2] * 0.45), new THREE.Vector3(at[0] * 0.9, at[1], at[2] * 0.9)];
      for (const [from, to, wide] of [[low, bend, 0.13], [bend, top, 0.1]] as const) {
        const way = to.clone().sub(from);
        const m = new THREE.Matrix4().compose(from.clone().addScaledVector(way, 0.5), new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), way.clone().normalize()), new THREE.Vector3(1, 1, 1));
        k.add(new THREE.CylinderGeometry(wide * 0.77, wide, way.length() + 0.05, 6, 1, true), bark, 'matte', m);
      }
    }
    crown(out, { balls, mid: [0, 4.2, 0], tall: 3.4, dark, light, count: Math.round(30 * some), size: 1.05 * big, flat: 0.86, seed: variant });
  } else if (kind.startsWith('post-')) {
    const [main, band] = ({ 'post-red': ['#ee2a22', '#ffffff'], 'post-black': ['#1d1e24', '#ffffff'], 'post-park': ['#ff7a12', '#ffffff'], 'post-cut': ['#ffd21f', '#2a2629'] } as Record<string, string[]>)[kind] ?? ['#ff7a12', '#ffffff'];
    k.cyl(0.13, 2.1, [0, 0.85, 0], main, 'matte', [0, 0, 0], 8);
    k.cyl(0.14, 0.24, [0, 1.6, 0], band, 'matte', [0, 0, 0], 8);
  } else if (kind === 'snowman') {
    for (const [r2, y] of [[0.62, 0.45], [0.44, 1.25], [0.3, 1.82]]) k.ball(r2, [0, y, 0], '#f6faff');
    k.cyl(0.06, 0.42, [0, 1.82, 0.42], '#ff7a12', 'matte', [Math.PI / 2, 0, 0], 7, 0.01);
    for (const x of [-0.11, 0.11]) k.ball(0.045, [x, 1.92, 0.26], '#2a2629');
    k.cyl(0.3, 0.06, [0, 2.08, 0], '#2a6fd6', 'matte', [0, 0, 0], 12);
    k.cyl(0.2, 0.34, [0, 2.24, 0], '#2a6fd6', 'matte', [0, 0, 0], 12);
  } else if (kind === 'pine' || kind === 'snowpine') {
    k.cyl(0.32, 6.6, [0, 3, 0], '#7a4b2c', 'matte', [0, 0, 0], 8, 0.05);
    const leaves = new Leaves();
    const [dark, light] = kind === 'pine' ? [new THREE.Color('#1c5c2c'), new THREE.Color('#6cba48')] : [new THREE.Color('#3b7a58'), new THREE.Color('#ffffff')];
    const tiers = phone ? 9 : 10;
    for (let t = 0; t < tiers; t++) {
      const f = t / (tiers - 1);
      const wide = 2.05 * (1 - f) + 0.42;
      const n = Math.round((11 - f * 6) * (phone ? 0.75 : 1));
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + t * 1.3 + r() * 0.4;
        const long = wide * (0.88 + r() * 0.28);
        // Every branch hangs down a little, and carries one spray of needles that points outwards.
        const out2 = new THREE.Vector3(Math.cos(a), -0.38 + f * 0.75, Math.sin(a)).normalize();
        const face = new THREE.Vector3(Math.cos(a) * 0.45 + (r() - 0.5) * 0.7, 1, Math.sin(a) * 0.45 + (r() - 0.5) * 0.7).normalize();
        const at = new THREE.Vector3(0, 1.75 + f * 5.0, 0).addScaledVector(out2, long * 0.5);
        leaves.sprig(at, new THREE.Vector3(Math.cos(a) * 0.75, 0.65, Math.sin(a) * 0.75).normalize(), face, out2, long * 0.95 * big, long, dark.clone().lerp(light, 0.12 + f * 0.45 + r() * 0.4), true);
      }
    }
    k.cyl(0.85, 5.0, [0, 4.1, 0], '#174a22', 'matte', [0, 0, 0], 9, 0.03);
    out.push(leaves.build());
  } else if (kind === 'bush') {
    const [dark, light] = [['#5c8f14', '#d8ea44'], ['#3f8420', '#a9dc40']][variant % 2];
    const balls: Crown['balls'] = [{ at: [0, 0.55, 0], r: 0.72 }];
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + r();
      balls.push({ at: [Math.cos(a) * 0.6, 0.32 + r() * 0.2, Math.sin(a) * 0.6], r: 0.5 + r() * 0.2 });
    }
    crown(out, { balls, mid: [0, 0.1, 0], tall: 1.3, dark, light, count: Math.round(20 * some), size: 0.62 * big, flat: 0.9, seed: variant + 40 });
    if (variant >= 4) {
      // Flowers sit on the outside of the leaves.
      for (let i = 0; i < 16; i++) {
        const b = balls[i % 4];
        const [a, y] = [r() * 6.3, 0.35 + r() * 0.6];
        const f = b.r * 1.08;
        const q = Math.sqrt(1 - y * y) * f;
        k.add(new THREE.IcosahedronGeometry(0.075, 0).translate(b.at[0] + Math.cos(a) * q, b.at[1] + y * f, b.at[2] + Math.sin(a) * q), variant === 4 ? '#ffd21f' : '#f060d0');
      }
    }
  } else if (kind === 'cactus') {
    const [dark, light] = ['#2f6f2c', '#86c24c'];
    out.push(ribbed([[0, -0.2, 0], [0, 1.2, 0], [0, 2.75, 0]], 0.36, dark, light, phone));
    out.push(ribbed([[0.1, 1.0, 0], [0.55, 0.98, 0], [0.8, 1.25, 0], [0.84, 2.05, 0]], 0.21, dark, light, phone));
    if (variant % 2) out.push(ribbed([[-0.1, 1.35, 0], [-0.5, 1.33, 0], [-0.73, 1.6, 0], [-0.77, 2.4, 0]], 0.2, dark, light, phone));
    if (variant % 3 === 0) for (const [x, y] of [[0, 2.8], [0.84, 2.1]]) k.ball(0.11, [x, y, 0], '#ff5fa0');
  } else if (kind === 'fence') {
    k.box([0.2, 1.35, 0.2], [0, 0.55, 0], '#7d4d2a', 'matte', [0, 0, 0], 0.02);
    for (const y of [0.55, 1.0]) k.box([0.09, 0.16, 4.1], [0, y, 0], '#96603a', 'matte', [0, 0, 0], 0.02);
  }
  for (const m of k.build().children) out.push(plain((m as THREE.Mesh).geometry));
  return mergeGeometries(out);
}

/** Narrow, bent blades that grow from one point. Their normals point up, so they are lit like the ground around them. */
export function blades(count: number, tall: number, wide: number, lean: number, low: string, high: string, seed: number): THREE.BufferGeometry {
  const r = rng(seed);
  const pos: number[] = [];
  const col: number[] = [];
  const [a, b] = [new THREE.Color(low), new THREE.Color(high)];
  for (let i = 0; i < count; i++) {
    const turn = i * 2.39996 + r();
    const [dx, dz] = [Math.cos(turn), Math.sin(turn)];
    const h = tall * (0.6 + r() * 0.5);
    const out = lean * h * (0.35 + r() * 0.9);
    const from = r() * 0.12;
    const pt = (t: number, s: number): [number, number, number] => {
      const o = from + out * t * t;
      const w = wide * (1 - t) * s;
      return [dx * o - dz * w, h * t * (1 - t * lean * 0.22), dz * o + dx * w];
    };
    const tone = r() * 0.25;
    for (const [t, s] of [[0, -1], [0, 1], [0.55, 1], [0, -1], [0.55, 1], [0.55, -1], [0.55, -1], [0.55, 1], [1, 0]]) {
      pos.push(...pt(t, s));
      a.clone().lerp(b, Math.min(1, t * 0.9 + tone)).toArray(col, col.length);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}
