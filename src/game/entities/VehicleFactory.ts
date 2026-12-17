/**
 * VehicleFactory.ts  —  9ja Roam
 * ---------------------------------------------------------------------------
 * Procedural, mobile-friendly vehicles for Three.js (r152+). No model files.
 *
 *   createVehicle('sports')                         sports coupe
 *   createVehicle('jeep')                           boxy 4x4 SUV (Land-Cruiser / Wrangler feel)
 *   createVehicle('truck', { variant: 'box' })      'box' | 'flatbed' | 'tanker'
 *   createVehicle('bus',   { variant: 'danfo' })    'danfo' (Lagos/Kano minibus) | 'coach' (city bus)
 *   createVehicle('tricycle')                       keke napep
 *   createVehicle('motorcycle', { variant:'okada' })'okada' (commuter) | 'sport'
 *
 * CONVENTIONS
 *   +Z = forward, +X = vehicle's LEFT, +Y = up, origin = ground, centred on the car.
 *   (Nigeria drives on the right → driver sits on +X, passengers board from the kerb side −X.)
 *
 * PER FRAME
 *   vehicle.update(dt, speedMetresPerSecond (signed), steer (-1..1, +1 = left));
 *   vehicle.setHeadlights(isNight);  vehicle.setBraking(isBraking);
 *
 * Each vehicle is ~9–14 draw calls (body parts are merged by material).
 * Metal looks best with  scene.environment  set (RoomEnvironment / PMREM).
 */
import * as THREE from 'three';

// ───────────────────────────── Public types ─────────────────────────────
export type VehicleKind = 'sports' | 'jeep' | 'truck' | 'bus' | 'tricycle' | 'motorcycle';

export interface VehicleOptions {
  /** Main body paint (hex) */
  paint?: string;
  /** Secondary colour: cargo box / livery stripe (hex) */
  secondary?: string;
  /** truck: 'box' | 'flatbed' | 'tanker'; bus: 'danfo' | 'coach'; motorcycle: 'okada' | 'sport' */
  variant?: string;
  /** Registration plate text; a unique Kano plate is generated when omitted. */
  plate?: string;
}
export interface VehicleDims { length: number; width: number; height: number; wheelbase: number; wheelRadius: number }
export interface VehicleAnchors {
  driver: THREE.Vector3;
  passengers: THREE.Vector3[];
  /** Where a character stands when getting in/out (vehicle-local) */
  exits: THREE.Vector3[];
  /** Optional light-cone origins (vehicle-local) if you add SpotLights */
  headlights: THREE.Vector3[];
  /** Exhaust tip points (vehicle-local) the exhaust-smoke system puffs from. */
  exhausts: THREE.Vector3[];
}

let plateSequence = 0;
/** Next unique Kano registration, e.g. "KNO 237 AB". Shared with the legacy fleet. */
export function nextPlateText(): string {
  const n = plateSequence;
  plateSequence += 1;
  const number = 100 + ((n * 137) % 900);
  const letter1 = String.fromCharCode(65 + (Math.floor(n / 26) % 26));
  const letter2 = String.fromCharCode(65 + (n % 26));
  return `KNO ${number} ${letter1}${letter2}`;
}

/** Nigerian-style plate texture: white plate, green border and lettering. */
export function createPlateTexture(text: string): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 72;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#f8f8f2';
  ctx.fillRect(0, 0, 256, 72);
  ctx.strokeStyle = '#14532d';
  ctx.lineWidth = 6;
  ctx.strokeRect(4, 4, 248, 64);
  ctx.fillStyle = '#14532d';
  ctx.font = 'bold 40px Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 40);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 2;
  return texture;
}

// ───────────────────────────── Helpers ─────────────────────────────
const TAU = Math.PI * 2;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const V3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

const WHITE = new THREE.Color('#ffffff');
const COLORS = new Map<string, THREE.Color>();
type Colr = THREE.Color | string | undefined;
function C(c: Colr): THREE.Color {
  if (!c) return WHITE;
  if (typeof c !== 'string') return c;
  let v = COLORS.get(c);
  if (!v) { v = new THREE.Color(c); COLORS.set(c, v); }
  return v;
}

const _M = new THREE.Matrix4();
const _Q = new THREE.Quaternion();
const _E = new THREE.Euler();
const _P = new THREE.Vector3();
const _S = new THREE.Vector3();
const Y_AXIS = new THREE.Vector3(0, 1, 0);

let UNIT_BOX: THREE.BoxGeometry | null = null;
let UNIT_SPHERE: THREE.SphereGeometry | null = null;

/** Accumulates baked geometry (positions, normals, vertex colours) into ONE mesh. */
class Part {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  idx: number[] = [];
  private nm = new THREE.Matrix3();
  private v = new THREE.Vector3();

  get empty(): boolean { return this.pos.length === 0; }

  geo(g: THREE.BufferGeometry, m: THREE.Matrix4, color?: Colr): void {
    const p = g.getAttribute('position');
    const n = g.getAttribute('normal');
    const c = C(color);
    const base = this.pos.length / 3;
    this.nm.getNormalMatrix(m);
    for (let k = 0; k < p.count; k++) {
      this.v.fromBufferAttribute(p, k).applyMatrix4(m);
      this.pos.push(this.v.x, this.v.y, this.v.z);
      this.v.fromBufferAttribute(n, k).applyMatrix3(this.nm).normalize();
      this.nor.push(this.v.x, this.v.y, this.v.z);
      this.col.push(c.r, c.g, c.b);
    }
    const index = g.getIndex();
    if (index) for (let k = 0; k < index.count; k++) this.idx.push(base + index.getX(k));
    else for (let k = 0; k < p.count; k++) this.idx.push(base + k);
  }

  private place(g: THREE.BufferGeometry, x: number, y: number, z: number, sx: number, sy: number, sz: number, rx: number, ry: number, rz: number, color: Colr): void {
    _E.set(rx, ry, rz, 'YXZ');
    _Q.setFromEuler(_E);
    _M.compose(_P.set(x, y, z), _Q, _S.set(sx, sy, sz));
    this.geo(g, _M, color);
  }

  box(x: number, y: number, z: number, sx: number, sy: number, sz: number, color?: Colr, rx = 0, ry = 0, rz = 0): this {
    if (!UNIT_BOX) UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
    this.place(UNIT_BOX, x, y, z, sx, sy, sz, rx, ry, rz, color);
    return this;
  }

  sphere(x: number, y: number, z: number, rx_: number, ry_: number, rz_: number, color?: Colr, rx = 0, ry = 0, rz = 0): this {
    if (!UNIT_SPHERE) UNIT_SPHERE = new THREE.SphereGeometry(1, 16, 12);
    this.place(UNIT_SPHERE, x, y, z, rx_, ry_, rz_, rx, ry, rz, color);
    return this;
  }

  cyl(x: number, y: number, z: number, rTop: number, rBot: number, h: number, axis: 'x' | 'y' | 'z', color?: Colr, seg = 14, rx = 0, ry = 0, rz = 0): this {
    const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1, false);
    if (axis === 'x') g.rotateZ(Math.PI / 2);
    else if (axis === 'z') g.rotateX(Math.PI / 2);
    this.place(g, x, y, z, 1, 1, 1, rx, ry, rz, color);
    g.dispose();
    return this;
  }

  /** Round tube between two points */
  tube(a: THREE.Vector3, b: THREE.Vector3, r: number, color?: Colr, seg = 8): this {
    const dir = b.clone().sub(a);
    const len = dir.length();
    if (len < 1e-5) return this;
    const g = new THREE.CylinderGeometry(r, r, len, seg, 1, false);
    _Q.setFromUnitVectors(Y_AXIS, dir.divideScalar(len));
    _M.compose(_P.copy(a).add(b).multiplyScalar(0.5), _Q, _S.set(1, 1, 1));
    this.geo(g, _M, color);
    g.dispose();
    return this;
  }

  /** Flat panel laid on a slope in the Y/Z plane (windscreens, A-pillars). `lift` pushes it out along its normal. */
  slanted(x: number, y0: number, z0: number, y1: number, z1: number, width: number, thick: number, lift = 0, color?: Colr): this {
    const dy = y1 - y0, dz = z1 - z0;
    const len = Math.hypot(dy, dz);
    const a = Math.atan2(dz, dy);
    return this.box(x, (y0 + y1) / 2 - Math.sin(a) * lift, (z0 + z1) / 2 + Math.cos(a) * lift, width, len, thick, color, a);
  }

  loft(sections: Section[], color?: Colr, M = 28): this {
    const g = loftGeometry(sections, M);
    this.geo(g, new THREE.Matrix4(), color);
    g.dispose();
    return this;
  }

  shift(dx: number, dy: number, dz: number): void {
    for (let i = 0; i < this.pos.length; i += 3) {
      this.pos[i] += dx; this.pos[i + 1] += dy; this.pos[i + 2] += dz;
    }
  }

  toMesh(mat: THREE.Material, castShadow = true): THREE.Mesh | null {
    if (this.empty) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    if ((mat as THREE.MeshStandardMaterial).vertexColors) g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, mat);
    m.castShadow = castShadow;
    m.receiveShadow = true;
    return m;
  }
}

