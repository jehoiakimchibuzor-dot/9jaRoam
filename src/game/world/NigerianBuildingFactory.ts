/**
 * NigerianBuildingFactory.ts  —  9ja Roam / Sabon Gari
 * ---------------------------------------------------------------------------
 * Procedural Northern-Nigerian urban buildings from real OSM footprints.
 * Follows the 9ja Roam house-style spec:
 *   - real footprints / rotations (never invented), flat roofs + parapets
 *   - 2–5 storeys by id hash, floor height 4.4 m (H = storeys*4.4 + 0.3)
 *   - sandy cement-plaster palette, faded accents ONLY on shutters/awnings/signs/doors
 *   - fully deterministic: seeded from building id, NO Math.random()
 *   - no external files: textures are drawn on small canvases at startup
 *   - mobile friendly: shells merged in batches (~250 buildings / draw call),
 *     every repeating detail is an InstancedMesh (≈7 draw calls for the whole city)
 *
 * Four archetypes picked deterministically:
 *   bungalow  – 1 storey: porch canopy, barred windows, crenellated parapet, tank
 *   duplex    – 2–3 storeys: floor bands, balconies with rails, AC units
 *   shop      – ground-floor shop fronts: roll-up shutters, awning, faded sign
 *   block     – 4–5 storey apartments: balcony strips, many ACs, stair-head, tank, dish
 *
 * USAGE (in SabonGariCity.ts):
 *   const factory = new NigerianBuildingFactory({
 *     roadAt: (x, z) => roadNetwork.nearest(x, z),   // optional: { distance, major }
 *   });
 *   for (const b of footprints) {
 *     const collider = factory.add({ id: b.id, ring: b.ringScaled }); // ring: [{x, z}] metres
 *     if (collider) colliders.push(collider);
 *   }
 *   scene.add(factory.finish());
 */
import * as THREE from 'three';
import { IS_ANDROID } from '../platform.ts';

// ───────────────────────────── Public types ─────────────────────────────
export interface RingPoint { x: number; z: number }
export interface BuildingInput {
  id: string | number;
  /** Footprint in world metres (already scaled ×1.4 about its centre). Open or closed ring. */
  ring: RingPoint[];
  /** Optional override; otherwise the taller-skyline distribution capped by plot size. */
  storeys?: number;
  /**
   * Desired outward facing direction for the entrance facade. Front-row houses
   * face their street; back-row houses face away from the front street toward
   * the back street. When omitted, the facade facing the nearest road wins.
   */
  frontNormal?: { x: number; z: number };
}
export interface RoadSample { distance: number; major: boolean }
export interface BuildingCollider { minX: number; maxX: number; minZ: number; maxZ: number; height: number }
/** Front-door record for the on-demand interior system (HouseInteriorFactory). */
export interface BuildingEntrance {
  id: string;
  /** Door point just outside the facade (world metres). */
  x: number;
  z: number;
  /** Outward facade normal. */
  nx: number;
  nz: number;
  width: number;
  depth: number;
  storeys: number;
}
export interface FactoryOptions {
  roadAt?: (x: number, z: number) => RoadSample;
  groundY?: number;
  /** Buildings per merged shell mesh (default 250) */
  batchSize?: number;
}

// ───────────────────────────── Style constants ─────────────────────────────
const FLOOR = 4.4;
const PARAPET_H = 0.56;
const PARAPET_T = 0.2;
const FLIP_WINDING = false; // set true if walls render inside-out in your coordinate setup

const col = (h: string) => new THREE.Color(h);
const WALLS = [
  // sandy cement plaster (weighted common in Sabon Gari)
  '#9c927d', '#b7aa8e', '#827a6a', '#c1b59a', '#777367', '#ada18a',
  '#9c927d', '#b7aa8e', '#cbb59a', '#e3d5bd',
  // faded painted exteriors: cream, sage, mint, dusty blue, clay, terracotta, brown, pale yellow, grey
  '#d9c7a7', '#b5b8a9', '#a8b8b0', '#9fb4c0', '#c9a18b', '#b07a5f',
  '#8a6f5c', '#d6c9a8', '#c2c2bb', '#a98f7d', '#93a48f', '#c4b299'
].map(col);
const ROOF = col('#b8aa91');
const PARAPET = col('#c3b79f');
const CREAM = col('#e0d4bc');
const DOOR_BROWN = col('#7a6355');
const REVEAL = col('#2a231e');
const TANK = col('#38616a');
const STEEL = col('#3b3f42');
const AC_GREY = col('#d9d9d2');
const GREY = new THREE.Color('#8a8578');
// faded accents (turquoise, ochre, rust, green) – used sparingly
const ACCENTS = ['#3f8f8b', '#b98a3e', '#a6553c', '#5a7a5c'].map((h) => col(h).lerp(GREY, 0.28));
const AWNING_RUST = col('#a6553c');

