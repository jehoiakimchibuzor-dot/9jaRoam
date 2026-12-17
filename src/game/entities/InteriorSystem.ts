/**
 * InteriorSystem.ts  —  9ja Roam
 * ---------------------------------------------------------------------------
 * Glue between the city (NigerianBuildingFactory) and the interiors
 * (HouseInteriorFactory): "Press E to enter", walking indoors (walls, furniture,
 * stairs, gravity), and "Press E to leave".
 *
 *   const factory = new NigerianBuildingFactory({ roadAt });
 *   ... factory.add(...) for every building ...
 *   scene.add(factory.finish());
 *
 *   const interiors = new InteriorSystem(scene, factory.entrances, {
 *     getPlayer: () => player.position,                       // world position (feet)
 *     setPlayer: (p, heading) => { player.position.copy(p); player.rotation.y = heading; },
 *     setCityVisible: (v) => { cityGroup.visible = v; },      // optional: hide city while inside
 *   });
 *
 *   // every frame:
 *   const ui = interiors.update(dt, { moveX, moveZ, interact });
 *   //   moveX/moveZ = desired velocity in WORLD axes (m/s), interact = 'E' pressed this frame
 *   //   ui.prompt = text to show (or null), ui.inside = true while in a house
 *   //   when inside, your normal player movement should be skipped: this system moves the player.
 */
import * as THREE from 'three';
import { InteriorManager, type Portal, type RoomInfo, type WalkableInterior } from './HouseInteriorFactory.ts';
import type { BuildingEntrance } from '../world/NigerianBuildingFactory.ts';
import type { Collider } from '../world/City.ts';

// ───────────────────────────── Door lookup ─────────────────────────────
/** Spatial hash of building entrances (O(1) nearest-door queries). */
export class DoorIndex {
  private cells = new Map<string, BuildingEntrance[]>();
  private readonly cell: number;
  constructor(entrances: BuildingEntrance[], cell = 24) {
    this.cell = cell;
    for (const e of entrances) {
      const k = this.key(e.x, e.z);
      const a = this.cells.get(k);
      if (a) a.push(e); else this.cells.set(k, [e]);
    }
  }
  private key(x: number, z: number): string { return `${Math.floor(x / this.cell)}:${Math.floor(z / this.cell)}`; }

  /** Nearest entrance within maxDist (metres), or null. */
  nearest(x: number, z: number, maxDist: number): BuildingEntrance | null {
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    let best: BuildingEntrance | null = null, bd = maxDist;
    for (let i = -1; i <= 1; i++) {
      for (let j = -1; j <= 1; j++) {
        const a = this.cells.get(`${cx + i}:${cz + j}`);
        if (!a) continue;
        for (const e of a) {
          const d = Math.hypot(e.x - x, e.z - z);
          if (d < bd) { bd = d; best = e; }
        }
      }
    }
    return best;
  }
}

// ───────────────────────────── Indoor movement ─────────────────────────────
/**
 * Capsule-ish walker for interiors: slides along walls/furniture (circle vs AABB),
 * climbs stairs via heightAt(), falls through slab holes.
 */
export class InteriorWalker {
  pos = new THREE.Vector3();
  vy = 0;
  grounded = true;
  radius = 0.3;
  private readonly home: WalkableInterior;
  constructor(home: WalkableInterior) { this.home = home; }

  teleport(x: number, y: number, z: number): void { this.pos.set(x, y, z); this.vy = 0; this.grounded = true; }