// ───────────────────────────── Loft (smooth car bodies) ─────────────────────────────
interface Section { z: number; w: number; y0: number; y1: number; n?: number; cx?: number }
const sgnpow = (v: number, e: number) => Math.sign(v) * Math.pow(Math.abs(v), e);

/** Super-elliptical cross-sections joined front-to-back (z increases). Smooth normals, closed ends. */
function loftGeometry(sections: Section[], M: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const idx: number[] = [];
  for (const s of sections) {
    const e = 2 / (s.n ?? 3);
    const ym = (s.y0 + s.y1) / 2, hy = (s.y1 - s.y0) / 2, hx = s.w / 2, cx = s.cx ?? 0;
    for (let j = 0; j < M; j++) {
      const a = (j / M) * TAU;
      pos.push(cx + hx * sgnpow(Math.cos(a), e), ym + hy * sgnpow(Math.sin(a), e), s.z);
    }
  }
  const R = sections.length;
  for (let i = 0; i < R - 1; i++) {
    for (let j = 0; j < M; j++) {
      const j2 = (j + 1) % M;
      const p00 = i * M + j, p01 = i * M + j2, p10 = (i + 1) * M + j, p11 = (i + 1) * M + j2;
      idx.push(p00, p01, p10, p01, p11, p10);
    }
  }
  const addCap = (ring: number, start: boolean) => {
    const s = sections[ring];
    const c = pos.length / 3;
    pos.push(s.cx ?? 0, (s.y0 + s.y1) / 2, s.z);
    for (let j = 0; j < M; j++) {
      const a = ring * M + j, b = ring * M + ((j + 1) % M);
      if (start) idx.push(c, b, a); else idx.push(c, a, b);
    }
  };
  addCap(0, true);
  addCap(R - 1, false);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function halfAt(secs: Section[], z: number): number {
  if (z <= secs[0].z) return secs[0].w / 2;
  for (let i = 0; i < secs.length - 1; i++) {
    if (z <= secs[i + 1].z) {
      const t = (z - secs[i].z) / (secs[i + 1].z - secs[i].z);
      return (secs[i].w + (secs[i + 1].w - secs[i].w) * t) / 2;
    }
  }
  return secs[secs.length - 1].w / 2;
}

// ───────────────────────────── Wheels ─────────────────────────────
export interface WheelDef {
  x: number; z: number; R: number; W: number;
  style: 'alloy' | 'steel' | 'spoke';
  dual?: number; steer?: boolean; maxSteer?: number; y?: number;
}

function wheelPart(R: number, W: number, style: WheelDef['style'], dual = 0): Part {
  const p = new Part();
  const hw = W / 2;
  const prof = [[0.6, -0.95], [0.7, -1], [0.9, -0.9], [0.985, -0.55], [1, -0.2], [1, 0.2], [0.985, 0.55], [0.9, 0.9], [0.7, 1], [0.6, 0.95]]
    .map(([r, y]) => new THREE.Vector2(R * r, hw * y));
  const offs = dual ? [-dual / 2, dual / 2] : [0];
  for (const ox of offs) {
    const g = new THREE.LatheGeometry(prof, 26);
    g.rotateZ(Math.PI / 2);
    p.geo(g, new THREE.Matrix4().makeTranslation(ox, 0, 0), '#151515');
    g.dispose();
  }
  if (style === 'alloy') {
    p.cyl(0, 0, 0, R * 0.6, R * 0.6, W * 0.55, 'x', '#242424', 20);
    const rim = new THREE.LatheGeometry([new THREE.Vector2(R * 0.55, -hw * 0.8), new THREE.Vector2(R * 0.63, -hw * 0.8), new THREE.Vector2(R * 0.63, hw * 0.8), new THREE.Vector2(R * 0.55, hw * 0.8)], 26);
    rim.rotateZ(Math.PI / 2);
    p.geo(rim, new THREE.Matrix4(), '#c3c7cc');
    rim.dispose();
    for (let k = 0; k < 10; k++) p.box(hw * 0.25, 0, 0, W * 0.22, R * 1.18, R * 0.05, '#c3c7cc', (k * Math.PI) / 10);
    p.cyl(0, 0, 0, R * 0.13, R * 0.13, W * 0.85, 'x', '#8d9298', 12);
  } else if (style === 'steel') {
    for (const ox of offs) {
      p.cyl(ox, 0, 0, R * 0.6, R * 0.6, W * 0.72, 'x', '#c9c9c3', 20);
      p.cyl(ox, 0, 0, R * 0.24, R * 0.24, W * 0.88, 'x', '#4a4a4a', 12);
      for (const side of [-1, 1]) {
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * TAU;
          p.cyl(ox + side * W * 0.38, Math.cos(a) * R * 0.34, Math.sin(a) * R * 0.34, R * 0.035, R * 0.035, W * 0.1, 'x', '#6b6b6b', 6);
        }
      }
    }
  } else {
    const rim = new THREE.LatheGeometry([new THREE.Vector2(R * 0.8, -hw * 0.6), new THREE.Vector2(R * 0.86, -hw * 0.6), new THREE.Vector2(R * 0.86, hw * 0.6), new THREE.Vector2(R * 0.8, hw * 0.6)], 26);
    rim.rotateZ(Math.PI / 2);
    p.geo(rim, new THREE.Matrix4(), '#c9ccd0');
    rim.dispose();
    for (let k = 0; k < 8; k++) p.box(0, 0, 0, W * 0.05, R * 1.62, R * 0.012, '#b9bcc0', (k * Math.PI) / 8);
    p.cyl(0, 0, 0, R * 0.12, R * 0.12, W * 1.1, 'x', '#9a9ea3', 10);
    p.cyl(hw * 0.5, 0, 0, R * 0.34, R * 0.34, 0.012, 'x', '#555a60', 16); // brake disc
  }
  return p;
}

// ───────────────────────────── Shared materials ─────────────────────────────
interface Shared { glass: THREE.MeshStandardMaterial; trim: THREE.MeshStandardMaterial; wheel: THREE.MeshStandardMaterial }
let SHARED: Shared | null = null;
function shared(): Shared {
  if (!SHARED) {
    SHARED = {
      glass: new THREE.MeshStandardMaterial({ color: '#14212a', metalness: 0.2, roughness: 0.08, transparent: true, opacity: 0.82, depthWrite: false }),
      trim: new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.25, roughness: 0.55 }),
      wheel: new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.2, roughness: 0.6 }),
    };
  }
  return SHARED;
}

// ───────────────────────────── Vehicle ─────────────────────────────
export class Vehicle {
  readonly root = new THREE.Group();
  /** Body group: pitches under braking, rolls in corners (wheels stay planted on cars). */
  readonly chassis = new THREE.Group();
  readonly kit = { P: new Part(), G: new Part(), T: new Part(), HL: new Part(), TL: new Part() };
  readonly paint: THREE.MeshStandardMaterial;
  readonly headMat: THREE.MeshStandardMaterial;
  readonly tailMat: THREE.MeshStandardMaterial;
  anchors: VehicleAnchors = { driver: V3(0, 0.6, 0), passengers: [], exits: [], headlights: [], exhausts: [] };
  /** Registration text rendered on the plates in finish() (auto-generated when unset). */
  plateText?: string;
  collider = { center: V3(0, 0.7, 0), half: V3(1, 0.7, 2) };
  rollFactor = 0.05;

  private wheels: { spin: THREE.Object3D; R: number }[] = [];
  private steerPivots: { obj: THREE.Object3D; max: number }[] = [];
  private wheelParent: THREE.Object3D;
  private cache = new Map<string, THREE.Mesh>();
  private steerSm = 0;
  private prevSpeed = 0;
  private accSm = 0;