// ───────────────────────────── Deterministic RNG ─────────────────────────────
function hash32(v: string | number): number {
  const s = String(v);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995) >>> 0;
  h ^= h >>> 15;
  return h >>> 0;
}
function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** Taller skyline distribution (owner request): mostly 2–4 storeys, capped by plot area (m²). Deterministic. */
export function storeysFor(id: string | number, area: number): number {
  const r = (hash32(id) % 1000) / 1000;
  let s = r < 0.15 ? 2 : r < 0.45 ? 3 : r < 0.72 ? 4 : 5;
  const cap = area < 50 ? 2 : area < 95 ? 3 : area < 170 ? 4 : 5;
  return Math.min(s, cap);
}

// ───────────────────────────── Geometry helpers ─────────────────────────────
type V = [number, number, number];

class Shell {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  idx: number[] = [];

  quad(a: V, b: V, c: V, d: V, ca: THREE.Color, cb = ca, cc = ca, cd = ca): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    if (FLIP_WINDING) { nx = -nx; ny = -ny; nz = -nz; }
    const base = this.pos.length / 3;
    const pts: [V, THREE.Color][] = [[a, ca], [b, cb], [c, cc], [d, cd]];
    for (const [p, c2] of pts) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(nx, ny, nz);
      this.col.push(c2.r, c2.g, c2.b);
    }
    if (FLIP_WINDING) this.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
    else this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  get empty(): boolean { return this.pos.length === 0; }

  toGeometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    return g;
  }
}

class Bucket {
  m: number[] = [];
  c: number[] = [];
  n = 0;
  push(mat: THREE.Matrix4, color: THREE.Color): void {
    const o = this.m.length;
    this.m.length += 16;
    mat.toArray(this.m, o);
    this.c.push(color.r, color.g, color.b);
    this.n++;
  }
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
function pushInst(
  b: Bucket, x: number, y: number, z: number,
  sx: number, sy: number, sz: number, rotY: number, rotX: number, color: THREE.Color,
): void {
  _e.set(rotX, rotY, 0, 'YXZ');
  _q.setFromEuler(_e);
  _p.set(x, y, z);
  _s.set(sx, sy, sz);
  _m.compose(_p, _q, _s);
  b.push(_m, color);
}

interface Edge {
  a: RingPoint; b: RingPoint; mid: RingPoint;
  t: RingPoint; n: RingPoint; L: number; rotY: number;
}

function cleanRing(ring: RingPoint[]): RingPoint[] {
  const pts: RingPoint[] = [];
  for (const p of ring) {
    const l = pts[pts.length - 1];
    if (!l || Math.hypot(p.x - l.x, p.z - l.z) > 0.05) pts.push({ x: p.x, z: p.z });
  }
  if (pts.length > 1) {
    const f = pts[0], l = pts[pts.length - 1];
    if (Math.hypot(f.x - l.x, f.z - l.z) <= 0.05) pts.pop();
  }
  return pts;
}
function signedArea(p: RingPoint[]): number {
  let a = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    a += p[i].x * q.z - q.x * p[i].z;
  }
  return a / 2;
}
function centroid(p: RingPoint[], area: number): RingPoint {
  let cx = 0, cz = 0;
  for (let i = 0; i < p.length; i++) {
    const q = p[(i + 1) % p.length];
    const f = p[i].x * q.z - q.x * p[i].z;
    cx += (p[i].x + q.x) * f;
    cz += (p[i].z + q.z) * f;
  }
  if (Math.abs(area) < 1e-6) {
    return { x: p.reduce((s, v) => s + v.x, 0) / p.length, z: p.reduce((s, v) => s + v.z, 0) / p.length };
  }
  return { x: cx / (6 * area), z: cz / (6 * area) };
}
function inside(p: RingPoint[], x: number, z: number): boolean {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if ((p[i].z > z) !== (p[j].z > z) && x < ((p[j].x - p[i].x) * (z - p[i].z)) / (p[j].z - p[i].z) + p[i].x) c = !c;
  }
  return c;
}
function clearance(p: RingPoint[], x: number, z: number): number {
  let best = Infinity;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    const dx = b.x - a.x, dz = b.z - a.z;
    const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1), 0, 1);
    best = Math.min(best, Math.hypot(x - (a.x + dx * t), z - (a.z + dz * t)));
  }
  return best;
}