  step(dt: number, vx: number, vz: number): void {
    const p = this.pos;
    // horizontal move (sub-stepped so fast movement can't tunnel through thin walls)
    const n = Math.max(1, Math.ceil((Math.hypot(vx, vz) * dt) / 0.12));
    for (let s = 0; s < n; s++) {
      p.x += (vx * dt) / n;
      p.z += (vz * dt) / n;
      this.resolve();
    }
    // vertical: floors, stairs, gravity
    const gy = this.home.heightAt(p.x, p.z, p.y);
    if (gy !== null && p.y <= gy + 0.06 + (this.grounded ? 0.4 : 0) && this.vy <= 0) {
      p.y = gy; this.vy = 0; this.grounded = true;
    } else {
      this.grounded = false;
      this.vy -= 22 * dt;
      p.y += this.vy * dt;
      if (gy !== null && p.y <= gy) { p.y = gy; this.vy = 0; this.grounded = true; }
      if (p.y < -6) this.teleport(this.home.spawn.x, 0, this.home.spawn.z); // safety net
    }
  }

  private resolve(): void {
    const p = this.pos, r = this.radius;
    for (let iter = 0; iter < 3; iter++) {
      let moved = false;
      for (const c of this.home.queryColliders(p.x, p.y, p.z, r)) {
        const cx = Math.max(c.x0, Math.min(p.x, c.x1));
        const cz = Math.max(c.z0, Math.min(p.z, c.z1));
        const dx = p.x - cx, dz = p.z - cz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= r * r) continue;
        if (d2 > 1e-9) {
          const d = Math.sqrt(d2), push = r - d;
          p.x += (dx / d) * push; p.z += (dz / d) * push;
        } else {
          // centre is inside the box → leave through the nearest face
          const l = p.x - c.x0, rr = c.x1 - p.x, f = p.z - c.z0, b = c.z1 - p.z;
          const m = Math.min(l, rr, f, b);
          if (m === l) p.x = c.x0 - r; else if (m === rr) p.x = c.x1 + r; else if (m === f) p.z = c.z0 - r; else p.z = c.z1 + r;
        }
        moved = true;
      }
      if (!moved) break;
    }
  }
}

// ───────────────────────────── The system ─────────────────────────────
export interface InteriorHooks {
  /** Player feet position in WORLD space */
  getPlayer: () => THREE.Vector3;
  /** Called to move the player (world position + heading in radians about Y) */
  setPlayer: (p: THREE.Vector3, heading: number) => void;
  /** Optional: hide the exterior city while inside (saves draw calls) */
  setCityVisible?: (visible: boolean) => void;
  /** Optional level resolver for hero-building portals (lifts between floors). */
  levels?: (target: string) => WalkableInterior | null;
}
export interface InteriorInput {
  /** Desired velocity in world axes (m/s) — used only while inside */
  moveX: number; moveZ: number;
  /** True on the frame the Interact (E) button is pressed */
  interact: boolean;
}
export interface InteriorUI {
  inside: boolean;
  prompt: string | null;
  /** Room the player is in (inside only) */
  room: string | null;
  /** Floor index (0 = ground) while inside */
  floor: number;
}

export class InteriorSystem {
  readonly manager: InteriorManager;
  private doors: DoorIndex;
  private readonly scene: THREE.Scene;
  private current: WalkableInterior | null = null;
  private built = false;
  private walker: InteriorWalker | null = null;
  private entered: BuildingEntrance | null = null;
  private cooldown = 0;
  private activeCameraRoom: RoomInfo | null = null;
  private cachedWorldColliders: Collider[] = [];
  private cachedColliderOwner: WalkableInterior | null = null;
  private readonly _localCam = new THREE.Vector3();
  private readonly _localHead = new THREE.Vector3();
  /** How close (m) the player must be to a door to get the prompt */
  enterRange = 2.0;
  /** 0 = night … 1 = day, forwarded to window panes */
  daylight = 1;

  private readonly hooks: InteriorHooks;
  constructor(scene: THREE.Scene, entrances: BuildingEntrance[], hooks: InteriorHooks, origin?: THREE.Vector3) {
    this.scene = scene;
    this.hooks = hooks;
    this.manager = new InteriorManager(scene, origin);
    this.doors = new DoorIndex(entrances);
  }

  get inside(): boolean { return this.current !== null; }
  get interior(): WalkableInterior | null { return this.current; }