  readonly kind: VehicleKind;
  readonly dims: VehicleDims;

  constructor(kind: VehicleKind, dims: VehicleDims, paintHex: string, leanWholeBody = false) {
    this.kind = kind;
    this.dims = dims;
    this.root.name = 'vehicle-' + kind;
    this.root.add(this.chassis);
    this.wheelParent = leanWholeBody ? this.chassis : this.root;
    this.paint = new THREE.MeshStandardMaterial({ color: paintHex, metalness: 0.35, roughness: 0.32 });
    this.headMat = new THREE.MeshStandardMaterial({ color: '#f4f1e6', emissive: '#fff2c0', emissiveIntensity: 0.15, roughness: 0.2 });
    this.tailMat = new THREE.MeshStandardMaterial({ color: '#7a0b0b', emissive: '#ff1a1a', emissiveIntensity: 0.35, roughness: 0.3 });
  }

  private wheelMesh(d: { R: number; W: number; style: WheelDef['style']; dual?: number }): THREE.Mesh {
    const key = `${d.R}|${d.W}|${d.style}|${d.dual ?? 0}`;
    let m = this.cache.get(key);
    if (!m) {
      m = wheelPart(d.R, d.W, d.style, d.dual ?? 0).toMesh(shared().wheel)!;
      this.cache.set(key, m);
    }
    return m.clone();
  }

  /** Car-style wheel: pivot (steering) → spinner (rolling). */
  addWheel(d: WheelDef): void {
    const pivot = new THREE.Group();
    pivot.position.set(d.x, d.y ?? d.R, d.z);
    const spin = new THREE.Group();
    spin.add(this.wheelMesh(d));
    pivot.add(spin);
    this.wheelParent.add(pivot);
    this.wheels.push({ spin, R: d.R });
    if (d.steer) this.steerPivots.push({ obj: pivot, max: d.maxSteer ?? 0.5 });
  }

  /** Rolling wheel placed directly in a parent (used inside fork / steering assemblies). */
  addSpinner(d: WheelDef, parent: THREE.Object3D): void {
    const spin = new THREE.Group();
    spin.position.set(d.x, d.y ?? d.R, d.z);
    spin.add(this.wheelMesh(d));
    parent.add(spin);
    this.wheels.push({ spin, R: d.R });
  }

  /** Static wheel (spare tyre) fixed to the body. */
  addSpare(x: number, y: number, z: number, R: number, W: number, ry: number): void {
    const m = this.wheelMesh({ R, W, style: 'steel' });
    m.position.set(x, y, z);
    m.rotation.y = ry;
    this.chassis.add(m);
  }

  /** A group that steers about a vertical axis through `pivot` (front fork + bars + wheel). */
  addSteerAssembly(pivot: THREE.Vector3, max: number, parts: [Part, THREE.Material][]): THREE.Group {
    const grp = new THREE.Group();
    grp.position.copy(pivot);
    for (const [part, mat] of parts) {
      part.shift(-pivot.x, -pivot.y, -pivot.z);
      const m = part.toMesh(mat);
      if (m) grp.add(m);
    }
    this.wheelParent.add(grp);
    this.steerPivots.push({ obj: grp, max });
    return grp;
  }

  /** Bake the kit parts into meshes. Call once at the end of a builder. */
  finish(): this {
    const s = shared();
    const k = this.kit;
    const add = (p: Part, mat: THREE.Material, shadow = true) => { const m = p.toMesh(mat, shadow); if (m) this.chassis.add(m); };
    add(k.P, this.paint);
    add(k.T, s.trim);
    add(k.G, s.glass, false);
    add(k.HL, this.headMat, false);
    add(k.TL, this.tailMat, false);

    // License plates: textured front/rear plates on the body, unique per vehicle.
    const plateTexture = createPlateTexture(this.plateText ?? nextPlateText());
    if (plateTexture) {
      const plateMaterial = new THREE.MeshLambertMaterial({ map: plateTexture });
      const addPlate = (w: number, h: number, x: number, y: number, z: number, rotY: number, name: string): void => {
        const plate = new THREE.Mesh(new THREE.PlaneGeometry(w, h), plateMaterial);
        plate.name = name;
        plate.position.set(x, y, z);
        plate.rotation.y = rotY;
        this.chassis.add(plate);
      };
      if (this.kind === 'tricycle') {
        addPlate(0.42, 0.13, 0, 0.62, 1.24, 0, 'license-plate-front');
        addPlate(0.42, 0.13, 0, 0.92, -1.29, Math.PI, 'license-plate-rear');
      } else if (this.kind === 'motorcycle') {
        addPlate(0.3, 0.1, 0, 0.8, 0.68, 0, 'license-plate-front');
        addPlate(0.34, 0.12, 0, 0.72, -1.02, Math.PI, 'license-plate-rear');
      } else {
        const halfLength = this.dims.length / 2;
        const plateWidth = Math.min(0.62, this.dims.width * 0.34);
        addPlate(plateWidth, plateWidth * 0.28, 0, 0.55, halfLength + 0.03, 0, 'license-plate-front');
        addPlate(plateWidth, plateWidth * 0.28, 0, 0.6, -halfLength - 0.03, Math.PI, 'license-plate-rear');
      }
    }
    return this;
  }

  get object(): THREE.Group { return this.root; }

  setPaint(hex: string): void { this.paint.color.set(hex); }
  setHeadlights(on: boolean): void { this.headMat.emissiveIntensity = on ? 2.2 : 0.15; }
  setBraking(on: boolean): void { this.tailMat.emissiveIntensity = on ? 2.6 : 0.35; }

  /**
   * @param dt     frame delta (s)
   * @param speed  signed ground speed along +Z (m/s)
   * @param steer  −1..1, +1 = left
   */
  update(dt: number, speed: number, steer: number): void {
    const k = Math.min(1, dt * 10);
    this.steerSm += (clamp(steer, -1, 1) - this.steerSm) * k;
    for (const w of this.wheels) w.spin.rotation.x += (speed * dt) / w.R;
    for (const s of this.steerPivots) s.obj.rotation.y = this.steerSm * s.max;

    const acc = dt > 0 ? (speed - this.prevSpeed) / dt : 0;
    this.prevSpeed = speed;
    this.accSm += (acc - this.accSm) * Math.min(1, dt * 6);
    const sp = Math.min(1, Math.abs(speed) / 12);
    const bike = this.kind === 'motorcycle';
    const roll = bike ? -this.steerSm * sp * 0.5 : this.steerSm * sp * this.rollFactor;
    const pitch = clamp(-this.accSm * (bike ? 0.004 : 0.003), -0.05, 0.05);
    this.chassis.rotation.x += (pitch - this.chassis.rotation.x) * k;
    this.chassis.rotation.z += (roll - this.chassis.rotation.z) * k;
  }

  dispose(): void {
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) m.geometry.dispose();
    });
    this.paint.dispose();
    this.headMat.dispose();
    this.tailMat.dispose();
  }
}

/** Dark arch "shadow" disc painted just outside a flat/curved body side behind a wheel. */
function archDisc(t: Part, side: number, half: number, R: number, z: number, scale = 1.14): void {
  t.cyl(side * (half + 0.008), R + 0.04, z, R * scale, R * scale, 0.012, 'x', '#090909', 20);
}