// ───────────────────────────── Canvas textures ─────────────────────────────
interface DetailTextures {
  window: THREE.CanvasTexture; door: THREE.CanvasTexture; shutter: THREE.CanvasTexture;
  sign: THREE.CanvasTexture; rail: THREE.CanvasTexture;
}
function canvasTex(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  draw(cv.getContext('2d')!);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 2;
  t.needsUpdate = true;
  return t;
}
let cachedDetailTextures: DetailTextures | null = null;

function makeTextures(): DetailTextures {
  // Shared across every tile factory: one canvas texture set for the city.
  if (cachedDetailTextures) return cachedDetailTextures;
  const window = canvasTex(128, 128, (c) => {
    c.fillStyle = '#e0d4bc'; c.fillRect(0, 0, 128, 128);                // cream frame
    const g = c.createLinearGradient(0, 8, 0, 120);
    g.addColorStop(0, '#46636f'); g.addColorStop(1, '#2a3f48');
    c.fillStyle = g; c.fillRect(10, 10, 108, 108);                     // glass
    c.fillStyle = 'rgba(255,255,255,0.09)';
    c.beginPath(); c.moveTo(10, 10); c.lineTo(58, 10); c.lineTo(10, 70); c.fill(); // sheen
    c.fillStyle = '#d6cab2'; c.fillRect(61, 10, 6, 108);               // mullion
    c.fillStyle = '#1f2326';                                           // burglar bars
    for (const x of [26, 44, 82, 100]) c.fillRect(x - 2, 6, 4, 116);
    c.fillRect(6, 62, 116, 4);
    c.strokeStyle = '#9d917a'; c.lineWidth = 3; c.strokeRect(1.5, 1.5, 125, 125);
  });
  const door = canvasTex(128, 256, (c) => {
    c.fillStyle = '#cfcfcf'; c.fillRect(0, 0, 128, 256);
    c.fillStyle = '#b9b9b9';
    c.fillRect(14, 16, 44, 100); c.fillRect(70, 16, 44, 100);
    c.fillRect(14, 132, 44, 108); c.fillRect(70, 132, 44, 108);
    c.fillStyle = '#9a9a9a';
    for (let i = 0; i < 5; i++) c.fillRect(20, 24 + i * 8, 32, 3);      // vent slits
    c.fillStyle = '#e8c660'; c.beginPath(); c.arc(106, 128, 5, 0, Math.PI * 2); c.fill(); // handle
    c.strokeStyle = '#7d7d7d'; c.lineWidth = 4; c.strokeRect(2, 2, 124, 252);
  });
  const shutter = canvasTex(128, 128, (c) => {
    c.fillStyle = '#d8d8d8'; c.fillRect(0, 0, 128, 128);
    for (let y = 0; y < 128; y += 8) { c.fillStyle = '#b2b2b2'; c.fillRect(0, y + 5, 128, 3); }
    c.fillStyle = '#8c8c8c'; c.fillRect(0, 118, 128, 10);               // bottom lip
    c.fillStyle = '#6e6e6e'; c.fillRect(58, 108, 12, 8);                // padlock plate
    for (let i = 0; i < 40; i++) { c.fillStyle = 'rgba(0,0,0,0.06)'; c.fillRect((i * 37) % 128, (i * 53) % 118, 18, 2); }
  });
  const sign = canvasTex(256, 64, (c) => {
    c.fillStyle = '#e6dfcc'; c.fillRect(0, 0, 256, 64);
    c.fillStyle = '#c9c1ac'; c.fillRect(0, 0, 256, 8); c.fillRect(0, 56, 256, 8);
    c.fillStyle = '#8f8a7c';                                           // painted-lettering blobs
    let x = 14;
    for (let i = 0; i < 9; i++) { const w = 12 + ((i * 7) % 16); c.fillRect(x, 18, w, 28); x += w + 8; }
    c.fillStyle = 'rgba(255,255,255,0.25)';
    for (let i = 0; i < 30; i++) c.fillRect((i * 29) % 256, (i * 11) % 60, 22, 2); // fade streaks
  });
  const rail = canvasTex(128, 64, (c) => {
    c.clearRect(0, 0, 128, 64);
    c.fillStyle = '#2d3033';
    c.fillRect(0, 2, 128, 6);
    c.fillRect(0, 56, 128, 8);
    for (let x = 4; x < 128; x += 12) c.fillRect(x, 6, 4, 54);
  });
  cachedDetailTextures = { window, door, shutter, sign, rail };
  return cachedDetailTextures;
}

