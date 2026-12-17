/**
 * HouseInteriorFactory.ts  —  9ja Roam
 * ---------------------------------------------------------------------------
 * Procedural, enterable interiors for bungalows, 2-storey and 3–5 storey houses.
 * Built ON DEMAND when the player enters a house and disposed when they leave
 * (never generate interiors for all buildings — see InteriorManager below).
 *
 * WHAT YOU GET
 *   • Deterministic floor plan from building id + footprint size + storeys
 *       hall / landing, parlour, dining, kitchen, bedrooms (+ master), bathroom, study, store
 *   • Real staircases (dog-leg, 18 risers/floor) that stack through every floor,
 *     holes cut in the slabs, handrails, walkable ramp data
 *   • Doors (auto-opening leaves), arches, windows with burglar bars + curtains
 *   • Furniture: sofas, TV unit, rugs, dining set, kitchen run (sink, gas cooker, fridge),
 *     beds, wardrobes, dresser, toilet/basin/shower, desk, shelves, ceiling fans, AC units
 *   • Colliders (AABBs), floor-height query for stairs, spawn + exit trigger,
 *     3 pooled point lights that follow the player (no shader recompiles)
 *   • ~10 draw calls per interior (merged by material) + a few door/fan meshes
 *
 * COORDINATES  (interior-local, metres)
 *   Interior is built in its own space: x ∈ [0, width], z ∈ [0, depth], y = 0 ground floor.
 *   Front door is on the z = 0 wall. Floors are 3.2 m apart (same as the exterior shells).
 *   Place `interior.group` at a far-away interior origin (InteriorManager does this).
 *
 * QUICK USE
 *   const size = footprintSize(ring);                       // from the OSM footprint
 *   const manager = new InteriorManager(scene);
 *   const hi = manager.enter({ id, width: size.width, depth: size.depth, storeys });
 *   player.position.copy(manager.toWorld(hi.spawn));
 *   // each frame while inside:
 *   hi.update(dt, playerLocalPos);          // doors, fans, light pool
 *   const groundY = hi.heightAt(px, pz, py) // stairs / floors, null = falling into a hole
 *   const hits = hi.queryColliders(px, py, pz, 0.35);
 *   // leaving: if (distance(playerLocal, hi.exit) < hi.exit.radius) manager.exit();
 */
import * as THREE from 'three';

// ───────────────────────────── Public types ─────────────────────────────
export type RoomType =
  | 'parlour' | 'dining' | 'kitchen' | 'bedroom' | 'master' | 'bathroom'
  | 'store' | 'study' | 'hall' | 'landing' | 'stairs'
  | 'lobby' | 'restaurant' | 'corridor' | 'liftlobby' | 'guestroom' | 'terrace' | 'club';

export interface HouseInteriorInput {
  id: string | number;
  /** Footprint size in metres (either order — the short side becomes the interior width) */
  width: number;
  depth: number;
  /** 1..5 (reduced to 1 automatically if the plot is too small for a staircase) */
  storeys: number;
}
export interface InteriorCollider { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number }
export interface RoomInfo { type: RoomType; floor: number; x0: number; x1: number; z0: number; z1: number; center: THREE.Vector3 }
export interface InteriorBounds { x0: number; x1: number; z0: number; z1: number; maxY: number }
export interface WallPanel {
  x0: number; x1: number; y0: number; y1: number; z0: number; z1: number;
  mesh: THREE.Mesh;
  material: THREE.MeshLambertMaterial;
  opacity: number;
  exterior?: boolean;
}
/** A lift/exit trigger inside a hero interior: walk near + interact to travel. */
export interface Portal {
  id: string;
  label: string;
  x: number; y: number; z: number;
  radius: number;
  /** 'exit' leaves the building; anything else is a level-resolver target. */
  target: string;
  arrive?: string;
  spawn?: { x: number; z: number; heading: number };
}
/** Common runtime surface shared by house interiors and hero interiors. */
export interface WalkableInterior {
  group: THREE.Group;
  colliders: InteriorCollider[];
  rooms?: RoomInfo[];
  bounds?: InteriorBounds;
  wallPanels?: WallPanel[];
  spawn: { x: number; y: number; z: number; heading: number };
  exit: { x: number; y: number; z: number; radius: number };
  portals?: Portal[];
  heightAt(x: number, z: number, curY: number): number | null;
  queryColliders(x: number, y: number, z: number, r: number): InteriorCollider[];
  update(dt: number, p: THREE.Vector3): void;
  setDaylight(t: number): void;
  setLightsOn?(on: boolean): void;
  roomAt?(x: number, y: number, z: number): RoomInfo | null;
  dispose(): void;
}

// ───────────────────────────── Constants ─────────────────────────────
const TAU = Math.PI * 2;
const FLOOR_H = 3.2;
const CLEAR_H = 3.0;
const SLAB_IN = 0.06;      // each side of an interior wall (total 0.12)
const WALL_OUT = 0.2;      // exterior wall thickness (outside the clear rectangle)
const HALL_W = 1.9;
const RISER = FLOOR_H / 18;
const TREAD = 0.25;
const TREADS = 8;
const LANDING = 0.95;
const FLIGHT_W = 0.9;
const CORE_LEN = TREADS * TREAD + LANDING;   // 2.95 m along x
const CORE_DEPTH = 2.1;                      // z depth reserved for the stair room
const STEP_UP = 0.45;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const WHITE = new THREE.Color('#ffffff');
const COLORS = new Map<string, THREE.Color>();
export type Colr = THREE.Color | string;
export function C(c: Colr): THREE.Color {
  if (typeof c !== 'string') return c;
  let v = COLORS.get(c);
  if (!v) { v = new THREE.Color(c); COLORS.set(c, v); }
  return v;
}

