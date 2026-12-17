/**
 * RealisticCharacter.ts  —  Naija Roam
 * ---------------------------------------------------------------------------
 * A fully procedural, SKINNED humanoid for Three.js (r152+).
 *  - 17-bone skeleton (hips, spine, chest, neck, head, arms, legs)
 *  - Smooth lofted body (muscle-shaped limbs, torso, neck) with real skin weights
 *  - Layered clothing (shirt, sleeves, pants/shorts, sneakers) as offset shells
 *  - Sculpted head with nose, brow ridge, ears + painted face (eyes, brows, lips, beard)
 *  - Hair styles: bald, lowcut, short, afro, long
 *  - Procedural idle / walk / run animation driven by movement speed
 *
 * Origin of the model is at the FEET (y = 0). Character faces +Z. Base height ~1.78 m.
 *
 * Usage:
 *   const hero = new RealisticCharacter({ skinTone: '#5b3a29', hairStyle: 'lowcut' });
 *   scene.add(hero);
 *   // every frame:
 *   hero.update(deltaSeconds, currentSpeedInMetersPerSecond);
 *   // change look at runtime (character creator):
 *   hero.rebuild({ shirtColor: '#1f7a3a', hairStyle: 'afro' });
 */
import * as THREE from 'three';

// ───────────────────────────── Options ─────────────────────────────
export type Gender = 'male' | 'female';
export type HairStyle = 'bald' | 'lowcut' | 'short' | 'afro' | 'long';
export type FacialHair = 'none' | 'stubble' | 'beard';
export type SleeveType = 'none' | 'short' | 'long';
export type PantsType = 'long' | 'shorts';

export interface CharacterOptions {
  gender: Gender;
  skinTone: string;
  hairStyle: HairStyle;
  hairColor: string;
  facialHair: FacialHair;
  eyeColor: string;
  shirtColor: string;
  sleeves: SleeveType;
  pantsColor: string;
  pants: PantsType;
  shoeColor: string;
  /** Total height in metres (default 1.78) */
  height: number;
  /** Body mass: 0.85 slim … 1.0 average … 1.25 heavy */
  build: number;
}

export const DEFAULT_OPTIONS: CharacterOptions = {
  gender: 'male',
  skinTone: '#5b3a29',
  hairStyle: 'lowcut',
  hairColor: '#0f0b09',
  facialHair: 'stubble',
  eyeColor: '#2a160c',
  shirtColor: '#2e6b3f',
  sleeves: 'short',
  pantsColor: '#27344f',
  pants: 'long',
  shoeColor: '#e8e8e8',
  height: 1.78,
  build: 1.0,
};

/** Handy skin presets for the character creator (light → dark) */
export const SKIN_PRESETS = ['#e8c4a0', '#c99a72', '#a06d47', '#7a4b2f', '#5b3a29', '#3f2619', '#2b1a12'];

// ───────────────────────────── Math helpers ─────────────────────────────
const TAU = Math.PI * 2;
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const lerp = THREE.MathUtils.lerp;
const smooth = (t: number) => {
  t = clamp(t, 0, 1);
  return t * t * (3 - 2 * t);
};