// ───────────────────────────── The factory ─────────────────────────────
export class NigerianBuildingFactory {
  private shell = new Shell();
  private shellBuildings = 0;
  private shellGeoms: THREE.BufferGeometry[] = [];
  private readonly batchSize: number;
  private readonly gy: number;

  private box = new Bucket();
  private cyl = new Bucket();
  private win = new Bucket();
  private door = new Bucket();
  private shut = new Bucket();
  private sign = new Bucket();
  private rail = new Bucket();

  stats = { buildings: 0, instances: 0 };
  /** Every front door built so far (for InteriorSystem). */
  readonly entrances: BuildingEntrance[] = [];

  private readonly opts: FactoryOptions;

  constructor(opts: FactoryOptions = {}) {
    this.opts = opts;
    this.batchSize = opts.batchSize ?? 250;
    this.gy = opts.groundY ?? 0;
  }

  /** Add one building. Returns its AABB collider (0 → roof height) or null if the footprint is unusable. */
  add(input: BuildingInput): BuildingCollider | null {
    let pts = cleanRing(input.ring);
    if (pts.length < 3) return null;
    let area = signedArea(pts);
    if (Math.abs(area) < 2) return null;
    if (area < 0) { pts = pts.reverse(); area = -area; }

    const seed = hash32(input.id);
    const rnd = mulberry32(seed);
    const gy = this.gy;
    const storeys = clamp(Math.round(input.storeys ?? storeysFor(input.id, area)), 1, 5);
    const H = storeys * FLOOR + 0.3;

    // edges (CCW in x/z → outward normal = (dz, -dx))
    const n = pts.length;
    const edges: Edge[] = [];
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const dx = b.x - a.x, dz = b.z - a.z;
      const L = Math.hypot(dx, dz) || 1e-6;
      const t = { x: dx / L, z: dz / L };
      const nn = { x: t.z, z: -t.x };
      edges.push({ a, b, mid: { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }, t: { x: t.x, z: t.z }, n: { x: nn.x, z: nn.z }, L, rotY: Math.atan2(nn.x, nn.z) });
    }

    // ── colours (deterministic jitter) ──
    const wall = WALLS[Math.floor(rnd() * WALLS.length)].clone().multiplyScalar(0.88 + rnd() * 0.2);
    const wallDirt = wall.clone().multiplyScalar(0.72);
    const wallEave = wall.clone().multiplyScalar(0.93);
    const parapetLo = PARAPET.clone().multiplyScalar(0.9);