// ───────────────────────────── Deterministic RNG ─────────────────────────────
export function hash32(v: string | number): number {
  const s = String(v);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995) >>> 0; h ^= h >>> 15;
  return h >>> 0;
}
export function mulberry32(a: number): () => number {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ───────────────────────────── Batch (merged geometry) ─────────────────────────────
const _pv = new THREE.Vector3();
const _one = new THREE.Vector3(1, 1, 1);
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _l = new THREE.Matrix4();
const _t = new THREE.Matrix4();
const _n = new THREE.Vector3();
const _v = new THREE.Vector3();
const Y_UP = new THREE.Vector3(0, 1, 0);
const CORNER = (i: number): [number, number, number] => [(i & 1) ? 1 : -1, (i & 2) ? 1 : -1, (i & 4) ? 1 : -1];
const FACES: { c: [number, number, number, number]; n: [number, number, number] }[] = [
  { c: [1, 3, 7, 5], n: [1, 0, 0] }, { c: [0, 4, 6, 2], n: [-1, 0, 0] },
  { c: [2, 6, 7, 3], n: [0, 1, 0] }, { c: [0, 1, 5, 4], n: [0, -1, 0] },
  { c: [4, 5, 7, 6], n: [0, 0, 1] }, { c: [0, 2, 3, 1], n: [0, 0, -1] },
];

export class Batch {
  pos: number[] = []; nor: number[] = []; uv: number[] = []; col: number[] = []; idx: number[] = [];
  private m = new THREE.Matrix4();
  private nm = new THREE.Matrix3();

  tf(x: number, y: number, z: number, ry = 0): void {
    this.m.compose(_pv.set(x, y, z), _q.setFromAxisAngle(Y_UP, ry), _one);
  }
  untf(): void { this.m.identity(); }

  private push(x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number, c: THREE.Color): void {
    this.pos.push(x, y, z); this.nor.push(nx, ny, nz); this.uv.push(u, v); this.col.push(c.r, c.g, c.b);
  }

  box(cx: number, cy: number, cz: number, sx: number, sy: number, sz: number, color: Colr, rx = 0, ry = 0, rz = 0): void {
    _e.set(rx, ry, rz, 'YXZ'); _q.setFromEuler(_e);
    _l.compose(_pv.set(cx, cy, cz), _q, _one);
    _t.multiplyMatrices(this.m, _l);
    this.nm.getNormalMatrix(_t);
    const c = C(color);
    for (const f of FACES) {
      const base = this.pos.length / 3;
      _n.set(f.n[0], f.n[1], f.n[2]).applyMatrix3(this.nm).normalize();
      for (const ci of f.c) {
        const s = CORNER(ci);
        const lx = (s[0] * sx) / 2, ly = (s[1] * sy) / 2, lz = (s[2] * sz) / 2;
        _v.set(lx, ly, lz).applyMatrix4(_t);
        let u: number, v: number;
        if (f.n[0] !== 0) { u = cz + lz; v = cy + ly; } else if (f.n[1] !== 0) { u = cx + lx; v = cz + lz; } else { u = cx + lx; v = cy + ly; }
        this.push(_v.x, _v.y, _v.z, _n.x, _n.y, _n.z, u, v, c);
      }
      this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  cyl(cx: number, cy: number, cz: number, rt: number, rb: number, h: number, color: Colr, seg = 10): void {
    const c = C(color);
    this.nm.getNormalMatrix(this.m);
    const ring = (a: number, r: number, y: number) => _v.set(cx + Math.cos(a) * r, cy + y, cz + Math.sin(a) * r).applyMatrix4(this.m);
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * TAU, a1 = ((i + 1) / seg) * TAU;
      const base = this.pos.length / 3;
      const pts: [number, number, number][] = [];
      const defs: [number, number, number][] = [[a0, rb, -h / 2], [a0, rt, h / 2], [a1, rt, h / 2], [a1, rb, -h / 2]];
      for (const [a, r, y] of defs) { ring(a, r, y); pts.push([_v.x, _v.y, _v.z]); }
      defs.forEach(([a], k) => {
        _n.set(Math.cos(a), 0, Math.sin(a)).applyMatrix3(this.nm).normalize();
        this.push(pts[k][0], pts[k][1], pts[k][2], _n.x, _n.y, _n.z, cx + Math.cos(a) * rb, cz + Math.sin(a) * rb, c);
      });
      this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    // top cap
    const cb = this.pos.length / 3;
    _n.set(0, 1, 0).applyMatrix3(this.nm).normalize();
    _v.set(cx, cy + h / 2, cz).applyMatrix4(this.m);
    this.push(_v.x, _v.y, _v.z, _n.x, _n.y, _n.z, cx, cz, c);
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * TAU;
      _v.set(cx + Math.cos(a) * rt, cy + h / 2, cz + Math.sin(a) * rt).applyMatrix4(this.m);
      this.push(_v.x, _v.y, _v.z, _n.x, _n.y, _n.z, cx + Math.cos(a) * rt, cz + Math.sin(a) * rt, c);
    }
    for (let i = 0; i < seg; i++) this.idx.push(cb, cb + 2 + i, cb + 1 + i);
  }

  ell(cx: number, cy: number, cz: number, rx: number, ry: number, rz: number, color: Colr, lon = 10, lat = 7): void {
    const c = C(color);
    this.nm.getNormalMatrix(this.m);
    const base = this.pos.length / 3;
    for (let i = 0; i <= lat; i++) {
      const th = (i / lat) * Math.PI;
      for (let j = 0; j <= lon; j++) {
        const ph = (j / lon) * TAU;
        const sx = Math.sin(th) * Math.cos(ph), sy = Math.cos(th), sz = Math.sin(th) * Math.sin(ph);
        _v.set(cx + sx * rx, cy + sy * ry, cz + sz * rz).applyMatrix4(this.m);
        _n.set(sx / rx, sy / ry, sz / rz).applyMatrix3(this.nm).normalize();
        this.push(_v.x, _v.y, _v.z, _n.x, _n.y, _n.z, cx + sx * rx, cz + sz * rz, c);
      }
    }
    for (let i = 0; i < lat; i++) {
      for (let j = 0; j < lon; j++) {
        const a = base + i * (lon + 1) + j, b = a + 1, d = a + lon + 1, e = d + 1;
        this.idx.push(a, b, d, b, e, d);
      }
    }
  }

  /** Bar of square section between two points */
  bar(a: THREE.Vector3, b: THREE.Vector3, w: number, h: number, color: Colr): void {
    const dir = b.clone().sub(a);
    const len = dir.length();
    if (len < 1e-5) return;
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir.divideScalar(len));
    const eul = new THREE.Euler().setFromQuaternion(q, 'YXZ');
    this.box(mid.x, mid.y, mid.z, len, h, w, color, eul.x, eul.y, eul.z);
  }

  floorQuad(x0: number, z0: number, x1: number, z1: number, y: number, color: Colr): void {
    const c = C(color);
    const base = this.pos.length / 3;
    this.push(x0, y, z0, 0, 1, 0, x0, z0, c); this.push(x0, y, z1, 0, 1, 0, x0, z1, c);
    this.push(x1, y, z1, 0, 1, 0, x1, z1, c); this.push(x1, y, z0, 0, 1, 0, x1, z0, c);
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  ceilingQuad(x0: number, z0: number, x1: number, z1: number, y: number, color: Colr): void {
    const c = C(color);
    const base = this.pos.length / 3;
    this.push(x0, y, z0, 0, -1, 0, x0, z0, c); this.push(x0, y, z1, 0, -1, 0, x0, z1, c);
    this.push(x1, y, z1, 0, -1, 0, x1, z1, c); this.push(x1, y, z0, 0, -1, 0, x1, z0, c);
    this.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }

  get empty(): boolean { return this.pos.length === 0; }

  toMesh(mat: THREE.Material, shadow = false): THREE.Mesh | null {
    if (this.empty) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, mat);
    m.castShadow = shadow;
    m.receiveShadow = shadow;
    m.frustumCulled = false;
    return m;
  }
}

// ───────────────────────────── Shared textures / materials ─────────────────────────────
interface SharedAssets {
  tile: THREE.CanvasTexture; wood: THREE.CanvasTexture;
  wall: THREE.MeshLambertMaterial; furn: THREE.MeshStandardMaterial;
  tileMat: THREE.MeshLambertMaterial; woodMat: THREE.MeshLambertMaterial;
  glass: THREE.MeshStandardMaterial; boxGeo: THREE.BoxGeometry;
}
let ASSETS: SharedAssets | null = null;
export function assets(): SharedAssets {
  if (ASSETS) return ASSETS;
  const mk = (draw: (c: CanvasRenderingContext2D) => void) => {
    const cv = document.createElement('canvas');
    cv.width = 256; cv.height = 256;
    draw(cv.getContext('2d')!);
    const t = new THREE.CanvasTexture(cv);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  };
  const tile = mk((c) => {
    c.fillStyle = '#f2f2ef'; c.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 60; i++) { c.fillStyle = `rgba(0,0,0,${0.015 + (i % 4) * 0.01})`; c.fillRect((i * 53) % 256, (i * 97) % 256, 40, 40); }
    c.fillStyle = '#b4b4ae';
    c.fillRect(0, 0, 256, 3); c.fillRect(0, 126, 256, 4); c.fillRect(0, 253, 256, 3);
    c.fillRect(0, 0, 3, 256); c.fillRect(126, 0, 4, 256); c.fillRect(253, 0, 3, 256);
  });
  const wood = mk((c) => {
    for (let i = 0; i < 5; i++) {
      const l = 200 + ((i * 37) % 40);
      c.fillStyle = `rgb(${l},${l - 6},${l - 14})`; c.fillRect(0, i * 51.2, 256, 51.2);
      c.fillStyle = 'rgba(0,0,0,0.25)'; c.fillRect(0, i * 51.2, 256, 2);
      c.fillStyle = 'rgba(0,0,0,0.12)'; c.fillRect(((i * 91) % 200) + 20, i * 51.2, 2, 51.2);
      for (let g = 0; g < 6; g++) { c.fillStyle = 'rgba(80,50,20,0.07)'; c.fillRect(0, i * 51.2 + 6 + g * 7, 256, 1.5); }
    }
  });
  ASSETS = {
    tile, wood,
    wall: new THREE.MeshLambertMaterial({ vertexColors: true }),
    furn: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0.05 }),
    tileMat: new THREE.MeshLambertMaterial({ map: tile, vertexColors: true }),
    woodMat: new THREE.MeshLambertMaterial({ map: wood, vertexColors: true }),
    glass: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.32, depthWrite: false }),
    boxGeo: new THREE.BoxGeometry(1, 1, 1),
  };
  return ASSETS;
}

// ───────────────────────────── Floor plan ─────────────────────────────
interface Rect { x0: number; z0: number; x1: number; z1: number }
interface Room extends Rect { type: RoomType; floor: number; hallWall: 'E' | 'W' | null; col: number }
interface StairInfo {
  hallDir: 1 | -1; xh: number; xEdge: number; xFar: number;
  zA0: number; zc: number; hole: Rect; col: Rect; slot: Rect;
}
interface Plan {
  W: number; D: number; storeys: number; layout: 'central' | 'side';
  hall: Rect; rooms: Room[]; stair: StairInfo | null; entranceX: number;
}

const G0C: Record<number, RoomType[]> = { 1: ['parlour'], 2: ['parlour', 'dining'], 3: ['parlour', 'dining', 'bedroom'], 4: ['parlour', 'dining', 'bedroom', 'bedroom'] };
const G1C: Record<number, RoomType[]> = { 1: ['kitchen'], 2: ['bedroom', 'kitchen'], 3: ['bedroom', 'bathroom', 'kitchen'], 4: ['bedroom', 'bathroom', 'bedroom', 'kitchen'] };
const GS: Record<number, RoomType[]> = { 1: ['parlour'], 2: ['parlour', 'kitchen'], 3: ['parlour', 'bedroom', 'kitchen'], 4: ['parlour', 'bedroom', 'bathroom', 'kitchen'] };
const U0C: Record<number, RoomType[]> = { 1: ['bedroom'], 2: ['bedroom', 'bedroom'], 3: ['bedroom', 'bedroom', 'study'], 4: ['bedroom', 'bedroom', 'study', 'bedroom'] };
const U1C: Record<number, RoomType[]> = { 1: ['bathroom'], 2: ['bedroom', 'bathroom'], 3: ['bedroom', 'bathroom', 'bedroom'], 4: ['bedroom', 'bathroom', 'bedroom', 'bedroom'] };
const US: Record<number, RoomType[]> = { 1: ['bedroom'], 2: ['bedroom', 'bathroom'], 3: ['bedroom', 'bathroom', 'bedroom'], 4: ['bedroom', 'bathroom', 'bedroom', 'bedroom'] };

function partition(total: number, n: number): number[] {
  const w = Array.from({ length: n }, (_, i) => (i === 0 ? 1.25 : 1));
  const sum = w.reduce((a, b) => a + b, 0);
  let acc = 0;
  return w.map((x) => { acc += (x / sum) * total; return acc; });
}

function planHouse(input: HouseInteriorInput): Plan {
  const lo = Math.min(input.width, input.depth), hi = Math.max(input.width, input.depth);
  const W = clamp(lo - 0.4, 3.2, 12.5);
  const D = clamp(hi - 0.4, 4.2, 19);
  let storeys = clamp(Math.round(input.storeys), 1, 5);
  const layout: 'central' | 'side' = W >= 7.6 ? 'central' : 'side';
  const col0W = layout === 'central' ? (W - HALL_W) / 2 : W - HALL_W;
  if (storeys > 1 && (col0W < CORE_LEN + 0.25 || D < CORE_DEPTH + 2.7)) storeys = 1;
  const hasStair = storeys > 1;

  const hallX0 = layout === 'central' ? col0W : 0;
  const hall: Rect = { x0: hallX0, z0: 0, x1: hallX0 + HALL_W, z1: D };
  const cols = layout === 'central'
    ? [{ x0: 0, x1: col0W, hallWall: 'E' as const }, { x0: hallX0 + HALL_W, x1: W, hallWall: 'W' as const }]
    : [{ x0: HALL_W, x1: W, hallWall: 'W' as const }];

  const rooms: Room[] = [];
  for (let f = 0; f < storeys; f++) {
    const floorRooms: Room[] = [];
    rooms.push({ ...hall, type: f === 0 ? 'hall' : 'landing', floor: f, hallWall: null, col: -1 });
    cols.forEach((c, ci) => {
      const stairHere = hasStair && ci === 0;
      const avail = D - (stairHere ? CORE_DEPTH : 0);
      const n = clamp(Math.floor(avail / 3.0), 1, 4);
      const tbl = f === 0 ? (layout === 'side' ? GS : ci === 0 ? G0C : G1C) : (layout === 'side' ? US : ci === 0 ? U0C : U1C);
      const types = tbl[n];
      const bounds = partition(avail, n);
      let z = 0;
      types.forEach((t, i) => {
        const r: Room = { x0: c.x0, x1: c.x1, z0: z, z1: bounds[i], type: t, floor: f, hallWall: c.hallWall, col: ci };
        z = bounds[i];
        floorRooms.push(r);
      });
      if (stairHere) floorRooms.push({ x0: c.x0, x1: c.x1, z0: D - CORE_DEPTH, z1: D, type: 'stairs', floor: f, hallWall: c.hallWall, col: ci });
    });
    // biggest bedroom becomes the master bedroom
    let best: Room | null = null;
    for (const r of floorRooms) if (r.type === 'bedroom' && (!best || (r.x1 - r.x0) * (r.z1 - r.z0) > (best.x1 - best.x0) * (best.z1 - best.z0))) best = r;
    if (best) best.type = 'master';
    rooms.push(...floorRooms);
  }

  let stair: StairInfo | null = null;
  if (hasStair) {
    const c0 = cols[0];
    const hallDir: 1 | -1 = layout === 'central' ? 1 : -1;
    const xh = layout === 'central' ? c0.x1 : c0.x0;
    const xEdge = xh - hallDir * SLAB_IN;
    const xFar = xEdge - hallDir * CORE_LEN;
    const zA0 = D - 2.0;
    stair = {
      hallDir, xh, xEdge, xFar, zA0, zc: zA0 + 0.95,
      hole: { x0: Math.min(xEdge, xFar), x1: Math.max(xEdge, xFar), z0: zA0, z1: zA0 + 1.9 },
      col: { x0: c0.x0, x1: c0.x1, z0: 0, z1: D },
      slot: { x0: c0.x0, x1: c0.x1, z0: D - CORE_DEPTH, z1: D },
    };
  }
  return { W, D, storeys, layout, hall, rooms, stair, entranceX: hallX0 + HALL_W / 2 };
}