// ═════════════════════════════ 1. SPORTS CAR ═════════════════════════════
function buildSports(o: VehicleOptions): Vehicle {
  const v = new Vehicle('sports', { length: 4.78, width: 1.95, height: 1.34, wheelbase: 2.72, wheelRadius: 0.34 }, o.paint ?? '#c8102e');
  const { P, G, T, HL, TL } = v.kit;
  // Long-bonnet GT silhouette (reference: red Aston-style coupe): the nose
  // stretches low and wide ahead of the front wheels, the deck falls away
  // in one smooth slope from the windscreen base to a slim bumper face.
  const body: Section[] = [
    { z: -2.3, w: 1.45, y0: 0.34, y1: 0.78 }, { z: -2.2, w: 1.7, y0: 0.26, y1: 0.88 },
    { z: -1.9, w: 1.92, y0: 0.22, y1: 0.98 }, { z: -1.55, w: 1.93, y0: 0.21, y1: 0.96 },
    { z: -1.2, w: 1.94, y0: 0.2, y1: 0.94 }, { z: -0.75, w: 1.91, y0: 0.2, y1: 0.91 },
    { z: -0.3, w: 1.9, y0: 0.2, y1: 0.88 }, { z: 0.6, w: 1.88, y0: 0.2, y1: 0.86 },
    { z: 1.3, w: 1.88, y0: 0.2, y1: 0.84 }, { z: 1.65, w: 1.87, y0: 0.2, y1: 0.83 },
    { z: 2.0, w: 1.84, y0: 0.2, y1: 0.79 }, { z: 2.28, w: 1.78, y0: 0.21, y1: 0.74 },
    { z: 2.42, w: 1.68, y0: 0.22, y1: 0.68 }, { z: 2.47, w: 1.54, y0: 0.23, y1: 0.58 },
  ].map((s) => ({ ...s, n: 2.5 }));
  P.loft(body, undefined, 48);

  // greenhouse + roof — fitted to the body loft: every glass ring sinks
  // 9-12 cm below the body deck line (y1 of the body sections) so the
  // canopy emerges cleanly through the shoulders with no floating edges,
  // and the painted roof panel follows the glass arch flush (its top sits
  // ~1.5 cm proud of the glass crown, its skirts buried in the arch).
  G.loft([
    { z: -1.5, w: 1.42, y0: 0.84, y1: 0.98, n: 2.2 }, { z: -1.1, w: 1.5, y0: 0.82, y1: 1.18, n: 2.2 },
    { z: -0.55, w: 1.54, y0: 0.8, y1: 1.31, n: 2.2 }, { z: 0.1, w: 1.56, y0: 0.8, y1: 1.32, n: 2.2 },
    { z: 0.6, w: 1.54, y0: 0.78, y1: 1.24, n: 2.2 }, { z: 1.02, w: 1.48, y0: 0.72, y1: 0.98, n: 2.2 },
    { z: 1.18, w: 1.44, y0: 0.72, y1: 0.88, n: 2.2 },
  ]);
  P.loft([
    { z: -0.92, w: 1.12, y0: 1.06, y1: 1.25, n: 2.3 }, { z: -0.5, w: 1.24, y0: 1.13, y1: 1.33, n: 2.3 },
    { z: 0, w: 1.26, y0: 1.14, y1: 1.335, n: 2.3 }, { z: 0.5, w: 1.16, y0: 1.08, y1: 1.27, n: 2.3 },
  ]);
  T.box(0, 0.86, 1.1, 1.32, 0.04, 0.3, '#14161a', 0.4);                    // cowl strip at windshield base

  // aero + details
  T.box(0, 0.17, 2.24, 1.8, 0.045, 0.52, '#101010');                      // lower chin splitter
  T.box(0, 0.3, -2.22, 1.3, 0.12, 0.4, '#101010');                        // diffuser
  // Bold, upright Maybach-style vertical front grille on the tall bluff face.
  T.box(0, 0.44, 2.47, 0.96, 0.34, 0.05, '#c8ccd4');                      // chrome outer surround
  T.box(0, 0.44, 2.485, 0.88, 0.29, 0.04, '#090a0d');                     // deep grille recess
  for (let gx = -0.36; gx <= 0.365; gx += 0.09) {
    T.box(gx, 0.44, 2.5, 0.016, 0.27, 0.02, '#d8dde6');                   // vertical chrome ribs
  }
  T.box(0, 0.23, 2.48, 1.24, 0.04, 0.05, '#121418');                      // lower bumper lip
  T.box(0, 1.12, -2.1, 1.7, 0.04, 0.4, '#141414', 0.08);                  // wing
  for (const s of [-1, 1]) {
    T.box(s * 0.55, 1.0, -2.0, 0.05, 0.26, 0.12, '#141414');              // struts
    T.box(s * 0.86, 1.14, -2.1, 0.03, 0.15, 0.42, '#141414');             // end-plates
    T.box(s * 0.97, 0.6, -0.95, 0.04, 0.2, 0.5, '#0c0c0c');               // side intake
    P.box(s * 0.93, 0.98, 0.55, 0.1, 0.08, 0.18);                          // mirror
    T.box(s * 0.88, 0.95, 0.5, 0.05, 0.05, 0.16, '#111');
    for (const dz of [-0.55, 0.62]) T.box(s * 0.953, 0.62, dz, 0.006, 0.38, 0.012, '#0a0a0a'); // door seams
    // Slim, high-brow swept headlights tucked under the bluff fender edge
    T.box(s * 0.66, 0.62, 2.34, 0.3, 0.065, 0.26, '#14161a', 0.08, -s * 0.34);   // dark housing
    HL.box(s * 0.66, 0.625, 2.36, 0.24, 0.032, 0.2, undefined, 0.08, -s * 0.34); // slim LED strip
    T.box(s * 0.76, 0.32, 2.42, 0.22, 0.14, 0.06, '#0b0b0b', 0, -s * 0.28);      // vertical side intake
    T.box(s * 0.32, 0.84, 1.08, 0.16, 0.02, 0.46, '#101216', 0.04);              // bonnet vent
    T.box(s * 0.945, 0.6, 0.92, 0.03, 0.075, 0.36, '#0c0c0c');                   // front fender gill
    T.box(s * 0.958, 0.6, 0.92, 0.015, 0.018, 0.34, '#2b2e35');                  // fender gill strake
    TL.box(s * 0.6, 0.62, -2.27, 0.34, 0.12, 0.09);                        // tail lights
    for (const dx of [0.3, 0.46]) T.cyl(s * dx, 0.32, -2.33, 0.05, 0.05, 0.16, 'z', '#c4c4c4', 12); // exhausts
  }
  TL.box(0, 0.66, -2.29, 1.1, 0.06, 0.05);
  T.box(0, 0.5, -2.31, 0.46, 0.12, 0.02, '#f2f2ee');                       // rear plate

  // wheels
  const defs = [{ z: 1.38, W: 0.28, R: 0.34, steer: true }, { z: -1.34, W: 0.31, R: 0.35, steer: false }];
  for (const d of defs) {
    const half = halfAt(body, d.z);
    for (const s of [-1, 1]) {
      v.addWheel({ x: s * (half + 0.04 - d.W / 2), z: d.z, R: d.R, W: d.W, style: 'alloy', steer: d.steer, maxSteer: 0.55 });
      archDisc(T, s, half, d.R, d.z);
    }
  }
  v.anchors = { driver: V3(0.36, 0.62, -0.15), passengers: [V3(-0.36, 0.62, -0.15)], exits: [V3(1.6, 0, -0.1), V3(-1.6, 0, -0.1)], headlights: [V3(0.62, 0.5, 2.42), V3(-0.62, 0.5, 2.42)], exhausts: [V3(-0.38, 0.32, -2.42), V3(0.38, 0.32, -2.42)] };
  v.collider = { center: V3(0, 0.67, 0), half: V3(0.98, 0.67, 2.48) };
  v.rollFactor = 0.04;
  return v.finish();
}