  /** Current room for camera framing, with doorway hysteresis and nearest-room fallback. */
  getCameraRoom(): RoomInfo | null {
    const hi = this.current;
    const w = this.walker;
    if (!hi || !w) return null;
    const p = w.pos;
    const hit = hi.roomAt?.(p.x, p.y, p.z) ?? null;
    const prev = this.activeCameraRoom;
    const floor = Math.max(0, Math.floor((p.y + 0.3) / 3.2));

    if (prev && prev.floor === floor) {
      const inPrevHyst =
        p.x >= prev.x0 - 0.15 && p.x <= prev.x1 + 0.15 &&
        p.z >= prev.z0 - 0.15 && p.z <= prev.z1 + 0.15;
      if (inPrevHyst) {
        if (!hit || hit === prev) return prev;
        // Require crossing 0.12 m into the new room before switching to avoid doorway jitter.
        const deepInNew =
          p.x >= hit.x0 + 0.12 && p.x <= hit.x1 - 0.12 &&
          p.z >= hit.z0 + 0.12 && p.z <= hit.z1 - 0.12;
        if (!deepInNew) return prev;
      }
    }

    if (hit) {
      this.activeCameraRoom = hit;
      return hit;
    }

    const rooms = hi.rooms;
    if (rooms && rooms.length > 0) {
      let best: RoomInfo | null = null;
      let bestDist = Infinity;
      for (const r of rooms) {
        const floorPenalty = r.floor === floor ? 0 : 100;
        const dx = Math.max(r.x0 - p.x, 0, p.x - r.x1);
        const dz = Math.max(r.z0 - p.z, 0, p.z - r.z1);
        const d = floorPenalty + Math.hypot(dx, dz);
        if (d < bestDist) {
          bestDist = d;
          best = r;
        }
      }
      this.activeCameraRoom = best;
      return best;
    }
    return null;
  }

  /** Interior wall/furniture colliders shifted into world space (cached per interior). */
  getWorldCameraColliders(): readonly Collider[] {
    const hi = this.current;
    if (!hi) return [];
    if (this.cachedColliderOwner !== hi) {
      const ox = this.manager.origin.x;
      const oy = this.manager.origin.y;
      const oz = this.manager.origin.z;
      this.cachedWorldColliders = hi.colliders.map((c) => ({
        minX: c.x0 + ox,
        maxX: c.x1 + ox,
        minY: c.y0 + oy,
        maxY: c.y1 + oy,
        minZ: c.z0 + oz,
        maxZ: c.z1 + oz,
      }));
      this.cachedColliderOwner = hi;
    }
    return this.cachedWorldColliders;
  }