// ───────────────────────────── Style palettes ─────────────────────────────
const WALL_COLORS: Record<RoomType, string[]> = {
  parlour: ['#efe1c6', '#e9d3b2', '#f0e6d2', '#e6d5c0'],
  dining: ['#efe3cf', '#f1dfc2', '#e8dcc6'],
  kitchen: ['#f3efe2', '#f6e7b4', '#e9f0e2'],
  bedroom: ['#cfe0ea', '#e4d3e8', '#d7e8d2', '#f2dede', '#e8e1c8'],
  master: ['#d6dff0', '#ead7e1', '#dfe8d6'],
  bathroom: ['#e6f0f0', '#e9f2ea'],
  store: ['#d8d2c4'],
  study: ['#d9e2d0', '#e3dccb'],
  hall: ['#f1ead9', '#ece4d3'],
  landing: ['#f1ead9', '#ece4d3'],
  stairs: ['#ece4d3'],
  lobby: ['#efe3c8', '#f1ead9'],
  restaurant: ['#f3e9d2', '#efe3cf'],
  corridor: ['#ece4d3'],
  liftlobby: ['#ece4d3'],
  guestroom: ['#e4d3e8', '#d7e8d2', '#f2dede'],
  terrace: ['#e8e2d2'],
  club: ['#3a2f4a'],
};
const FABRICS = ['#7a3b3b', '#2f4f6f', '#5f6b3a', '#6a4a7a', '#8a6a3a', '#3b5a5a'];
const WOOD_D = '#4a3020', WOOD_M = '#7a5236', WOOD_L = '#b0825a';
const CEILING = '#f5f2ea';

// ───────────────────────────── Room frame helper ─────────────────────────────
class RF {
  readonly x0: number; readonly x1: number; readonly z0: number; readonly z1: number;
  readonly L: number; readonly M: number; readonly dirU: number;
  readonly ryHall: number; readonly ryFar: number;
  readonly r: Room;
  constructor(r: Room, W: number, D: number) {
    this.r = r;
    this.x0 = r.x0 + (r.x0 <= 0.001 ? 0 : SLAB_IN);
    this.x1 = r.x1 - (r.x1 >= W - 0.001 ? 0 : SLAB_IN);
    this.z0 = r.z0 + (r.z0 <= 0.001 ? 0 : SLAB_IN);
    this.z1 = r.z1 - (r.z1 >= D - 0.001 ? 0 : SLAB_IN);
    this.L = this.x1 - this.x0; this.M = this.z1 - this.z0;
    this.dirU = r.hallWall === 'E' ? 1 : -1;
    this.ryHall = (this.dirU * Math.PI) / 2; this.ryFar = (-this.dirU * Math.PI) / 2;
  }
  X(u: number): number { return this.dirU === 1 ? this.x0 + u : this.x1 - u; }
  Z(v: number): number { return this.z0 + v; }
  against(wall: 'far' | 'hall' | 'front' | 'back', along: number, depth: number): { x: number; z: number; ry: number } {
    switch (wall) {
      case 'far': return { x: this.X(depth / 2), z: this.Z(along), ry: this.ryHall };
      case 'hall': return { x: this.X(this.L - depth / 2), z: this.Z(along), ry: this.ryFar };
      case 'front': return { x: this.X(along), z: this.z0 + depth / 2, ry: 0 };
      default: return { x: this.X(along), z: this.z1 - depth / 2, ry: Math.PI };
    }
  }
}

// ───────────────────────────── Openings / leaves ─────────────────────────────
interface Opening {
  floor: number; axis: 'x' | 'z'; c: number; pos: number; w: number; h: number; y0: number;
  kind: 'door' | 'arch' | 'stairs' | 'entrance' | 'window';
  ext?: 'W' | 'E' | 'S' | 'N'; room?: Room;
}
interface Leaf { pivot: THREE.Group; x: number; z: number; y: number; target: number; cur: number; sign: number }
type Surface = { x0: number; x1: number; z0: number; z1: number; y: number; ramp?: { xEdge: number; hallDir: number; s0: number; s1: number; ya: number; yb: number } };

// ═════════════════════════════ THE INTERIOR ═════════════════════════════
export class HouseInterior {
  readonly group = new THREE.Group();
  readonly plan: Plan;
  readonly colliders: InteriorCollider[] = [];
  readonly rooms: RoomInfo[] = [];
  readonly wallPanels: WallPanel[] = [];
  readonly bounds: InteriorBounds;
  spawn = { x: 0, y: 0, z: 1.2, heading: 0 };
  exit = { x: 0, y: 0, z: 0.5, radius: 1.3 };
  readonly floors: number;