/** Catmull-Rom interpolation through keys of the form [s, v1, v2, ...] */
type Key = number[];
function profile(keys: Key[], s: number): number[] {
  const n = keys.length;
  if (s <= keys[0][0]) return keys[0].slice(1);
  if (s >= keys[n - 1][0]) return keys[n - 1].slice(1);
  let i = 0;
  while (i < n - 2 && s > keys[i + 1][0]) i++;
  const k0 = keys[Math.max(0, i - 1)];
  const k1 = keys[i];
  const k2 = keys[i + 1];
  const k3 = keys[Math.min(n - 1, i + 2)];
  const t = (s - k1[0]) / (k2[0] - k1[0]);
  const t2 = t * t;
  const t3 = t2 * t;
  const out: number[] = [];
  for (let c = 1; c < k1.length; c++) {
    const p0 = k0[c], p1 = k1[c], p2 = k2[c], p3 = k3[c];
    out.push(
      0.5 *
        (2 * p1 +
          (-p0 + p2) * t +
          (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
          (-p0 + 3 * p1 - 3 * p2 + p3) * t3),
    );
  }
  return out;
}

// ───────────────────────────── Skeleton ─────────────────────────────
const B = {
  hips: 0, spine: 1, chest: 2, neck: 3, head: 4,
  armL: 5, foreL: 6, handL: 7,
  armR: 8, foreR: 9, handR: 10,
  legL: 11, shinL: 12, footL: 13,
  legR: 14, shinR: 15, footR: 16,
} as const;

const ARM_ANGLE = (25 * Math.PI) / 180; // A-pose
const ARM_UPPER = 0.29;
const ARM_FORE = 0.26;
const HIPS_Y = 0.95;
const HEAD_C = new THREE.Vector3(0, 1.665, 0.004);
const HEAD_R = new THREE.Vector3(0.092, 0.115, 0.1);

interface SideDef {
  sx: number; arm: number; fore: number; hand: number; leg: number; shin: number; foot: number;
}
const SIDES: SideDef[] = [
  { sx: 1, arm: B.armL, fore: B.foreL, hand: B.handL, leg: B.legL, shin: B.shinL, foot: B.footL },
  { sx: -1, arm: B.armR, fore: B.foreR, hand: B.handR, leg: B.legR, shin: B.shinR, foot: B.footR },
];

function armDir(sx: number): THREE.Vector3 {
  return new THREE.Vector3(sx * Math.sin(ARM_ANGLE), -Math.cos(ARM_ANGLE), 0);
}
function shoulderPos(sx: number): THREE.Vector3 {
  return new THREE.Vector3(sx * 0.2, 1.42, 0);
}
function elbowPos(sx: number): THREE.Vector3 {
  return shoulderPos(sx).addScaledVector(armDir(sx), ARM_UPPER);
}
function wristPos(sx: number): THREE.Vector3 {
  return elbowPos(sx).addScaledVector(armDir(sx), ARM_FORE);
}

interface BoneDef { name: string; parent: number; pos: THREE.Vector3 }
function boneDefs(): BoneDef[] {
  const d: BoneDef[] = [];
  d[B.hips] = { name: 'hips', parent: -1, pos: new THREE.Vector3(0, HIPS_Y, 0) };
  d[B.spine] = { name: 'spine', parent: B.hips, pos: new THREE.Vector3(0, 1.08, 0) };
  d[B.chest] = { name: 'chest', parent: B.spine, pos: new THREE.Vector3(0, 1.25, 0) };
  d[B.neck] = { name: 'neck', parent: B.chest, pos: new THREE.Vector3(0, 1.5, 0) };
  d[B.head] = { name: 'head', parent: B.neck, pos: new THREE.Vector3(0, 1.56, 0) };
  for (const s of SIDES) {
    const n = s.sx > 0 ? 'L' : 'R';
    d[s.arm] = { name: 'upperArm' + n, parent: B.chest, pos: shoulderPos(s.sx) };
    d[s.fore] = { name: 'foreArm' + n, parent: s.arm, pos: elbowPos(s.sx) };
    d[s.hand] = { name: 'hand' + n, parent: s.fore, pos: wristPos(s.sx) };
    d[s.leg] = { name: 'upperLeg' + n, parent: B.hips, pos: new THREE.Vector3(s.sx * 0.09, 0.9, 0) };
    d[s.shin] = { name: 'lowerLeg' + n, parent: s.leg, pos: new THREE.Vector3(s.sx * 0.09, 0.49, 0) };
    d[s.foot] = { name: 'foot' + n, parent: s.shin, pos: new THREE.Vector3(s.sx * 0.09, 0.09, 0) };
  }
  return d;
}

// ───────────────────────────── Body shape data ─────────────────────────────
// [y, halfWidth(x), halfDepth(z), zOffset]
const TORSO_MALE: Key[] = [
  [0.90, 0.165, 0.105, 0], [0.98, 0.168, 0.105, 0], [1.08, 0.150, 0.095, 0],
  [1.18, 0.158, 0.102, 0.003], [1.28, 0.172, 0.112, 0.008], [1.37, 0.184, 0.118, 0.010],
  [1.44, 0.200, 0.105, 0], [1.48, 0.140, 0.088, -0.004], [1.51, 0.075, 0.065, -0.008],
  [1.54, 0.056, 0.056, -0.010],
];
const TORSO_FEMALE: Key[] = [
  [0.90, 0.172, 0.108, 0], [0.98, 0.175, 0.108, 0], [1.08, 0.128, 0.088, 0],
  [1.18, 0.138, 0.095, 0.004], [1.28, 0.152, 0.118, 0.016], [1.37, 0.160, 0.122, 0.016],
  [1.44, 0.176, 0.100, 0], [1.48, 0.125, 0.084, -0.004], [1.51, 0.070, 0.060, -0.008],
  [1.54, 0.052, 0.052, -0.010],
];
// [distance from hip-top, halfWidth, halfDepth]
const LEG_KEYS: Key[] = [
  [0.00, 0.090, 0.100], [0.10, 0.090, 0.098], [0.25, 0.080, 0.088], [0.38, 0.062, 0.066],
  [0.44, 0.052, 0.058], [0.52, 0.058, 0.066], [0.62, 0.050, 0.058], [0.76, 0.034, 0.040],
  [0.84, 0.032, 0.040],
];
// [distance from arm start, halfWidth, halfDepth]
const ARM_KEYS: Key[] = [
  [0.00, 0.050, 0.050], [0.08, 0.052, 0.054], [0.20, 0.044, 0.046], [0.30, 0.037, 0.040],
  [0.34, 0.035, 0.037], [0.42, 0.040, 0.041], [0.50, 0.032, 0.033], [0.60, 0.027, 0.025],
];

// ───────────────────────────── Skinning helpers ─────────────────────────────
interface Link { b: number; s: number }
interface Weights { i: number[]; w: number[] }

function chainWeights(chain: Link[], s: number): Weights {
  const n = chain.length;
  if (s <= chain[0].s) return { i: [chain[0].b, 0, 0, 0], w: [1, 0, 0, 0] };
  if (s >= chain[n - 1].s) return { i: [chain[n - 1].b, 0, 0, 0], w: [1, 0, 0, 0] };
  let k = 0;
  while (k < n - 2 && s > chain[k + 1].s) k++;
  const a = chain[k], b = chain[k + 1];
  if (a.b === b.b) return { i: [a.b, 0, 0, 0], w: [1, 0, 0, 0] };
  const t = smooth((s - a.s) / (b.s - a.s));
  return { i: [a.b, b.b, 0, 0], w: [1 - t, t, 0, 0] };
}

interface Ring { c: THREE.Vector3; rx: number; rz: number; i: number[]; w: number[] }
interface Shape { c: THREE.Vector3; rx: number; rz: number }

function makeRings(
  s0: number, s1: number, n: number,
  shape: (s: number) => Shape, chain: Link[], grow = 0,
): Ring[] {
  const out: Ring[] = [];
  for (let k = 0; k < n; k++) {
    const s = lerp(s0, s1, k / (n - 1));
    const sh = shape(s);
    const cw = chainWeights(chain, s);
    out.push({ c: sh.c, rx: sh.rx + grow, rz: sh.rz + grow, i: cw.i, w: cw.w });
  }
  return out;
}

let UNIT_SPHERE: THREE.SphereGeometry | null = null;
function unitSphere(): THREE.SphereGeometry {
  if (!UNIT_SPHERE) UNIT_SPHERE = new THREE.SphereGeometry(1, 18, 14);
  return UNIT_SPHERE;
}

class MeshBuilder {
  pos: number[] = [];
  col: number[] = [];
  si: number[] = [];
  sw: number[] = [];
  idx: number[] = [];

  get count(): number { return this.pos.length / 3; }

  vertex(p: THREE.Vector3, c: THREE.Color, i: number[], w: number[]): number {
    this.pos.push(p.x, p.y, p.z);
    this.col.push(c.r, c.g, c.b);
    this.si.push(i[0], i[1], i[2], i[3]);
    this.sw.push(w[0], w[1], w[2], w[3]);
    return this.count - 1;
  }

  /** Lofted elliptical tube with per-ring skin weights. Winding is outward. */
  tube(rings: Ring[], axis: THREE.Vector3, color: THREE.Color, capStart: boolean, capEnd: boolean, M = 22): void {
    const d = axis.clone().normalize();
    const u = new THREE.Vector3().crossVectors(Z_AXIS, d);
    if (u.lengthSq() < 1e-6) u.set(1, 0, 0);
    u.normalize();
    const v = new THREE.Vector3().crossVectors(d, u);
    const base = this.count;
    const p = new THREE.Vector3();
    for (const r of rings) {
      for (let j = 0; j < M; j++) {
        const a = (j / M) * TAU;
        p.copy(r.c).addScaledVector(u, Math.cos(a) * r.rx).addScaledVector(v, Math.sin(a) * r.rz);
        this.vertex(p, color, r.i, r.w);
      }
    }
    for (let i = 0; i < rings.length - 1; i++) {
      for (let j = 0; j < M; j++) {
        const j2 = (j + 1) % M;
        const p00 = base + i * M + j;
        const p01 = base + i * M + j2;
        const p10 = base + (i + 1) * M + j;
        const p11 = base + (i + 1) * M + j2;
        this.idx.push(p00, p01, p10, p01, p11, p10);
      }
    }
    if (capStart) {
      const r = rings[0];
      const c = this.vertex(r.c, color, r.i, r.w);
      for (let j = 0; j < M; j++) this.idx.push(c, base + ((j + 1) % M), base + j);
    }
    if (capEnd) {
      const last = rings.length - 1;
      const r = rings[last];
      const c = this.vertex(r.c, color, r.i, r.w);
      for (let j = 0; j < M; j++) this.idx.push(c, base + last * M + j, base + last * M + ((j + 1) % M));
    }
  }

  /** Rigid ellipsoid glued to one bone */
  ellipsoid(center: THREE.Vector3, radii: THREE.Vector3, bone: number, color: THREE.Color, q?: THREE.Quaternion): void {
    const m = new THREE.Matrix4().compose(center, q ?? new THREE.Quaternion(), radii);
    const g = unitSphere();
    const pos = g.getAttribute('position');
    const index = g.getIndex()!;
    const base = this.count;
    const v = new THREE.Vector3();
    for (let k = 0; k < pos.count; k++) {
      v.fromBufferAttribute(pos, k).applyMatrix4(m);
      this.vertex(v, color, [bone, 0, 0, 0], [1, 0, 0, 0]);
    }
    for (let k = 0; k < index.count; k++) this.idx.push(base + index.getX(k));
  }

  /** Ellipsoid whose long axis (radius `long`) points along `dir` */
  ellipsoidAlong(center: THREE.Vector3, dir: THREE.Vector3, long: number, wide: number, thick: number, bone: number, color: THREE.Color): void {
    const q = new THREE.Quaternion().setFromUnitVectors(Y_AXIS, dir.clone().normalize());
    this.ellipsoid(center, new THREE.Vector3(wide, long, thick), bone, color, q);
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.si, 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.sw, 4));
    g.setIndex(this.idx);
    g.computeVertexNormals();
    return g;
  }
}