// ═════════════════════════════ 2. JEEP ═════════════════════════════
function buildJeep(o: VehicleOptions): Vehicle {
  const v = new Vehicle('jeep', { length: 4.34, width: 1.88, height: 1.98, wheelbase: 2.55, wheelRadius: 0.43 }, o.paint ?? '#3f5a3a');
  const { P, G, T, HL, TL } = v.kit;
  const body: Section[] = [
    { z: -2.15, w: 1.7, y0: 0.58, y1: 1.22 }, { z: -2.08, w: 1.84, y0: 0.52, y1: 1.28 },
    { z: 0.95, w: 1.88, y0: 0.52, y1: 1.28 }, { z: 1.25, w: 1.88, y0: 0.52, y1: 1.2 },
    { z: 2.05, w: 1.84, y0: 0.54, y1: 1.14 }, { z: 2.17, w: 1.74, y0: 0.58, y1: 1.08 },
  ].map((s) => ({ ...s, n: 5 }));
  P.loft(body, undefined, 28);

  // cabin: roof, pillars, glass
  P.box(0, 1.93, -0.725, 1.78, 0.08, 2.45);
  P.slanted(0, 1.28, 0.95, 1.9, 0.45, 1.8, 0.06);                         // windscreen frame
  G.slanted(0, 1.3, 0.93, 1.88, 0.47, 1.62, 0.02, 0.02);                  // windscreen glass
  G.box(0, 1.6, -1.97, 1.6, 0.5, 0.02);                                    // rear glass
  for (const s of [-1, 1]) {
    P.box(s * 0.86, 1.59, 0.7, 0.08, 0.8, 0.08, undefined, Math.atan2(-0.5, 0.62));  // A pillar
    P.box(s * 0.88, 1.6, -0.42, 0.08, 0.62, 0.1);                          // B pillar
    P.box(s * 0.86, 1.6, -1.93, 0.08, 0.62, 0.08);                         // rear pillar
    G.box(s * 0.885, 1.6, 0.065, 0.02, 0.5, 0.87);                         // front side window
    G.box(s * 0.885, 1.6, -1.185, 0.02, 0.5, 1.4);                         // rear side window
    // fender flares, steps, mirrors
    for (const z of [1.35, -1.2]) T.box(s * 0.975, 0.95, z, 0.16, 0.07, 0.98, '#121212');
    T.box(s * 0.98, 0.42, 0.1, 0.2, 0.05, 2.0, '#1a1a1a');
    T.box(s * 0.98, 1.38, 0.78, 0.18, 0.14, 0.05, '#111');
    T.box(s * 0.92, 1.35, 0.8, 0.12, 0.03, 0.03, '#111');
    HL.cyl(s * 0.62, 0.9, 2.19, 0.13, 0.13, 0.06, 'z', undefined, 16);     // headlights
    T.cyl(s * 0.62, 0.9, 2.17, 0.15, 0.15, 0.04, 'z', '#bfbfbf', 16);      // chrome bezels
    T.box(s * 0.82, 0.9, 2.18, 0.1, 0.1, 0.04, '#e0a020');                  // indicators
    TL.box(s * 0.8, 1.05, -2.12, 0.12, 0.34, 0.05);                         // tail lights
    // bull bar posts
    T.tube(V3(s * 0.55, 0.45, 2.3), V3(s * 0.55, 1.0, 2.3), 0.03, '#b9bcc0');
    // roof rails
    T.box(s * 0.8, 2.01, -0.7, 0.03, 0.03, 2.3, '#222');
  }
  T.box(0, 0.88, 2.19, 1.0, 0.42, 0.04, '#0e0e0e');                         // grille
  for (let k = -3; k <= 3; k++) T.box(k * 0.14, 0.88, 2.215, 0.03, 0.36, 0.015, '#9a9ea3');
  T.box(0, 0.52, 2.14, 1.92, 0.2, 0.3, '#151515');                           // bumpers
  T.box(0, 0.52, -2.14, 1.92, 0.2, 0.26, '#151515');
  T.cyl(-0.85, 0.32, -2.18, 0.045, 0.05, 0.16, 'z', '#8f9398', 10);          // exhaust pipe
  T.tube(V3(-0.55, 0.62, 2.32), V3(0.55, 0.62, 2.32), 0.035, '#b9bcc0');     // bull bar
  T.tube(V3(-0.55, 1.0, 2.3), V3(0.55, 1.0, 2.3), 0.035, '#b9bcc0');
  for (let k = 0; k < 5; k++) T.box(0, 2.0, -1.8 + k * 0.5, 1.6, 0.03, 0.03, '#222'); // roof rack bars
  T.box(0, 0.5, -2.12, 0.46, 0.12, 0.02, '#f2f2ee');
  v.addSpare(0, 1.0, -2.3, 0.4, 0.28, Math.PI / 2);                           // rear spare

  const half = 0.94;
  for (const d of [{ z: 1.35, steer: true }, { z: -1.2, steer: false }]) {
    for (const s of [-1, 1]) {
      v.addWheel({ x: s * (half + 0.04 - 0.15), z: d.z, R: 0.43, W: 0.3, style: 'steel', steer: d.steer, maxSteer: 0.5 });
      archDisc(T, s, half, 0.43, d.z, 1.12);
    }
  }
  v.anchors = { driver: V3(0.4, 0.9, 0.1), passengers: [V3(-0.4, 0.9, 0.1), V3(0.4, 0.9, -1.0), V3(-0.4, 0.9, -1.0)], exits: [V3(1.6, 0, 0), V3(-1.6, 0, 0)], headlights: [V3(0.62, 0.9, 2.25), V3(-0.62, 0.9, 2.25)], exhausts: [V3(-0.85, 0.32, -2.24)] };
  v.collider = { center: V3(0, 1.0, 0), half: V3(0.97, 1.0, 2.2) };
  v.rollFactor = 0.07;
  return v.finish();
}

// ═════════════════════════════ 3. TRUCK ═════════════════════════════
function buildTruck(o: VehicleOptions): Vehicle {
  const variant = o.variant ?? 'box';
  const cargoCol = o.secondary ?? '#e9e9e4';
  const v = new Vehicle('truck', { length: 8.7, width: 2.5, height: 3.6, wheelbase: 5.0, wheelRadius: 0.52 }, o.paint ?? '#1f5fa8');
  const { P, G, T, HL, TL } = v.kit;

  // cab-over cab
  const cab: Section[] = [
    { z: 2.05, w: 2.4, y0: 1.15, y1: 3.05 }, { z: 2.6, w: 2.45, y0: 1.1, y1: 3.1 },
    { z: 3.7, w: 2.48, y0: 1.0, y1: 3.1 }, { z: 4.1, w: 2.46, y0: 0.95, y1: 2.85 },
    { z: 4.3, w: 2.4, y0: 0.95, y1: 2.3 },
  ].map((s) => ({ ...s, n: 5 }));
  P.loft(cab, undefined, 28);
  P.box(0, 3.2, 3.1, 2.3, 0.14, 2.0);                                         // roof fairing
  G.slanted(0, 2.3, 4.3, 2.85, 4.1, 2.1, 0.03, 0.02);                         // windscreen
  T.box(0, 1.45, 4.31, 2.0, 0.9, 0.05, '#0f0f0f');                            // grille
  for (let k = 0; k < 6; k++) T.box(0, 1.1 + k * 0.16, 4.335, 1.9, 0.03, 0.02, '#8f9398');
  T.box(0, 0.75, 4.22, 2.5, 0.3, 0.38, '#1a1a1a');                            // bumper
  T.box(0, 0.5, 4.2, 1.2, 0.08, 0.3, '#222');                                 // step
  T.box(0, 0.5, -4.3, 1.6, 0.2, 0.2, '#444');                                  // underrun bar
  T.cyl(1.4, 2.25, 1.85, 0.07, 0.07, 1.5, 'y', '#bfc3c7');                    // exhaust stack
  for (const s of [-1, 1]) {
    G.box(s * 1.245, 2.55, 3.35, 0.03, 0.72, 0.95);                           // door window
    T.box(s * 1.25, 1.9, 3.35, 0.02, 0.012, 1.1, '#0a0a0a');                  // door seam
    T.box(s * 1.45, 2.45, 4.05, 0.08, 0.55, 0.22, '#111');                    // mirror
    T.tube(V3(s * 1.28, 2.6, 4.0), V3(s * 1.45, 2.6, 4.0), 0.02, '#222');
    HL.box(s * 0.95, 1.2, 4.32, 0.3, 0.2, 0.06);
    T.cyl(s * 1.05, 0.85, 0.6, 0.34, 0.34, 1.0, 'x', '#b9bcc0', 14);          // fuel tanks
    T.box(s * 0.55, 0.82, -0.1, 0.16, 0.28, 8.2, '#161616');                   // chassis rails
    T.box(s * 0.94, 1.12, -3.0, 0.4, 0.05, 2.6, '#181818');                    // mudguards
    T.box(s * 1.0, 0.5, -4.0, 0.02, 0.4, 0.5, '#111');                         // mud flaps
    TL.box(s * 1.0, 1.2, -4.28, 0.2, 0.2, 0.06);
  }
  for (const z of [-3.6, -1.5, 0.5, 2.4]) T.box(0, 0.82, z, 1.1, 0.14, 0.2, '#161616'); // cross-members
  T.box(0, 0.5, 2.4, 1.0, 0.1, 0.1, '#0a0a0a');                               // front axle shadow

  // cargo
  if (variant === 'tanker') {
    T.cyl(0, 2.15, -1.2, 1.1, 1.1, 6.2, 'z', o.secondary ?? '#cfd3d6', 24);
    for (const z of [-3.4, -1.2, 1.0]) T.cyl(0, 2.15, z, 1.13, 1.13, 0.1, 'z', '#8b9096', 24);
    T.box(0, 3.33, -1.2, 0.5, 0.12, 0.5, '#6f7378');
    T.box(0, 0.98, -1.2, 1.2, 0.12, 6.4, '#1a1a1a');
  } else if (variant === 'flatbed') {
    T.box(0, 1.2, -1.15, 2.5, 0.16, 6.3, '#5b4a35');
    for (const s of [-1, 1]) T.box(s * 1.22, 1.6, -1.15, 0.06, 0.6, 6.3, cargoCol);
    T.box(0, 1.6, -4.28, 2.5, 0.6, 0.06, cargoCol);
    for (let i = 0; i < 6; i++) for (let j = 0; j < 2; j++) T.box(-0.55 + j * 1.1, 1.62 + (i % 2) * 0.01, -3.7 + i * 0.95, 0.9, 0.5, 0.7, i % 2 ? '#d8c9a3' : '#cdbb91', 0, (i * 0.2) % 0.3);
  } else {
    T.box(0, 2.2, -1.15, 2.5, 2.2, 6.3, cargoCol);
    for (let i = 0; i < 8; i++) for (const s of [-1, 1]) T.box(s * 1.26, 2.2, -4.0 + i * 0.85, 0.04, 2.2, 0.07, '#b9b9b3');
    T.box(0, 3.33, -1.15, 2.4, 0.06, 6.2, '#cfcfca');
    T.box(0, 2.2, -4.31, 0.03, 2.1, 0.03, '#999');                              // rear door seam
    T.box(0, 1.15, -1.15, 2.4, 0.12, 6.3, '#181818');
  }

  // wheels (front steer + tandem dual rear)
  v.addWheel({ x: 1.11, z: 2.9, R: 0.52, W: 0.32, style: 'steel', steer: true, maxSteer: 0.5 });
  v.addWheel({ x: -1.11, z: 2.9, R: 0.52, W: 0.32, style: 'steel', steer: true, maxSteer: 0.5 });
  for (const z of [-2.1, -3.4]) for (const s of [-1, 1]) v.addWheel({ x: s * 0.94, z, R: 0.52, W: 0.3, style: 'steel', dual: 0.34 });

  v.anchors = { driver: V3(0.5, 1.9, 3.3), passengers: [V3(-0.5, 1.9, 3.3)], exits: [V3(1.9, 0, 3.3), V3(-1.9, 0, 3.3)], headlights: [V3(0.95, 1.2, 4.4), V3(-0.95, 1.2, 4.4)], exhausts: [V3(1.4, 3.02, 1.85)] };
  v.collider = { center: V3(0, 1.8, -0.1), half: V3(1.26, 1.8, 4.35) };
  v.rollFactor = 0.08;
  return v.finish();
}