    // ── shell: walls, parapet, roof ──
    const P: V[] = pts.map((p) => [p.x, gy, p.z]);
    // mitred inner parapet ring
    const inner: RingPoint[] = pts.map((p, i) => {
      const e0 = edges[(i - 1 + n) % n], e1 = edges[i];
      let mx = e0.n.x + e1.n.x, mz = e0.n.z + e1.n.z;
      const ml = Math.hypot(mx, mz);
      if (ml < 1e-4) { mx = e1.n.x; mz = e1.n.z; } else { mx /= ml; mz /= ml; }
      const k = PARAPET_T / Math.max(0.45, mx * e1.n.x + mz * e1.n.z);
      return { x: p.x - mx * k, z: p.z - mz * k };
    });
    const y0 = gy, y1 = gy + H, y2 = gy + H + PARAPET_H;
    const sh = this.shell;
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n];
      const ia = inner[i], ib = inner[(i + 1) % n];
      sh.quad([a.x, y0, a.z], [a.x, y1, a.z], [b.x, y1, b.z], [b.x, y0, b.z], wallDirt, wallEave, wallEave, wallDirt);
      sh.quad([a.x, y1, a.z], [a.x, y2, a.z], [b.x, y2, b.z], [b.x, y1, b.z], parapetLo, PARAPET, PARAPET, parapetLo);
      sh.quad([a.x, y2, a.z], [ia.x, y2, ia.z], [ib.x, y2, ib.z], [b.x, y2, b.z], PARAPET);
      sh.quad([ia.x, y1, ia.z], [ib.x, y1, ib.z], [ib.x, y2, ib.z], [ia.x, y2, ia.z], parapetLo, parapetLo, PARAPET, PARAPET);
    }
    const tris = THREE.ShapeUtils.triangulateShape(pts.map((p) => new THREE.Vector2(p.x, p.z)), []);
    for (const [i0, i1, i2] of tris) {
      const A = pts[i0], B = pts[i1], C = pts[i2];
      const cy = (B.z - A.z) * (C.x - A.x) - (B.x - A.x) * (C.z - A.z);
      const tri: [RingPoint, RingPoint, RingPoint] = cy >= 0 ? [A, B, C] : [A, C, B];
      sh.quad([tri[0].x, y1, tri[0].z], [tri[1].x, y1, tri[1].z], [tri[2].x, y1, tri[2].z], [tri[2].x, y1, tri[2].z], ROOF);
    }
    void P;

    // ── choose facade edges ──
    const eligible = edges.filter((e) => e.L >= 2.6);
    let front: Edge | null = null;
    let busy = false;
    if (eligible.length) {
      if (input.frontNormal) {
        let bestDot = -Infinity;
        for (const e of eligible) {
          const dot = e.n.x * input.frontNormal.x + e.n.z * input.frontNormal.z;
          if (dot > bestDot || (dot === bestDot && front && e.L > front.L)) {
            bestDot = dot;
            front = e;
          }
        }
        if (front && this.opts.roadAt) {
          const r = this.opts.roadAt(front.mid.x + front.n.x * 3, front.mid.z + front.n.z * 3);
          busy = r.major && r.distance < 16;
        }
      } else if (this.opts.roadAt) {
        let best = Infinity;
        for (const e of eligible) {
          const r = this.opts.roadAt(e.mid.x + e.n.x * 3, e.mid.z + e.n.z * 3);
          const score = r.distance - e.L * 0.05;
          if (score < best) { best = score; front = e; busy = r.major && r.distance < 16; }
        }
      } else {
        front = eligible.reduce((p, c) => (c.L > p.L ? c : p));
      }
    }
    const side = eligible.filter((e) => e !== front).sort((p, q) => q.L - p.L)[0] ?? null;

    // ── archetype ──
    type Kind = 'bungalow' | 'duplex' | 'shop' | 'block';
    let kind: Kind = storeys >= 4 ? 'block' : storeys >= 2 ? 'duplex' : 'bungalow';
    if (kind !== 'block' && front && front.L >= 4.5 && rnd() < (busy ? 0.6 : 0.12)) kind = 'shop';

    // ── instance helper (front = how far the panel's face sticks out from the wall plane) ──
    const put = (b: Bucket, e: Edge, s: number, y: number, fr: number, sx: number, sy: number, sz: number, c: THREE.Color, rotX = 0, dRot = 0) => {
      const off = fr - sz / 2;
      pushInst(b, e.mid.x + e.t.x * s + e.n.x * off, gy + y, e.mid.z + e.t.z * s + e.n.z * off, sx, sy, sz, e.rotY + dRot, rotX, c);
    };
    const tint = () => new THREE.Color().setScalar(0.86 + rnd() * 0.14);

    // ── front facade ──
    const doColumns = (e: Edge, isFront: boolean) => {
      const usable = e.L - 1.0;
      // One window column per flat, spread evenly across the whole facade:
      // a 3-flat floor reads as three evenly spaced bays on every level.
      const cols = clamp(Math.round(usable / 3.4), 1, 6);
      const pitch = usable / cols;
      const sAt = (c: number) => -usable / 2 + pitch * (c + 0.5);
      const ww = Math.min(1.3, pitch * 0.5);
      const doorCol = isFront ? (cols === 1 ? 0 : Math.floor(rnd() * cols)) : -1;
      const shutterCol = ACCENTS[Math.floor(rnd() * ACCENTS.length)];

      if (!isFront && usable >= 4) {
        // Stairwell windows climb the side wall in a staggered diagonal, one
        // per half-landing, so the outside matches the internal staircase.
        const stairS = -usable / 2 + 0.85;
        for (let f = 0; f < storeys; f++) {
          put(this.win, e, stairS, f * FLOOR + (f % 2 === 0 ? 1.6 : 3.0), 0.05, 0.75, 1.5, 0.1, tint());
        }
      }
      // Side/back walls stay clean solid wall (party walls in a terrace row):
      // only the stairwell windows above belong there — no duplicated windows.
      if (!isFront) return;

      for (let f = 0; f < storeys; f++) {
        const baseY = f * FLOOR;
        // balcony decision for this upper floor
        let balcSpan: [number, number] | null = null;
        if (isFront && f >= 1 && kind !== 'bungalow') {
          if (kind === 'block' ? rnd() < 0.7 : rnd() < 0.4) {
            balcSpan = kind === 'block' || cols === 1 ? [0, cols - 1] : (() => { const c0 = Math.floor(rnd() * cols); return [c0, c0] as [number, number]; })();
          }
        }
        for (let c = 0; c < cols; c++) {
          const s = sAt(c);
          if (f === 0 && c === doorCol) {
            // Record the front door for the interior system (just outside the facade).
            {
              let minT = Infinity, maxT = -Infinity, minN = Infinity, maxN = -Infinity;
              for (const p of pts) {
                const pt = p.x * e.t.x + p.z * e.t.z;
                const pn = p.x * e.n.x + p.z * e.n.z;
                minT = Math.min(minT, pt); maxT = Math.max(maxT, pt);
                minN = Math.min(minN, pn); maxN = Math.max(maxN, pn);
              }
              this.entrances.push({
                id: String(input.id),
                x: e.mid.x + e.t.x * s + e.n.x * 0.6,
                z: e.mid.z + e.t.z * s + e.n.z * 0.6,
                nx: e.n.x,
                nz: e.n.z,
                width: maxT - minT,
                depth: maxN - minN,
                storeys
              });
            }
            // entrance: shadowy reveal + door + lintel (+ porch for houses)
            put(this.box, e, s, 1.42, 0.03, 1.7, 2.85, 0.1, REVEAL);
            const accentDoor = rnd() < 0.22;
            put(this.door, e, s, 1.28, 0.07, 1.25, 2.55, 0.08, accentDoor ? ACCENTS[Math.floor(rnd() * ACCENTS.length)] : DOOR_BROWN);
            put(this.box, e, s, 3.0, 0.1, 1.95, 0.14, 0.22, PARAPET);
            if (kind === 'bungalow' || kind === 'duplex') {
              if (rnd() < 0.65) {
                put(this.box, e, s, 3.15, 1.1, 2.2, 0.1, 1.15, ROOF);
                put(this.box, e, s - 0.95, 1.55, 1.05, 0.14, 3.1, 0.14, CREAM);
                put(this.box, e, s + 0.95, 1.55, 1.05, 0.14, 3.1, 0.14, CREAM);
              }
            }
            continue;
          }
          if (f === 0 && kind === 'shop' && isFront) {
            put(this.shut, e, s, 1.5, 0.1, pitch * 0.9, 3.0, 0.1, shutterCol);
            continue;
          }
          // window (or balcony door)
          put(this.win, e, s, baseY + 2.1, 0.05, ww, 1.5, 0.1, tint());
          if (!isFront && rnd() < 0.4) continue;
          // air-conditioner above some windows
          if (isFront && f >= 1 && rnd() < (kind === 'block' ? 0.38 : 0.22) && !(balcSpan && c >= balcSpan[0] && c <= balcSpan[1])) {
            put(this.box, e, s + (rnd() < 0.5 ? -0.25 : 0.25), baseY + 3.35, 0.34, 0.8, 0.5, 0.32, AC_GREY);
          }
        }
        if (balcSpan) {
          const sMid = (sAt(balcSpan[0]) + sAt(balcSpan[1])) / 2;
          const wB = (balcSpan[1] - balcSpan[0] + 1) * pitch * 0.94;
          put(this.box, e, sMid, baseY + 0.05, 1.1, wB, 0.16, 1.1, PARAPET);
          put(this.rail, e, sMid, baseY + 0.7, 1.1, wB, 1.0, 0.05, tint());
          put(this.rail, e, sMid - wB / 2, baseY + 0.7, 0.58, 1.05, 1.0, 0.05, tint(), 0, Math.PI / 2);
          put(this.rail, e, sMid + wB / 2, baseY + 0.7, 0.58, 1.05, 1.0, 0.05, tint(), 0, Math.PI / 2);
        }
      }

      if (isFront) {
        // floor bands + plinth
        for (let f = 1; f < storeys; f++) put(this.box, e, 0, f * FLOOR + 0.02, 0.08, e.L + 0.06, 0.2, 0.1, PARAPET);
        put(this.box, e, 0, 0.25, 0.06, e.L + 0.04, 0.5, 0.08, wallDirt);
        // shop awning + faded sign
        if (kind === 'shop') {
          const awn = rnd() < 0.7 ? AWNING_RUST : ACCENTS[Math.floor(rnd() * ACCENTS.length)];
          put(this.box, e, 0, 3.15, 1.1, usable, 0.07, 1.15, awn, 0.34);
          put(this.sign, e, 0, 3.55, 0.1, usable, 0.55, 0.08, ACCENTS[Math.floor(rnd() * ACCENTS.length)].clone().lerp(CREAM, 0.55));
        }
        // crenellated parapet (Hausa-style) on some buildings (skipped on Android perf)
        if (!IS_ANDROID && rnd() < 0.4) {
          const count = Math.max(2, Math.floor(e.L / 1.4));
          for (let k = 0; k < count; k++) {
            put(this.box, e, -e.L / 2 + ((k + 0.5) * e.L) / count, H + PARAPET_H + 0.13, 0.0, 0.5, 0.26, 0.22, PARAPET);
          }
        }
      }
    };
    if (front) doColumns(front, true);
    if (side && storeys >= 1) doColumns(side, false);

    // ── rooftop clutter (placed on verified-inside, clear spots) ──
    const cen = centroid(pts, area);
    const base = front ?? edges[0];
    const used: { x: number; z: number; r: number }[] = [];
    const spot = (r: number): RingPoint | null => {
      const cand: RingPoint[] = [
        cen,
        { x: cen.x + base.t.x * base.L * 0.22, z: cen.z + base.t.z * base.L * 0.22 },
        { x: cen.x - base.t.x * base.L * 0.22, z: cen.z - base.t.z * base.L * 0.22 },
        { x: cen.x + base.n.x * 1.6, z: cen.z + base.n.z * 1.6 },
        { x: cen.x - base.n.x * 1.6, z: cen.z - base.n.z * 1.6 },
      ];
      for (const c of cand) {
        if (!inside(pts, c.x, c.z) || clearance(pts, c.x, c.z) < r + 0.5) continue;
        if (used.some((u) => Math.hypot(u.x - c.x, u.z - c.z) < u.r + r)) continue;
        used.push({ x: c.x, z: c.z, r });
        return c;
      }
      return null;
    };
    const roofY = gy + H;
    if (kind === 'block' && area > 60) {
      const sp = spot(1.3);
      if (sp) {
        pushInst(this.box, sp.x, roofY + 1.2, sp.z, 2.2, 2.4, 2.2, base.rotY, 0, wall.clone().multiplyScalar(1.06)); // stair-head
        pushInst(this.box, sp.x, roofY + 2.5, sp.z, 2.4, 0.16, 2.4, base.rotY, 0, PARAPET);
      }
    }
    if (area >= 40 && rnd() < (kind === 'block' ? 0.95 : 0.55)) {
      const sp = spot(0.9);
      if (sp) {
        pushInst(this.box, sp.x, roofY + 0.3, sp.z, 1.0, 0.6, 1.0, base.rotY, 0, STEEL);          // tank stand
        pushInst(this.cyl, sp.x, roofY + 1.15, sp.z, 0.62, 1.1, 0.62, 0, 0, TANK);                  // tank
        pushInst(this.cyl, sp.x, roofY + 1.74, sp.z, 0.5, 0.1, 0.5, 0, 0, TANK.clone().multiplyScalar(0.8)); // lid
      }
    }
    if (area >= 30 && rnd() < 0.35) {
      const sp = spot(0.5);
      if (sp) {
        const yaw = rnd() * Math.PI * 2;
        pushInst(this.cyl, sp.x, roofY + 0.6, sp.z, 0.03, 1.2, 0.03, 0, 0, STEEL);
        pushInst(this.cyl, sp.x, roofY + 1.3, sp.z, 0.34, 0.05, 0.34, yaw, -1.0, AC_GREY);        // dish
      }
    }
    if (rnd() < 0.4) {
      const sp = spot(0.3);
      if (sp) pushInst(this.cyl, sp.x, roofY + 0.3, sp.z, 0.09, 0.6, 0.09, 0, 0, STEEL);          // vent pipe
    }

    // ── bookkeeping ──
    this.shellBuildings++;
    this.stats.buildings++;
    if (this.shellBuildings >= this.batchSize) this.flushShell();

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    }
    return { minX, maxX, minZ, maxZ, height: H + PARAPET_H };
  }

  private flushShell(): void {
    if (this.shell.empty) return;
    this.shellGeoms.push(this.shell.toGeometry());
    this.shell = new Shell();
    this.shellBuildings = 0;
  }

  /** Build all meshes. Call once after every add(). Needs a DOM (canvas) for the detail textures. */
  finish(): THREE.Group {
    this.flushShell();
    const group = new THREE.Group();
    group.name = 'NigerianBuildings';

    const shellMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    for (const g of this.shellGeoms) {
      const m = new THREE.Mesh(g, shellMat);
      m.castShadow = true;
      m.receiveShadow = true;
      group.add(m);
    }

    const tx = makeTextures();
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const cylGeo = new THREE.CylinderGeometry(1, 1, 1, IS_ANDROID ? 8 : 14);
    const plain = new THREE.MeshLambertMaterial();
    const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, b: Bucket, name: string) => {
      if (b.n === 0) return;
      const mesh = new THREE.InstancedMesh(geo, mat, b.n);
      mesh.name = name;
      (mesh.instanceMatrix.array as Float32Array).set(b.m);
      mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(b.c), 3);
      mesh.instanceMatrix.needsUpdate = true;
      // Per-tile factories (see SabonGariCity) make frustum culling safe and
      // effective: bound the instance set from its own translations.
      {
        const arr = b.m;
        let cx = 0;
        let cy = 0;
        let cz = 0;
        for (let i = 0; i < b.n; i += 1) {
          cx += arr[i * 16 + 12];
          cy += arr[i * 16 + 13];
          cz += arr[i * 16 + 14];
        }
        if (b.n > 0) {
          cx /= b.n;
          cy /= b.n;
          cz /= b.n;
          let radius = 0;
          for (let i = 0; i < b.n; i += 1) {
            const dx = arr[i * 16 + 12] - cx;
            const dy = arr[i * 16 + 13] - cy;
            const dz = arr[i * 16 + 14] - cz;
            radius = Math.max(radius, Math.hypot(dx, dy, dz));
          }
          mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, cy, cz), radius + 3);
        }
      }
      mesh.frustumCulled = true;
      group.add(mesh);
      this.stats.instances += b.n;
    };
    mk(boxGeo, plain, this.box, 'detail-boxes');
    mk(cylGeo, plain, this.cyl, 'detail-cylinders');
    mk(boxGeo, new THREE.MeshLambertMaterial({ map: tx.window }), this.win, 'windows');
    mk(boxGeo, new THREE.MeshLambertMaterial({ map: tx.door }), this.door, 'doors');
    mk(boxGeo, new THREE.MeshLambertMaterial({ map: tx.shutter }), this.shut, 'shutters');
    mk(boxGeo, new THREE.MeshLambertMaterial({ map: tx.sign }), this.sign, 'signs');
    mk(boxGeo, new THREE.MeshLambertMaterial({ map: tx.rail, alphaTest: 0.5 }), this.rail, 'rails');
    return group;
  }

  dispose(group: THREE.Group): void {
    group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
      const mat = m.material as THREE.Material | undefined;
      if (mat) {
        const mm = mat as THREE.MeshLambertMaterial;
        mm.map?.dispose();
        mat.dispose();
      }
    });
  }
}