  /**
   * Selectively fade only the wall panels obstructing the camera-to-player
   * sightline, restoring all others smoothly.
   */
  updateWallOcclusion(cameraWorldPos: THREE.Vector3, playerWorldHead: THREE.Vector3, dt: number): void {
    const panels = this.current?.wallPanels;
    if (!panels || panels.length === 0) return;
    const ox = this.manager.origin.x;
    const oy = this.manager.origin.y;
    const oz = this.manager.origin.z;
    const cam = this._localCam.set(cameraWorldPos.x - ox, cameraWorldPos.y - oy, cameraWorldPos.z - oz);
    const head = this._localHead.set(playerWorldHead.x - ox, playerWorldHead.y - oy, playerWorldHead.z - oz);
    const dx = cam.x - head.x;
    const dy = cam.y - head.y;
    const dz = cam.z - head.z;
    const damp = Math.min(1, 1 - Math.exp(-12 * Math.max(0.001, dt)));
    const pad = 0.16;

    for (const p of panels) {
      // Never fade exterior walls: city.group is hidden indoors, so fading an
      // exterior wall (e.g. near upstairs windows) exposes the void outside.
      if (p.exterior) {
        if (p.opacity < 1 || p.material.transparent) {
          p.opacity = 1;
          p.material.transparent = false;
          p.material.depthWrite = true;
          p.material.opacity = 1;
          p.material.needsUpdate = true;
        }
        continue;
      }
      // Check segment head -> cam against expanded panel AABB, or camera proximity.
      let tMin = 0;
      let tMax = 1;
      const axes: [number, number, number, number][] = [
        [head.x, dx, p.x0 - pad, p.x1 + pad],
        [head.y, dy, p.y0 - pad, p.y1 + pad],
        [head.z, dz, p.z0 - pad, p.z1 + pad],
      ];
      let hits = true;
      for (const [o, d, b0, b1] of axes) {
        if (Math.abs(d) < 1e-6) {
          if (o < b0 || o > b1) { hits = false; break; }
        } else {
          const t1 = (b0 - o) / d;
          const t2 = (b1 - o) / d;
          tMin = Math.max(tMin, Math.min(t1, t2));
          tMax = Math.min(tMax, Math.max(t1, t2));
          if (tMin > tMax) { hits = false; break; }
        }
      }
      // Also fade if the camera itself is pressed right up against this wall.
      const cx = Math.max(p.x0, Math.min(cam.x, p.x1));
      const cy = Math.max(p.y0, Math.min(cam.y, p.y1));
      const cz = Math.max(p.z0, Math.min(cam.z, p.z1));
      const nearCam = Math.hypot(cam.x - cx, cam.y - cy, cam.z - cz) < 0.25;

      const targetOpacity = (hits || nearCam) ? 0.16 : 1.0;
      p.opacity += (targetOpacity - p.opacity) * damp;
      if (p.opacity >= 0.99) {
        p.opacity = 1;
        if (p.material.transparent) {
          p.material.transparent = false;
          p.material.depthWrite = true;
          p.material.opacity = 1;
          p.material.needsUpdate = true;
        }
      } else {
        if (!p.material.transparent) {
          p.material.transparent = true;
          p.material.depthWrite = false;
          p.material.needsUpdate = true;
        }
        p.material.opacity = p.opacity;
      }
    }
  }

  /** Replace the entrance list (e.g. after streaming in another district) */
  setEntrances(entrances: BuildingEntrance[]): void { this.doors = new DoorIndex(entrances); }

  update(dt: number, input: InteriorInput): InteriorUI {
    this.cooldown = Math.max(0, this.cooldown - dt);
    if (this.current && this.walker) return this.updateInside(dt, input);

    // ── outside: look for a door ──
    const pw = this.hooks.getPlayer();
    const door = this.doors.nearest(pw.x, pw.z, this.enterRange);
    if (door && this.cooldown <= 0) {
      if (input.interact) this.enter(door);
      return { inside: this.inside, prompt: 'Press E to enter', room: null, floor: 0 };
    }
    return { inside: false, prompt: null, room: null, floor: 0 };
  }

  private updateInside(dt: number, input: InteriorInput): InteriorUI {
    const hi = this.current!, w = this.walker!;
    w.step(dt, input.moveX, input.moveZ);
    hi.update(dt, w.pos);
    hi.setDaylight(this.daylight);

    // push the walker's position to the game's player object
    const world = this.manager.toWorld(w.pos);
    const heading = Math.atan2(input.moveX, input.moveZ);
    this.hooks.setPlayer(world, Math.hypot(input.moveX, input.moveZ) > 0.1 ? heading : this.lastHeading);
    if (Math.hypot(input.moveX, input.moveZ) > 0.1) this.lastHeading = heading;

    // Portals (lift up/down, hero exits): walk near + interact to travel.
    const portal = hi.portals?.find(
      (p) => Math.hypot(w.pos.x - p.x, w.pos.z - p.z) < p.radius && Math.abs(w.pos.y - p.y) < 1.6
    );
    if (portal && this.cooldown <= 0) {
      if (input.interact) {
        if (portal.target === 'exit') this.exit();
        else this.switchLevel(portal);
      }
      const portalRoom = hi.roomAt?.(w.pos.x, w.pos.y, w.pos.z);
      return { inside: this.inside, prompt: portal.label, room: portalRoom?.type ?? null, floor: portalRoom?.floor ?? Math.max(0, Math.floor((w.pos.y + 0.3) / 3.2)) };
    }

    const nearExit = w.pos.y < 0.5 && Math.hypot(w.pos.x - hi.exit.x, w.pos.z - hi.exit.z) < hi.exit.radius;
    const room = hi.roomAt?.(w.pos.x, w.pos.y, w.pos.z);
    if (nearExit && this.cooldown <= 0) {
      if (input.interact) this.exit();
      return { inside: this.inside, prompt: 'Press E to leave', room: room?.type ?? null, floor: room?.floor ?? 0 };
    }
    return { inside: true, prompt: null, room: room?.type ?? null, floor: room?.floor ?? Math.max(0, Math.floor((w.pos.y + 0.3) / 3.2)) };
  }
  private lastHeading = 0;