  private B = { wall: new Batch(), furn: new Batch(), tile: new Batch(), wood: new Batch(), emis: new Batch(), day: new Batch(), glass: new Batch() };
  private pendingWalls: { batch: Batch; x0: number; x1: number; y0: number; y1: number; z0: number; z1: number; exterior: boolean }[] = [];
  private opens: Opening[] = [];
  private surf: Surface[] = [];
  private lamps: { pos: THREE.Vector3; floor: number }[] = [];
  private fans: THREE.Object3D[] = [];
  private leaves: Leaf[] = [];
  private pool: THREE.PointLight[] = [];
  private emisMat = new THREE.MeshBasicMaterial({ vertexColors: true });
  private dayMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: '#ffffff' });
  private extraMats: THREE.Material[] = [];
  private rnd: () => number;
  private y0 = 0;

    constructor(input: HouseInteriorInput) {
    this.plan = planHouse(input);
    this.floors = this.plan.storeys;
    this.bounds = {
      x0: -WALL_OUT,
      x1: this.plan.W + WALL_OUT,
      z0: -WALL_OUT,
      z1: this.plan.D + WALL_OUT,
      maxY: this.plan.storeys * FLOOR_H,
    };
    this.rnd = mulberry32(hash32(input.id) ^ 0x9e3779b9);
    this.buildAll();
    this.spawn = { x: this.plan.entranceX, y: 0, z: 1.2, heading: 0 };
    this.exit = { x: this.plan.entranceX, y: 0, z: 0.45, radius: 1.2 };
  }

  // ───────────── public runtime API ─────────────
  /** Call every frame while the player is inside. `p` is the player's interior-local position. */
  update(dt: number, p: THREE.Vector3): void {
    for (const f of this.fans) f.rotation.y += dt * 6;
    const k = Math.min(1, dt * 6);
    for (const l of this.leaves) {
      const near = Math.hypot(p.x - l.x, p.z - l.z) < 1.7 && Math.abs(p.y - l.y) < 2.2;
      l.target = near ? l.sign * 1.45 : 0;
      l.cur += (l.target - l.cur) * k;
      l.pivot.rotation.y = l.cur;
    }
    // light pool: nearest 3 lamps on/around the player's floor
    const cand = this.lamps
      .map((l) => ({ l, d: Math.hypot(l.pos.x - p.x, l.pos.z - p.z) + Math.abs(l.pos.y - 2.7 - p.y) * 3 }))
      .sort((a, b) => a.d - b.d).slice(0, this.pool.length);
    this.pool.forEach((pl, i) => {
      const c = cand[i];
      if (c) { pl.position.lerp(c.l.pos, Math.min(1, dt * 8)); pl.intensity += (14 - pl.intensity) * k; }
      else pl.intensity += (0 - pl.intensity) * k;
    });
  }

  /** Floor / stair height under (x,z) for a player currently at height curY. null = falling (hole / outside). */
  heightAt(x: number, z: number, curY: number): number | null {
    let best = -Infinity;
    for (const s of this.surf) {
      if (x < s.x0 || x > s.x1 || z < s.z0 || z > s.z1) continue;
      let y = s.y;
      if (s.ramp) {
        const r = s.ramp;
        const sv = (r.xEdge - x) * r.hallDir;
        y = r.ya + ((r.yb - r.ya) * (clamp(sv, r.s0, r.s1) - r.s0)) / (r.s1 - r.s0);
      }
      if (y <= curY + STEP_UP && y > best) best = y;
    }
    return best === -Infinity ? null : best;
  }

  /** Colliders near a player capsule (radius r, ~1.7 m tall) */
  queryColliders(x: number, y: number, z: number, r: number): InteriorCollider[] {
    const out: InteriorCollider[] = [];
    for (const c of this.colliders) {
      if (x + r < c.x0 || x - r > c.x1 || z + r < c.z0 || z - r > c.z1) continue;
      if (y + 1.7 < c.y0 || y + 0.25 > c.y1) continue;
      out.push(c);
    }
    return out;
  }

  /** Which room is the player standing in? */
  roomAt(x: number, y: number, z: number): RoomInfo | null {
    const f = Math.floor((y + 0.3) / FLOOR_H);
    for (const r of this.rooms) if (r.floor === f && x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) return r;
    return null;
  }

  /** 0 = night, 1 = day (tints the window panes) */
  setDaylight(t: number): void {
    this.dayMat.color.copy(new THREE.Color('#0b1626')).lerp(new THREE.Color('#d9eeff'), clamp(t, 0, 1));
  }
  setLightsOn(on: boolean): void { this.emisMat.color.setScalar(on ? 1 : 0.3); }

  dispose(): void {
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry && m.geometry !== assets().boxGeo) m.geometry.dispose();
    });
    this.emisMat.dispose(); this.dayMat.dispose();
    for (const m of this.extraMats) m.dispose();
    this.pool.forEach((l) => l.dispose());
  }

  // ───────────── build orchestration ─────────────
  private buildAll(): void {
    const { plan } = this;
    for (let f = 0; f < plan.storeys; f++) {
      this.y0 = f * FLOOR_H;
      const rooms = plan.rooms.filter((r) => r.floor === f);
      this.styleRooms(rooms);
      this.makeOpenings(f, rooms);
      for (const r of rooms) {
        this.floorAndCeiling(f, r);
        this.rooms.push({ type: r.type, floor: f, x0: r.x0, x1: r.x1, z0: r.z0, z1: r.z1, center: new THREE.Vector3((r.x0 + r.x1) / 2, f * FLOOR_H, (r.z0 + r.z1) / 2) });
      }
      this.walls(f, rooms);
      this.openingDetails(f);
      if (plan.stair && f < plan.storeys - 1) this.stairs(f);
      for (const r of rooms) this.furnish(f, r);
      this.hallDecor(f);
    }
    this.finalize();
  }

  private colorOf = new Map<Room, THREE.Color>();
  private styleRooms(rooms: Room[]): void {
    for (const r of rooms) {
      const pal = WALL_COLORS[r.type];
      this.colorOf.set(r, new THREE.Color(pal[Math.floor(this.rnd() * pal.length)]));
    }
  }

  // ───────────── openings ─────────────
  private makeOpenings(f: number, rooms: Room[]): void {
    const { plan } = this;
    const add = (o: Opening) => this.opens.push(o);
    for (const r of rooms) {
      // doors toward the hall
      if (r.hallWall) {
        const line = r.hallWall === 'E' ? r.x1 : r.x0;
        if (r.type === 'stairs') {
          add({ floor: f, axis: 'z', c: line, pos: plan.stair!.zc, w: 2.0, h: 2.3, y0: 0, kind: 'stairs', room: r });
        } else {
          const arch = r.type === 'parlour' || r.type === 'dining';
          const w = arch ? 1.6 : 1.25;
          const len = r.z1 - r.z0;
          let pos = r.z0 + 0.55 + w / 2;
          if (pos > r.z1 - 0.55 - w / 2) pos = r.z0 + len / 2;
          add({ floor: f, axis: 'z', c: line, pos, w, h: arch ? 2.25 : 2.1, y0: 0, kind: arch ? 'arch' : 'door', room: r });
        }
      }
      // windows on exterior edges
      const edges: ('W' | 'E' | 'S' | 'N')[] = ['W', 'E', 'S', 'N'];
      for (const e of edges) {
        if (!this.isExt(r, e)) continue;
        if (r.type === 'hall' && e === 'S' && f === 0) continue;
        const axis: 'x' | 'z' = e === 'W' || e === 'E' ? 'z' : 'x';
        const line = e === 'W' ? r.x0 : e === 'E' ? r.x1 : e === 'S' ? r.z0 : r.z1;
        const a = axis === 'z' ? r.z0 : r.x0, b = axis === 'z' ? r.z1 : r.x1;
        const len = b - a;
        const spec = this.winSpec(r.type);
        if (len < spec.w + 0.9) continue;
        const count = len >= 4.2 && r.type !== 'stairs' ? 2 : 1;
        for (let i = 0; i < count; i++) {
          const pos = count === 1 ? (a + b) / 2 : a + (len * (i + 1)) / (count + 1);
          add({ floor: f, axis, c: line, pos, w: spec.w, h: spec.h, y0: spec.y0, kind: 'window', ext: e, room: r });
        }
      }
    }
    if (f === 0) add({ floor: 0, axis: 'x', c: 0, pos: plan.entranceX, w: 1.3, h: 2.2, y0: 0, kind: 'entrance' });
  }

  private winSpec(t: RoomType): { w: number; h: number; y0: number } {
    switch (t) {
      case 'bathroom': return { w: 0.6, h: 0.5, y0: 1.75 };
      case 'stairs': return { w: 0.6, h: 1.5, y0: 0.9 };
      case 'kitchen': return { w: 1.2, h: 1.0, y0: 1.05 };
      case 'hall': case 'landing': return { w: 0.9, h: 1.25, y0: 0.95 };
      default: return { w: 1.3, h: 1.25, y0: 0.95 };
    }
  }
  private isExt(r: Room, e: 'W' | 'E' | 'S' | 'N'): boolean {
    const { W, D } = this.plan;
    return e === 'W' ? r.x0 <= 0.001 : e === 'E' ? r.x1 >= W - 0.001 : e === 'S' ? r.z0 <= 0.001 : r.z1 >= D - 0.001;
  }

  // ───────────── floors & ceilings ─────────────
  private floorAndCeiling(f: number, r: Room): void {
    const { plan } = this;
    const y = f * FLOOR_H;
    const tint = (r.type === 'bedroom' || r.type === 'master' || r.type === 'study') ? new THREE.Color('#ffffff') : r.type === 'bathroom' ? new THREE.Color('#bfe0e4') : r.type === 'kitchen' ? new THREE.Color('#f3efe0') : new THREE.Color('#f1e8d6');
    const useWood = r.type === 'bedroom' || r.type === 'master' || r.type === 'study';
    const fb = useWood ? this.B.wood : this.B.tile;
    const addFloor = (x0: number, z0: number, x1: number, z1: number) => {
      if (x1 - x0 < 0.02 || z1 - z0 < 0.02) return;
      fb.floorQuad(x0, z0, x1, z1, y, tint);
      this.surf.push({ x0, x1, z0, z1, y });
    };
    const addCeil = (x0: number, z0: number, x1: number, z1: number) => {
      if (x1 - x0 < 0.02 || z1 - z0 < 0.02) return;
      this.B.wall.ceilingQuad(x0, z0, x1, z1, y + CLEAR_H, CEILING);
    };
    if (r.type === 'stairs' && plan.stair) {
      const s = plan.stair, hole = s.hole;
      // leftover beside the stair core
      const lx0 = s.hallDir === 1 ? r.x0 : hole.x1, lx1 = s.hallDir === 1 ? hole.x0 : r.x1;
      const aboveHole = f + 1 < plan.storeys;
      if (f === 0) addFloor(r.x0, r.z0, r.x1, r.z1);
      else {
        addFloor(lx0, r.z0, lx1, r.z1);
        // thin strip through the doorway at the hall edge (keeps the walk surface continuous)
        const sx0 = Math.min(s.xEdge, s.xh), sx1 = Math.max(s.xEdge, s.xh);
        addFloor(sx0, hole.z0, sx1, hole.z1);
      }
      if (aboveHole) addCeil(lx0, r.z0, lx1, r.z1); else addCeil(r.x0, r.z0, r.x1, r.z1);
    } else {
      addFloor(r.x0, r.z0, r.x1, r.z1);
      addCeil(r.x0, r.z0, r.x1, r.z1);
    }
    // ceiling lamp + fan
    if (r.type !== 'stairs') {
      const cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
      this.lamps.push({ pos: new THREE.Vector3(cx, y + 2.7, cz), floor: f });
      this.B.emis.cyl(cx, y + CLEAR_H - 0.02, cz, 0.16, 0.16, 0.04, '#fff6dc', 12);
      if (r.type === 'parlour' || r.type === 'dining' || r.type === 'bedroom' || r.type === 'master' || r.type === 'landing') this.addFan(cx, y + CLEAR_H, cz);
    } else {
      this.lamps.push({ pos: new THREE.Vector3((r.x0 + r.x1) / 2, y + 2.7, r.z1 - 0.6), floor: f });
    }
  }

  private fanGeo: THREE.BufferGeometry | null = null;
  private addFan(x: number, y: number, z: number): void {
    if (!this.fanGeo) {
      const b = new Batch();
      b.cyl(0, -0.12, 0, 0.012, 0.012, 0.24, '#bbbbbb', 6);
      b.cyl(0, -0.27, 0, 0.09, 0.09, 0.07, '#f0eee6', 12);
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * TAU;
        b.box(Math.cos(a) * 0.4, -0.28, Math.sin(a) * 0.4, 0.62, 0.012, 0.13, i % 2 ? '#6b4a30' : '#7b5a3d', 0, -a, 0);
      }
      this.fanGeo = b.toMesh(assets().furn)!.geometry;
    }
    const m = new THREE.Mesh(this.fanGeo, assets().furn);
    m.position.set(x, y, z);
    this.group.add(m);
    this.fans.push(m);
  }

  // ───────────── walls ─────────────
  private wallBox(axis: 'x' | 'z', p0: number, p1: number, s0: number, s1: number, ya: number, yb: number, color: Colr, batch: Batch = this.B.wall): void {
    if (s1 - s0 < 0.001 || yb - ya < 0.001) return;
    const yy = this.y0;
    if (axis === 'z') batch.box((p0 + p1) / 2, yy + (ya + yb) / 2, (s0 + s1) / 2, p1 - p0, yb - ya, s1 - s0, color);
    else batch.box((s0 + s1) / 2, yy + (ya + yb) / 2, (p0 + p1) / 2, s1 - s0, yb - ya, p1 - p0, color);
  }

  private walls(f: number, rooms: Room[]): void {
    for (const r of rooms) {
      const col = this.colorOf.get(r)!;
      for (const e of ['W', 'E', 'S', 'N'] as const) {
        const ext = this.isExt(r, e);
        let axis: 'x' | 'z', line: number, a: number, b: number, p0: number, p1: number;
        if (e === 'W') { axis = 'z'; line = r.x0; a = r.z0; b = r.z1; [p0, p1] = ext ? [line - WALL_OUT, line] : [line, line + SLAB_IN]; }
        else if (e === 'E') { axis = 'z'; line = r.x1; a = r.z0; b = r.z1; [p0, p1] = ext ? [line, line + WALL_OUT] : [line - SLAB_IN, line]; }
        else if (e === 'S') { axis = 'x'; line = r.z0; a = r.x0; b = r.x1; [p0, p1] = ext ? [line - WALL_OUT, line] : [line, line + SLAB_IN]; }
        else { axis = 'x'; line = r.z1; a = r.x0; b = r.x1; [p0, p1] = ext ? [line, line + WALL_OUT] : [line - SLAB_IN, line]; }
        const ops = this.opens
          .filter((o) => o.floor === f && o.axis === axis && Math.abs(o.c - line) < 0.02 && o.pos + o.w / 2 > a + 0.001 && o.pos - o.w / 2 < b - 0.001)
          .sort((m, n) => m.pos - n.pos);
        const inner = e === 'W' || e === 'S' ? p1 : p0;
        const sgn = e === 'W' || e === 'S' ? 1 : -1;
        const wallBatch = new Batch();
        const skirt = (s0: number, s1: number, h: number, c: Colr) => {
          const q0 = Math.min(inner, inner + sgn * 0.014), q1 = Math.max(inner, inner + sgn * 0.014);
          this.wallBox(axis, q0, q1, s0, s1, 0, h, c, wallBatch);
        };
        const solid = (s0: number, s1: number, ya: number, yb: number, full: boolean) => {
          this.wallBox(axis, p0, p1, s0, s1, ya, yb, col, wallBatch);
          if (full && s1 - s0 > 0.05) {
            skirt(s0, s1, 0.1, '#f2efe7');
            if (r.type === 'bathroom') skirt(s0, s1, 1.55, '#a9d3d6');
            else if (r.type === 'kitchen') skirt(s0, s1, 0.9, '#e8e4d6');
          }
        };
        let cur = a;
        for (const o of ops) {
          const lo = Math.max(a, o.pos - o.w / 2), hi = Math.min(b, o.pos + o.w / 2);
          if (lo > cur + 0.001) solid(cur, lo, 0, FLOOR_H, true);
          if (o.y0 > 0.001) solid(lo, hi, 0, o.y0, false);
          if (o.y0 + o.h < FLOOR_H - 0.001) solid(lo, hi, o.y0 + o.h, FLOOR_H, false);
          cur = hi;
        }
        if (cur < b - 0.001) solid(cur, b, 0, FLOOR_H, true);
        if (wallBatch.idx.length > 0) {
          this.pendingWalls.push(
            axis === 'z'
              ? { batch: wallBatch, x0: p0, x1: p1, y0: this.y0, y1: this.y0 + FLOOR_H, z0: a, z1: b, exterior: ext }
              : { batch: wallBatch, x0: a, x1: b, y0: this.y0, y1: this.y0 + FLOOR_H, z0: p0, z1: p1, exterior: ext }
          );
        }

        // colliders: windows and the exterior entrance door are solid; interior doors/arches leave gaps
        const gaps = ops.filter((o) => o.kind !== 'window' && o.kind !== 'entrance');
        let cc = a;
        const colBox = (s0: number, s1: number) => {
          if (s1 - s0 < 0.01) return;
          const y0 = this.y0, y1 = this.y0 + FLOOR_H;
          this.colliders.push(axis === 'z' ? { x0: p0, x1: p1, z0: s0, z1: s1, y0, y1 } : { x0: s0, x1: s1, z0: p0, z1: p1, y0, y1 });
        };
        for (const g of gaps) { const lo = Math.max(a, g.pos - g.w / 2), hi = Math.min(b, g.pos + g.w / 2); colBox(cc, lo); cc = hi; }
        colBox(cc, b);
      }
    }
  }

  // ───────────── frames, leaves, windows ─────────────
  private leafMats = new Map<string, THREE.MeshLambertMaterial>();
  private leafMat(hex: string): THREE.MeshLambertMaterial {
    let m = this.leafMats.get(hex);
    if (!m) { m = new THREE.MeshLambertMaterial({ color: hex }); this.leafMats.set(hex, m); this.extraMats.push(m); }
    return m;
  }

  private openingDetails(f: number): void {
    const F = this.B.furn;
    for (const o of this.opens) {
      if (o.floor !== f) continue;
      const y0 = this.y0;
      if (o.kind === 'window') {
        const e = o.ext!;
        const inw = e === 'W' || e === 'S' ? 1 : -1;
        const line = o.c;
        const along = o.pos;
        const px = (off: number) => (e === 'W' || e === 'E' ? line + inw * off : along);
        const pz = (off: number) => (e === 'W' || e === 'E' ? along : line + inw * off);
        const horiz = e === 'S' || e === 'N';
        // box helper: wAlong along the wall, tPerp thickness through the wall
        const bx = (b: Batch, aOff: number, off: number, yy: number, wA: number, h: number, tP: number, c: Colr) => {
          const x = e === 'W' || e === 'E' ? px(off) : along + aOff;
          const z = e === 'W' || e === 'E' ? along + aOff : pz(off);
          b.box(x, y0 + yy, z, horiz ? wA : tP, h, horiz ? tP : wA, c);
        };
        const cy = o.y0 + o.h / 2;
        bx(this.B.day, 0, -0.1, cy, o.w - 0.06, o.h - 0.06, 0.02, '#ffffff'); // daylight pane
        // frame ring
        bx(F, 0, -0.04, o.y0 + 0.025, o.w, 0.05, 0.14, '#f4f1ea');
        bx(F, 0, -0.04, o.y0 + o.h - 0.025, o.w, 0.05, 0.14, '#f4f1ea');
        bx(F, -o.w / 2 + 0.025, -0.04, cy, 0.05, o.h, 0.14, '#f4f1ea');
        bx(F, o.w / 2 - 0.025, -0.04, cy, 0.05, o.h, 0.14, '#f4f1ea');
        bx(F, 0, -0.1, cy, 0.035, o.h, 0.04, '#f4f1ea');                         // mullion
        bx(F, 0, 0.04, o.y0 - 0.02, o.w + 0.12, 0.04, 0.2, '#e9e4d6');           // sill
        // burglar bars on the outside face
        const nb = Math.max(3, Math.round(o.w / 0.14));
        for (let i = 0; i < nb; i++) bx(F, -o.w / 2 + 0.06 + (i * (o.w - 0.12)) / (nb - 1), -0.19, cy, 0.016, o.h, 0.016, '#222222');
        bx(F, 0, -0.19, cy, o.w, 0.016, 0.016, '#222222');
        const room = o.room;
        if (room && o.w > 1 && room.type !== 'kitchen' && room.type !== 'stairs' && room.type !== 'hall' && room.type !== 'landing') {
          // curtains
          const cc = room.type === 'parlour' || room.type === 'dining' ? FABRICS[(hash32(o.pos * 7 + f) % FABRICS.length)] : '#e9e2d0';
          bx(F, -o.w / 2 - 0.2, 0.08, cy + 0.1, 0.4, o.h + 0.5, 0.05, cc);
          bx(F, o.w / 2 + 0.2, 0.08, cy + 0.1, 0.4, o.h + 0.5, 0.05, cc);
          bx(F, 0, 0.09, o.y0 + o.h + 0.32, o.w + 0.9, 0.04, 0.05, '#3a3a3a');
        }
        if (room && (room.type === 'bedroom' || room.type === 'master' || room.type === 'parlour') && o.pos > 0) {
          // split AC unit above the window
          bx(F, 0, 0.12, 2.55, 0.9, 0.3, 0.22, '#f1f1ee');
          bx(F, 0, 0.23, 2.5, 0.7, 0.03, 0.02, '#cfcfcf');
        }
        continue;
      }
      // door frames (jambs + head)
      const ext = o.kind === 'entrance';
      const t0 = ext ? o.c - WALL_OUT : o.c - SLAB_IN, t1 = ext ? o.c : o.c + SLAB_IN;
      const jw = 0.05;
      const lo = o.pos - o.w / 2, hi = o.pos + o.w / 2;
      const col = '#f4f1ea';
      this.wallBox(o.axis, t0, t1, lo, lo + jw, 0, o.h, col, F);
      this.wallBox(o.axis, t0, t1, hi - jw, hi, 0, o.h, col, F);
      this.wallBox(o.axis, t0, t1, lo, hi, o.h - 0.05, o.h, col, F);
      if (o.kind === 'door') this.addLeaf(o, f);
      if (o.kind === 'entrance') this.addEntrance(o);
    }
  }

  private addLeaf(o: Opening, f: number): void {
    const r = o.room!;
    const w = o.w - 0.08;
    const hex = r.type === 'bathroom' ? '#e8e8e2' : (hash32(o.pos * 13 + f) % 2 ? '#6e4a30' : '#8a6038');
    const mesh = new THREE.Mesh(assets().boxGeo, this.leafMat(hex));
    mesh.scale.set(0.04, 2.02, w);
    mesh.position.set(0, 1.01, w / 2);
    const pivot = new THREE.Group();
    pivot.add(mesh);
    // handle
    const h = new THREE.Mesh(assets().boxGeo, this.leafMat('#d9b24a'));
    h.scale.set(0.07, 0.03, 0.12); h.position.set(0, 1.0, w - 0.12);
    pivot.add(h);
    pivot.position.set(o.c, this.y0, o.pos - o.w / 2 + 0.04);
    this.group.add(pivot);
    this.leaves.push({ pivot, x: o.c, z: o.pos, y: this.y0, target: 0, cur: 0, sign: r.hallWall === 'E' ? -1 : 1 });
  }

  private addEntrance(o: Opening): void {
    const F = this.B.furn;
    F.box(o.pos, 1.05, -0.09, 0.92, 2.08, 0.05, '#4a2f20');
    F.box(o.pos + 0.3, 1.0, 0.0, 0.05, 0.05, 0.06, '#d9b24a');
    for (let i = 0; i < 7; i++) F.box(o.pos - 0.39 + i * 0.13, 1.05, 0.03, 0.015, 2.05, 0.015, '#1c1c1c'); // burglar-proof grill
    F.box(o.pos, 1.05, 0.03, 0.92, 0.02, 0.015, '#1c1c1c');
    F.box(o.pos, 0.5, 0.03, 0.92, 0.02, 0.015, '#1c1c1c');
    F.box(o.pos, 0.006, 0.7, 0.8, 0.012, 0.5, '#6a5a3a');                    // doormat
  }

  // ───────────── stairs ─────────────
  private stairs(f: number): void {
    const s = this.plan.stair!;
    const F = this.B.furn;
    const yf = f * FLOOR_H;
    const xs = (sv: number) => s.xEdge - s.hallDir * sv;
    const zA = s.zA0 + FLIGHT_W / 2, zB = s.zA0 + 1.0 + FLIGHT_W / 2;
    const tread = '#cfc8b8', riser = '#a9a291', under = '#938d7e';
    const rail = WOOD_D;

    for (let i = 1; i <= TREADS; i++) {
      const s0 = (i - 1) * TREAD;
      const top = yf + i * RISER;
      // flight A (rises away from the hall)
      F.box(xs(s0 + TREAD / 2 - 0.015), top - 0.025, zA, TREAD + 0.03, 0.05, FLIGHT_W, tread);
      F.box(xs(s0), top - RISER / 2, zA, 0.02, RISER, FLIGHT_W, riser);
      // flight B (rises back toward the hall)
      const jb = TREADS + 1 - i;                  // step index counted from the landing
      const topJ = yf + 1.6 + jb * RISER;
      F.box(xs(2.0 - jb * TREAD + TREAD / 2 - 0.015), topJ - 0.025, zB, TREAD + 0.03, 0.05, FLIGHT_W, tread);
      F.box(xs(2.0 - (jb - 1) * TREAD), topJ - RISER / 2, zB, 0.02, RISER, FLIGHT_W, riser);
      // balusters along the central gap
      F.box(xs(s0 + TREAD / 2), top + 0.45, s.zA0 + 0.95, 0.025, 0.9, 0.025, '#2a2a2a');
      F.box(xs(2.0 - jb * TREAD + TREAD / 2), topJ + 0.45, s.zA0 + 0.95, 0.025, 0.9, 0.025, '#2a2a2a');
    }
    // landing
    F.box(xs(2.0 + LANDING / 2), yf + 1.6 - 0.075, s.zA0 + 0.95, LANDING, 0.15, 1.9, tread);
    if (f === 0) F.box(xs(2.0 + LANDING / 2), yf + 0.8, s.zA0 + 0.95, LANDING - 0.1, 1.5, 1.8, under);     // solid base under landing
    // soffits (slanted undersides)
    const soffit = (sa: number, ya: number, sb2: number, yb: number, zc: number) => {
      const p0 = new THREE.Vector3(xs(sa), ya, zc), p1 = new THREE.Vector3(xs(sb2), yb, zc);
      F.bar(p0, p1, FLIGHT_W, 0.12, under);
    };
    soffit(0, yf + RISER - 0.2, 2.0, yf + TREADS * RISER - 0.2, zA);
    soffit(2.0, yf + 1.6 + RISER - 0.2, 0, yf + 1.6 + TREADS * RISER - 0.2, zB);
    // handrails (gap side)
    const zr = s.zA0 + 0.95;
    F.bar(new THREE.Vector3(xs(0), yf + RISER + 0.92, zr), new THREE.Vector3(xs(2.0), yf + TREADS * RISER + 0.92, zr), 0.06, 0.05, rail);
    F.bar(new THREE.Vector3(xs(2.0), yf + 1.6 + RISER + 0.92, zr), new THREE.Vector3(xs(0), yf + 1.6 + TREADS * RISER + 0.92, zr), 0.06, 0.05, rail);
    F.box(xs(2.0 + LANDING / 2), yf + 1.6 + 0.45, s.zA0 + 0.95, LANDING, 0.05, 0.05, rail);
    F.box(xs(0.0), yf + 0.55, zr, 0.08, 1.1, 0.08, rail);                                    // newel
    // collision: rail along the gap
    const gx0 = Math.min(xs(0), xs(2.0)), gx1 = Math.max(xs(0), xs(2.0));
    this.colliders.push({ x0: gx0, x1: gx1, z0: s.zA0 + 0.9, z1: s.zA0 + 1.0, y0: yf, y1: yf + FLOOR_H });

    // walk surfaces
    this.surf.push({ x0: gx0, x1: gx1, z0: s.zA0, z1: s.zA0 + FLIGHT_W, y: 0, ramp: { xEdge: s.xEdge, hallDir: s.hallDir, s0: 0, s1: 2.0, ya: yf, yb: yf + TREADS * RISER } });
    this.surf.push({ x0: gx0, x1: gx1, z0: s.zA0 + 1.0, z1: s.zA0 + 1.0 + FLIGHT_W, y: 0, ramp: { xEdge: s.xEdge, hallDir: s.hallDir, s0: 0, s1: 2.0, ya: yf + 1.6 + TREADS * RISER, yb: yf + 1.6 } });
    const lx0 = Math.min(xs(2.0), xs(2.0 + LANDING)), lx1 = Math.max(xs(2.0), xs(2.0 + LANDING));
    this.surf.push({ x0: lx0, x1: lx1, z0: s.zA0, z1: s.zA0 + 1.9, y: yf + 1.6 });
  }

  // ───────────── furniture helpers ─────────────
  private T(x: number, z: number, ry: number): void {
    this.B.furn.tf(x, this.y0, z, ry); this.B.emis.tf(x, this.y0, z, ry); this.B.glass.tf(x, this.y0, z, ry);
  }
  private U(): void { this.B.furn.untf(); this.B.emis.untf(); this.B.glass.untf(); }
  private col(x: number, z: number, w: number, d: number, ry: number, h: number): void {
    const sw = Math.abs(Math.sin(ry)) > 0.7;
    const hw = (sw ? d : w) / 2, hd = (sw ? w : d) / 2;
    this.colliders.push({ x0: x - hw, x1: x + hw, z0: z - hd, z1: z + hd, y0: this.y0, y1: this.y0 + h });
  }
  private pick<T>(a: T[]): T { return a[Math.floor(this.rnd() * a.length)]; }

  private sofa(x: number, z: number, ry: number, len: number, c: string): void {
    const F = this.B.furn; this.T(x, z, ry);
    const col = C(c), dark = col.clone().multiplyScalar(0.78), light = col.clone().lerp(WHITE, 0.2);
    F.box(0, 0.12, 0, len - 0.05, 0.1, 0.8, '#2b1f17');
    F.box(0, 0.3, 0, len, 0.36, 0.88, col);
    F.box(0, 0.7, -0.35, len, 0.62, 0.2, dark);
    for (const sx of [-1, 1]) F.box(sx * (len / 2 - 0.1), 0.52, 0, 0.2, 0.62, 0.88, dark);
    const n = Math.max(1, Math.round((len - 0.4) / 0.62)), w = (len - 0.4) / n;
    for (let i = 0; i < n; i++) {
      const cx = -((len - 0.4) / 2) + w * (i + 0.5);
      F.box(cx, 0.52, 0.08, w - 0.03, 0.14, 0.62, light);
      F.box(cx, 0.8, -0.2, w - 0.03, 0.4, 0.16, light, -0.18);
    }
    F.box(len / 2 - 0.4, 0.68, 0.12, 0.38, 0.38, 0.12, '#d6a04a', 0.1, 0.4, 0.1);   // throw pillow
    this.U(); this.col(x, z, len, 0.9, ry, 0.95);
  }
  private rug(x: number, z: number, w: number, d: number, c: string): void {
    const F = this.B.furn; this.T(x, z, 0);
    F.box(0, 0.008, 0, w, 0.016, d, c);
    F.box(0, 0.018, 0, w - 0.25, 0.01, d - 0.25, C(c).clone().lerp(WHITE, 0.35));
    F.box(0, 0.026, 0, w - 0.5, 0.01, d - 0.5, C(c).clone().multiplyScalar(0.8));
    this.U();
  }
  private tvUnit(x: number, z: number, ry: number, w: number): void {
    const F = this.B.furn, E = this.B.emis; this.T(x, z, ry);
    F.box(0, 0.25, 0, w, 0.5, 0.42, '#3b2a20');
    F.box(0, 0.51, 0, w + 0.04, 0.03, 0.44, WOOD_L);
    F.box(0, 0.58, 0, 0.3, 0.1, 0.2, '#1a1a1a');
    F.box(0, 1.0, 0.0, w * 0.74, 0.62, 0.05, '#0b0b0b');
    E.box(0, 1.0, 0.03, w * 0.74 - 0.06, 0.55, 0.012, this.pick(['#1d3550', '#27405a', '#35244f']));
    for (const sx of [-1, 1]) F.box(sx * (w / 2 + 0.18), 0.5, 0, 0.18, 1.0, 0.18, '#2a2a2a'); // speakers
    this.U(); this.col(x, z, w + 0.5, 0.45, ry, 1.3);
  }
  private table(x: number, z: number, ry: number, w: number, d: number, h: number, top: string, legs: string): void {
    const F = this.B.furn; this.T(x, z, ry);
    F.box(0, h - 0.025, 0, w, 0.05, d, top);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) F.box(sx * (w / 2 - 0.06), (h - 0.05) / 2, sz * (d / 2 - 0.06), 0.06, h - 0.05, 0.06, legs);
    this.U(); this.col(x, z, w, d, ry, h);
  }
  private chair(x: number, z: number, ry: number, c: string): void {
    const F = this.B.furn; this.T(x, z, ry);
    F.box(0, 0.45, 0, 0.42, 0.05, 0.42, c);
    F.box(0, 0.72, -0.19, 0.42, 0.5, 0.04, c);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) F.box(sx * 0.18, 0.22, sz * 0.18, 0.04, 0.44, 0.04, WOOD_D);
    this.U();
  }
  private lamp(x: number, y: number, z: number): void {
    const F = this.B.furn, E = this.B.emis; this.T(x, z, 0);
    F.cyl(0, y + 0.1, 0, 0.04, 0.06, 0.2, '#6b4a30', 8);
    E.cyl(0, y + 0.32, 0, 0.1, 0.15, 0.2, '#ffe9b8', 10);
    this.U();
  }
  private plant(x: number, z: number, s = 1): void {
    const F = this.B.furn; this.T(x, z, 0);
    F.cyl(0, 0.2 * s, 0, 0.17 * s, 0.13 * s, 0.4 * s, '#a0522d', 10);
    F.ell(0, 0.62 * s, 0, 0.3 * s, 0.34 * s, 0.3 * s, '#2f6b35');
    F.ell(0.12 * s, 0.86 * s, 0.05 * s, 0.2 * s, 0.22 * s, 0.2 * s, '#3b8a43');
    this.U();
  }
  private picture(x: number, y: number, z: number, ry: number, w: number, h: number): void {
    const F = this.B.furn; this.T(x, z, ry);
    F.box(0, y, 0, w + 0.06, h + 0.06, 0.03, WOOD_D);
    const stripes = this.pick([['#1f7a3a', '#f4f4f0', '#1f7a3a'], ['#d9822b', '#7a2e2e', '#2d5a4a'], ['#2d4f7a', '#e0b84a', '#a33a3a']]);
    stripes.forEach((c, i) => F.box((i - 1) * (w / 3), y, 0.018, w / 3, h, 0.012, c));
    this.U();
  }
  private wardrobe(x: number, z: number, ry: number, w: number): void {
    const F = this.B.furn; this.T(x, z, ry);
    F.box(0, 1.0, 0, w, 2.0, 0.6, WOOD_M);
    F.box(0, 2.03, 0, w + 0.04, 0.05, 0.62, WOOD_D);
    const n = Math.max(2, Math.round(w / 0.6));
    for (let i = 1; i < n; i++) F.box(-w / 2 + (i * w) / n, 1.0, 0.31, 0.012, 1.9, 0.01, WOOD_D);
    for (let i = 0; i < n; i++) F.box(-w / 2 + ((i + 0.5) * w) / n + (i % 2 ? -0.06 : 0.06), 1.0, 0.32, 0.02, 0.22, 0.02, '#d9b24a');
    this.U(); this.col(x, z, w, 0.6, ry, 2.05);
  }
  private bed(x: number, z: number, ry: number, w: number, c: string): void {
    const F = this.B.furn; this.T(x, z, ry);
    const L = 2.0;
    F.box(0, 0.2, 0, w, 0.3, L, WOOD_M);
    F.box(0, 0.45, 0.02, w - 0.1, 0.22, L - 0.1, '#f3f1ec');
    F.box(0, 0.62, -L / 2 + 0.02, w + 0.1, 1.05, 0.1, WOOD_D);                                    // headboard
    F.box(0, 0.3, L / 2 - 0.02, w + 0.06, 0.4, 0.08, WOOD_D);                                    // footboard
    F.box(0, 0.58, 0.35, w - 0.06, 0.07, L * 0.62, c, -0.01);                                    // blanket
    F.box(0, 0.575, 0.67, w - 0.06, 0.09, 0.12, C(c).clone().lerp(WHITE, 0.35));
    for (const sx of [-1, 1]) F.box(sx * (w / 4), 0.62, -L / 2 + 0.3, w / 2 - 0.1, 0.14, 0.38, '#fbfaf6', 0.12);   // pillows
    this.U(); this.col(x, z, w + 0.1, L + 0.1, ry, 1.1);
  }
  private bedside(x: number, z: number, ry: number): void {
    const F = this.B.furn; this.T(x, z, ry);
    F.box(0, 0.25, 0, 0.42, 0.5, 0.38, WOOD_M);
    F.box(0, 0.3, 0.2, 0.36, 0.01, 0.01, WOOD_D);
    F.box(0, 0.4, 0.2, 0.36, 0.01, 0.01, WOOD_D);
    this.U();
    this.lamp(x, 0.5, z);
    this.col(x, z, 0.42, 0.4, ry, 0.5);
  }

  // ───────────── room furnishing ─────────────
  private furnish(f: number, r: Room): void {
    if (r.type === 'hall' || r.type === 'landing' || !r.hallWall) return;
    const rf = new RF(r, this.plan.W, this.plan.D);
    switch (r.type) {
      case 'parlour': return this.parlour(rf);
      case 'dining': return this.dining(rf);
      case 'kitchen': return this.kitchen(rf);
      case 'bedroom': case 'master': return this.bedroom(rf, r.type === 'master');
      case 'bathroom': return this.bathroom(rf);
      case 'study': return this.study(rf);
      case 'stairs': return this.stairsRoom(rf, f);
      default: return this.store(rf);
    }
  }

  private parlour(rf: RF): void {
    const { L, M } = rf;
    const c = this.pick(FABRICS);
    const cx = rf.X(L * 0.5);
    this.rug(cx, rf.Z(M * 0.5), Math.min(L - 0.7, 2.8), Math.min(M - 0.9, 1.9), this.pick(['#7b2e2e', '#2d5a4a', '#b8893a', '#3d4f7a']));
    this.sofa(cx, rf.z0 + 0.5, 0, Math.min(2.2, L - 0.9), c);
    this.tvUnit(cx, rf.z1 - 0.24, Math.PI, Math.min(1.7, L - 1.0));
    this.table(cx, rf.Z(M * 0.5), 0, 1.0, 0.55, 0.42, '#a9cbd2', WOOD_D);
    if (L > 3.7) {
      const a = rf.against('far', M * 0.3, 0.9), b = rf.against('far', M * 0.7, 0.9);
      const alt = this.pick(FABRICS);
      this.sofa(rf.X(0.5), a.z, a.ry, 0.95, alt); this.sofa(rf.X(0.5), b.z, b.ry, 0.95, alt);
    }
    this.plant(rf.X(L - 0.4), rf.z1 - 0.4, 1.2);
    if (L > 3.5) {
      const sx = cx + Math.min(2.2, L - 0.9) / 2 + 0.35;
      this.T(sx, rf.z0 + 0.3, 0); this.B.furn.box(0, 0.25, 0, 0.45, 0.5, 0.45, WOOD_M); this.U();
      this.lamp(sx, 0.5, rf.z0 + 0.3);
    }
    this.picture(cx, 1.75, rf.z0 + 0.02, 0, 1.2, 0.7);
  }

  private dining(rf: RF): void {
    const { L, M } = rf;
    const cx = rf.X(L * 0.5), cz = rf.Z(M * 0.5);
    const along = L >= M;
    const tw = along ? Math.min(1.9, L - 1.4) : 0.95, td = along ? 0.95 : Math.min(1.9, M - 1.4);
    this.table(cx, cz, 0, tw, td, 0.76, WOOD_L, WOOD_D);
    const cc = this.pick(FABRICS);
    const n = Math.max(2, Math.floor((along ? tw : td) / 0.55));
    for (let i = 0; i < n; i++) {
      const o = (i - (n - 1) / 2) * 0.55;
      if (along) { this.chair(cx + o, cz - td / 2 - 0.25, 0, cc); this.chair(cx + o, cz + td / 2 + 0.25, Math.PI, cc); }
      else { this.chair(cx - tw / 2 - 0.25, cz + o, Math.PI / 2, cc); this.chair(cx + tw / 2 + 0.25, cz + o, -Math.PI / 2, cc); }
    }
    const sb = rf.against('back', L * 0.5, 0.42);
    this.T(sb.x, sb.z, sb.ry);
    this.B.furn.box(0, 0.42, 0, 1.5, 0.84, 0.42, WOOD_M); this.B.furn.box(0, 0.86, 0, 1.56, 0.03, 0.46, WOOD_D);
    this.B.furn.ell(0.3, 0.98, 0, 0.1, 0.12, 0.1, '#c8782e'); this.U();
    this.col(sb.x, sb.z, 1.5, 0.45, sb.ry, 0.9);
    this.T(cx, cz, 0); this.B.furn.ell(0, 0.84, 0, 0.16, 0.08, 0.16, '#d9a23a'); this.B.furn.cyl(0, 0.78, 0, 0.18, 0.12, 0.05, '#ffffff', 10); this.U();
  }

  private kitchen(rf: RF): void {
    const { L, M } = rf;
    const F = this.B.furn;
    // counter run along the far wall (window sits above the sink)
    const runLen = M - 0.9, midV = 0.4 + runLen / 2;
    const cp = rf.against('far', midV, 0.62);
    this.T(cp.x, cp.z, cp.ry);
    F.box(0, 0.43, 0, runLen, 0.86, 0.6, '#f0ede3');
    const doors = Math.max(2, Math.round(runLen / 0.55));
    for (let i = 0; i <= doors; i++) F.box(-runLen / 2 + (i * runLen) / doors, 0.43, 0.305, 0.012, 0.8, 0.01, '#bdb7a6');
    for (let i = 0; i < doors; i++) F.box(-runLen / 2 + ((i + 0.5) * runLen) / doors, 0.7, 0.32, 0.1, 0.02, 0.02, '#8a8a8a');
    F.box(0, 0.88, 0.01, runLen + 0.04, 0.05, 0.64, '#35353a');                    // worktop
    F.box(0, 0.905, 0.0, 0.8, 0.02, 0.45, '#a8a8ac');                              // sink basin
    F.box(0, 0.93, -0.22, 0.04, 0.24, 0.04, '#cfcfcf'); F.box(0, 1.04, -0.12, 0.04, 0.04, 0.22, '#cfcfcf');
    F.box(-runLen / 2 + 0.3, 0.95, 0.0, 0.3, 0.1, 0.3, '#6b6b70');                 // dish rack
    this.U(); this.col(cp.x, cp.z, runLen, 0.62, cp.ry, 0.9);
    // wall cabinets on the back wall
    const wc = rf.against('back', (L - 1.0) / 2 + 0.3, 0.32);
    this.T(wc.x, wc.z, wc.ry);
    F.box(0, 1.65, 0, Math.max(0.8, L - 1.5), 0.7, 0.32, '#e8e1cf');
    this.U();
    // gas cooker + cylinder
    const gk = rf.against('back', 0.95, 0.62);
    this.T(gk.x, gk.z, gk.ry);
    F.box(0, 0.43, 0, 0.6, 0.86, 0.6, '#c9ccd0');
    F.box(0, 0.88, 0, 0.6, 0.03, 0.6, '#222');
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) F.cyl(sx * 0.14, 0.9, sz * 0.14, 0.07, 0.07, 0.02, '#555', 10);
    F.box(0, 0.45, 0.31, 0.5, 0.4, 0.01, '#111');
    F.cyl(0.1, 1.02, 0.1, 0.12, 0.12, 0.2, '#9a9ea3', 10);                        // pot
    this.U(); this.col(gk.x, gk.z, 0.6, 0.62, gk.ry, 0.9);
    const gc = rf.against('back', 1.55, 0.34);
    this.T(gc.x, gc.z, gc.ry); F.cyl(0, 0.3, 0, 0.16, 0.16, 0.6, '#2f6b3a', 12); F.cyl(0, 0.62, 0, 0.04, 0.04, 0.05, '#cccccc', 6); this.U();
    // fridge
    const fg = rf.against('back', L - 0.45, 0.65);
    this.T(fg.x, fg.z, fg.ry);
    F.box(0, 0.88, 0, 0.62, 1.76, 0.62, '#dfe3e6');
    F.box(0, 1.2, 0.315, 0.6, 0.012, 0.01, '#8a8a8a'); F.box(0.22, 1.05, 0.33, 0.02, 0.4, 0.02, '#9a9a9a'); F.box(0.22, 1.5, 0.33, 0.02, 0.3, 0.02, '#9a9a9a');
    this.U(); this.col(fg.x, fg.z, 0.65, 0.65, fg.ry, 1.8);
    if (L >= 3.5 && M >= 3.4) {
      this.table(rf.X(L * 0.6), rf.Z(M * 0.45), 0, 0.8, 0.8, 0.75, WOOD_L, WOOD_D);
      this.chair(rf.X(L * 0.6) - 0.6, rf.Z(M * 0.45), Math.PI / 2, '#a33a3a');
      this.chair(rf.X(L * 0.6) + 0.6, rf.Z(M * 0.45), -Math.PI / 2, '#a33a3a');
    }
  }

  private bedroom(rf: RF, master: boolean): void {
    const { L, M } = rf;
    const bw = master ? 1.8 : 1.5;
    const cx = rf.X(L * 0.5), bc = this.pick(['#2f5a8a', '#8a2f3f', '#2f7a5a', '#b8893a', '#6a4a8a']);
    this.rug(cx, rf.z1 - 2.3, Math.min(L - 0.8, bw + 1.0), 1.1, this.pick(['#7b2e2e', '#3d4f7a', '#2d5a4a']));
    this.bed(cx, rf.z1 - 1.05, Math.PI, bw, bc);
    if (L >= bw + 1.0) {
      this.bedside(cx - bw / 2 - 0.35, rf.z1 - 0.25, Math.PI);
      this.bedside(cx + bw / 2 + 0.35, rf.z1 - 0.25, Math.PI);
    }
    const ww = Math.min(master ? 1.8 : 1.3, L - 1.0);
    const wp = rf.against('front', ww / 2 + 0.05, 0.6);
    this.wardrobe(wp.x, wp.z, wp.ry, ww);
    if (L > 3.2 && M > 3.0) {
      const dp = rf.against('far', M * 0.35, 0.45);
      this.T(dp.x, dp.z, dp.ry);
      this.B.furn.box(0, 0.4, 0, 1.2, 0.8, 0.45, WOOD_M); this.B.furn.box(0, 1.2, -0.2, 0.9, 0.8, 0.03, '#b9d3e6'); this.U();
      this.col(dp.x, dp.z, 1.2, 0.45, dp.ry, 0.85);
    }
    if (master) {
      const tp = rf.against('hall', M * 0.62, 0.42);
      this.tvUnit(tp.x, tp.z, tp.ry, 1.2);
      this.sofa(rf.X(0.55), rf.Z(M * 0.62), rf.ryHall, 0.95, this.pick(FABRICS));
    }
    this.picture(cx, 1.9, rf.z1 - 0.02, Math.PI, 1.0, 0.6);
  }

  private bathroom(rf: RF): void {
    const { L, M } = rf;
    const F = this.B.furn, G = this.B.glass;
    // shower in the far/back corner
    const sx = rf.X(0.5), sz = rf.z1 - 0.5;
    this.T(sx, sz, 0);
    F.box(0, 0.04, 0, 0.9, 0.08, 0.9, '#f4f4f0');
    F.cyl(0.38, 1.9, 0.38, 0.02, 0.02, 0.5, '#bbbbbb', 6); F.cyl(0.38, 2.2, 0.28, 0.1, 0.1, 0.03, '#cccccc', 10);
    G.box(rf.dirU * 0.45, 1.0, -0.0, 0.02, 2.0, 0.9, '#9fd3e6'); G.box(0, 1.0, -0.45, 0.9, 2.0, 0.02, '#9fd3e6');
    this.U(); this.col(sx, sz, 0.95, 0.95, 0, 2.0);
    // toilet on the back wall
    const tp = rf.against('back', L * 0.7, 0.7);
    this.T(tp.x, tp.z, tp.ry);
    F.box(0, 0.2, 0.12, 0.38, 0.4, 0.42, '#f6f6f2'); F.ell(0, 0.42, 0.1, 0.2, 0.06, 0.26, '#fbfbf8');
    F.box(0, 0.62, -0.25, 0.4, 0.5, 0.18, '#f6f6f2'); F.box(0, 0.88, -0.25, 0.08, 0.03, 0.06, '#c8c8c8');
    this.U(); this.col(tp.x, tp.z, 0.45, 0.7, tp.ry, 0.9);
    // washbasin + mirror on the front wall
    const bp = rf.against('front', L * 0.55, 0.42);
    this.T(bp.x, bp.z, bp.ry);
    F.box(0, 0.4, 0, 0.5, 0.8, 0.4, '#efefec'); F.box(0, 0.82, 0.02, 0.5, 0.08, 0.4, '#fbfbf8'); F.box(0, 0.95, -0.15, 0.03, 0.14, 0.03, '#cfcfcf');
    F.box(0, 1.5, -0.19, 0.6, 0.8, 0.03, '#b9d3e6');
    this.U(); this.col(bp.x, bp.z, 0.55, 0.45, bp.ry, 0.9);
    // bucket + towel rail
    this.T(rf.X(0.3), rf.z0 + 0.3, 0); F.cyl(0, 0.17, 0, 0.17, 0.14, 0.34, '#2f5fa8', 10); this.U();
    const tr = rf.against('far', M * 0.5, 0.05);
    this.T(tr.x, tr.z, tr.ry); F.box(0, 1.3, 0, 0.6, 0.02, 0.02, '#cfcfcf'); F.box(0.1, 1.15, 0.03, 0.36, 0.5, 0.02, '#d9822b'); this.U();
  }

  private study(rf: RF): void {
    const { M } = rf;
    const dp = rf.against('far', M * 0.5, 0.7);
    this.T(dp.x, dp.z, dp.ry);
    this.B.furn.box(0, 0.73, 0, 1.4, 0.05, 0.7, WOOD_L);
    for (const s of [-1, 1]) this.B.furn.box(s * 0.62, 0.36, 0, 0.12, 0.72, 0.64, WOOD_M);
    this.B.furn.box(0, 0.8, 0.1, 0.34, 0.02, 0.24, '#2a2a2a'); this.B.furn.box(0, 0.93, -0.05, 0.34, 0.24, 0.015, '#111');
    this.B.emis.tf(dp.x, this.y0, dp.z, dp.ry); this.B.emis.box(0, 0.93, -0.04, 0.3, 0.2, 0.005, '#4a7ab0');
    this.U(); this.col(dp.x, dp.z, 1.4, 0.7, dp.ry, 0.8);
    const cp = rf.X(0.5 + 0.7);
    this.chair(cp, dp.z, rf.ryFar, '#2a2a2a');
    const bs = rf.against('back', rf.L * 0.5, 0.32);
    this.T(bs.x, bs.z, bs.ry);
    this.B.furn.box(0, 1.0, 0, 1.1, 2.0, 0.32, WOOD_M);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 7; j++) this.B.furn.box(-0.46 + j * 0.15, 0.25 + i * 0.45, 0.17, 0.11, 0.3, 0.02, this.pick(['#8a2f3f', '#2f5a8a', '#2f7a5a', '#b8893a', '#4a3a6a']));
    this.U(); this.col(bs.x, bs.z, 1.1, 0.35, bs.ry, 2.0);
  }

  private store(rf: RF): void {
    for (const w of ['far', 'back'] as const) {
      const p = rf.against(w, w === 'far' ? rf.M * 0.5 : rf.L * 0.5, 0.4);
      this.T(p.x, p.z, p.ry);
      for (let i = 0; i < 4; i++) this.B.furn.box(0, 0.35 + i * 0.5, 0, 1.2, 0.04, 0.4, WOOD_M);
      for (const s of [-1, 1]) this.B.furn.box(s * 0.58, 1.0, 0, 0.04, 2.0, 0.4, WOOD_D);
      for (let i = 0; i < 3; i++) this.B.furn.box(-0.3 + i * 0.35, 0.57 + (i % 2) * 0.5, 0, 0.3, 0.25, 0.3, '#b08a5a');
      this.U(); this.col(p.x, p.z, 1.2, 0.4, p.ry, 2.0);
    }
    this.T(rf.X(rf.L - 0.5), rf.z0 + 0.5, 0); this.B.furn.ell(0, 0.22, 0, 0.3, 0.2, 0.2, '#d8c9a3'); this.U();
  }

  private stairsRoom(rf: RF, f: number): void {
    const s = this.plan.stair!;
    const leftover = s.hallDir === 1 ? s.hole.x0 - rf.x0 : rf.x1 - s.hole.x1;
    if (leftover > 0.7 && f >= 0) {
      const x = s.hallDir === 1 ? rf.x0 + leftover / 2 : rf.x1 - leftover / 2;
      this.plant(x, rf.z1 - 0.5, 1.1);
    }
  }

  private hallDecor(f: number): void {
    const { plan } = this;
    const h = plan.hall;
    const x0 = h.x0 + SLAB_IN, x1 = h.x1 - SLAB_IN;
    let n = 0;
    for (let z = 2.4; z < plan.D - 2.3 && n < 3; z += 1.7) {
      const wallX = (n % 2 === 0) ? x0 + 0.02 : x1 - 0.02, ry = (n % 2 === 0) ? Math.PI / 2 : -Math.PI / 2;
      const line = (n % 2 === 0) ? h.x0 : h.x1;
      const clash = this.opens.some((o) => o.floor === f && o.axis === 'z' && Math.abs(o.c - line) < 0.02 && Math.abs(o.pos - z) < o.w / 2 + 0.45);
      if (clash) continue;
      this.picture(wallX, 1.65, z, ry, 0.6, 0.4);
      n++;
    }
    if (f > 0) this.plant(h.x0 + HALL_W / 2, 0.45, 1.1);
  }

  // ───────────── finalize ─────────────
  private finalize(): void {
    const A = assets();
    const add = (b: Batch, mat: THREE.Material, shadow = false) => { const m = b.toMesh(mat, shadow); if (m) this.group.add(m); };
    add(this.B.wall, A.wall); add(this.B.tile, A.tileMat); add(this.B.wood, A.woodMat);
    for (const pw of this.pendingWalls) {
      const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
      const mesh = pw.batch.toMesh(mat, false);
      if (mesh) {
        this.group.add(mesh);
        this.extraMats.push(mat);
        this.wallPanels.push({ x0: pw.x0, x1: pw.x1, y0: pw.y0, y1: pw.y1, z0: pw.z0, z1: pw.z1, mesh, material: mat, opacity: 1, exterior: pw.exterior });
      } else {
        mat.dispose();
      }
    }
    this.pendingWalls = [];
    add(this.B.furn, A.furn); add(this.B.emis, this.emisMat); add(this.B.day, this.dayMat); add(this.B.glass, A.glass);
    this.group.add(new THREE.HemisphereLight(0xfff3df, 0x6b5a48, 0.65));
    for (let i = 0; i < 3; i++) {
      const pl = new THREE.PointLight(0xffe6bd, 0, 16, 1.6);
      pl.position.set(this.plan.entranceX, 2.7, 2);
      this.group.add(pl);
      this.pool.push(pl);
    }
    this.setDaylight(1);
  }
}