// ═════════════════════════════ 4. BUS ═════════════════════════════
function buildBus(o: VehicleOptions): Vehicle {
  const coach = (o.variant ?? 'danfo') === 'coach';
  const v = coach
    ? new Vehicle('bus', { length: 10.8, width: 2.55, height: 3.35, wheelbase: 7.1, wheelRadius: 0.52 }, o.paint ?? '#f4f4f0')
    : new Vehicle('bus', { length: 5.6, width: 2.0, height: 2.65, wheelbase: 3.1, wheelRadius: 0.38 }, o.paint ?? '#f2b705');
  const { P, G, T, HL, TL } = v.kit;
  const stripe = o.secondary ?? (coach ? '#1d4e89' : '#141414');

  if (!coach) {
    // ── Danfo minibus ──
    const body: Section[] = [
      { z: -2.8, w: 1.84, y0: 0.46, y1: 2.36 }, { z: -2.7, w: 1.96, y0: 0.4, y1: 2.58 },
      { z: 0.8, w: 2.0, y0: 0.38, y1: 2.62 }, { z: 1.7, w: 2.0, y0: 0.38, y1: 2.5 },
      { z: 2.15, w: 1.98, y0: 0.4, y1: 1.65 }, { z: 2.55, w: 1.94, y0: 0.42, y1: 1.4 },
      { z: 2.8, w: 1.86, y0: 0.46, y1: 1.25 },
    ].map((s) => ({ ...s, n: 6 }));
    P.loft(body, undefined, 28);
    G.slanted(0, 1.65, 2.15, 2.5, 1.7, 1.8, 0.03, 0.02);                      // windscreen
    G.box(0, 1.75, -2.82, 1.5, 0.7, 0.02);                                     // rear window
    for (const s of [-1, 1]) {
      for (const zc of [-2.1, -1.15, -0.2, 0.75, 1.45]) G.box(s * 1.005, 1.75, zc, 0.02, 0.62, zc > 1 ? 0.55 : 0.86);
      T.box(s * 1.006, 1.15, -0.2, 0.012, 0.28, 5.1, stripe);                  // livery stripe
      T.box(s * 1.006, 0.62, -0.2, 0.012, 0.05, 5.4, '#0d0d0d');
      T.box(s * 1.07, 1.7, 2.1, 0.1, 0.4, 0.22, '#111');                       // mirrors
      HL.cyl(s * 0.7, 0.95, 2.82, 0.12, 0.12, 0.05, 'z', undefined, 16);
      TL.box(s * 0.85, 1.0, -2.83, 0.12, 0.35, 0.05);
      T.box(s * 1.006, 1.2, 0.82, 0.012, 1.5, 0.03, '#222');                   // sliding door seams
      T.box(s * 1.006, 1.2, -0.15, 0.012, 1.5, 0.03, '#222');
    }
    T.box(0, 0.75, 2.82, 0.9, 0.35, 0.04, '#0e0e0e');                           // grille
    T.box(0, 0.5, 2.8, 2.05, 0.22, 0.3, '#1a1a1a');                             // bumpers
    T.box(0, 0.5, -2.8, 2.05, 0.22, 0.3, '#1a1a1a');
    T.box(0, 0.62, -2.84, 0.5, 0.12, 0.02, '#f2f2ee');                          // plate
    T.cyl(0.85, 0.34, -2.86, 0.05, 0.055, 0.16, 'z', '#8f9398', 10);           // exhaust pipe
    for (const s of [-1, 1]) T.box(s * 0.7, 2.7, -0.2, 0.03, 0.04, 4.8, '#222'); // roof rack
    for (let k = 0; k < 6; k++) T.box(0, 2.7, -2.4 + k * 0.9, 1.4, 0.03, 0.03, '#222');
    T.box(0, 2.67, -2.7, 1.9, 0.03, 0.03, '#222');
    const half = 1.0;
    for (const d of [{ z: 1.65, steer: true }, { z: -1.45, steer: false }]) {
      for (const s of [-1, 1]) {
        v.addWheel({ x: s * (half + 0.04 - 0.125), z: d.z, R: 0.38, W: 0.25, style: 'steel', steer: d.steer, maxSteer: 0.5 });
        archDisc(T, s, half, 0.38, d.z, 1.18);
      }
    }
    v.anchors = { driver: V3(0.5, 1.0, 1.4), passengers: [V3(-0.5, 1.0, 1.4), V3(0.5, 1.0, 0.2), V3(-0.5, 1.0, 0.2), V3(0.5, 1.0, -1.0), V3(-0.5, 1.0, -1.0), V3(0.5, 1.0, -2.0), V3(-0.5, 1.0, -2.0)], exits: [V3(-1.6, 0, 0.2), V3(1.6, 0, 1.4)], headlights: [V3(0.7, 0.95, 2.9), V3(-0.7, 0.95, 2.9)], exhausts: [V3(0.85, 0.34, -2.9)] };
    v.collider = { center: V3(0, 1.4, 0), half: V3(1.02, 1.4, 2.82) };
  } else {
    // ── City coach ──
    const body: Section[] = [
      { z: -5.4, w: 2.4, y0: 0.55, y1: 3.2 }, { z: -5.3, w: 2.55, y0: 0.5, y1: 3.35 },
      { z: 5.1, w: 2.55, y0: 0.5, y1: 3.35 }, { z: 5.4, w: 2.5, y0: 0.55, y1: 3.05 },
    ].map((s) => ({ ...s, n: 8 }));
    P.loft(body, undefined, 28);
    G.slanted(0, 1.2, 5.38, 3.0, 5.4, 2.3, 0.03, 0.02);
    G.box(0, 2.3, -5.42, 2.0, 1.0, 0.02);
    for (const s of [-1, 1]) {
      for (let k = 0; k < 8; k++) if (!(s < 0 && (k === 6))) G.box(s * 1.285, 2.3, -4.4 + k * 1.17, 0.02, 1.1, 1.05);
      T.box(s * 1.286, 1.0, 0, 0.012, 0.35, 10.2, stripe);                         // livery
      T.box(s * 1.286, 1.55, 0, 0.012, 0.06, 10.2, '#9aa0a6');
      HL.box(s * 0.85, 0.8, 5.4, 0.4, 0.2, 0.05);
      TL.box(s * 0.95, 0.9, -5.4, 0.2, 0.5, 0.05);
      T.box(s * 1.37, 2.6, 5.0, 0.1, 0.6, 0.25, '#111');
    }
    G.box(-1.285, 1.7, 3.8, 0.02, 2.0, 1.25);                                      // door glass (kerb side)
    T.box(-1.287, 1.7, 3.8, 0.012, 2.05, 0.05, '#222'); T.box(-1.287, 1.7, 3.2, 0.012, 2.05, 0.04, '#222'); T.box(-1.287, 1.7, 4.4, 0.012, 2.05, 0.04, '#222');
    T.box(0, 3.1, 5.41, 1.6, 0.24, 0.03, '#e89020');                               // destination board
    T.box(0, 0.55, 5.4, 2.55, 0.24, 0.3, '#1a1a1a');
    T.box(0, 0.55, -5.4, 2.55, 0.24, 0.3, '#1a1a1a');
    T.box(0, 0.68, -5.44, 0.5, 0.12, 0.02, '#f2f2ee');
    T.cyl(-1.0, 0.42, -5.46, 0.06, 0.065, 0.18, 'z', '#8f9398', 10);          // exhaust pipe
    T.box(0, 3.45, -1.0, 1.6, 0.25, 2.8, '#c9ccd0');                                // roof AC unit
    T.box(0, 3.45, 2.5, 1.4, 0.2, 1.6, '#c9ccd0');
    const half = 1.275;
    for (const d of [{ z: 3.7, steer: true }, { z: -3.4, steer: false }]) {
      for (const s of [-1, 1]) {
        v.addWheel({ x: s * (half + 0.04 - 0.15), z: d.z, R: 0.52, W: 0.3, style: 'steel', steer: d.steer, maxSteer: 0.45 });
        archDisc(T, s, half, 0.52, d.z, 1.14);
      }
    }
    v.anchors = { driver: V3(0.6, 1.35, 4.4), passengers: [V3(-0.5, 1.2, 1.0), V3(0.5, 1.2, 1.0), V3(-0.5, 1.2, -1.0), V3(0.5, 1.2, -1.0), V3(-0.5, 1.2, -3.0), V3(0.5, 1.2, -3.0)], exits: [V3(-1.9, 0, 3.8)], headlights: [V3(0.85, 0.8, 5.5), V3(-0.85, 0.8, 5.5)], exhausts: [V3(-1.0, 0.42, -5.5)] };
    v.collider = { center: V3(0, 1.9, 0), half: V3(1.28, 1.9, 5.4) };
  }
  v.rollFactor = coach ? 0.06 : 0.08;
  return v.finish();
}