  /** Build the interior for this door and move the player inside. */
  enter(door: BuildingEntrance): void {
    if (this.current) return;
    const hi = this.manager.enter({ id: door.id, width: door.width, depth: door.depth, storeys: door.storeys });
    this.current = hi;
    this.entered = door;
    this.walker = new InteriorWalker(hi);
    this.walker.teleport(hi.spawn.x, 0, hi.spawn.z);
    this.lastHeading = 0;
    this.hooks.setCityVisible?.(false);
    this.hooks.setPlayer(this.manager.toWorld(this.walker.pos), 0);
    this.cooldown = 0.6;
  }

  /** Enter a pre-built interior (hero buildings from HeroInteriorFactory). */
  enterBuilt(hi: WalkableInterior, door: BuildingEntrance): void {
    if (this.current) return;
    this.manager.exit();
    hi.group.position.copy(this.manager.origin);
    this.scene.add(hi.group);
    this.current = hi;
    this.built = true;
    this.entered = door;
    this.walker = new InteriorWalker(hi);
    this.walker.teleport(hi.spawn.x, hi.spawn.y, hi.spawn.z);
    this.lastHeading = hi.spawn.heading;
    this.hooks.setCityVisible?.(false);
    this.hooks.setPlayer(this.manager.toWorld(this.walker.pos), hi.spawn.heading);
    this.cooldown = 0.6;
  }

  private switchLevel(portal: Portal): void {
    const next = this.hooks.levels?.(portal.target);
    if (!next || !this.current) return;
    this.disposeCurrent();
    next.group.position.copy(this.manager.origin);
    this.scene.add(next.group);
    this.current = next;
    this.built = true;
    this.walker = new InteriorWalker(next);
    const sp = portal.spawn ?? next.spawn;
    this.walker.teleport(sp.x, 0, sp.z);
    this.lastHeading = sp.heading;
    this.hooks.setPlayer(this.manager.toWorld(this.walker.pos), sp.heading);
    this.cooldown = 0.6;
  }

  private disposeCurrent(): void {
    if (!this.current) return;
    if (this.built) {
      this.scene.remove(this.current.group);
      this.current.dispose();
      this.built = false;
    } else {
      this.manager.exit();
    }
    this.current = null;
    this.walker = null;
    this.activeCameraRoom = null;
    this.cachedColliderOwner = null;
    this.cachedWorldColliders = [];
  }

  /** Dispose the interior and put the player back on the street, facing away from the door. */
  exit(): void {
    if (!this.current || !this.entered) return;
    const d = this.entered;
    this.disposeCurrent();
    this.hooks.setCityVisible?.(true);
    // street level is y = 0 in this world; replace with your ground-height query if you have terrain
    const out = new THREE.Vector3(d.x + d.nx * 1.8, 0, d.z + d.nz * 1.8);
    this.hooks.setPlayer(out, Math.atan2(d.nx, d.nz));
    this.entered = null;
    this.cooldown = 0.6;
  }
}