// ───────────────────────────── Footprint helper ─────────────────────────────
/** Minimum-area oriented rectangle of an OSM footprint → {width,depth} in metres. */
export function footprintSize(ring: { x: number; z: number }[]): { width: number; depth: number } {
  let best = { area: Infinity, w: 0, d: 0 };
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const dx = b.x - a.x, dz = b.z - a.z, l = Math.hypot(dx, dz);
    if (l < 1e-6) continue;
    const ux = dx / l, uz = dz / l;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const p of ring) {
      const u = (p.x - a.x) * ux + (p.z - a.z) * uz, v = -(p.x - a.x) * uz + (p.z - a.z) * ux;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const w = u1 - u0, d = v1 - v0;
    if (w * d < best.area) best = { area: w * d, w, d };
  }
  return { width: Math.min(best.w, best.d), depth: Math.max(best.w, best.d) };
}

// ───────────────────────────── Streaming manager ─────────────────────────────
/** Builds an interior when the player enters a house and disposes it on exit. */
export class InteriorManager {
  current: HouseInterior | null = null;
  readonly origin: THREE.Vector3;
  private readonly scene: THREE.Scene;
  constructor(scene: THREE.Scene, origin = new THREE.Vector3(9000, 0, 9000)) {
    this.scene = scene;
    this.origin = origin;
  }

  enter(input: HouseInteriorInput): HouseInterior {
    this.exit();
    const hi = new HouseInterior(input);
    hi.group.position.copy(this.origin);
    this.scene.add(hi.group);
    this.current = hi;
    return hi;
  }
  exit(): void {
    if (!this.current) return;
    this.scene.remove(this.current.group);
    this.current.dispose();
    this.current = null;
  }
  toWorld(p: { x: number; y: number; z: number }): THREE.Vector3 { return new THREE.Vector3(p.x, p.y, p.z).add(this.origin); }
  toLocal(p: THREE.Vector3): THREE.Vector3 { return p.clone().sub(this.origin); }
}