// ───────────────────────────── Face texture ─────────────────────────────
function makeFaceTexture(o: CharacterOptions): THREE.CanvasTexture {
  const W = 2048, H = 1024, D = W / 360;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d')!;
  // longitude/latitude (degrees, 0/0 = straight ahead) → canvas pixels
  const px = (lon: number) => (0.25 + lon / 360) * W;
  const py = (lat: number) => ((90 - lat) / 180) * H;
  const hex = (c: THREE.Color) => '#' + c.getHexString();

  const skin = new THREE.Color(o.skinTone);
  const hair = new THREE.Color(o.hairColor);
  const eye = new THREE.Color(o.eyeColor);
  const lipBase = skin.clone().lerp(new THREE.Color('#5a2323'), 0.42);
  const lipUpper = hex(lipBase.clone().multiplyScalar(0.92));
  const lipLower = hex(lipBase.clone().lerp(new THREE.Color('#ffffff'), 0.06));

  ctx.fillStyle = hex(skin);
  ctx.fillRect(0, 0, W, H);

  // subtle form shading: temples, under-eye, cheek warmth
  const blob = (lon: number, lat: number, rw: number, rh: number, col: string) => {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.ellipse(px(lon), py(lat), rw * D, rh * D, 0, 0, TAU);
    ctx.fill();
  };
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.0)';
  for (const sd of [-1, 1]) {
    ctx.filter = 'none';
    blob(sd * 21, 5, 16, 9, 'rgba(0,0,0,0.08)'); // eye socket
    blob(sd * 38, 15, 12, 14, 'rgba(0,0,0,0.06)'); // temple
    blob(sd * 27, -12, 14, 9, 'rgba(120,40,30,0.06)'); // cheek warmth
  }
  ctx.restore();

  // facial hair
  if (o.facialHair !== 'none') {
    const alpha = o.facialHair === 'beard' ? 0.92 : 0.3;
    ctx.save();
    ctx.shadowColor = hex(hair);
    ctx.shadowBlur = 16;
    ctx.fillStyle = `rgba(${Math.round(hair.r * 255)},${Math.round(hair.g * 255)},${Math.round(hair.b * 255)},${alpha})`;
    ctx.beginPath();
    ctx.moveTo(px(-44), py(14));
    ctx.quadraticCurveTo(px(-50), py(-32), px(0), py(-56));
    ctx.quadraticCurveTo(px(50), py(-32), px(44), py(14));
    ctx.quadraticCurveTo(px(36), py(-8), px(16), py(-13));
    ctx.quadraticCurveTo(px(0), py(-11), px(-16), py(-13));
    ctx.quadraticCurveTo(px(-36), py(-8), px(-44), py(14));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // eyes
  for (const sd of [-1, 1]) {
    const x = px(sd * 21);
    const y = py(5);
    const ew = 8.6 * D;
    const eh = 3.4 * D;
    const almond = () => {
      ctx.beginPath();
      ctx.moveTo(x - ew, y + 2);
      ctx.quadraticCurveTo(x, y - eh * 2.0, x + ew, y + 2);
      ctx.quadraticCurveTo(x, y + eh * 1.5, x - ew, y + 2);
      ctx.closePath();
    };
    // shadow of upper lid
    ctx.fillStyle = 'rgba(0,0,0,0.12)';
    ctx.beginPath();
    ctx.ellipse(x, y - eh * 0.9, ew * 1.15, eh * 1.2, 0, 0, TAU);
    ctx.fill();

    almond();
    ctx.fillStyle = '#e9e4da';
    ctx.fill();
    ctx.save();
    almond();
    ctx.clip();
    // iris
    const ir = eh * 1.05;
    const grad = ctx.createRadialGradient(x, y - 2, ir * 0.2, x, y - 2, ir);
    grad.addColorStop(0, hex(eye.clone().multiplyScalar(1.5)));
    grad.addColorStop(1, hex(eye.clone().multiplyScalar(0.55)));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(x, y - 2, ir, 0, TAU);
    ctx.fill();
    ctx.fillStyle = '#050403';
    ctx.beginPath();
    ctx.arc(x, y - 2, ir * 0.45, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.beginPath();
    ctx.arc(x - ir * 0.35, y - 2 - ir * 0.4, ir * 0.17, 0, TAU);
    ctx.fill();
    // top-lid shadow inside eye
    const lid = ctx.createLinearGradient(0, y - eh * 1.2, 0, y);
    lid.addColorStop(0, 'rgba(0,0,0,0.45)');
    lid.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = lid;
    ctx.fillRect(x - ew, y - eh * 1.3, ew * 2, eh * 1.3);
    ctx.restore();
    // lash line
    ctx.strokeStyle = '#140c08';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x - ew, y + 2);
    ctx.quadraticCurveTo(x, y - eh * 2.0, x + ew, y + 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(0,0,0,0.3)';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(x - ew * 0.9, y + 3);
    ctx.quadraticCurveTo(x, y + eh * 1.5, x + ew * 0.9, y + 3);
    ctx.stroke();

    // eyebrow
    ctx.strokeStyle = hex(hair.clone().multiplyScalar(0.9));
    ctx.lineCap = 'round';
    ctx.lineWidth = 11;
    ctx.beginPath();
    ctx.moveTo(px(sd * 8), py(13));
    ctx.quadraticCurveTo(px(sd * 21), py(18.5), px(sd * 35), py(12));
    ctx.stroke();
    ctx.lineWidth = 6;
    ctx.globalAlpha = 0.6;
    ctx.beginPath();
    ctx.moveTo(px(sd * 8), py(14));
    ctx.quadraticCurveTo(px(sd * 21), py(19.5), px(sd * 35), py(13));
    ctx.stroke();
    ctx.globalAlpha = 1;

    // nostril shadow (under nose)
    ctx.fillStyle = 'rgba(15,5,3,0.55)';
    ctx.beginPath();
    ctx.ellipse(px(sd * 6), py(-14.5), 2.4 * D, 1.4 * D, 0, 0, TAU);
    ctx.fill();
    // nasolabial fold
    ctx.strokeStyle = 'rgba(0,0,0,0.10)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(px(sd * 12), py(-12));
    ctx.quadraticCurveTo(px(sd * 18), py(-20), px(sd * 17), py(-27));
    ctx.stroke();
  }

  // mouth
  const mouthLat = -22;
  ctx.fillStyle = lipUpper;
  ctx.beginPath();
  ctx.moveTo(px(-15), py(mouthLat));
  ctx.quadraticCurveTo(px(-7), py(-17.2), px(0), py(-19.4));
  ctx.quadraticCurveTo(px(7), py(-17.2), px(15), py(mouthLat));
  ctx.quadraticCurveTo(px(0), py(-23.4), px(-15), py(mouthLat));
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = lipLower;
  ctx.beginPath();
  ctx.moveTo(px(-14), py(mouthLat - 0.3));
  ctx.quadraticCurveTo(px(0), py(-23.4), px(14), py(mouthLat - 0.3));
  ctx.quadraticCurveTo(px(0), py(-31.5), px(-14), py(mouthLat - 0.3));
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(25,8,6,0.85)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(px(-15), py(mouthLat));
  ctx.quadraticCurveTo(px(0), py(-23.8), px(15), py(mouthLat));
  ctx.stroke();
  ctx.fillStyle = 'rgba(0,0,0,0.08)';
  ctx.beginPath();
  ctx.ellipse(px(0), py(-33.5), 9 * D, 2.4 * D, 0, 0, TAU);
  ctx.fill();

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// ───────────────────────────── The character ─────────────────────────────
export class RealisticCharacter extends THREE.Group {
  opts: CharacterOptions;
  bones: THREE.Bone[] = [];
  skeleton!: THREE.Skeleton;
  private meshes: THREE.SkinnedMesh[] = [];
  private faceTex: THREE.CanvasTexture | null = null;
  private phase = 0;
  private t = 0;
  /** 'sit' = car/bus/truck/keke seat, 'ride' = motorcycle, 'none' = walking/idle animation */
  pose: 'none' | 'sit' | 'ride' = 'none';
  /** -1..1 steering input, used to turn the torso while seated */
  driveSteer = 0;

  constructor(options: Partial<CharacterOptions> = {}) {
    super();
    this.name = 'RealisticCharacter';
    this.opts = { ...DEFAULT_OPTIONS, ...options };
    this.build();
  }

  /** Change appearance at runtime (character creator). */
  rebuild(options: Partial<CharacterOptions> = {}): void {
    this.opts = { ...this.opts, ...options };
    this.clearModel();
    this.build();
  }

  dispose(): void {
    this.clearModel();
  }

  private clearModel(): void {
    for (const m of this.meshes) {
      this.remove(m);
      m.geometry.dispose();
      const mat = m.material as THREE.Material;
      mat.dispose();
    }
    this.meshes = [];
    this.faceTex?.dispose();
    this.faceTex = null;
    if (this.bones[0]) this.remove(this.bones[0]);
    this.bones = [];
  }

  // ───────────── construction ─────────────
  private build(): void {
    const o = this.opts;
    this.scale.setScalar(o.height / 1.78);
    this.position.set(this.position.x, this.position.y, this.position.z);

    // 1) bones
    const defs = boneDefs();
    this.bones = defs.map((d) => {
      const b = new THREE.Bone();
      b.name = d.name;
      return b;
    });
    defs.forEach((d, i) => {
      if (d.parent < 0) {
        this.bones[i].position.copy(d.pos);
        this.add(this.bones[i]);
      } else {
        this.bones[i].position.copy(d.pos).sub(defs[d.parent].pos);
        this.bones[d.parent].add(this.bones[i]);
      }
    });
    this.updateMatrixWorld(true);
    this.skeleton = new THREE.Skeleton(this.bones);

    // 2) body mesh (skin + clothes + hair + shoes) in ONE skinned mesh
    const body = this.buildBodyGeometry();
    const bodyMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.0,
    });
    const bodyMesh = new THREE.SkinnedMesh(body, bodyMat);

    // 3) head mesh with painted face
    this.faceTex = makeFaceTexture(o);
    const headMat = new THREE.MeshStandardMaterial({ map: this.faceTex, roughness: 0.62, metalness: 0.0 });
    const headMesh = new THREE.SkinnedMesh(this.buildHeadGeometry(), headMat);

    for (const m of [bodyMesh, headMesh]) {
      m.frustumCulled = false;
      m.castShadow = true;
      m.receiveShadow = true;
      this.add(m);
      // Standard bind: three.js derives the bind matrix from the mesh's
      // current matrixWorld. Passing an explicit identity matrix leaves
      // bindMatrixInverse inconsistent with the scaled group, which shrinks
      // the skinned body toward the origin and detaches it from its bones.
      m.bind(this.skeleton);
      this.meshes.push(m);
    }
  }

  private buildBodyGeometry(): THREE.BufferGeometry {
    const o = this.opts;
    const bf = o.build;
    const male = o.gender === 'male';
    const torsoKeys = male ? TORSO_MALE : TORSO_FEMALE;

    const skin = new THREE.Color(o.skinTone);
    const shirt = new THREE.Color(o.shirtColor);
    const pants = new THREE.Color(o.pantsColor);
    const shoe = new THREE.Color(o.shoeColor);
    const sole = new THREE.Color('#f2f2f2');
    const hairC = new THREE.Color(o.hairColor);
    const b = new MeshBuilder();

    // ----- torso -----
    const torsoShape = (y: number): Shape => {
      const p = profile(torsoKeys, y);
      return { c: new THREE.Vector3(0, y, p[2]), rx: p[0] * bf, rz: p[1] * lerp(1, bf, 0.7) };
    };
    const torsoChain: Link[] = [
      { b: B.hips, s: 0.95 }, { b: B.spine, s: 1.08 }, { b: B.chest, s: 1.25 },
      { b: B.chest, s: 1.4 }, { b: B.neck, s: 1.52 },
    ];
    const UP = new THREE.Vector3(0, 1, 0);
    b.tube(makeRings(0.9, 1.54, 34, torsoShape, torsoChain), UP, skin, true, true, 28);

    // ----- neck -----
    const neckShape = (y: number): Shape => ({ c: new THREE.Vector3(0, y, 0.006), rx: lerp(0.056, 0.05, (y - 1.47) / 0.19), rz: lerp(0.058, 0.052, (y - 1.47) / 0.19) });
    const neckChain: Link[] = [{ b: B.chest, s: 1.47 }, { b: B.neck, s: 1.52 }, { b: B.head, s: 1.6 }];
    b.tube(makeRings(1.47, 1.66, 10, neckShape, neckChain), UP, skin, false, true, 18);

    // ----- shirt torso -----
    b.tube(makeRings(0.92, 1.51, 30, torsoShape, torsoChain, 0.014), UP, shirt, false, false, 28);

    // ----- pants waist section -----
    b.tube(makeRings(0.88, 1.06, 10, torsoShape, torsoChain, 0.009), UP, pants, true, false, 28);

    // ----- arms & legs -----
    for (const sd of SIDES) {
      // arm
      const dir = armDir(sd.sx);
      const c0 = shoulderPos(sd.sx).addScaledVector(dir, -0.05);
      const armShape = (s: number): Shape => {
        const p = profile(ARM_KEYS, s);
        const k = lerp(1, bf, 0.6);
        return { c: c0.clone().addScaledVector(dir, s), rx: p[0] * k, rz: p[1] * k };
      };
      const armChain: Link[] = [
        { b: B.chest, s: 0.0 }, { b: B.chest, s: 0.02 }, { b: sd.arm, s: 0.12 },
        { b: sd.arm, s: 0.27 }, { b: sd.fore, s: 0.41 }, { b: sd.fore, s: 0.5 }, { b: sd.hand, s: 0.66 },
      ];
      // No start cap: the disc at the shoulder end pokes through the sleeve
      // as a skin shard; the open end stays buried in the torso/sleeve.
      b.tube(makeRings(0, 0.6, 26, armShape, armChain), dir, skin, false, true, 18);

      if (o.sleeves !== 'none') {
        const end = o.sleeves === 'short' ? 0.2 : 0.52;
        b.tube(makeRings(0, end, o.sleeves === 'short' ? 10 : 22, armShape, armChain, 0.011), dir, shirt, false, false, 18);
      }

      // ── hand: palm + four curled fingers + opposed thumb, all rigid to the
      // hand bone. Fingers curl toward the front of the palm so a weapon grip
      // seated at the palm is visibly wrapped instead of floating beside it.
      const wrist = wristPos(sd.sx);
      const across = new THREE.Vector3(-dir.y, dir.x, 0).normalize();
      const thumbSide = -sd.sx;
      const palm = wrist.clone().addScaledVector(dir, 0.055);
      b.ellipsoidAlong(palm, dir, 0.058, 0.04, 0.017, sd.hand, skin);
      const handRing = (c: THREE.Vector3, r: number): Ring => ({
        c, rx: r, rz: r, i: [sd.hand, 0, 0, 0], w: [1, 0, 0, 0]
      });
      const curlDir = (angle: number): THREE.Vector3 =>
        dir.clone().multiplyScalar(Math.cos(angle)).addScaledVector(Z_AXIS, Math.sin(angle));
      const fingerSpecs = [
        { off: 0.023, len: 0.072, rad: 0.0098 },
        { off: 0.008, len: 0.082, rad: 0.0102 },
        { off: -0.008, len: 0.076, rad: 0.0098 },
        { off: -0.023, len: 0.058, rad: 0.0084 }
      ];
      for (const finger of fingerSpecs) {
        const base = palm.clone()
          .addScaledVector(across, thumbSide * finger.off)
          .addScaledVector(dir, 0.018)
          .addScaledVector(Z_AXIS, 0.006);
        const p1 = base.clone().addScaledVector(curlDir(0.5), finger.len * 0.45);
        const p2 = p1.clone().addScaledVector(curlDir(1.05), finger.len * 0.32);
        const p3 = p2.clone().addScaledVector(curlDir(1.55), finger.len * 0.24);
        b.tube(
          [
            handRing(base, finger.rad),
            handRing(p1, finger.rad * 0.94),
            handRing(p2, finger.rad * 0.82),
            handRing(p3, finger.rad * 0.62)
          ],
          curlDir(0.7), skin, false, true, 8
        );
      }
      const thumbBase = palm.clone()
        .addScaledVector(across, thumbSide * 0.034)
        .addScaledVector(dir, 0.002)
        .addScaledVector(Z_AXIS, 0.01);
      const thumbDir1 = dir.clone().multiplyScalar(0.35)
        .addScaledVector(across, thumbSide * 0.75)
        .addScaledVector(Z_AXIS, 0.55).normalize();
      const thumbMid = thumbBase.clone().addScaledVector(thumbDir1, 0.045);
      const thumbDir2 = thumbDir1.clone().multiplyScalar(0.55)
        .addScaledVector(Z_AXIS, 0.75)
        .addScaledVector(across, thumbSide * 0.25).normalize();
      const thumbTip = thumbMid.clone().addScaledVector(thumbDir2, 0.038);
      b.tube(
        [handRing(thumbBase, 0.0105), handRing(thumbMid, 0.0095), handRing(thumbTip, 0.008)],
        thumbDir1, skin, false, true, 8
      );

      // leg
      const x = sd.sx * 0.09;
      const legShape = (s: number): Shape => {
        const p = profile(LEG_KEYS, s);
        const k = lerp(1, bf, 0.85) * (male ? 1 : 1.03);
        return { c: new THREE.Vector3(x, 0.93 - s, 0), rx: p[0] * k, rz: p[1] * k };
      };
      const legChain: Link[] = [
        { b: B.hips, s: 0.0 }, { b: sd.leg, s: 0.12 }, { b: sd.leg, s: 0.36 },
        { b: sd.shin, s: 0.52 }, { b: sd.shin, s: 0.76 }, { b: sd.foot, s: 0.9 },
      ];
      const DOWN = new THREE.Vector3(0, -1, 0);
      b.tube(makeRings(0, 0.84, 30, legShape, legChain), DOWN, skin, true, true, 20);
      const pEnd = o.pants === 'long' ? 0.83 : 0.36;
      b.tube(makeRings(0, pEnd, o.pants === 'long' ? 30 : 14, legShape, legChain, 0.01), DOWN, pants, false, false, 20);

      // sneaker
      const sy = 0.05;
      b.ellipsoid(new THREE.Vector3(x, sy, 0.06), new THREE.Vector3(0.05, 0.047, 0.135), sd.foot, shoe);
      b.ellipsoid(new THREE.Vector3(x, 0.038, 0.15), new THREE.Vector3(0.046, 0.036, 0.062), sd.foot, shoe);
      b.ellipsoid(new THREE.Vector3(x, 0.092, -0.008), new THREE.Vector3(0.047, 0.042, 0.05), sd.foot, shoe);
      b.ellipsoid(new THREE.Vector3(x, 0.016, 0.065), new THREE.Vector3(0.054, 0.02, 0.152), sd.foot, sole);
    }

    // ----- head details: nose, brow ridge, ears -----
    const noseQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -0.28);
    b.ellipsoid(new THREE.Vector3(0, 1.657, 0.094), new THREE.Vector3(0.011, 0.027, 0.016), B.head, skin, noseQ);
    b.ellipsoid(new THREE.Vector3(0, 1.641, 0.107), new THREE.Vector3(0.015, 0.012, 0.014), B.head, skin);
    for (const sx of [-1, 1]) {
      b.ellipsoid(new THREE.Vector3(sx * 0.016, 1.639, 0.099), new THREE.Vector3(0.009, 0.01, 0.011), B.head, skin);
      const earQ = new THREE.Quaternion().setFromAxisAngle(Z_AXIS, sx * 0.12);
      b.ellipsoid(new THREE.Vector3(sx * 0.092, 1.665, -0.006), new THREE.Vector3(0.007, 0.027, 0.018), B.head, skin, earQ);
    }
    b.ellipsoid(new THREE.Vector3(0, 1.684, 0.087), new THREE.Vector3(0.05, 0.011, 0.015), B.head, skin);

    // ----- hair -----
    this.addHair(b, hairC);

    return b.geometry();
  }

  private addHair(b: MeshBuilder, color: THREE.Color): void {
    const style = this.opts.hairStyle;
    if (style === 'bald') return;

    const cap = (scale: THREE.Vector3, center: THREE.Vector3, thr: (x: number, y: number, z: number) => number) => {
      const g = new THREE.SphereGeometry(1, 44, 30);
      const pos = g.getAttribute('position');
      const index = g.getIndex()!;
      const base = b.count;
      const keep: boolean[] = [];
      const v = new THREE.Vector3();
      for (let k = 0; k < pos.count; k++) {
        v.fromBufferAttribute(pos, k);
        keep.push(v.y > thr(v.x, v.y, v.z));
        const p = new THREE.Vector3(center.x + v.x * scale.x, center.y + v.y * scale.y, center.z + v.z * scale.z);
        b.vertex(p, color, [B.head, 0, 0, 0], [1, 0, 0, 0]);
      }
      for (let t = 0; t < index.count; t += 3) {
        const i0 = index.getX(t), i1 = index.getX(t + 1), i2 = index.getX(t + 2);
        if (keep[i0] && keep[i1] && keep[i2]) b.idx.push(base + i0, base + i1, base + i2);
      }
    };

    const hl = (front: number, side: number, back: number) => (_x: number, _y: number, z: number) =>
      z >= 0 ? lerp(side, front, smooth((z - 0.05) / 0.8)) : lerp(side, back, smooth(-z / 0.9));

    switch (style) {
      case 'lowcut':
        cap(HEAD_R.clone().multiplyScalar(1.03), HEAD_C.clone().add(new THREE.Vector3(0, 0.002, 0)), hl(0.6, 0.14, -0.25));
        break;
      case 'short':
        cap(HEAD_R.clone().multiplyScalar(1.07), HEAD_C.clone().add(new THREE.Vector3(0, 0.006, -0.002)), hl(0.56, 0.1, -0.3));
        break;
      case 'afro':
        cap(new THREE.Vector3(0.092 * 1.4, 0.115 * 1.3, 0.1 * 1.36), HEAD_C.clone().add(new THREE.Vector3(0, 0.02, -0.006)), hl(0.34, -0.05, -0.4));
        break;
      case 'long':
        cap(HEAD_R.clone().multiplyScalar(1.07), HEAD_C.clone().add(new THREE.Vector3(0, 0.006, -0.002)), hl(0.52, -0.1, -0.5));
        b.ellipsoid(new THREE.Vector3(0, 1.55, -0.068), new THREE.Vector3(0.105, 0.19, 0.05), B.head, color);
        break;
      default:
        break;
    }
  }

  private buildHeadGeometry(): THREE.BufferGeometry {
    const g = new THREE.SphereGeometry(1, 64, 48);
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    const nor = g.getAttribute('normal') as THREE.BufferAttribute;
    const n = pos.count;
    const si = new Uint16Array(n * 4);
    const sw = new Float32Array(n * 4);
    const nn = new THREE.Vector3();
    for (let k = 0; k < n; k++) {
      let x = pos.getX(k), y = pos.getY(k), z = pos.getZ(k);
      const ox = x, oy = y, oz = z;
      const kj = Math.max(0, -y);
      x *= 1 - 0.26 * Math.pow(kj, 1.4); // taper to the jaw
      x *= 1 + 0.05 * Math.exp(-Math.pow((y + 0.1) / 0.25, 2)); // cheekbones
      if (y < -0.55 && z > 0) z += (0.07 * (-y - 0.55)) / 0.45; // chin forward
      pos.setXYZ(k, HEAD_C.x + x * HEAD_R.x, HEAD_C.y + y * HEAD_R.y, HEAD_C.z + z * HEAD_R.z);
      nn.set(ox / HEAD_R.x, oy / HEAD_R.y, oz / HEAD_R.z).normalize();
      nor.setXYZ(k, nn.x, nn.y, nn.z);
      si[k * 4] = B.head;
      sw[k * 4] = 1;
    }
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
    return g;
  }

  // ───────────── animation ─────────────
  /**
   * Call every frame.
   * @param dt     frame delta in seconds
   * @param speed  current ground speed in m/s (0 = idle, ~1.5 walk, ~5 run)
   */
  /** World-scale height of the hip joint above the model origin (for seating the character on an anchor). */
  get hipHeight(): number { return HIPS_Y * this.scale.y; }

  private applyPose(): void {
    const b = this.bones;
    const ride = this.pose === 'ride';
    for (const bone of b) bone.rotation.set(0, 0, 0);
    b[B.hips].position.y = HIPS_Y;
    for (const sd of [B.legL, B.legR]) b[sd].rotation.x = ride ? -0.95 : -1.35;
    for (const sd of [B.shinL, B.shinR]) b[sd].rotation.x = ride ? 1.3 : 0.62;
    if (ride) { b[B.legL].rotation.z = -0.12; b[B.legR].rotation.z = 0.12; }
    for (const sd of [B.armL, B.armR]) b[sd].rotation.x = ride ? -1.25 : -1.15;
    for (const sd of [B.foreL, B.foreR]) b[sd].rotation.x = ride ? -0.3 : -0.5;
    b[B.spine].rotation.x = ride ? 0.28 : -0.05;
    b[B.head].rotation.x = ride ? -0.25 : 0;
    b[B.chest].rotation.y = -this.driveSteer * (ride ? 0.08 : 0.16);
  }

  update(dt: number, speed: number): void {
    if (this.bones.length === 0) return;
    if (this.pose !== 'none') { this.applyPose(); return; }
    // External gameplay poses (crouch, punch, riding, freefall, …) write bone
    // rotations after this update each frame. Reset every bone first so the
    // channels this locomotion pass does not drive (arm/leg Z splay, hip
    // pitch/roll, …) cannot leak from a finished pose into walking.
    for (const bone of this.bones) bone.rotation.set(0, 0, 0);
    this.t += dt;
    const g = smooth(speed / 0.9); // gait weight: 0 idle → 1 moving
    const run = clamp((speed - 1.8) / 3.2, 0, 1);
    const stride = lerp(1.4, 3.1, run); // metres per full cycle
    this.phase += ((dt * speed) / stride) * TAU;
    const ph = this.phase;
    const b = this.bones;
    const breath = Math.sin(this.t * 1.7);

    const sL = Math.sin(ph);
    const sR = Math.sin(ph + Math.PI);
    const amp = lerp(0.4, 0.85, run) * g;

    // legs (negative X rotation = forward)
    b[B.legL].rotation.x = -sL * amp;
    b[B.legR].rotation.x = -sR * amp;
    const kmax = lerp(0.9, 1.6, run) * g;
    b[B.shinL].rotation.x = 0.05 + kmax * Math.max(0, Math.cos(ph - 0.2));
    b[B.shinR].rotation.x = 0.05 + kmax * Math.max(0, Math.cos(ph + Math.PI - 0.2));
    b[B.footL].rotation.x = -(b[B.legL].rotation.x + b[B.shinL].rotation.x) * 0.65;
    b[B.footR].rotation.x = -(b[B.legR].rotation.x + b[B.shinR].rotation.x) * 0.65;

    // arms swing opposite to legs
    const aamp = lerp(0.35, 0.75, run) * g;
    const idleSway = Math.sin(this.t * 1.1) * 0.02 * (1 - g);
    b[B.armL].rotation.x = sL * aamp + idleSway;
    b[B.armR].rotation.x = sR * aamp - idleSway;
    const elbowBase = 0.12 + (0.2 + 0.9 * run) * g;
    b[B.foreL].rotation.x = -elbowBase * (0.6 + 0.4 * Math.max(0, -sL));
    b[B.foreR].rotation.x = -elbowBase * (0.6 + 0.4 * Math.max(0, -sR));

    // pelvis / torso
    const bob = lerp(0.015, 0.04, run) * g;
    b[B.hips].position.y = HIPS_Y + bob * Math.cos(2 * ph);
    b[B.hips].rotation.y = Math.sin(ph) * 0.1 * g;
    b[B.chest].rotation.y = -Math.sin(ph) * 0.16 * g;
    b[B.spine].rotation.x = (0.03 + 0.2 * run) * g + breath * 0.006;
    b[B.chest].rotation.x = breath * 0.012 * (1 - g);
    b[B.neck].rotation.x = 0;
    b[B.head].rotation.x = -b[B.spine].rotation.x * 0.8;
    b[B.head].rotation.y = Math.sin(this.t * 0.6) * 0.05 * (1 - g);
  }
}