// ═════════════════════════════ 5. TRICYCLE (KEKE) ═════════════════════════════
function buildTricycle(o: VehicleOptions): Vehicle {
  const v = new Vehicle('tricycle', { length: 2.7, width: 1.25, height: 1.75, wheelbase: 1.65, wheelRadius: 0.27 }, o.paint ?? '#f4c20d');
  const { P, G, T, TL } = v.kit;
  // passenger tub: low side panels (open cab above the waistline, so the
  // bench/deck are visible like a real keke) rising to a rear back panel
  P.loft([
    { z: -1.18, w: 1.12, y0: 0.42, y1: 1.08, n: 3.4 }, { z: -0.9, w: 1.18, y0: 0.38, y1: 0.85, n: 3.4 },
    { z: 0.0, w: 1.18, y0: 0.38, y1: 0.82, n: 3.4 }, { z: 0.45, w: 1.08, y0: 0.4, y1: 0.82, n: 3.4 },
  ], undefined, 22);
  // nose / front apron: steeper shield rising to the handlebar
  P.loft([
    { z: 0.45, w: 0.72, y0: 0.38, y1: 0.95, n: 3.2 }, { z: 0.85, w: 0.6, y0: 0.4, y1: 1.02, n: 3.2 },
    { z: 1.18, w: 0.48, y0: 0.42, y1: 0.88, n: 3.2 },
  ], undefined, 20);
  // floor pan visible between the seats
  T.box(0, 0.34, -0.2, 1.05, 0.08, 1.9, '#242424');
  // canopy: main panel + sloped front visor (not one flat slab)
  P.box(0, 1.75, -0.32, 1.28, 0.06, 1.85);
  P.box(0, 1.7, 0.82, 1.24, 0.05, 0.5, undefined, 0.18);
  G.slanted(0, 1.02, 0.78, 1.7, 0.72, 1.02, 0.02, 0.02);                          // windscreen
  T.tube(V3(0.52, 0.95, 0.8), V3(0.52, 1.72, 0.72), 0.022, '#1a1a1a');
  T.tube(V3(-0.52, 0.95, 0.8), V3(-0.52, 1.72, 0.72), 0.022, '#1a1a1a');
  for (const s of [-1, 1]) {
    T.tube(V3(s * 0.58, 1.05, -1.08), V3(s * 0.58, 1.74, -1.08), 0.022, '#1a1a1a');
    T.tube(V3(s * 0.6, 0.85, 0.35), V3(s * 0.6, 1.74, 0.35), 0.022, '#1a1a1a');
    T.tube(V3(s * 0.62, 0.98, 0.0), V3(s * 0.62, 0.98, -1.0), 0.015, '#222');      // side safety rails
    P.box(s * 0.6, 0.62, -0.65, 0.24, 0.05, 0.82, undefined, 0.1);                  // rear mudguards
    TL.box(s * 0.5, 0.7, -1.17, 0.1, 0.14, 0.04);
  }
  T.box(0, 0.78, 0.38, 0.55, 0.12, 0.45, '#2b2b2b');                                 // driver saddle
  T.box(0, 0.98, 0.14, 0.55, 0.34, 0.08, '#2b2b2b');                                 // driver backrest
  T.box(0, 0.8, -0.7, 1.0, 0.14, 0.62, '#2b2b2b');                                   // passenger bench
  T.box(0, 1.02, -1.02, 1.0, 0.42, 0.1, '#2b2b2b');                                  // bench backrest
  T.box(0, 0.32, -1.18, 0.9, 0.12, 0.12, '#1a1a1a');                                 // bumper
  T.cyl(0.45, 0.3, -1.24, 0.04, 0.045, 0.14, 'z', '#8f9398', 10);                    // exhaust pipe
  T.box(0, 0.92, -1.26, 0.35, 0.1, 0.02, '#f2f2ee');                                 // plate

  // rear wheels
  for (const s of [-1, 1]) v.addWheel({ x: s * 0.55, z: -0.65, R: 0.27, W: 0.15, style: 'steel' });

  // steering assembly (front wheel + fork + bars + headlight + fender)
  const sp = new Part(), st = new Part(), sh = new Part();
  st.tube(V3(0, 0.16, 1.0), V3(0.0, 0.95, 0.9), 0.025, '#2a2a2a');                 // fork
  st.tube(V3(-0.36, 1.0, 0.82), V3(0.36, 1.0, 0.82), 0.02, '#111');                // handlebar
  st.cyl(0.4, 1.0, 0.82, 0.03, 0.03, 0.12, 'x', '#111');
  st.cyl(-0.4, 1.0, 0.82, 0.03, 0.03, 0.12, 'x', '#111');
  sp.box(0, 0.5, 1.0, 0.2, 0.04, 0.5, undefined, 0.15);                              // front fender
  sh.sphere(0, 0.9, 1.16, 0.11, 0.11, 0.055);                                        // headlight
  const grp = v.addSteerAssembly(V3(0, 0, 1.0), 0.6, [[sp, v.paint], [st, shared().trim], [sh, v.headMat]]);
  v.addSpinner({ x: 0, z: 0, R: 0.27, W: 0.14, style: 'steel' }, grp);

  v.anchors = { driver: V3(0, 0.7, 0.35), passengers: [V3(-0.3, 0.68, -0.7), V3(0, 0.68, -0.7), V3(0.3, 0.68, -0.7)], exits: [V3(1.3, 0, 0), V3(-1.3, 0, 0)], headlights: [V3(0, 0.98, 1.15)], exhausts: [V3(0.45, 0.3, -1.28)] };
  v.collider = { center: V3(0, 0.9, -0.1), half: V3(0.65, 0.9, 1.35) };
  v.rollFactor = 0.1;
  return v.finish();
}

