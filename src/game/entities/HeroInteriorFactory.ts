/**
 * HeroInteriorFactory.ts  —  9ja Roam
 * ---------------------------------------------------------------------------
 * Hand-designed interiors for the named sites (hero buildings), built on demand
 * with the same pipeline as HouseInteriorFactory (merged batches, colliders,
 * light pool, portals). Each LEVEL is its own small interior — lifts/stairs just
 * swap levels, exactly like a GTA elevator, so nothing big is ever kept in memory.
 *
 *   kind          what it is                                         good for
 *   ------------  -------------------------------------------------  ---------------------------
 *   'hotel'       double-height lobby, reception, lounge, chandelier, Cacid Hotels, Royal Park
 *                 restaurant + buffet + kitchen, lift lobby
 *   'hotelFloor'  corridor with 8 guest rooms (bed, TV, desk, wardrobe, guest floors (floor n)
 *                 en-suite bathroom), lift lobby, window at the end
 *   'rooftop'     open-air sky bar, parapet, bar, fire pit lounge,   hotel roof (top level)
 *                 string lights, night skyline
 *   'lounge'      club: LED dance floor, DJ stage + booth, bar,      Coolio Resto Lounge
 *                 booths, mirror ball, moving light beams
 *   'restaurant'  buka / canteen: food counter, menu board, fridges, Mama Put, any 'resto'
 *                 tables, fans, TV
 *
 * Every level is a WalkableInterior → works with InteriorSystem / InteriorWalker.
 * Extras: `anchors` (where to put NPCs: clerk, bartender, dj, waiter, guest…),
 *         `portals` (lift up/down, exit), `label`.
 *
 * USAGE
 *   const resolver = makeHotelResolver({ name: 'CACID HOTELS', floors: 4 });
 *   const interiors = new InteriorSystem(scene, factory.entrances, {
 *     getPlayer, setPlayer, setCityVisible,
 *     levels: (target) => resolver(target),                 // lifts work automatically
 *   });
 *   // when the player is at the hotel's door (instead of a house):
 *   interiors.enterBuilt(resolver('hotel:lobby')!, door);
 *
 *   // other sites:
 *   interiors.enterBuilt(new HeroInterior('lounge',     { name: 'COOLIO RESTO LOUNGE' }), door);
 *   interiors.enterBuilt(new HeroInterior('restaurant', { name: 'MAMA PUT' }), door);
 */
import * as THREE from 'three';
import {
  Batch, assets, C, hash32, mulberry32,
  type Colr, type InteriorBounds, type InteriorCollider, type RoomInfo, type RoomType, type WalkableInterior, type Portal, type WallPanel,
} from './HouseInteriorFactory.ts';

export type HeroKind = 'hotel' | 'hotelFloor' | 'rooftop' | 'lounge' | 'restaurant';
export interface HeroOptions {
  /** Sign text: 'CACID HOTELS', 'COOLIO RESTO LOUNGE'… */
  name?: string;
  /** Changes colours/layout details deterministically */
  seed?: string | number;
  /** hotelFloor: which floor (1..) */
  floor?: number;
  /** Number of guest floors in the hotel (rooftop is above the last one) */
  floors?: number;
  /** Brand accent colour (hex) */
  accent?: string;
  /** restaurant: menu lines like "Jollof Rice & Chicken  ₦2,500" */
  menu?: string[];
}
export interface Anchor { x: number; y: number; z: number; heading: number }

const TAU = Math.PI * 2;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const WOOD_D = '#4a3020', WOOD_M = '#7a5236', WOOD_L = '#b0825a';
const GOLD = '#d4a93a', STEEL = '#c9ccd0', CEIL = '#f3efe6';

interface Op { pos: number; w: number; h: number; y0: number; kind: 'door' | 'arch' | 'window' | 'glass' }
interface Lamp { pos: THREE.Vector3; color: THREE.Color }
interface Leaf { pivot: THREE.Group; x: number; z: number; target: number; cur: number; sign: number }

const DEFAULT_MENU = [
  'Jollof Rice & Chicken   ₦2,500', 'Fried Rice & Plantain   ₦2,500', 'Pounded Yam & Egusi   ₦3,000',
  'Amala & Ewedu   ₦1,800', 'Pepper Soup   ₦2,000', 'Suya (Beef)   ₦1,500', 'Zobo / Chapman   ₦800',
];

// ═════════════════════════════ HERO INTERIOR ═════════════════════════════
export class HeroInterior implements WalkableInterior {
  readonly group = new THREE.Group();
  readonly kind: HeroKind;
  readonly label: string;
  readonly W: number; readonly D: number; readonly H: number;
  spawn: Anchor = { x: 0, y: 0, z: 1.5, heading: 0 };
  exit = { x: 0, y: 0, z: 0.6, radius: 1.4 };
  portals: Portal[] = [];
  /** NPC / prop placement points by role */
  anchors: Record<string, Anchor[]> = {};
  readonly colliders: InteriorCollider[] = [];
  readonly wallPanels: WallPanel[] = [];
  readonly bounds: InteriorBounds;

  private B = { wall: new Batch(), furn: new Batch(), tile: new Batch(), wood: new Batch(), emis: new Batch(), day: new Batch(), glass: new Batch() };
  private pendingWalls: { batch: Batch; x0: number; x1: number; y0: number; y1: number; z0: number; z1: number; exterior: boolean }[] = [];
  private emisMat = new THREE.MeshBasicMaterial({ vertexColors: true });
  private dayMat = new THREE.MeshBasicMaterial({ vertexColors: true });
  private zones: RoomInfo[] = [];
  get rooms(): RoomInfo[] { return this.zones; }
  private surf: { x0: number; x1: number; z0: number; z1: number; y: number }[] = [];
  private lamps: Lamp[] = [];
  private fans: THREE.Object3D[] = [];
  private leaves: Leaf[] = [];
  private pool: THREE.PointLight[] = [];
  private anim: ((dt: number, t: number) => void)[] = [];
  private disposables: { dispose(): void }[] = [];
  private fanGeo: THREE.BufferGeometry | null = null;
  private rnd: () => number;
  private t = 0;
  private opts: HeroOptions;
  private ambient = 0.6;

  constructor(kind: HeroKind, opts: HeroOptions = {}) {
    this.kind = kind;
    this.opts = opts;
    this.label = opts.name ?? kind.toUpperCase();
    this.rnd = mulberry32(hash32(`${kind}:${opts.seed ?? opts.name ?? 'x'}:${opts.floor ?? 0}`));
    const dims: Record<HeroKind, [number, number, number]> = {
      hotel: [18, 20, 4.4], hotelFloor: [14, 20, 3.0], rooftop: [18, 14, 6.0], lounge: [16, 18, 3.8], restaurant: [14, 14, 3.2],
    };
    [this.W, this.D, this.H] = dims[kind];
    this.bounds = { x0: -0.25, x1: this.W + 0.25, z0: -0.25, z1: this.D + 0.25, maxY: this.H };
    switch (kind) {
      case 'hotel': this.buildHotel(); break;
      case 'hotelFloor': this.buildHotelFloor(); break;
      case 'rooftop': this.buildRooftop(); break;
      case 'lounge': this.buildLounge(); break;
      default: this.buildRestaurant();
    }
    this.finalize();
  }

  // ───────────── WalkableInterior runtime ─────────────
  update(dt: number, p: THREE.Vector3): void {
    this.t += dt;
    for (const f of this.fans) f.rotation.y += dt * 6;
    for (const a of this.anim) a(dt, this.t);
    const k = Math.min(1, dt * 6);
    for (const l of this.leaves) {
      const near = Math.hypot(p.x - l.x, p.z - l.z) < 1.7;
      l.target = near ? l.sign * 1.45 : 0;
      l.cur += (l.target - l.cur) * k;
      l.pivot.rotation.y = l.cur;
    }
    const cand = this.lamps.map((l) => ({ l, d: Math.hypot(l.pos.x - p.x, l.pos.z - p.z) + Math.abs(l.pos.y - 2.6 - p.y) * 2 })).sort((a, b) => a.d - b.d).slice(0, this.pool.length);
    this.pool.forEach((pl, i) => {
      const c = cand[i];
      if (c) { pl.position.lerp(c.l.pos, Math.min(1, dt * 8)); pl.color.lerp(c.l.color, Math.min(1, dt * 6)); pl.intensity += (16 - pl.intensity) * k; }
      else pl.intensity += (0 - pl.intensity) * k;
    });
  }