// ═════════════════════════════ 6. MOTORCYCLE ═════════════════════════════
function buildMotorcycle(o: VehicleOptions): Vehicle {
  const sport = (o.variant ?? 'okada') === 'sport';
  const v = new Vehicle('motorcycle', { length: 2.05, width: 0.8, height: 1.15, wheelbase: 1.3, wheelRadius: 0.32 }, o.paint ?? (sport ? '#d11a2a' : '#1a1a1a'), true);
  const { P, G, T, TL } = v.kit;
  const mid = (a: number, b: number) => (a + b) / 2;

  // tank, seat, tail
  P.sphere(0, 0.93, 0.2, 0.17, 0.14, 0.3);
  if (sport) {
    P.sphere(0, 0.88, -0.62, 0.13, 0.12, 0.38);                                     // tail cowl
    P.sphere(0, 0.98, 0.52, 0.2, 0.2, 0.28);                                        // fairing
    G.slanted(0, 1.0, 0.62, 1.25, 0.5, 0.26, 0.015, 0.02);                          // screen
    T.box(0, 0.88, -0.1, 0.2, 0.08, 0.5, '#161616');                                // rider seat
  } else {
    T.box(0, 0.86, -0.35, 0.22, 0.1, 0.8, '#151515');                               // long okada seat
    P.box(0, 0.62, -0.88, 0.14, 0.03, 0.4, undefined, -0.12);                       // rear fender
    // rear carrier rack
    T.box(0, 0.78, -1.0, 0.36, 0.03, 0.5, '#2a2a2a');
    T.tube(V3(-0.18, 0.78, -0.76), V3(-0.18, 0.78, -1.26), 0.014, '#2a2a2a');
    T.tube(V3(0.18, 0.78, -0.76), V3(0.18, 0.78, -1.26), 0.014, '#2a2a2a');
    T.tube(V3(-0.18, 0.78, -1.26), V3(0.18, 0.78, -1.26), 0.014, '#2a2a2a');
  }
  TL.box(0, 0.8, sport ? -1.02 : -1.27, 0.12, 0.06, 0.04);

  // frame + engine + swingarm + exhaust
  T.tube(V3(0, 0.98, 0.45), V3(0, 0.74, -0.45), 0.03, '#202020');
  T.tube(V3(0, 0.95, 0.42), V3(0, 0.35, 0.2), 0.028, '#202020');
  T.tube(V3(0, 0.35, 0.2), V3(0, 0.38, -0.28), 0.028, '#202020');
  T.tube(V3(0, 0.74, -0.45), V3(0, 0.4, -0.28), 0.026, '#202020');
  T.box(0, 0.42, 0.05, 0.26, 0.3, 0.42, '#3b3b3b');                                 // crankcase
  T.cyl(0, 0.62, 0.2, 0.09, 0.09, 0.26, 'y', '#525252', 12, 0.9);                   // cylinder (tilted)
  T.box(0, 0.5, 0.2, 0.14, 0.04, 0.02, '#9aa');
  for (const s of [-1, 1]) {
    T.tube(V3(s * 0.08, 0.4, -0.22), V3(s * 0.08, 0.32, -0.65), 0.022, '#2a2a2a');  // swingarm
    T.box(s * 0.2, 0.35, -0.02, 0.04, 0.03, 0.14, '#222');                           // foot pegs
    T.tube(V3(s * 0.2, 0.32, 0.05), V3(s * 0.12, 0.3, 0.2), 0.012, '#222');
    T.tube(V3(s * 0.1, 0.65, -0.5), V3(s * 0.1, 0.35, -0.6), 0.012, '#333');         // rear shock
  }
  T.tube(V3(0.15, 0.3, 0.12), V3(0.2, 0.36, -0.95), 0.045, '#c4c4c4');              // exhaust pipe
  T.cyl(0.2, 0.38, -1.0, 0.075, 0.075, 0.5, 'z', '#8f9398', 14);                    // muffler

  // rear wheel
  v.addWheel({ x: 0, z: -0.65, R: 0.32, W: 0.11, style: 'spoke' });

  // steering assembly: fork, bars, light, mirrors, front fender, front wheel
  const sp = new Part(), st = new Part(), sh = new Part();
  for (const s of [-1, 1]) {
    st.tube(V3(s * 0.085, 0.34, 0.66), V3(s * 0.08, 1.0, 0.5), 0.022, '#c4c4c4');   // fork legs
    st.tube(V3(s * 0.085, 0.62, 0.6), V3(s * 0.085, 0.4, 0.64), 0.03, '#2a2a2a');  // gaiters
    st.tube(V3(s * 0.36, 1.12, 0.48), V3(s * 0.4, 1.3, 0.4), 0.008, '#111');       // mirror stems
    st.box(s * 0.4, 1.32, 0.4, 0.1, 0.06, 0.02, '#111');
    st.cyl(s * 0.38, 1.1, 0.48, 0.017, 0.017, 0.12, 'x', '#111');                    // grips
  }
  st.tube(V3(-0.36, 1.1, 0.48), V3(0.36, 1.1, 0.48), 0.014, '#111');               // handlebar
  st.box(0, 1.12, 0.45, 0.1, 0.07, 0.08, '#222');                                    // gauge
  sp.box(0, 0.7, 0.66, 0.12, 0.025, 0.46, undefined, 0.1);                           // front fender
  sh.sphere(0, 1.0, 0.6, 0.11, 0.11, 0.09);                                          // headlight
  st.cyl(0, 1.0, 0.56, 0.12, 0.12, 0.05, 'z', '#2a2a2a', 14);
  const fork = v.addSteerAssembly(V3(0, 0, 0.62), 0.55, [[sp, v.paint], [st, shared().trim], [sh, v.headMat]]);
  v.addSpinner({ x: 0, z: 0.03, R: 0.32, W: 0.1, style: 'spoke' }, fork);

  v.anchors = {
    driver: V3(0, 0.9, -0.25),
    passengers: [V3(0, 0.92, -0.72)],
    exits: [V3(0.9, 0, -0.2), V3(-0.9, 0, -0.2)],
    headlights: [V3(0, 1.0, 0.7)],
    exhausts: [V3(0.2, 0.38, -1.27)],
  };
  void mid;
  v.collider = { center: V3(0, 0.6, 0), half: V3(0.4, 0.6, 1.0) };
  return v.finish();
}

// ───────────────────────────── Factory ─────────────────────────────
export function createVehicle(kind: VehicleKind, opts: VehicleOptions = {}): Vehicle {
  const vehicle = ((): Vehicle => {
    switch (kind) {
      case 'sports': return buildSports(opts);
      case 'jeep': return buildJeep(opts);
      case 'truck': return buildTruck(opts);
      case 'bus': return buildBus(opts);
      case 'tricycle': return buildTricycle(opts);
      case 'motorcycle': return buildMotorcycle(opts);
    }
  })();
  if (opts.plate) {
    vehicle.plateText = opts.plate;
    const texture = createPlateTexture(opts.plate);
    if (texture) {
      const material = new THREE.MeshLambertMaterial({ map: texture });
      vehicle.object.traverse((object) => {
        if (object.name.startsWith('license-plate')) {
          (object as THREE.Mesh).material = material;
        }
      });
    }
  }
  return vehicle;
}

/** Sensible Nigerian defaults if you just want one call per vehicle type. */
export const VEHICLE_PRESETS: Record<string, { kind: VehicleKind; opts: VehicleOptions }> = {
  sportsCar: { kind: 'sports', opts: { paint: '#c8102e' } },
  jeep: { kind: 'jeep', opts: { paint: '#3f5a3a' } },
  truck: { kind: 'truck', opts: { paint: '#1f5fa8', variant: 'box' } },
  danfo: { kind: 'bus', opts: { paint: '#f2b705', variant: 'danfo' } },
  cityBus: { kind: 'bus', opts: { paint: '#f4f4f0', secondary: '#1d4e89', variant: 'coach' } },
  keke: { kind: 'tricycle', opts: { paint: '#f4c20d' } },
  okada: { kind: 'motorcycle', opts: { paint: '#1a1a1a', variant: 'okada' } },
};