  heightAt(x: number, z: number, curY: number): number | null {
    let best = -Infinity;
    for (const s of this.surf) {
      if (x < s.x0 || x > s.x1 || z < s.z0 || z > s.z1) continue;
      if (s.y <= curY + 0.45 && s.y > best) best = s.y;
    }
    return best === -Infinity ? null : best;
  }
  queryColliders(x: number, y: number, z: number, r: number): InteriorCollider[] {
    return this.colliders.filter((c) => !(x + r < c.x0 || x - r > c.x1 || z + r < c.z0 || z - r > c.z1 || y + 1.7 < c.y0 || y + 0.25 > c.y1));
  }
  roomAt(x: number, _y: number, z: number): RoomInfo | null {
    for (const r of this.zones) if (x >= r.x0 && x <= r.x1 && z >= r.z0 && z <= r.z1) return r;
    return null;
  }
  setDaylight(t: number): void { this.dayMat.color.copy(new THREE.Color('#0b1626')).lerp(new THREE.Color('#d9eeff'), clamp(t, 0, 1)); }
  setLightsOn(on: boolean): void { this.emisMat.color.setScalar(on ? 1 : 0.3); }
  dispose(): void {
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.geometry && m.geometry !== assets().boxGeo) m.geometry.dispose(); });
    this.emisMat.dispose(); this.dayMat.dispose();
    this.disposables.forEach((d) => d.dispose());
    this.pool.forEach((l) => l.dispose());
  }

  // ───────────── generic building helpers ─────────────
  private T(x: number, z: number, ry = 0, y = 0): void { for (const b of [this.B.furn, this.B.emis, this.B.glass]) b.tf(x, y, z, ry); }
  private U(): void { for (const b of [this.B.furn, this.B.emis, this.B.glass]) b.untf(); }
  private col(x: number, z: number, w: number, d: number, ry: number, h: number, y0 = 0): void {
    const sw = Math.abs(Math.sin(ry)) > 0.7;
    const hw = (sw ? d : w) / 2, hd = (sw ? w : d) / 2;
    this.colliders.push({ x0: x - hw, x1: x + hw, z0: z - hd, z1: z + hd, y0, y1: y0 + h });
  }
  private zone(type: RoomType, x0: number, z0: number, x1: number, z1: number): void {
    this.zones.push({ type, floor: 0, x0, x1, z0, z1, center: new THREE.Vector3((x0 + x1) / 2, 0, (z0 + z1) / 2) });
  }
  private anchor(role: string, x: number, z: number, heading: number, y = 0): void { (this.anchors[role] ??= []).push({ x, y, z, heading }); }
  private lamp(x: number, y: number, z: number, color: Colr = '#ffe6bd'): void { this.lamps.push({ pos: new THREE.Vector3(x, y, z), color: new THREE.Color(color) }); }
  private floorArea(x0: number, z0: number, x1: number, z1: number, kind: 'tile' | 'wood', tint: Colr, y = 0): void {
    (kind === 'tile' ? this.B.tile : this.B.wood).floorQuad(x0, z0, x1, z1, y, tint);
    this.surf.push({ x0, x1, z0, z1, y });
  }
  private ceiling(x0: number, z0: number, x1: number, z1: number, y = this.H, c: Colr = CEIL): void { this.B.wall.ceilingQuad(x0, z0, x1, z1, y, c); }

  /** Axis-aligned wall slab with openings. axis 'x': runs along x occupying z∈[p0,p1]; axis 'z': runs along z occupying x∈[p0,p1]. */
  private slab(axis: 'x' | 'z', p0: number, p1: number, s0: number, s1: number, color: Colr, ops: Op[] = [], h = this.H, solidDoors = false): void {
    const W = h > 0.05 ? new Batch() : this.B.wall, F = this.B.furn;
    const cp = (p0 + p1) / 2, t = p1 - p0;
    const box = (b: Batch, a: number, c: number, ya: number, yb: number, col: Colr, thick = t) => {
      if (c - a < 0.001 || yb - ya < 0.001) return;
      if (axis === 'x') b.box((a + c) / 2, (ya + yb) / 2, cp, c - a, yb - ya, thick, col); else b.box(cp, (ya + yb) / 2, (a + c) / 2, thick, yb - ya, c - a, col);
    };
    const sorted = [...ops].sort((a, b) => a.pos - b.pos);
    let cur = s0;
    for (const o of sorted) {
      const lo = Math.max(s0, o.pos - o.w / 2), hi = Math.min(s1, o.pos + o.w / 2);
      box(W, cur, lo, 0, h, color);
      if (o.y0 > 0.001) box(W, lo, hi, 0, o.y0, color);
      if (o.y0 + o.h < h - 0.001) box(W, lo, hi, o.y0 + o.h, h, color);
      const fr = '#f2eee4', yA = o.y0, yB = o.y0 + o.h;
      if (o.kind === 'window' || o.kind === 'glass') {
        box(o.kind === 'window' ? this.B.day : this.B.glass, lo + 0.04, hi - 0.04, yA + 0.04, yB - 0.04, '#ffffff', 0.03);
        box(F, lo, lo + 0.05, yA, yB, fr, t + 0.04); box(F, hi - 0.05, hi, yA, yB, fr, t + 0.04);
        box(F, lo, hi, yA, yA + 0.05, fr, t + 0.04); box(F, lo, hi, yB - 0.05, yB, fr, t + 0.04);
        if (hi - lo > 1.6) box(F, (lo + hi) / 2 - 0.02, (lo + hi) / 2 + 0.02, yA, yB, fr, t + 0.02);
      } else {
        box(F, lo, lo + 0.06, 0, yB, fr, t + 0.04); box(F, hi - 0.06, hi, 0, yB, fr, t + 0.04); box(F, lo, hi, yB - 0.06, yB, fr, t + 0.04);
      }
      cur = hi;
    }
    box(W, cur, s1, 0, h, color);
    if (h > 0.05 && W.idx.length > 0) {
      this.pendingWalls.push(
        axis === 'x'
          ? { batch: W, x0: s0, x1: s1, y0: 0, y1: h, z0: p0, z1: p1, exterior: solidDoors }
          : { batch: W, x0: p0, x1: p1, y0: 0, y1: h, z0: s0, z1: s1, exterior: solidDoors }
      );
    }
    // colliders: windows (and exterior shell doors) are solid; interior doors/arches leave a gap
    let cc = s0;
    const colBox = (a: number, c: number) => {
      if (c - a < 0.01) return;
      this.colliders.push(axis === 'x' ? { x0: a, x1: c, z0: p0, z1: p1, y0: 0, y1: h } : { x0: p0, x1: p1, z0: a, z1: c, y0: 0, y1: h });
    };
    const gapOps = solidDoors ? [] : sorted.filter((q) => q.kind === 'door' || q.kind === 'arch');
    for (const o of gapOps) {
      colBox(cc, Math.max(s0, o.pos - o.w / 2)); cc = Math.min(s1, o.pos + o.w / 2);
    }
    colBox(cc, s1);
  }

  /** Outer walls of a W×D room. ops by side: S (z=0), N (z=D), W (x=0), E (x=W) */
  private shell(color: Colr, ops: Partial<Record<'S' | 'N' | 'W' | 'E', Op[]>> = {}, h = this.H, t = 0.25): void {
    const { W, D } = this;
    this.slab('x', -t, 0, -t, W + t, color, ops.S ?? [], h, true);
    this.slab('x', D, D + t, -t, W + t, color, ops.N ?? [], h, true);
    this.slab('z', -t, 0, 0, D, color, ops.W ?? [], h, true);
    this.slab('z', W, W + t, 0, D, color, ops.E ?? [], h, true);
    // skirting
    const sk = '#f2efe7';
    this.B.wall.box(W / 2, 0.06, 0.01, W, 0.12, 0.02, sk); this.B.wall.box(W / 2, 0.06, D - 0.01, W, 0.12, 0.02, sk);
    this.B.wall.box(0.01, 0.06, D / 2, 0.02, 0.12, D, sk); this.B.wall.box(W - 0.01, 0.06, D / 2, 0.02, 0.12, D, sk);
  }

  private leaf(x: number, z: number, hingeZ: number, w: number, color: string, sign: number): void {
    const A = assets();
    const m = new THREE.Mesh(A.boxGeo, new THREE.MeshLambertMaterial({ color }));
    this.disposables.push(m.material as THREE.Material);
    m.scale.set(0.04, 2.0, w); m.position.set(0, 1.0, w / 2);
    const pivot = new THREE.Group(); pivot.add(m);
    pivot.position.set(x, 0, hingeZ);
    this.group.add(pivot);
    this.leaves.push({ pivot, x, z, target: 0, cur: 0, sign });
  }

  // ───────────── furniture ─────────────
  private sofa(x: number, z: number, ry: number, len: number, c: Colr): void {
    const F = this.B.furn; this.T(x, z, ry);
    const col = C(c), dark = col.clone().multiplyScalar(0.78), light = col.clone().lerp(new THREE.Color('#fff'), 0.2);
    F.box(0, 0.12, 0, len - 0.05, 0.1, 0.8, '#2b1f17'); F.box(0, 0.3, 0, len, 0.36, 0.88, col); F.box(0, 0.7, -0.35, len, 0.62, 0.2, dark);
    for (const s of [-1, 1]) F.box(s * (len / 2 - 0.1), 0.52, 0, 0.2, 0.62, 0.88, dark);
    const n = Math.max(1, Math.round((len - 0.4) / 0.62)), w = (len - 0.4) / n;
    for (let i = 0; i < n; i++) { const cx = -((len - 0.4) / 2) + w * (i + 0.5); F.box(cx, 0.52, 0.08, w - 0.03, 0.14, 0.62, light); F.box(cx, 0.8, -0.2, w - 0.03, 0.4, 0.16, light, -0.18); }
    this.U(); this.col(x, z, len, 0.9, ry, 0.95);
  }
  private table(x: number, z: number, w: number, d: number, h: number, top: Colr, legs: Colr, ry = 0): void {
    const F = this.B.furn; this.T(x, z, ry);
    F.box(0, h - 0.025, 0, w, 0.05, d, top);
    for (const a of [-1, 1]) for (const b of [-1, 1]) F.box(a * (w / 2 - 0.06), (h - 0.05) / 2, b * (d / 2 - 0.06), 0.06, h - 0.05, 0.06, legs);
    this.U(); this.col(x, z, w, d, ry, h);
  }
  private roundTable(x: number, z: number, r: number, h: number, cloth: Colr): void {
    const F = this.B.furn; this.T(x, z, 0);
    F.cyl(0, h - 0.02, 0, r, r, 0.04, '#e8e2d2', 16); F.cyl(0, h - 0.3, 0, r * 1.02, r * 1.15, 0.5, cloth, 16);
    F.cyl(0, h / 2 - 0.1, 0, 0.06, 0.06, h - 0.2, '#3a3a3a', 8); F.cyl(0, 0.02, 0, 0.25, 0.25, 0.04, '#3a3a3a', 12);
    F.cyl(0, h + 0.03, 0, 0.05, 0.05, 0.1, '#ffffff', 8);
    this.U(); this.col(x, z, r * 2, r * 2, 0, h);
  }
  private chair(x: number, z: number, ry: number, c: Colr, plastic = false): void {
    const F = this.B.furn; this.T(x, z, ry);
    F.box(0, 0.45, 0, 0.42, 0.05, 0.42, c); F.box(0, 0.72, -0.19, 0.42, plastic ? 0.4 : 0.5, 0.04, c);
    for (const a of [-1, 1]) for (const b of [-1, 1]) F.box(a * 0.18, 0.22, b * 0.18, 0.04, 0.44, 0.04, plastic ? '#e8e8e8' : WOOD_D);
    this.U();
  }
  private stool(x: number, z: number, c: Colr = '#7a1f2b'): void {
    const F = this.B.furn; this.T(x, z, 0);
    F.cyl(0, 0.72, 0, 0.19, 0.19, 0.08, c, 12); F.cyl(0, 0.36, 0, 0.03, 0.03, 0.72, '#cfcfcf', 6); F.cyl(0, 0.02, 0, 0.2, 0.2, 0.04, '#cfcfcf', 12);
    this.U(); this.col(x, z, 0.4, 0.4, 0, 0.8);
  }
  private pillar(x: number, z: number, r: number, h: number, c: Colr): void {
    const F = this.B.furn; this.T(x, z, 0);
    F.cyl(0, h / 2, 0, r, r, h, c, 16); F.cyl(0, 0.15, 0, r * 1.3, r * 1.3, 0.3, GOLD, 16); F.cyl(0, h - 0.15, 0, r * 1.3, r * 1.3, 0.3, GOLD, 16);
    this.U(); this.col(x, z, r * 2, r * 2, 0, h);
  }
  private plant(x: number, z: number, s = 1): void {
    const F = this.B.furn; this.T(x, z, 0);
    F.cyl(0, 0.25 * s, 0, 0.22 * s, 0.17 * s, 0.5 * s, '#a0522d', 10); F.ell(0, 0.8 * s, 0, 0.36 * s, 0.4 * s, 0.36 * s, '#2f6b35'); F.ell(0.14 * s, 1.1 * s, 0.05 * s, 0.24 * s, 0.26 * s, 0.24 * s, '#3b8a43');
    this.U(); this.col(x, z, 0.5 * s, 0.5 * s, 0, 1.0);
  }
  private rug(x: number, z: number, w: number, d: number, c: Colr): void {
    const F = this.B.furn; this.T(x, z, 0);
    F.box(0, 0.008, 0, w, 0.016, d, c); F.box(0, 0.018, 0, w - 0.25, 0.01, d - 0.25, C(c).clone().lerp(new THREE.Color('#fff'), 0.35)); F.box(0, 0.026, 0, w - 0.5, 0.01, d - 0.5, C(c).clone().multiplyScalar(0.8));
    this.U();
  }
  private counter(x: number, z: number, len: number, ry: number, depth: number, h: number, body: Colr, top: Colr): void {
    const F = this.B.furn; this.T(x, z, ry);
    F.box(0, h / 2, 0, len, h, depth, body); F.box(0, h + 0.025, 0.02, len + 0.06, 0.05, depth + 0.1, top);
    for (let i = 0; i <= Math.round(len / 0.7); i++) F.box(-len / 2 + (i * len) / Math.round(len / 0.7), h / 2, depth / 2 + 0.005, 0.015, h * 0.85, 0.01, '#00000055');
    this.U(); this.col(x, z, len + 0.1, depth + 0.1, ry, h + 0.05);
  }
  private addFan(x: number, y: number, z: number): void {
    if (!this.fanGeo) {
      const b = new Batch();
      b.cyl(0, -0.12, 0, 0.012, 0.012, 0.24, '#bbbbbb', 6); b.cyl(0, -0.27, 0, 0.09, 0.09, 0.07, '#f0eee6', 12);
      for (let i = 0; i < 4; i++) { const a = (i / 4) * TAU; b.box(Math.cos(a) * 0.45, -0.28, Math.sin(a) * 0.45, 0.7, 0.012, 0.14, i % 2 ? '#6b4a30' : '#7b5a3d', 0, -a, 0); }
      this.fanGeo = b.toMesh(assets().furn)!.geometry;
    }
    const m = new THREE.Mesh(this.fanGeo, assets().furn); m.position.set(x, y, z); this.group.add(m); this.fans.push(m);
  }
  private chandelier(x: number, y: number, z: number, r: number): void {
    const E = this.B.emis, F = this.B.furn;
    F.cyl(x, y + 0.8, z, 0.02, 0.02, 1.6, '#c9a64a', 6); F.cyl(x, y, z, r, r * 0.9, 0.08, '#c9a64a', 24);
    for (let ring = 0; ring < 2; ring++) {
      const rr = r * (ring ? 0.55 : 1.0), n = ring ? 8 : 16;
      for (let i = 0; i < n; i++) { const a = (i / n) * TAU; E.box(x + Math.cos(a) * rr, y - 0.12 - ring * 0.2, z + Math.sin(a) * rr, 0.07, 0.22, 0.07, '#fff1c8'); }
    }
    E.cyl(x, y - 0.35, z, 0.16, 0.05, 0.4, '#fff7dc', 10);
    this.lamp(x, y - 0.5, z, '#ffe2a8'); this.lamp(x + 2.5, y - 0.5, z + 1, '#ffe2a8');
  }
  private discLight(x: number, y: number, z: number, r = 0.16, c: Colr = '#fff6dc'): void { this.B.emis.cyl(x, y - 0.02, z, r, r, 0.04, c, 12); }

  private sign(x: number, y: number, z: number, ry: number, w: number, h: number, text: string, fg: string, bg = '#0b0b10', glow = fg): void {
    const cv = document.createElement('canvas');
    cv.width = 512; cv.height = Math.max(64, Math.round((512 * h) / w));
    const g = cv.getContext('2d')!;
    g.fillStyle = bg; g.fillRect(0, 0, cv.width, cv.height);
    g.textAlign = 'center'; g.textBaseline = 'middle';
    let size = cv.height * 0.6;
    g.font = `bold ${size}px "Arial Black", Impact, sans-serif`;
    while (g.measureText(text).width > cv.width * 0.9 && size > 10) { size *= 0.92; g.font = `bold ${size}px "Arial Black", Impact, sans-serif`; }
    g.shadowColor = glow; g.shadowBlur = 20; g.fillStyle = fg; g.fillText(text, cv.width / 2, cv.height / 2 + 2);
    g.shadowBlur = 0; g.strokeStyle = fg; g.lineWidth = 4; g.strokeRect(6, 6, cv.width - 12, cv.height - 12);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshBasicMaterial({ map: tex });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.position.set(x, y, z); mesh.rotation.y = ry; this.group.add(mesh);
    this.disposables.push(tex, mat, mesh.geometry);
  }
  private board(x: number, y: number, z: number, ry: number, w: number, h: number, title: string, lines: string[]): void {
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = Math.round((512 * h) / w);
    const g = cv.getContext('2d')!;
    g.fillStyle = '#1f2a24'; g.fillRect(0, 0, 512, cv.height); g.strokeStyle = '#8b6b3a'; g.lineWidth = 10; g.strokeRect(5, 5, 502, cv.height - 10);
    g.fillStyle = '#f3e3a0'; g.font = 'bold 40px Arial'; g.textAlign = 'center'; g.fillText(title, 256, 56);
    g.fillStyle = '#ffffff'; g.font = '26px Arial'; g.textAlign = 'left';
    lines.forEach((l, i) => g.fillText(l, 28, 108 + i * ((cv.height - 130) / Math.max(1, lines.length))));
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshBasicMaterial({ map: tex });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.position.set(x, y, z); mesh.rotation.y = ry; this.group.add(mesh);
    this.disposables.push(tex, mat, mesh.geometry);
  }

  private bed(x: number, z: number, ry: number, w: number, c: Colr): void {
    const F = this.B.furn; this.T(x, z, ry);
    const L = 2.0;
    F.box(0, 0.2, 0, w, 0.3, L, WOOD_M); F.box(0, 0.45, 0.02, w - 0.1, 0.22, L - 0.1, '#f6f4ef'); F.box(0, 0.62, -L / 2 + 0.02, w + 0.1, 1.05, 0.1, WOOD_D);
    F.box(0, 0.3, L / 2 - 0.02, w + 0.06, 0.4, 0.08, WOOD_D); F.box(0, 0.58, 0.45, w - 0.06, 0.07, L * 0.55, c, -0.01);
    F.box(0, 0.6, 0.75, w - 0.04, 0.05, 0.3, '#ffffff');
    for (const s of [-1, 1]) F.box(s * (w / 4), 0.62, -L / 2 + 0.3, w / 2 - 0.1, 0.14, 0.38, '#fbfaf6', 0.12);
    this.U(); this.col(x, z, w + 0.1, L + 0.1, ry, 1.1);
  }
  private wardrobe(x: number, z: number, ry: number, w: number): void {
    const F = this.B.furn; this.T(x, z, ry);
    F.box(0, 1.0, 0, w, 2.0, 0.6, WOOD_M); F.box(0, 2.03, 0, w + 0.04, 0.05, 0.62, WOOD_D);
    const n = Math.max(2, Math.round(w / 0.6));
    for (let i = 1; i < n; i++) F.box(-w / 2 + (i * w) / n, 1.0, 0.31, 0.012, 1.9, 0.01, WOOD_D);
    for (let i = 0; i < n; i++) F.box(-w / 2 + ((i + 0.5) * w) / n + (i % 2 ? -0.06 : 0.06), 1.0, 0.32, 0.02, 0.22, 0.02, GOLD);
    this.U(); this.col(x, z, w, 0.6, ry, 2.05);
  }
  private tv(x: number, y: number, z: number, ry: number, w: number): void {
    this.T(x, z, ry);
    this.B.furn.box(0, y, 0, w, w * 0.58, 0.05, '#0b0b0b');
    this.B.emis.box(0, y, 0.03, w - 0.06, w * 0.58 - 0.06, 0.012, ['#1d3550', '#27405a', '#35244f'][Math.floor(this.rnd() * 3)]);
    this.U();
  }
  private lampTable(x: number, z: number, lampY = 0.5): void {
    this.T(x, z, 0);
    this.B.furn.box(0, 0.25, 0, 0.42, 0.5, 0.38, WOOD_M); this.B.furn.cyl(0, lampY + 0.1, 0, 0.04, 0.06, 0.2, '#6b4a30', 8); this.B.emis.cyl(0, lampY + 0.32, 0, 0.1, 0.15, 0.2, '#ffe9b8', 10);
    this.U(); this.col(x, z, 0.42, 0.4, 0, 0.5);
    this.lamp(x, lampY + 0.4, z, '#ffd9a0');
  }

  // ═════════════════════════════ HOTEL (lobby + restaurant) ═════════════════════════════
  private buildHotel(): void {
    const { W, D, H } = this;
    const accent = this.opts.accent ?? '#b8892f';
    const name = this.label;
    this.ambient = 0.75;
    // floors
    this.floorArea(0, 0, W, 11, 'tile', '#efe7d6');
    this.floorArea(0, 11, W, D, 'wood', '#e0c49a');
    this.B.tile.floorQuad(0.3, 0.3, W - 0.3, 0.55, 0.004, '#3a2a1c'); // marble border strips
    this.B.tile.floorQuad(0.3, 10.2, W - 0.3, 10.45, 0.004, '#3a2a1c');
    this.ceiling(0, 0, W, D);
    this.zone('lobby', 0, 0, W, 11); this.zone('restaurant', 0, 11, W, D);
    // shell: glass entrance + tall side windows
    const sideWin = (zs: number[]): Op[] => zs.map((z) => ({ pos: z, w: 1.6, h: 2.6, y0: 0.9, kind: 'window' as const }));
    this.shell('#efe3c8', {
      S: [{ pos: W / 2, w: 2.8, h: 2.8, y0: 0, kind: 'door' }, { pos: 3.6, w: 3.4, h: 2.6, y0: 0.3, kind: 'glass' }, { pos: W - 3.6, w: 3.4, h: 2.6, y0: 0.3, kind: 'glass' }],
      W: sideWin([3, 7, 14, 18]), E: sideWin([3, 7, 14, 18]),
    });
    // lobby/restaurant partition with a wide arch
    this.slab('x', 10.9, 11.1, 0, W, '#e8dcc0', [{ pos: W / 2, w: 5.4, h: 3.4, y0: 0, kind: 'arch' }, { pos: 2.6, w: 1.5, h: 2.5, y0: 0, kind: 'arch' }]);
    // pillars
    for (const [x, z] of [[5, 3.5], [13, 3.5], [5, 8.5], [13, 8.5]]) this.pillar(x, z, 0.32, H, '#f4eddc');
    for (const px of [6.3, 11.7]) this.pillar(px, 10.95, 0.3, H, '#f4eddc');
    // chandelier + ceiling lights
    this.chandelier(W / 2, H - 0.9, 5.6, 1.4);
    for (const [x, z] of [[3, 2], [15, 2], [3, 9], [15, 9], [4, 15], [9, 15], [14, 18], [4, 18]]) { this.discLight(x, H, z, 0.2); this.lamp(x, 3.2, z); }
    // brand sign + reception
    this.sign(13.5, 3.2, 10.82, Math.PI, 4.4, 0.9, name, accent === '#b8892f' ? '#ffd774' : accent, '#14100a', '#ffb347');
    this.counter(13.5, 9.35, 5.0, 0, 0.8, 1.1, '#5b3d27', '#d8d2c4');
    this.T(13.5, 9.35); this.B.furn.box(0.8, 1.2, 0.1, 0.45, 0.04, 0.3, '#2a2a2a'); this.B.emis.box(0.8, 1.45, 0.05, 0.4, 0.26, 0.01, '#4a7ab0'); this.U();
    this.T(13.5, 10.8); for (let i = 0; i < 8; i++) this.B.furn.box(-1.6 + i * 0.45, 1.5, 0, 0.06, 0.25, 0.02, i % 2 ? GOLD : '#c9c9c9'); this.U(); // key rack
    this.anchor('clerk', 13.5, 10.2, Math.PI); this.anchor('clerk', 11.5, 10.2, Math.PI); this.anchor('doorman', 7.2, 1.0, 0); this.anchor('doorman', 10.8, 1.0, 0); this.anchor('bellhop', 16.4, 3.5, Math.PI);
    // luggage cart
    this.T(16.4, 2.8); this.B.furn.box(0, 0.35, 0, 0.7, 0.04, 0.5, GOLD); this.B.furn.box(0, 1.0, -0.22, 0.7, 1.2, 0.03, GOLD, 0); this.B.furn.box(-0.2, 0.55, 0, 0.4, 0.3, 0.3, '#5a2a2a'); this.U();
    // lounge area (left)
    this.rug(3.5, 6.2, 5.0, 4.2, '#7b2e2e');
    this.sofa(3.5, 4.4, 0, 2.3, '#2f4f6f'); this.sofa(3.5, 8.0, Math.PI, 2.3, '#2f4f6f');
    this.sofa(1.6, 6.2, Math.PI / 2, 1.2, '#7a3b3b'); this.table(3.5, 6.2, 1.2, 0.7, 0.42, '#c9a64a', WOOD_D);
    this.lampTable(5.4, 4.3); this.lampTable(5.4, 8.1); this.plant(0.7, 9.4, 1.4); this.plant(7.4, 9.9, 1.3);
    this.anchor('guest', 2.8, 4.4, 0); this.anchor('guest', 4.2, 8.0, Math.PI); this.anchor('guest', 1.6, 6.2, -Math.PI / 2);
    // lift (in the partition, left) + portals
    this.T(2.6, 10.82); this.B.furn.box(0, 1.2, 0, 1.6, 2.4, 0.08, '#8f949a'); this.B.furn.box(-0.4, 1.2, 0.05, 0.78, 2.3, 0.02, '#b9bec4'); this.B.furn.box(0.4, 1.2, 0.05, 0.78, 2.3, 0.02, '#b9bec4');
    this.B.furn.box(1.0, 1.1, 0.05, 0.12, 0.3, 0.03, '#2a2a2a'); this.B.emis.box(1.0, 1.2, 0.07, 0.04, 0.04, 0.01, '#ff4a3a'); this.B.emis.box(0, 2.55, 0.05, 0.5, 0.12, 0.01, '#ff8a3a'); this.U();
    const floors = this.opts.floors ?? 3;
    this.portals.push({ id: 'lift-up', label: floors > 0 ? 'Take the lift up' : 'Out of service', x: 2.6, y: 0, z: 10.0, radius: 1.1, target: 'hotel:floor:1', arrive: 'lift-down', spawn: { x: 2.6, z: 9.2, heading: Math.PI } });
    this.portals.push({ id: 'exit', label: 'Press E to leave', x: W / 2, y: 0, z: 0.9, radius: 1.5, target: 'exit' });
    this.exit = { x: W / 2, y: 0, z: 0.9, radius: 1.5 };
    this.spawn = { x: W / 2, y: 0, z: 2.2, heading: 0 };
    // restaurant
    const cloths = ['#f4f0e4', '#7a1f2b', '#f4f0e4', '#1f4f3a'];
    let k = 0;
    for (const z of [13.4, 16.6]) for (const x of [3, 6.6, 10.2]) {
      this.roundTable(x, z, 0.62, 0.76, cloths[(k++) % cloths.length]);
      for (let i = 0; i < 4; i++) { const a = (i / 4) * TAU + Math.PI / 4; this.chair(x + Math.cos(a) * 1.0, z + Math.sin(a) * 1.0, -a + Math.PI / 2 + Math.PI, '#7a1f2b'); }
      if (k % 2) { this.anchor('guest', x + 1.0, z + 0.2, Math.PI / 2); }
    }
    this.counter(5.5, 19.4, 8.5, Math.PI, 0.7, 0.95, '#4a3020', '#2d2d30');
    this.T(5.5, 19.4); for (let i = 0; i < 4; i++) { this.B.furn.box(-3.0 + i * 2.0, 1.05, 0, 1.0, 0.12, 0.5, STEEL); this.B.emis.box(-3.0 + i * 2.0, 1.18, 0, 0.9, 0.02, 0.4, '#ffb347'); } this.U();
    this.anchor('waiter', 8.5, 12.2, 0); this.anchor('waiter', 4.5, 18.4, Math.PI); this.anchor('chef', 15, 18, Math.PI);
    // kitchen (back-right corner)
    this.slab('x', 14.9, 15.1, 12, W, '#e9e5d8', [{ pos: 14, w: 1.2, h: 2.1, y0: 0, kind: 'door' }]);
    this.slab('z', 11.9, 12.1, 15, D, '#e9e5d8');
    this.floorArea(12.1, 15.1, W, D, 'tile', '#e9ecee'); this.zone('kitchen', 12, 15, W, D);
    this.counter(16.5, 19.5, 3.0, Math.PI, 0.7, 0.9, STEEL, '#9ea3a8'); this.counter(17.4, 17.2, 2.2, -Math.PI / 2, 0.7, 0.9, STEEL, '#9ea3a8');
    this.T(15.0, 19.5); this.B.furn.box(0, 0.5, 0, 0.9, 1.0, 0.7, '#8a8f95'); for (let i = 0; i < 4; i++) this.B.furn.cyl(-0.25 + (i % 2) * 0.5, 1.02, -0.15 + Math.floor(i / 2) * 0.3, 0.1, 0.1, 0.02, '#222', 10); this.U();
    this.leaf(12.0, 15.0, 13.4, 1.1, '#8a8f95', 1);
    this.discLight(15, H, 17.5, 0.25, '#ffffff'); this.lamp(15, 3.2, 17.5, '#ffffff');
    for (const [x, z] of [[5, 13.5], [13, 13.5]]) this.addFan(x, H, z);
    // mural + restaurant sign over the arch
    this.sign(W / 2, 3.7, 11.12, 0, 3.4, 0.7, 'RESTAURANT', '#ffe9b8', '#3b1f14', '#ff9a3a');
    this.sign(0.12, 2.0, 12.5, Math.PI / 2, 1.8, 0.9, 'WELCOME', '#ffd774', '#1f4f3a', '#ffe9a0');
  }

  // ═════════════════════════════ HOTEL FLOOR ═════════════════════════════
  private buildHotelFloor(): void {
    const { W, D, H } = this;
    const floor = this.opts.floor ?? 1;
    const floors = this.opts.floors ?? 3;
    const cx0 = 5.95, cx1 = 8.05;
    this.ambient = 0.7;
    this.floorArea(cx0, 0, cx1, D, 'tile', '#d8cdb4'); this.floorArea(0, 0, W, 3, 'tile', '#e4dac4');
    this.B.furn.box((cx0 + cx1) / 2, 0.01, 11.5, 1.5, 0.02, 16.5, '#7b2e2e'); this.B.furn.box((cx0 + cx1) / 2, 0.02, 11.5, 1.2, 0.01, 16.2, '#a33a3a'); // corridor carpet
    this.ceiling(0, 0, W, D); this.zone('corridor', cx0, 3, cx1, D); this.zone('liftlobby', 0, 0, W, 3);
    this.shell('#efe3c8', { N: [{ pos: W / 2, w: 1.6, h: 1.6, y0: 0.9, kind: 'window' }], S: [] });
    // lift lobby block (z<3) walls between lobby and corridor sides are open; rooms start at z=3
    // corridor walls (slabs) with room doors
    const rows = 4, depth = 4.25;
    for (let i = 0; i < rows; i++) {
      const z0 = 3 + i * depth, z1 = z0 + depth, zc = z0 + 3.3;
      const roomNo = floor * 100 + i * 2 + 1;
      for (const side of [-1, 1]) {
        const left = side < 0;
        const door: Op = { pos: zc, w: 0.95, h: 2.1, y0: 0, kind: 'door' };
        this.slab('z', left ? 5.8 : 8.05, left ? 5.95 : 8.2, z0, z1, '#efe6d2', [door]);
        if (i > 0) this.slab('x', z0 - 0.075, z0 + 0.075, left ? 0 : 8.2, left ? 5.8 : W, '#efe6d2');
        const n = left ? roomNo : roomNo + 1;
        this.sign(left ? 5.83 - 0.0 : 8.22, 1.75, zc + 0.9, left ? -Math.PI / 2 : Math.PI / 2, 0.45, 0.22, String(n), '#ffe9b0', '#2a1a10', '#ffd774');
        this.leaf(left ? 5.88 : 8.12, zc, zc - 0.475, 0.9, '#8a6038', left ? 1 : -1);
        this.buildGuestRoom(left, z0, z1, zc);
      }
      this.discLight(7, H, z0 + 2, 0.18); this.lamp(7, 2.6, z0 + 2);
    }
    this.discLight(7, H, 1.5, 0.2); this.discLight(3.5, H, 1.5, 0.2); this.discLight(10.5, H, 1.5, 0.2); this.lamp(7, 2.6, 1.5); this.lamp(3.5, 2.6, 1.5);
    this.slab('z', 5.8, 5.95, 0, 3, '#efe6d2', [], H); // keeps the lobby from looking open to rooms
    // end-of-corridor window already on N wall; lift
    this.T(7, 0.1); this.B.furn.box(0, 1.2, 0, 1.8, 2.4, 0.08, '#8f949a'); this.B.furn.box(-0.45, 1.2, 0.05, 0.88, 2.3, 0.02, '#b9bec4'); this.B.furn.box(0.45, 1.2, 0.05, 0.88, 2.3, 0.02, '#b9bec4');
    this.B.emis.box(0, 2.55, 0.05, 0.5, 0.12, 0.01, '#ff8a3a'); this.B.emis.box(1.2, 1.2, 0.05, 0.05, 0.05, 0.01, '#3aff6a'); this.B.emis.box(1.2, 1.05, 0.05, 0.05, 0.05, 0.01, '#ff4a3a'); this.U();
    this.sign(7, 3.0 - 0.4, 0.12, 0, 1.4, 0.4, `FLOOR ${floor}`, '#ffd774', '#14100a', '#ffb347');
    this.plant(1.2, 1.2, 1.4); this.plant(W - 1.2, 1.2, 1.4); this.sofa(2.8, 0.7, 0, 1.6, '#6a4a7a');
    const top = floor >= floors;
    this.portals.push({ id: 'lift-up', label: top ? 'Lift to the rooftop bar' : 'Take the lift up', x: 7.6, y: 0, z: 1.3, radius: 0.9, target: top ? 'hotel:rooftop' : `hotel:floor:${floor + 1}`, arrive: 'lift-down', spawn: { x: 7, z: 1.9, heading: 0 } });
    this.portals.push({ id: 'lift-down', label: floor === 1 ? 'Lift to the lobby' : 'Take the lift down', x: 6.4, y: 0, z: 1.3, radius: 0.9, target: floor === 1 ? 'hotel:lobby' : `hotel:floor:${floor - 1}`, arrive: 'lift-up', spawn: { x: 7, z: 1.9, heading: 0 } });
    this.spawn = { x: 7, y: 0, z: 1.9, heading: 0 };
    this.exit = { x: 7, y: 0, z: 1.3, radius: 0 };
    this.anchor('guest', 7, 8, 0); this.anchor('housekeeper', 7.4, 13.5, Math.PI / 2);
    this.T(7.4, 13.5); this.B.furn.box(0, 0.5, 0, 0.5, 0.8, 0.8, '#c9ccd0'); this.B.furn.box(0, 0.95, 0, 0.46, 0.2, 0.6, '#ffffff'); this.U(); // housekeeping cart
  }

  private buildGuestRoom(left: boolean, z0: number, z1: number, _zc: number): void {
    const dir = left ? 1 : -1;                         // +1: foot of bed points to +x
    const farX = left ? 0.15 : this.W - 0.15;
    const zm = (z0 + z1) / 2 - 0.6;
    const palette = ['#2f5a8a', '#8a2f3f', '#2f7a5a', '#b8893a'];
    // bed (headboard on the outer wall), bedside lamps
    this.bed(farX + dir * 1.15, zm, dir * (Math.PI / 2), 1.8, palette[Math.floor(this.rnd() * palette.length)]);
    this.lampTable(farX + dir * 0.28, zm - 1.2); this.lampTable(farX + dir * 0.28, zm + 1.2);
    // desk + TV on the back partition, wardrobe next to it
    this.table(left ? 2.4 : this.W - 2.4, z1 - 0.45, 1.3, 0.6, 0.75, WOOD_L, WOOD_D);
    this.chair(left ? 2.4 : this.W - 2.4, z1 - 1.1, Math.PI, '#2a2a2a');
    this.tv(left ? 2.4 : this.W - 2.4, 1.55, z1 - 0.1, Math.PI, 0.9);
    this.wardrobe(left ? 4.1 : this.W - 4.1, z1 - 0.35, Math.PI, 1.2);
    // en-suite bathroom beside the corridor wall at the front of the room
    const bx0 = left ? 3.8 : 8.2, bx1 = left ? 5.8 : 10.2;
    this.slab('z', left ? 3.8 : 10.2, left ? 3.95 : 10.35, z0, z0 + 2.0, '#e6f0f0', [{ pos: z0 + 1.0, w: 0.8, h: 2.05, y0: 0, kind: 'door' }]);
    this.slab('x', z0 + 2.0, z0 + 2.15, left ? 3.8 : 8.2, left ? 5.8 : 10.35, '#e6f0f0');
    this.floorArea(bx0, z0, bx1, z0 + 2.0, 'tile', '#bfe0e4');
    const F = this.B.furn;
    const wx = left ? 5.55 : 8.45;
    this.T(wx, z0 + 1.55, left ? -Math.PI / 2 : Math.PI / 2); F.box(0, 0.2, 0, 0.38, 0.4, 0.42, '#f6f6f2'); F.box(0, 0.62, -0.25, 0.4, 0.5, 0.18, '#f6f6f2'); this.U();
    this.T(left ? 4.4 : 9.6, z0 + 0.25, 0); F.box(0, 0.4, 0, 0.5, 0.8, 0.4, '#efefec'); F.box(0, 1.4, -0.19, 0.6, 0.8, 0.03, '#b9d3e6'); this.U();
    this.T(left ? 5.35 : 8.65, z0 + 0.4, 0); F.box(0, 0.04, 0, 0.8, 0.08, 0.8, '#f4f4f0'); this.B.glass.box(left ? -0.4 : 0.4, 1.0, 0, 0.02, 2.0, 0.8, '#9fd3e6'); this.U();
    // window on the outer wall
    this.slab(left ? 'z' : 'z', left ? -0.25 : this.W, left ? 0 : this.W + 0.25, zm - 0.9, zm + 0.9, '#efe3c8', [], 0.01);
    this.B.day.box(left ? -0.02 : this.W + 0.02, 1.6, zm, 0.04, 1.2, 1.6, '#ffffff');
    this.B.furn.box(left ? 0.1 : this.W - 0.1, 1.6, zm - 1.05, 0.05, 2.0, 0.4, '#e9e2d0'); this.B.furn.box(left ? 0.1 : this.W - 0.1, 1.6, zm + 1.05, 0.05, 2.0, 0.4, '#e9e2d0');
    this.zone('guestroom', left ? 0 : 8.2, z0, left ? 5.8 : this.W, z1);
    if (this.rnd() < 0.3) this.anchor('guest', left ? 3.2 : this.W - 3.2, zm, left ? -Math.PI / 2 : Math.PI / 2);
    this.addFan(left ? 3 : this.W - 3, this.H, zm); this.lamp(left ? 3 : this.W - 3, 2.6, zm); this.discLight(left ? 3 : this.W - 3, this.H, zm - 1, 0.14);
  }

  // ═════════════════════════════ ROOFTOP BAR ═════════════════════════════
  private buildRooftop(): void {
    const { W, D } = this;
    this.ambient = 0.9;
    this.floorArea(0, 0, W, D, 'wood', '#b58a5a');
    this.zone('terrace', 0, 0, W, D);
    // parapet (1.1 m) with a glass balustrade above it, no roof
    const par = '#e9e4d8';
    this.slab('x', -0.25, 0, -0.25, W + 0.25, par, [], 1.1); this.slab('x', D, D + 0.25, -0.25, W + 0.25, par, [], 1.1);
    this.slab('z', -0.25, 0, 0, D, par, [], 1.1); this.slab('z', W, W + 0.25, 0, D, par, [], 1.1);
    for (const y of [1.1]) { this.B.glass.box(W / 2, y + 0.4, -0.12, W, 0.8, 0.03, '#bfe3f2'); this.B.glass.box(W / 2, y + 0.4, D + 0.12, W, 0.8, 0.03, '#bfe3f2'); this.B.glass.box(-0.12, y + 0.4, D / 2, 0.03, 0.8, D, '#bfe3f2'); this.B.glass.box(W + 0.12, y + 0.4, D / 2, 0.03, 0.8, D, '#bfe3f2'); }
    for (const [x0, z0, x1, z1] of [[-0.25, -0.25, W + 0.25, 0], [-0.25, D, W + 0.25, D + 0.25], [-0.25, 0, 0, D], [W, 0, W + 0.25, D]]) this.colliders.push({ x0, x1, z0, z1, y0: 0, y1: 2.2 });
    // pergola over the bar
    const wood = '#5a3b26';
    for (const x of [1.2, W - 1.2]) for (const z of [D - 0.6, D - 4.2]) this.B.furn.box(x, 1.4, z, 0.16, 2.8, 0.16, wood);
    for (let i = 0; i < 9; i++) this.B.furn.box(W / 2, 2.86, D - 4.4 + i * 0.5, W - 2.0, 0.08, 0.1, wood);
    // string lights criss-crossing the terrace
    for (let r = 0; r < 4; r++) for (let i = 0; i < 20; i++) {
      const x = 1 + (i * (W - 2)) / 19, z = 2.5 + r * 2.6, y = 3.1 - Math.sin((i / 19) * Math.PI) * 0.35;
      this.B.emis.ell(x, y, z, 0.07, 0.07, 0.07, i % 3 === 0 ? '#ffd27a' : '#fff0c0', 6, 4);
    }
    // bar along the back wall
    this.counter(W / 2 - 1, D - 1.6, 8.0, 0, 0.8, 1.1, '#2a1f18', '#3a3a40');
    this.T(W / 2 - 1, D - 0.5); for (let i = 0; i < 3; i++) this.B.furn.box(0, 1.2 + i * 0.4, 0, 7.6, 0.04, 0.3, WOOD_M);
    for (let i = 0; i < 30; i++) this.B.emis.box(-3.6 + i * 0.25, 1.38 + (i % 3) * 0.4, 0, 0.1, 0.24, 0.1, ['#ffb347', '#6ad8ff', '#ff6a9a', '#9aff6a'][i % 4]);
    this.U();
    this.sign(W / 2 - 1, 3.5, D - 0.1, Math.PI, 3.8, 0.7, 'SKY BAR', '#6ad8ff', '#0a1220', '#6ad8ff');
    for (let i = 0; i < 7; i++) this.stool(W / 2 - 4 + i * 1.15, D - 2.5);
    this.anchor('bartender', W / 2 - 1, D - 0.9, Math.PI); this.anchor('bartender', W / 2 + 1.5, D - 0.9, Math.PI); this.anchor('waiter', 6, 6, 0);
    this.lamp(W / 2, 2.8, D - 2, '#ffd9a0'); this.lamp(4, 2.8, 4, '#ffd9a0'); this.lamp(14, 2.8, 4, '#ffd9a0');
    // fire-pit lounge
    const fx = 12.5, fz = 5.5;
    this.T(fx, fz); this.B.furn.cyl(0, 0.3, 0, 0.7, 0.7, 0.6, '#3a3a3a', 14); this.B.emis.cyl(0, 0.62, 0, 0.5, 0.5, 0.04, '#ff7a1a', 12);
    for (let i = 0; i < 6; i++) this.B.emis.box(Math.cos(i) * 0.18, 0.78, Math.sin(i) * 0.18, 0.1, 0.35 + (i % 3) * 0.1, 0.1, i % 2 ? '#ffb02a' : '#ff5a1a'); this.U();
    this.col(fx, fz, 1.4, 1.4, 0, 0.7); this.lamp(fx, 1.0, fz, '#ff9a3a');
    this.sofa(fx, fz - 2.3, 0, 2.2, '#5a2a2a'); this.sofa(fx, fz + 2.3, Math.PI, 2.2, '#5a2a2a'); this.sofa(fx - 2.4, fz, Math.PI / 2, 2.0, '#5a2a2a'); this.sofa(fx + 2.4, fz, -Math.PI / 2, 2.0, '#5a2a2a');
    this.rug(fx, fz, 5.4, 5.4, '#3a2a1c');
    this.anchor('guest', fx - 0.6, fz - 2.2, 0); this.anchor('guest', fx + 0.5, fz + 2.2, Math.PI); this.anchor('guest', fx - 2.3, fz, Math.PI / 2);
    // dining tables with umbrellas
    for (const [x, z] of [[3.5, 3.2], [3.5, 7.4], [7.5, 5.2]]) { this.roundTable(x, z, 0.55, 0.76, '#f4f0e4'); for (let i = 0; i < 3; i++) { const a = (i / 3) * TAU; this.chair(x + Math.cos(a) * 0.95, z + Math.sin(a) * 0.95, -a - Math.PI / 2, '#3a3a3a'); } }
    for (const [x, z] of [[1, 1], [W - 1, 1], [1, D - 5], [W - 1, D - 5]]) this.plant(x, z, 1.5);
    // lift hut (front-left)
    this.slab('x', 0, 0.2, 0, 3.6, '#d8d2c4', [], 3.0); this.slab('z', 3.4, 3.6, 0, 2.6, '#d8d2c4', [], 3.0); this.slab('x', 2.4, 2.6, 0, 3.6, '#d8d2c4', [{ pos: 1.8, w: 1.6, h: 2.3, y0: 0, kind: 'arch' }], 3.0);
    this.B.furn.box(1.8, 3.05, 1.3, 3.8, 0.1, 2.8, '#b9b3a4');
    this.portals.push({ id: 'lift-down', label: 'Lift down', x: 1.8, y: 0, z: 1.6, radius: 1.0, target: `hotel:floor:${this.opts.floors ?? 3}`, arrive: 'lift-up', spawn: { x: 1.8, z: 3.4, heading: 0 } });
    this.spawn = { x: 1.8, y: 0, z: 3.4, heading: 0 };
    this.exit = { x: 1.8, y: 0, z: 1.6, radius: 0 };
    // night skyline beyond the parapet
    const rr = mulberry32(777);
    for (let i = 0; i < 46; i++) {
      const a = (i / 46) * TAU, dist = 38 + rr() * 50, h = 8 + rr() * 38, w = 6 + rr() * 10;
      const x = W / 2 + Math.cos(a) * dist, z = D / 2 + Math.sin(a) * dist, y = -26 + h / 2;
      this.B.wall.box(x, y, z, w, h, w, ['#1d2230', '#252b3b', '#171b27'][i % 3]);
      for (let k = 0; k < 6; k++) this.B.emis.box(x + (rr() - 0.5) * w * 0.8, -26 + rr() * h, z + (rr() - 0.5) * w * 0.8, 0.9, 0.7, 0.9, ['#ffd27a', '#9ad7ff', '#fff0c0'][k % 3]);
    }
  }

  // ═════════════════════════════ LOUNGE / CLUB ═════════════════════════════
  private buildLounge(): void {
    const { W, D, H } = this;
    const name = this.label;
    this.ambient = 0.22;
    this.floorArea(0, 0, W, D, 'tile', '#2a2833');
    this.ceiling(0, 0, W, D, H, '#14131b');
    this.zone('club', 0, 0, W, D);
    this.shell('#1b1a24', { S: [{ pos: W / 2, w: 2.2, h: 2.6, y0: 0, kind: 'door' }] });
    // LED strips along walls (top + bottom) in magenta/cyan
    const led = ['#ff2a9a', '#2ad8ff'];
    for (let i = 0; i < 2; i++) {
      const c = led[i];
      this.B.emis.box(W / 2, H - 0.25, 0.04, W, 0.06, 0.04, c); this.B.emis.box(W / 2, H - 0.25, D - 0.04, W, 0.06, 0.04, led[1 - i]);
      this.B.emis.box(0.04, 0.2, D / 2, 0.04, 0.05, D, c); this.B.emis.box(W - 0.04, 0.2, D / 2, 0.04, 0.05, D, led[1 - i]);
      this.B.emis.box(0.04, H - 0.25, D / 2, 0.04, 0.06, D, led[1 - i]); this.B.emis.box(W - 0.04, H - 0.25, D / 2, 0.04, 0.06, D, c);
    }
    // LED dance floor (3 animated tile groups)
    const groups = [new Batch(), new Batch(), new Batch()];
    for (let i = 0; i < 7; i++) for (let j = 0; j < 6; j++) groups[(i + j) % 3].floorQuad(4.5 + i + 0.04, 6 + j + 0.04, 5.5 + i - 0.04, 7 + j - 0.04, 0.012, '#ffffff');
    const mats = groups.map((g) => { const m = new THREE.MeshBasicMaterial({ color: '#ff2a9a' }); const mesh = g.toMesh(m); if (mesh) this.group.add(mesh); this.disposables.push(m); return m; });
    this.anim.push((_dt, t) => mats.forEach((m, i) => m.color.setHSL((t * 0.12 + i / 3) % 1, 1, 0.5)));
    // stage + DJ booth + LED wall
    this.floorArea(4, 14.4, 12, D - 0.1, 'tile', '#1c1b22', 0.35);
    this.B.furn.box(8, 0.17, 14.3, 8, 0.34, 0.1, '#2a2a33');
    this.colliders.push({ x0: 4, x1: 12, z0: 14.3, z1: 14.4, y0: 0, y1: 0.01 }); // (stage edge is walkable via step-up)
    this.B.emis.box(8, 2.1, D - 0.15, 7.6, 2.6, 0.08, '#12081f');
    this.sign(8, 2.1, D - 0.2, Math.PI, 7.2, 1.6, name, '#ff4ad8', '#12081f', '#ff4ad8');
    this.T(8, 16.4, Math.PI, 0.35);
    this.B.furn.box(0, 0.55, 0, 2.6, 1.1, 0.9, '#15151c'); this.B.furn.box(0, 1.12, 0, 2.7, 0.04, 1.0, '#2c2c36');
    for (const s of [-1, 1]) { this.B.furn.cyl(s * 0.7, 1.17, 0.05, 0.22, 0.22, 0.03, '#d0d0d8', 16); this.B.emis.cyl(s * 0.7, 1.19, 0.05, 0.05, 0.05, 0.01, '#ff2a2a', 8); }
    this.B.emis.box(0, 1.16, -0.2, 0.7, 0.01, 0.2, '#2ad8ff');
    for (const s of [-1, 1]) { this.B.furn.box(s * 3.4, 1.0, 0.3, 0.7, 2.0, 0.6, '#0f0f14'); this.B.furn.cyl(s * 3.4, 0.6, 0.62, 0.22, 0.22, 0.04, '#222', 12, ); this.B.furn.cyl(s * 3.4, 1.4, 0.62, 0.12, 0.12, 0.04, '#222', 12); }
    this.U();
    this.col(8, 16.4, 2.7, 1.0, 0, 1.5, 0.35);
    this.anchor('dj', 8, 15.5, 0, 0.35); this.anchor('dancer', 6.2, 9, 0); this.anchor('dancer', 8, 8.2, 0); this.anchor('dancer', 9.8, 9.6, Math.PI); this.anchor('dancer', 7.4, 10.6, Math.PI);
    // bar along the right wall + back bar
    this.counter(14.1, 7.5, 9.0, Math.PI / 2, 0.8, 1.1, '#241a14', '#101015');
    this.B.emis.box(13.75, 1.1, 7.5, 0.02, 0.03, 9.0, '#2ad8ff');
    this.T(15.7, 7.5, -Math.PI / 2); for (let i = 0; i < 3; i++) this.B.furn.box(0, 1.2 + i * 0.4, 0, 8.4, 0.04, 0.3, '#2a2a33'); this.U();
    for (let i = 0; i < 34; i++) this.B.emis.box(15.55, 1.35 + (i % 3) * 0.4, 3.4 + i * 0.25, 0.1, 0.26, 0.1, ['#ff4a8a', '#4ad8ff', '#ffd24a', '#8aff4a'][i % 4]);
    for (let i = 0; i < 8; i++) this.stool(12.6, 3.9 + i * 0.95, '#d02a7a');
    this.anchor('bartender', 14.9, 5.5, -Math.PI / 2); this.anchor('bartender', 14.9, 9.5, -Math.PI / 2); this.anchor('waiter', 11, 4, 0);
    // booths along the left wall
    for (let i = 0; i < 4; i++) {
      const z = 3.4 + i * 3.4;
      this.T(1.4, z, Math.PI / 2); const F = this.B.furn;
      F.box(0, 0.25, 0, 2.6, 0.5, 0.9, '#5a1a3a'); F.box(0, 0.8, -0.4, 2.6, 0.9, 0.2, '#6a2246'); this.U();
      this.table(2.4, z, 0.8, 1.1, 0.7, '#1a1a22', '#2a2a33', Math.PI / 2);
      this.T(2.4, z); this.B.emis.cyl(0, 0.76, 0, 0.04, 0.04, 0.06, '#ffd27a', 6); this.U();
      this.stool(3.4, z - 0.6, '#d02a7a');
      this.col(1.4, z, 0.9, 2.6, 0, 1.2); this.anchor('guest', 1.5, z - 0.5, Math.PI / 2); this.anchor('guest', 1.5, z + 0.5, Math.PI / 2);
      this.lamp(2.4, 1.8, z, i % 2 ? '#ff2a9a' : '#2ad8ff');
    }
    // cloakroom desk + bouncer
    this.counter(3.2, 1.0, 2.4, 0, 0.6, 1.0, '#241a14', '#101015'); this.anchor('bouncer', W / 2 + 1.4, 1.1, 0); this.anchor('bouncer', W / 2 - 1.4, 1.1, 0); this.anchor('cashier', 3.2, 0.5, 0);
    this.sign(W / 2, 3.2, 0.12, 0, 3.0, 0.5, name, '#2ad8ff', '#0a0a12', '#2ad8ff');
    // mirror ball + moving light beams
    const ball = new Batch(); ball.ell(0, 0, 0, 0.55, 0.55, 0.55, '#dfe6ff', 14, 10);
    const ballMat = new THREE.MeshBasicMaterial({ vertexColors: true }); const ballMesh = ball.toMesh(ballMat)!; ballMesh.position.set(8, H - 0.9, 9); this.group.add(ballMesh);
    this.disposables.push(ballMat); this.anim.push((dt) => { ballMesh.rotation.y += dt * 0.8; });
    const beamCols = ['#ff2a9a', '#2ad8ff', '#ffd24a', '#8aff4a'];
    beamCols.forEach((bc, i) => {
      const geo = new THREE.ConeGeometry(1.0, H - 0.3, 14, 1, true); const mat = new THREE.MeshBasicMaterial({ color: bc, transparent: true, opacity: 0.1, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
      const cone = new THREE.Mesh(geo, mat); cone.position.y = -(H - 0.3) / 2;
      const pivot = new THREE.Group(); pivot.position.set(5 + i * 2, H, 8 + (i % 2) * 2); pivot.add(cone); this.group.add(pivot);
      this.disposables.push(geo, mat);
      this.anim.push((_dt, t) => { pivot.rotation.x = Math.sin(t * (0.7 + i * 0.2) + i) * 0.55; pivot.rotation.z = Math.cos(t * (0.5 + i * 0.25)) * 0.55; });
      this.lamp(5 + i * 2, 2.8, 8 + (i % 2) * 2, bc);
    });
    this.lamp(14, 2.6, 7, '#2ad8ff'); this.lamp(8, 2.4, 16, '#ff2a9a');
    this.spawn = { x: W / 2, y: 0, z: 2.0, heading: 0 };
    this.exit = { x: W / 2, y: 0, z: 0.9, radius: 1.4 };
    this.portals.push({ id: 'exit', label: 'Press E to leave', x: W / 2, y: 0, z: 0.9, radius: 1.4, target: 'exit' });
  }

  // ═════════════════════════════ RESTAURANT / BUKA ═════════════════════════════
  private buildRestaurant(): void {
    const { W, D, H } = this;
    const name = this.label;
    this.ambient = 0.8;
    this.floorArea(0, 0, W, D, 'tile', '#e8e2d2');
    this.ceiling(0, 0, W, D);
    this.zone('restaurant', 0, 0, W, D);
    this.shell('#f2e6c4', {
      S: [{ pos: W / 2, w: 1.6, h: 2.3, y0: 0, kind: 'door' }, { pos: 3.2, w: 3.6, h: 2.0, y0: 0.7, kind: 'window' }, { pos: W - 3.2, w: 3.6, h: 2.0, y0: 0.7, kind: 'window' }],
      W: [{ pos: 4, w: 1.6, h: 1.4, y0: 1.0, kind: 'window' }, { pos: 10, w: 1.6, h: 1.4, y0: 1.0, kind: 'window' }],
      E: [{ pos: 4, w: 1.6, h: 1.4, y0: 1.0, kind: 'window' }],
    });
    this.sign(W / 2, 3.0, 0.1, 0, 4.0, 0.6, name, '#ffe9b8', '#b32a1a', '#ffffff');
    // food counter + warmers at the back
    this.counter(7, 11.2, 9.0, Math.PI, 0.9, 1.0, '#7a2a1a', '#d8d2c4');
    this.T(7, 11.2); for (let i = 0; i < 6; i++) { this.B.furn.cyl(-3.4 + i * 1.35, 1.12, 0, 0.3, 0.3, 0.22, i % 2 ? '#c95a1a' : '#8a2a1a', 12); this.B.furn.cyl(-3.4 + i * 1.35, 1.25, 0, 0.32, 0.32, 0.03, STEEL, 12); this.B.emis.cyl(-3.4 + i * 1.35, 1.02, 0, 0.26, 0.26, 0.01, '#ffb347', 10); } this.U();
    this.B.glass.box(7, 1.35, 10.8, 9.0, 0.5, 0.02, '#bfe3f2');
    this.anchor('cashier', 12.2, 12.0, Math.PI); this.anchor('cook', 5.5, 12.4, Math.PI); this.anchor('cook', 8.5, 12.4, Math.PI);
    // kitchen pass-through wall
    this.slab('x', D - 1.3, D - 1.1, 0, W, '#e9e5d8', [{ pos: 7, w: 9.2, h: 1.0, y0: 1.0, kind: 'arch' }, { pos: 12.4, w: 1.0, h: 2.1, y0: 0, kind: 'door' }], 3.2);
    this.counter(3.5, D - 0.5, 4.0, Math.PI, 0.7, 0.9, STEEL, '#9ea3a8'); this.counter(10.5, D - 0.5, 4.0, Math.PI, 0.7, 0.9, STEEL, '#9ea3a8');
    // menu board + TV
    this.board(7, 2.4, D - 1.32, Math.PI, 5.2, 1.3, 'TODAY\'S MENU', this.opts.menu ?? DEFAULT_MENU);
    this.tv(W - 0.2, 2.4, 7.2, -Math.PI / 2, 1.3);
    // fridges (drinks) on the left wall
    for (const z of [3.2, 4.4]) { this.T(0.55, z, Math.PI / 2); this.B.furn.box(0, 0.95, 0, 0.7, 1.9, 0.7, '#dfe3e6'); this.B.glass.box(0, 0.95, 0.36, 0.62, 1.6, 0.02, '#bfe3f2'); this.B.emis.box(0, 1.8, 0.32, 0.5, 0.06, 0.02, '#e84a3a'); this.U(); this.col(0.55, z, 0.7, 0.7, Math.PI / 2, 1.9); }
    // tables + plastic chairs
    const cols = ['#e8e8e8', '#d94a2a', '#e8e8e8', '#2a7ad9'];
    let k = 0;
    for (const z of [3.0, 6.0, 8.8]) for (const x of [4.6, 8.0, 11.4]) {
      if (z === 3.0 && x === 4.6) continue;
      this.table(x, z, 1.4, 0.8, 0.74, '#f4f0e4', '#444');
      this.chair(x - 0.45, z - 0.7, 0, cols[k % 4], true); this.chair(x + 0.45, z - 0.7, 0, cols[k % 4], true);
      this.chair(x - 0.45, z + 0.7, Math.PI, cols[(k + 1) % 4], true); this.chair(x + 0.45, z + 0.7, Math.PI, cols[(k + 1) % 4], true);
      if (k % 2 === 0) { this.anchor('guest', x - 0.45, z + 0.7, Math.PI); this.anchor('guest', x + 0.45, z - 0.7, 0); }
      k++;
    }
    this.anchor('waiter', 6.4, 4.6, 0);
    // hand-wash sink by the door + ceiling fans
    this.T(1.2, 1.0, 0); this.B.furn.box(0, 0.45, 0, 0.7, 0.9, 0.5, '#efefec'); this.B.furn.box(0, 1.15, -0.2, 0.04, 0.3, 0.04, '#cfcfcf'); this.U(); this.col(1.2, 1.0, 0.7, 0.5, 0, 1.0);
    for (const [x, z] of [[4, 4.5], [10, 4.5], [7, 8]]) { this.addFan(x, H, z); this.lamp(x, 2.6, z); }
    for (const [x, z] of [[4, 2], [10, 2], [4, 7], [10, 7]]) this.discLight(x, H, z, 0.18);
    this.spawn = { x: W / 2, y: 0, z: 1.8, heading: 0 };
    this.exit = { x: W / 2, y: 0, z: 0.8, radius: 1.3 };
    this.portals.push({ id: 'exit', label: 'Press E to leave', x: W / 2, y: 0, z: 0.8, radius: 1.3, target: 'exit' });
  }

  // ───────────── finalize ─────────────
  private finalize(): void {
    const A = assets();
    const add = (b: Batch, mat: THREE.Material) => { const m = b.toMesh(mat); if (m) this.group.add(m); };
    add(this.B.wall, A.wall); add(this.B.tile, A.tileMat); add(this.B.wood, A.woodMat); add(this.B.furn, A.furn);
    for (const pw of this.pendingWalls) {
      const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
      const mesh = pw.batch.toMesh(mat);
      if (mesh) {
        this.group.add(mesh);
        this.disposables.push(mat);
        this.wallPanels.push({ x0: pw.x0, x1: pw.x1, y0: pw.y0, y1: pw.y1, z0: pw.z0, z1: pw.z1, mesh, material: mat, opacity: 1, exterior: pw.exterior });
      } else {
        mat.dispose();
      }
    }
    this.pendingWalls = [];
    add(this.B.emis, this.emisMat); add(this.B.day, this.dayMat); add(this.B.glass, A.glass);
    this.group.add(new THREE.HemisphereLight(0xfff3df, 0x6b5a48, this.ambient));
    for (let i = 0; i < 3; i++) {
      const pl = new THREE.PointLight(0xffe6bd, 0, this.kind === 'lounge' ? 18 : 16, 1.5);
      pl.position.set(this.spawn.x, 2.6, this.spawn.z);
      this.group.add(pl); this.pool.push(pl);
    }
    this.setDaylight(this.kind === 'lounge' ? 0 : 1);
    // rooftop wants slightly different lighting at night; keep default
  }
}

// ───────────────────────────── Level resolver for lifts ─────────────────────────────
/**
 * Maps portal targets to levels for one hotel:
 *   'hotel:lobby' | 'hotel:floor:N' | 'hotel:rooftop'
 * Plug it into InteriorSystem hooks:  levels: (t) => resolver(t)
 */
export function makeHotelResolver(base: HeroOptions & { floors: number }): (target: string) => HeroInterior | null {
  return (target: string) => {
    if (target === 'hotel:lobby') return new HeroInterior('hotel', base);
    if (target === 'hotel:rooftop') return new HeroInterior('rooftop', base);
    const m = /^hotel:floor:(\d+)$/.exec(target);
    if (m) return new HeroInterior('hotelFloor', { ...base, floor: clamp(parseInt(m[1], 10), 1, base.floors) });
    return null;
  };
}
