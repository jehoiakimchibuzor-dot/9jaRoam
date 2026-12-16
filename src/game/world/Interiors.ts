import * as THREE from 'three';
import { City, CitySite, SiteKind } from './City';
import { CharacterColors, CharacterRig, HumanoidAnimator } from '../entities/CharacterModel';
import { createNpcCharacter } from '../entities/NpcCharacter';
import { NPC_SKIN_TONES } from '../entities/CharacterSkin.ts';
import { mergeDirectMeshes } from '../entities/MeshMerge';
import { CombatHit } from '../systems/CombatTypes';
import { createHealth, damageHealth, Health } from '../systems/Health';
import { IS_ANDROID } from '../platform';

export type InteriorService = 'shop' | 'food' | 'heal' | 'garage' | 'police' | 'loan' | 'none';

export interface InteriorActor {
  id: string;
  group: THREE.Group;
  home: THREE.Vector3;
  rig: CharacterRig;
  animator: HumanoidAnimator;
  name: string;
  line: string;
  speed: number;
  baseSpeed: number;
  waypoints: THREE.Vector3[];
  waypoint: number;
  pause: number;
  health: Health;
  dead: boolean;
  deadTimer: number;
}

interface InteriorDoor {
  pivot: THREE.Group;
  target: number;
  axis: number;
  lift?: boolean;
}

export interface InteriorPointDef {
  id: string;
  label: string;
  position: THREE.Vector3;
  kind: 'exit' | 'service' | 'npc' | 'loot';
  service?: InteriorService;
  npcName?: string;
  npcLine?: string;
  price?: number;
  reward?: number;
}

export interface InteriorInstance {
  site: CitySite;
  group: THREE.Group;
  colliders: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }>;
  spawn: THREE.Vector3;
  spawnYaw: number;
  points: InteriorPointDef[];
  center: THREE.Vector3;
  roomW: number;
  roomD: number;
  actors: InteriorActor[];
  /** Taller rooms raise the camera ceiling so an upper floor is visible. */
  ceilingY?: number;
  /** Walkable height, used by mansions with a real staircase and upper floor. */
  floorHeightAt?: (x: number, z: number, referenceY: number) => number;
}

interface InteriorWalkable {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  heightAt: (x: number, z: number) => number;
}

const BASE_X = 700;
const ROOM_GAP = 80;
const WALL_H = 3.8;
const ROOM_SCALE_W = 1.75;
const ROOM_SCALE_D = 1.7;
const ACTOR_RADIUS = 0.42;

const materialCache = new Map<number, THREE.MeshStandardMaterial>();

// Shared by every club's cheap ceiling rig: one instanced draw call per room,
// with per-instance colours and no tone mapping so the cans read as neon.
const DISCO_CAN_GEOMETRY = new THREE.BoxGeometry(0.42, 0.14, 0.42);
const DISCO_CAN_MATERIAL = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });

// One instanced strip batch keeps the terminal hall lit at night without a
// separate draw call per panel or a PointLight per fixture.
const TERMINAL_STRIP_GEOMETRY = new THREE.BoxGeometry(1, 0.08, 1);
const TERMINAL_STRIP_MATERIAL = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });

function mat(color: number, roughness = 0.85): THREE.MeshStandardMaterial {
  let material = materialCache.get(color);
  if (!material) {
    material = new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.02 });
    materialCache.set(color, material);
  }
  return material;
}

function addBox(
  parent: THREE.Object3D,
  w: number,
  h: number,
  d: number,
  color: number,
  x: number,
  y: number,
  z: number
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color));
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function addCylinder(
  parent: THREE.Object3D,
  radius: number,
  height: number,
  color: number,
  x: number,
  y: number,
  z: number
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 12), mat(color));
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function addLabel(
  parent: THREE.Object3D,
  text: string,
  x: number,
  y: number,
  z: number,
  w = 4,
  rotationY = 0
): void {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#101820';
    ctx.fillRect(0, 0, 512, 128);
    ctx.strokeStyle = '#ffd24a';
    ctx.lineWidth = 6;
    ctx.strokeRect(5, 5, 502, 118);
    ctx.fillStyle = '#ffd24a';
    let size = 60;
    ctx.font = `bold ${size}px Arial, sans-serif`;
    while (size > 22 && ctx.measureText(text).width > 468) {
      size -= 3;
      ctx.font = `bold ${size}px Arial, sans-serif`;
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 256, 66);
  }
  const texture = new THREE.CanvasTexture(canvas);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, w / 4),
    new THREE.MeshBasicMaterial({ map: texture })
  );
  mesh.position.set(x, y, z);
  mesh.rotation.y = rotationY;
  parent.add(mesh);
}

interface SiteConfig {
  height: number;
  roomW: number;
  roomD: number;
  wallColor: number;
  floorColor: number;
  accent: number;
  service: InteriorService;
  npcName: string;
  npcLine: string;
  signBg: string;
  signFg: string;
}

const SITE_CONFIG: Record<SiteKind, SiteConfig> = {
  hotel: {
    height: 14,
    roomW: 15,
    roomD: 11,
    wallColor: 0xc9b997,
    floorColor: 0x8a6b45,
    accent: 0xf0d878,
    service: 'heal',
    npcName: 'Hotel Clerk',
    npcLine: 'Welcome to Hotel Kano. The lounge dey calm and a room will fix you right up.',
    signBg: '#1a2744',
    signFg: '#f0d878'
  },
  club: {
    height: 8,
    roomW: 15,
    roomD: 11,
    wallColor: 0x3a2a4a,
    floorColor: 0x241a2e,
    accent: 0xff6ad5,
    service: 'none',
    npcName: 'DJ Ayo',
    npcLine: 'Ayo dey play tonight. Keep the party peaceful, abeg.',
    signBg: '#2a1040',
    signFg: '#ff6ad5'
  },
  police: {
    height: 7,
    roomW: 14,
    roomD: 10,
    wallColor: 0xa8b4c0,
    floorColor: 0x6a7682,
    accent: 0x4a7fff,
    service: 'police',
    npcName: 'Desk Sergeant',
    npcLine: 'If you have a report, make it quick. We are watching this area.',
    signBg: '#1a3060',
    signFg: '#e8e8e6'
  },
  market: {
    height: 5,
    roomW: 18,
    roomD: 12,
    wallColor: 0xc9a86a,
    floorColor: 0x8b6b45,
    accent: 0xd4a12f,
    service: 'shop',
    npcName: 'Mama Nkechi',
    npcLine: 'Fresh provisions and ammo for the road. Wetin you need?',
    signBg: '#3a2510',
    signFg: '#ffd24a'
  },
  school: {
    height: 6,
    roomW: 16,
    roomD: 11,
    wallColor: 0xd8d2c2,
    floorColor: 0xb0a48c,
    accent: 0x2f7f5b,
    service: 'none',
    npcName: 'Teacher Bola',
    npcLine: 'The children are in class. Please keep the noise down.',
    signBg: '#173a2b',
    signFg: '#d9f0e2'
  },
  hospital: {
    height: 7,
    roomW: 14,
    roomD: 10,
    wallColor: 0xe0e6e2,
    floorColor: 0xc8d0cc,
    accent: 0x2f9f7a,
    service: 'heal',
    npcName: 'Nurse Ada',
    npcLine: 'You look rough. The doctor dey on ward and we can treat you now.',
    signBg: '#123a2e',
    signFg: '#d9f5ea'
  },
  garage: {
    height: 6.6,
    roomW: 23,
    roomD: 16,
    wallColor: 0x8f969c,
    floorColor: 0x4c5258,
    accent: 0xd4a12f,
    service: 'garage',
    npcName: 'Mechanic Emeka',
    npcLine: 'Bring your ride around. I go fix am sharp sharp.',
    signBg: '#26292e',
    signFg: '#ffd24a'
  },
  restaurant: {
    height: 4.5,
    roomW: 13,
    roomD: 10,
    wallColor: 0xd8ba8a,
    floorColor: 0x9a6b3f,
    accent: 0xc94b33,
    service: 'food',
    npcName: 'Mama Put',
    npcLine: 'Rice, beans, ewa agoyin. Eat well before you hit the road.',
    signBg: '#3a1810',
    signFg: '#ffd9a0'
  },
  shop: {
    height: 4.2,
    roomW: 12,
    roomD: 9,
    wallColor: 0xbfa58a,
    floorColor: 0x8a7052,
    accent: 0x2f6fa8,
    service: 'shop',
    npcName: 'Shopkeeper Yemi',
    npcLine: 'We get ammo, medicine, and streetwear too. Need a fresh look?',
    signBg: '#10263a',
    signFg: '#cfe8ff'
  },
  house: {
    height: 4.6,
    roomW: 12,
    roomD: 9,
    wallColor: 0xcdbb9e,
    floorColor: 0x7a5a38,
    accent: 0xd4a12f,
    service: 'none',
    npcName: 'Hauwa',
    npcLine: 'Thank you for bringing the generator fuel. We can finish dinner before the light comes back.',
    signBg: '#2c2010',
    signFg: '#ffd9a0'
  },
  fuel: {
    height: 4.5,
    roomW: 12,
    roomD: 9,
    wallColor: 0xd8d8d0,
    floorColor: 0x7a8086,
    accent: 0xd43a2a,
    service: 'shop',
    npcName: 'Fuel Attendant',
    npcLine: 'Snacks, drinks, and supplies. No fuel for walking shoes.',
    signBg: '#3a1210',
    signFg: '#ffd9a0'
  }
};

const MICROFINANCE_CONFIG: SiteConfig = {
  height: 5.2,
  roomW: 13,
  roomD: 10,
  wallColor: 0xc6d8c2,
  floorColor: 0x7d8f78,
  accent: 0x218451,
  service: 'loan',
  npcName: 'Microfinance Agent',
  npcLine: 'Need a small bridge till payday? This is a game loan with clear repayment terms.',
  signBg: '#154b35',
  signFg: '#e5f5df'
};

const GARAGE_LOBBY_CONFIG: SiteConfig = {
  height: 5.2,
  roomW: 14,
  roomD: 10,
  wallColor: 0xc3b69e,
  floorColor: 0x777269,
  accent: 0xd4a12f,
  service: 'none',
  npcName: 'Garage Receptionist',
  npcLine: 'Welcome to Okada Garage. The workshop entrance is next door.',
  signBg: '#303c3f',
  signFg: '#ffd24a'
};

const COMPANY_OFFICE_CONFIG: SiteConfig = {
  height: 5.2,
  roomW: 15,
  roomD: 11,
  wallColor: 0xc8d2d8,
  floorColor: 0x786e62,
  accent: 0x2f6fa8,
  service: 'none',
  npcName: 'Office Receptionist',
  npcLine: 'Riverbend Offices is closed to the public. Keep it moving, abeg.',
  signBg: '#132b45',
  signFg: '#cfe8ff'
};

const AIRPORT_TERMINAL_CONFIG: SiteConfig = {
  height: 6.4,
  roomW: 20,
  roomD: 13,
  wallColor: 0xd8e0e6,
  floorColor: 0x5d6974,
  accent: 0x3a7fd4,
  service: 'none',
  npcName: 'Terminal Attendant',
  npcLine: '9JA International Terminal. Documents ready, then follow the blue queue line.',
  signBg: '#0d1b2a',
  signFg: '#8fd8ff'
};

// Sabon Gari bar keeps the club layout, actors and service; only the palette
// changes so the appended site reads as a different venue.
const SABON_GARI_BAR_CONFIG: SiteConfig = {
  ...SITE_CONFIG.club,
  wallColor: 0x43243a,
  floorColor: 0x2b1b26,
  accent: 0xffa63d,
  signBg: '#3a1424',
  signFg: '#ffcf6a'
};

// The provision store is an ordinary shop, including its 'shop' service point.
const PROVISION_STORE_CONFIG: SiteConfig = {
  ...SITE_CONFIG.shop
};

const HOUSE_CONFIGS: Record<string, SiteConfig> = {
  'house-maple': {
    height: 4.6, roomW: 12, roomD: 9,
    wallColor: 0xd8c7a8, floorColor: 0x7d5c3a, accent: 0xd4a12f,
    service: 'none', npcName: 'Aunty Ngozi',
    npcLine: 'Welcome to Maple Court. Make yourself at home.',
    signBg: '#2c2010', signFg: '#ffd9a0'
  },
  'house-cedar': {
    height: 4.8, roomW: 13, roomD: 10,
    wallColor: 0xe0d2ae, floorColor: 0x8a6642, accent: 0x2f8f6a,
    service: 'none', npcName: 'Housekeep Sade',
    npcLine: 'Cedar Villa is spotless. Rest here whenever you need.',
    signBg: '#14342a', signFg: '#d9f5e2'
  },
  'house-baobab': {
    height: 4.4, roomW: 12, roomD: 10,
    wallColor: 0xc4aa82, floorColor: 0x6f5236, accent: 0xc98a2f,
    service: 'none', npcName: 'Uncle Bello',
    npcLine: 'Baobab House has stood a long time. You are safe here.',
    signBg: '#352612', signFg: '#ffd9a0'
  },
  'house-estate': {
    height: 5.2, roomW: 14, roomD: 11,
    wallColor: 0xe6ddc6, floorColor: 0x92704b, accent: 0x3a7fd4,
    service: 'none', npcName: 'Estate Caretaker',
    npcLine: 'Estate Gate is yours now. Park any ride out front.',
    signBg: '#152b45', signFg: '#dcecff'
  },
  // Ground and upper floors share one tall shell so the staircase stays inside
  // the same save-stable room index. Emissive fixtures keep the light budget low.
  'lemo-mansion': {
    height: 8.2, roomW: 34, roomD: 20,
    wallColor: 0xefe4c8, floorColor: 0xa98a60, accent: 0xd4af63,
    service: 'none', npcName: 'Caretaker Tunde',
    npcLine: 'Welcome to Rijiyar Lemo. Make yourself at home — the parlour and kitchen are downstairs, the family rooms are up the stairs.',
    signBg: '#1b2b33', signFg: '#ffe0a3'
  }
};

function siteConfig(site: CitySite): SiteConfig {
  if (site.id === 'lapo-office') return MICROFINANCE_CONFIG;
  if (site.id === 'garage-lobby') return GARAGE_LOBBY_CONFIG;
  if (site.id === 'riverbend-offices') return COMPANY_OFFICE_CONFIG;
  if (site.id === 'airport-terminal') return AIRPORT_TERMINAL_CONFIG;
  if (site.id === 'sabon-gari-bar') return SABON_GARI_BAR_CONFIG;
  if (site.id === 'provision-store') return PROVISION_STORE_CONFIG;
  if (HOUSE_CONFIGS[site.id]) return HOUSE_CONFIGS[site.id];
  return SITE_CONFIG[site.kind];
}

export class Interiors {
  readonly instances: InteriorInstance[] = [];
  private byId = new Map<string, InteriorInstance>();
  private active: InteriorInstance | null = null;
  private markers: THREE.Group = new THREE.Group();
  private markerTime = 0;
  private outdoor: THREE.Object3D[] = [];
  private extraOutdoor: THREE.Object3D[] = [];
  private doors = new Map<string, InteriorDoor>();
  private onKilled: ((position: THREE.Vector3) => void) | null = null;

  constructor(
    private scene: THREE.Scene,
    private city: City
  ) {
    this.outdoor = [city.group];
    this.scene.add(this.markers);
    // Sabon Gari locations are temporarily NOT enterable (owner direction
    // while the map/roads/compound fixes land): build no interiors, doors or
    // markers there. Game also suppresses site entry for this world type.
    if (city.worldType === 'sabon-gari') return;
    let index = 0;
    for (const site of city.sites) {
      const interior = this.buildInterior(site, index);
      this.instances.push(interior);
      this.byId.set(site.id, interior);
      // Keep every room hidden until entered: invisible groups are skipped by the
      // renderer, so their lights and geometry cost nothing outdoors.
      interior.group.visible = false;
      this.scene.add(interior.group);
      index += 1;
      if (site.buildShell) this.buildExterior(site);
      this.buildEntranceDoor(site);
      this.buildEntranceMarker(site);
    }
  }

  get isInside(): boolean {
    return this.active !== null;
  }

  get activeInterior(): InteriorInstance | null {
    return this.active;
  }

  get activeColliders(): InteriorInstance['colliders'] {
    return this.active?.colliders ?? [];
  }

  get points(): InteriorPointDef[] {
    return this.active?.points ?? [];
  }

  setOutdoorRoots(roots: THREE.Object3D[]): void {
    this.outdoor = [...roots, ...this.extraOutdoor];
  }

  setEntranceOpen(siteId: string, open: boolean): void {
    const door = this.doors.get(`out:${siteId}`);
    if (door) door.target = open ? (door.lift ? 3.35 : 1.55 * door.axis) : 0;
  }

  setInteriorDoorOpen(siteId: string, open: boolean): void {
    const door = this.doors.get(`in:${siteId}`);
    if (door) door.target = open ? 1.5 : 0;
  }

  get activeActors(): InteriorActor[] {
    return this.active?.actors ?? [];
  }

  actorNear(position: THREE.Vector3, range: number): InteriorActor | null {
    const actors = this.active?.actors;
    if (!actors) return null;
    let best: InteriorActor | null = null;
    let bestDistance = range;
    for (const actor of actors) {
      if (actor.dead) continue;
      const distance = Math.hypot(
        actor.group.position.x - position.x,
        actor.group.position.z - position.z
      );
      if (distance < bestDistance) {
        bestDistance = distance;
        best = actor;
      }
    }
    return best;
  }

  pushOutActors(position: THREE.Vector3, radius: number): void {
    const actors = this.active?.actors;
    if (!actors) return;
    for (const actor of actors) {
      if (actor.dead) continue;
      const dx = position.x - actor.group.position.x;
      const dz = position.z - actor.group.position.z;
      const distance = Math.hypot(dx, dz);
      const min = radius + ACTOR_RADIUS;
      if (distance >= min || distance < 0.0001) continue;
      const push = (min - distance) / distance;
      position.x += dx * push;
      position.z += dz * push;
    }
  }

  raycast(origin: THREE.Vector3, dir: THREE.Vector3, range: number): CombatHit | null {
    const actors = this.active?.actors;
    if (!actors) return null;
    let target: InteriorActor | null = null;
    let best = Infinity;
    let bestPoint: THREE.Vector3 | null = null;

    for (const actor of actors) {
      if (actor.dead) continue;
      const center = actor.group.position.clone().setY(1.0);
      const to = center.clone().sub(origin);
      const along = to.dot(dir);
      if (along < 0.4 || along > range || along >= best) continue;
      const closest = origin.clone().addScaledVector(dir, along);
      if (closest.distanceTo(center) > 0.62) continue;
      best = along;
      target = actor;
      bestPoint = closest;
    }

    if (!target || !bestPoint) return null;

    const victim = target;
    const point = bestPoint.clone();
    const from = origin.clone();
    return {
      point,
      distance: best,
      kind: 'pedestrian',
      label: victim.name,
      hit: (damage) => {
        if (victim.dead) return false;
        return this.hitActor(victim, damage, from);
      }
    };
  }

  punchNear(
    at: THREE.Vector3,
    forward: THREE.Vector3,
    damage: number
  ): { killed: boolean; point: THREE.Vector3 } | null {
    const actors = this.active?.actors;
    if (!actors) return null;
    let target: InteriorActor | null = null;
    let best = Infinity;
    for (const actor of actors) {
      if (actor.dead) continue;
      const dx = actor.group.position.x - at.x;
      const dz = actor.group.position.z - at.z;
      const distance = Math.hypot(dx, dz);
      if (distance > 2.1 || distance < 0.001) continue;
      const facing = (dx * forward.x + dz * forward.z) / distance;
      if (facing < 0.25) continue;
      if (distance < best) {
        best = distance;
        target = actor;
      }
    }
    if (!target) return null;
    const point = target.group.position.clone().setY(1.05);
    return { killed: this.hitActor(target, damage, at), point };
  }

  setKilledCallback(callback: (position: THREE.Vector3) => void): void {
    this.onKilled = callback;
  }

  private hitActor(actor: InteriorActor, damage: number, at: THREE.Vector3): boolean {
    const killed = damageHealth(actor.health, damage, performance.now() / 1000);
    this.panicActors(at, 6);
    if (!killed) return false;
    actor.dead = true;
    actor.speed = 0;
    actor.group.rotation.z = (Math.random() < 0.5 ? 1 : -1) * (Math.PI / 2 - 0.08);
    actor.group.position.y += 0.1;
    this.onKilled?.(actor.group.position.clone());
    return true;
  }

  private panicActors(at: THREE.Vector3, radius: number): void {
    for (const actor of this.active?.actors ?? []) {
      if (actor.dead) continue;
      const distance = Math.hypot(actor.group.position.x - at.x, actor.group.position.z - at.z);
      if (distance < radius) {
        actor.speed = 2.4;
        actor.pause = 0;
      }
    }
  }

  enter(siteId: string): InteriorInstance | null {
    const interior = this.byId.get(siteId);
    if (!interior) return null;
    for (const root of this.outdoor) root.visible = false;
    for (const instance of this.instances) instance.group.visible = false;
    interior.group.visible = true;
    this.active = interior;
    return interior;
  }

  exit(): { position: THREE.Vector3; yaw: number } | null {
    const active = this.active;
    if (!active) return null;
    active.group.visible = false;
    this.active = null;
    for (const root of this.outdoor) root.visible = true;
    const site = active.site;
    const yaw = site.facing + Math.PI;
    const x = site.entranceX + Math.sin(yaw) * 1.6;
    const z = site.entranceZ + Math.cos(yaw) * 1.6;
    return {
      position: new THREE.Vector3(x, this.city.groundHeightAt(x, z), z),
      yaw
    };
  }

  update(dt: number): void {
    this.markerTime += dt;
    for (const marker of this.markers.children) {
      marker.rotation.y += dt * 1.6;
      marker.position.y = marker.userData.baseY + Math.sin(this.markerTime * 2 + marker.userData.phase) * 0.18;
    }

    for (const door of this.doors.values()) {
      const current = door.lift ? door.pivot.position.y : door.pivot.rotation.y;
      const delta = door.target - current;
      if (Math.abs(delta) > 0.002) {
        const next = current + delta * (1 - Math.exp(-11 * dt));
        if (door.lift) door.pivot.position.y = next;
        else door.pivot.rotation.y = next;
      }
    }

    const actors = this.active?.actors;
    if (!actors) return;
    for (const actor of actors) {
      if (actor.dead) {
        actor.deadTimer += dt;
        continue;
      }
      if (actor.pause > 0) {
        actor.pause -= dt;
        actor.animator.update(actor.rig, dt, 0, 1.8);
        continue;
      }
      const target = actor.waypoints[actor.waypoint];
      if (!target) continue;
      const dx = target.x - actor.group.position.x;
      const dz = target.z - actor.group.position.z;
      const distance = Math.hypot(dx, dz);
      if (distance < 0.24) {
        actor.waypoint = (actor.waypoint + 1) % actor.waypoints.length;
        actor.pause = 0.4 + Math.random() * 2.4;
        continue;
      }
      const step = Math.min(actor.speed * dt, distance);
      actor.group.position.x += (dx / distance) * step;
      actor.group.position.z += (dz / distance) * step;
      actor.group.rotation.y = Math.atan2(dx, dz);
      actor.animator.update(actor.rig, dt, actor.speed, 1.8);
    }
  }

  private buildExterior(site: CitySite): void {
    const cfg = siteConfig(site);
    const group = new THREE.Group();
    const h = cfg.height;
    const x = site.x;
    const z = site.z;
    const w = site.width;
    const d = site.depth;
    const t = 0.45;
    const doorW = site.kind === 'garage' ? 5.2 : 1.7;
    const doorH = site.kind === 'garage' ? 3.2 : 2.5;
    const frontX = site.entranceX + site.side * 1.9;
    const frontWallX = frontX + site.side * (t / 2);
    const backWallX = x + site.side * (w / 2 - t / 2);
    const sideSeg = Math.max(0.1, (d - doorW) / 2);

    // Side walls (along the depth edges) and the back wall.
    addBox(group, w, h, t, cfg.wallColor, x, h / 2, z - d / 2 + t / 2);
    addBox(group, w, h, t, cfg.wallColor, x, h / 2, z + d / 2 - t / 2);
    addBox(group, t, h, d, cfg.wallColor, backWallX, h / 2, z);

    // Front wall split around a real doorway.
    addBox(group, t, h, sideSeg, cfg.wallColor, frontWallX, h / 2, z - d / 2 + sideSeg / 2);
    addBox(group, t, h, sideSeg, cfg.wallColor, frontWallX, h / 2, z + d / 2 - sideSeg / 2);
    addBox(group, t, h - doorH, doorW, cfg.wallColor, frontWallX, doorH + (h - doorH) / 2, z);

    addBox(group, w + 0.3, 0.4, d + 0.3, cfg.accent, x, h + 0.2, z);
    addBox(group, w + 0.2, 0.5, d + 0.2, 0x8a8272, x, 0.25, z);
    addBox(group, w - t * 2, 0.1, d - t * 2, cfg.floorColor, x, 0.06, z);

    // Door frame and a warm light so the opening reads as an entrance.
    addBox(group, 0.16, doorH + 0.18, 0.14, cfg.accent, frontX - site.side * 0.04, (doorH + 0.18) / 2, z - doorW / 2 - 0.07);
    addBox(group, 0.16, doorH + 0.18, 0.14, cfg.accent, frontX - site.side * 0.04, (doorH + 0.18) / 2, z + doorW / 2 + 0.07);
    addBox(group, 0.16, 0.18, doorW + 0.28, cfg.accent, frontX - site.side * 0.04, doorH + 0.09, z);
    const threshold = new THREE.Mesh(
      new THREE.BoxGeometry(1.1, 0.06, doorW),
      new THREE.MeshStandardMaterial({ color: 0x1d211f, roughness: 0.9 })
    );
    threshold.position.set(frontX + site.side * 0.55, 0.11, z);
    group.add(threshold);

    const sign = new THREE.Group();
    addLabel(sign, site.label, 0, 0, 0, Math.min(6, site.width * 0.8));
    sign.position.set(frontX - site.side * 0.16, h - 1.1, z);
    sign.rotation.y = site.side * (Math.PI / 2);
    group.add(sign);

    const lightColor = cfg.accent;
    const doorGlow = new THREE.PointLight(lightColor, 7, 9, 1.8);
    doorGlow.position.set(frontX - site.side * 0.9, 2.4, z);
    if (!IS_ANDROID) group.add(doorGlow);

    this.scene.add(group);
    this.extraOutdoor.push(group);

    // Batch the static shell boxes into one vertex-colored mesh; the sign group stays separate.
    mergeDirectMeshes(group, 'vertexColor');

    const addCollider = (x0: number, x1: number, z0: number, z1: number): void => {
      this.city.colliders.push({
        minX: Math.min(x0, x1),
        maxX: Math.max(x0, x1),
        minZ: Math.min(z0, z1),
        maxZ: Math.max(z0, z1)
      });
    };

    addCollider(x - w / 2, x + w / 2, z - d / 2, z - d / 2 + t);
    addCollider(x - w / 2, x + w / 2, z + d / 2 - t, z + d / 2);
    addCollider(backWallX - t / 2, backWallX + t / 2, z - d / 2, z + d / 2);
    addCollider(frontWallX - t / 2, frontWallX + t / 2, z - d / 2, z - d / 2 + sideSeg);
    addCollider(frontWallX - t / 2, frontWallX + t / 2, z + d / 2 - sideSeg, z + d / 2);

  }

  private buildEntranceDoor(site: CitySite): void {
    // The terminal already has its own glass frontage; a side-hinged roadside
    // door would sit at the wrong wall and float beside the approach road.
    if (site.id === 'airport-terminal') return;
    const cfg = siteConfig(site);
    const frontX = site.buildShell
      ? site.entranceX + site.side * 1.9
      : site.x - site.side * (site.width / 2);
    const doorW = site.kind === 'garage' ? 5.2 : site.buildShell ? 1.7 : 2.4;
    const doorH = site.kind === 'garage' ? 3.2 : 2.42;
    const group = new THREE.Group();

    if (site.kind === 'garage') {
      const panel = new THREE.Group();
      panel.position.set(frontX, 0, site.z);
      group.add(panel);
      const slatCount = 18;
      const slatHeight = doorH / slatCount;
      for (let i = 0; i < slatCount; i += 1) {
        addBox(
          panel,
          0.14,
          slatHeight * 0.76,
          doorW - 0.12,
          i % 3 === 0 ? 0x7d8789 : 0x566164,
          0,
          slatHeight * (i + 0.5),
          0
        );
      }
      for (const side of [-1, 1]) {
        addBox(group, 0.28, doorH + 0.25, 0.2, 0x424a4c, frontX, doorH / 2, site.z + side * (doorW / 2 + 0.13));
      }
      addBox(group, 0.34, 0.42, doorW + 0.55, 0x353d40, frontX, doorH + 0.22, site.z);
      addLabel(group, 'OKADA GARAGE · AUTO SERVICE', frontX - site.side * 0.42, doorH + 0.55, site.z, 7.1, -site.side * (Math.PI / 2));
      this.scene.add(group);
      this.extraOutdoor.push(group);
      this.doors.set(`out:${site.id}`, { pivot: panel, target: 0, axis: site.side, lift: true });
      return;
    }

    const hingeX = frontX - site.side * 0.06;
    const hingeZ = site.z - doorW / 2;
    const pivot = new THREE.Group();
    pivot.position.set(hingeX, 0, hingeZ);
    group.add(pivot);

    addBox(pivot, 0.11, doorH, doorW - 0.05, 0x6a4a2e, 0, doorH / 2, doorW / 2);
    addBox(pivot, 0.14, 0.95, doorW - 0.62, 0x2e4448, 0, 1.72, doorW / 2);
    addBox(pivot, 0.14, 0.1, doorW - 0.5, cfg.accent, 0, 1.23, doorW / 2);
    addBox(pivot, 0.15, 0.06, 0.24, 0xd8c070, 0.01, 1.06, doorW - 0.28);
    addBox(pivot, 0.12, 0.24, 0.12, 0x3a2c1e, 0, 0.14, 0.28);

    pivot.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
    mergeDirectMeshes(pivot, 'vertexColor');

    addLabel(group, 'OPEN', frontX - site.side * 0.16, doorH + 0.32, site.z, 1.5, -site.side * (Math.PI / 2));

    this.scene.add(group);
    this.extraOutdoor.push(group);
    this.doors.set(`out:${site.id}`, { pivot, target: 0, axis: site.side });
  }

  private buildActors(
    site: CitySite,
    cfg: SiteConfig,
    group: THREE.Group,
    baseX: number,
    roomW: number,
    roomD: number
  ): InteriorActor[] {
    const actors: InteriorActor[] = [];
    const wx = roomW / 2 - 3.6;
    const wz = roomD / 2 - 3.2;
    const workshopEndX = baseX + roomW / 2 - 10;
    const ring: Array<[number, number]> = site.kind === 'garage'
      ? [
          [baseX - roomW / 2 + 4, wz],
          [workshopEndX - 3, wz],
          [workshopEndX - 3, -wz * 0.35],
          [baseX - roomW / 2 + 4, -wz * 0.35]
        ]
      : [
      [baseX - wx * 0.55, wz],
      [baseX + wx * 0.55, wz],
      [baseX + wx * 0.55, -wz * 0.35],
      [baseX - wx * 0.55, -wz * 0.35]
        ];

    const specs: Array<{
      name: string;
      line: string;
      shirt: number;
      pants: number;
      cap?: boolean;
      headwrap?: boolean;
      glasses?: boolean;
      vest?: boolean;
      hairStyle?: 'fade' | 'afro' | 'bald';
      speed: number;
      start: [number, number];
      path: Array<[number, number]>;
    }> = [];

    if (site.id === 'airport-terminal') {
      specs.push(
        {
          name: 'Security Bola',
          line: 'Documents out. No shortcuts through the security lane, abeg.',
          shirt: 0x24405f,
          pants: 0x1b2a3a,
          cap: true,
          speed: 0.75,
          start: [baseX - 8, 5.0],
          path: [
            [baseX - 8, 5.0],
            [baseX - 5, 5.0],
            [baseX - 5, 8.0],
            [baseX - 8, 8.0]
          ]
        },
        {
          name: 'Traveller Zainab',
          line: 'My flight dey board soon. I just dey wait for the gate call.',
          shirt: 0x63398c,
          pants: 0x3a2a40,
          headwrap: true,
          speed: 0.6,
          start: [baseX + 2, 6.0],
          path: [
            [baseX + 2, 6.0],
            [baseX + 5, 6.0],
            [baseX + 5, 9.0],
            [baseX + 2, 9.0]
          ]
        },
        {
          name: 'Porter Musa',
          line: 'I go carry your luggage. Just no forget the tip, oga.',
          shirt: 0x2f6fa8,
          pants: 0x22304a,
          speed: 0.7,
          start: [baseX - 11, -4.0],
          path: [
            [baseX - 11, -4.0],
            [baseX - 9, -4.0],
            [baseX - 9, -1.5],
            [baseX - 11, -1.5]
          ]
        },
        {
          name: 'Captain Nnaemeka',
          line: 'Cockpit is locked, but the terminal canteen dey open. Fly safe.',
          shirt: 0x12375d,
          pants: 0x10243a,
          cap: true,
          speed: 0.65,
          start: [baseX + 3, -1.0],
          path: [
            [baseX + 3, -1.0],
            [baseX + 6, -1.0],
            [baseX + 6, 2.0],
            [baseX + 3, 2.0]
          ]
        },
        {
          name: 'First Officer Ada',
          line: 'We dey wait for the gate call. Documents all correct now.',
          shirt: 0x1d5079,
          pants: 0x16283a,
          cap: true,
          glasses: true,
          speed: 0.7,
          start: [baseX + 8, -4.0],
          path: [
            [baseX + 8, -4.0],
            [baseX + 10, -4.0],
            [baseX + 10, -1.5],
            [baseX + 8, -1.5]
          ]
        }
      );
    } else if (site.kind === 'hospital') {
      const front = roomD / 2 - 4.0;
      const mid = roomD / 2 - 7.2;
      specs.push(
        {
          name: 'Nurse Ada',
          line: 'Hold still, I go treat you. The doctor dey come.',
          shirt: 0xf4f8f5,
          pants: 0xd2e4dc,
          cap: true,
          speed: 1.0,
          start: [baseX - 3.5, front],
          path: [
            [baseX - 3.5, front],
            [baseX + 6.5, front],
            [baseX + 6.5, mid],
            [baseX - 3.5, mid]
          ]
        },
        {
          name: 'Nurse Chika',
          line: 'Ward round now. No loud noise, patients dey rest.',
          shirt: 0xe8f2ee,
          pants: 0xc6d8d0,
          cap: true,
          speed: 1.15,
          start: [baseX + 4.0, -roomD / 2 + 3.4],
          path: [
            [baseX + 4.0, -roomD / 2 + 3.4],
            [baseX + 4.0, mid],
            [baseX - 4.0, mid],
            [baseX - 4.0, -roomD / 2 + 3.4]
          ]
        },
        {
          name: 'Patient Emeka',
          line: 'My chest dey pain me small. Abeg, help me call nurse.',
          shirt: 0xbcd2dc,
          pants: 0xa8bcc6,
          speed: 0.55,
          start: [baseX - 1.8, front - 0.8],
          path: [
            [baseX - 1.8, front - 0.8],
            [baseX + 1.8, front - 0.8],
            [baseX + 1.8, mid - 0.6],
            [baseX - 1.8, mid - 0.6]
          ]
        },
        {
          name: 'Patient Bisi',
          line: 'I wan go home. This bed no comfortable at all.',
          shirt: 0xc8d4e0,
          pants: 0xb4c2cc,
          speed: 0.5,
          start: [baseX + 2.4, mid - 1.2],
          path: [
            [baseX + 2.4, mid - 1.2],
            [baseX + 6.0, mid - 1.2],
            [baseX + 6.0, front - 1.6],
            [baseX + 2.4, front - 1.6]
          ]
        },
        {
          name: 'Patient Tunde',
          line: 'Nurse say I go fit go home tomorrow. Thank God.',
          shirt: 0xd4dce2,
          pants: 0xbcc8ce,
          speed: 0.6,
          start: [baseX - 5.0, mid],
          path: [
            [baseX - 5.0, mid],
            [baseX - 5.0, front - 1.2],
            [baseX - 1.0, front - 1.2]
          ]
        },
        {
          name: 'Doctor Nwosu',
          line: 'Doctor dey on ward. Breathe in, breathe out, we go sort am.',
          shirt: 0xf1f4f2,
          pants: 0x2f4a5a,
          glasses: true,
          speed: 0.65,
          start: [baseX + 9.0, 0.6],
          path: [
            [baseX + 8.2, 0.4],
            [baseX + 10.2, 0.4],
            [baseX + 10.2, 1.7],
            [baseX + 8.2, 1.7]
          ]
        }
      );
    } else if (site.kind === 'police') {
      specs.push(
        {
          name: 'Officer Musa',
          line: 'Keep your hands where I can see them. Wetin you want?',
          shirt: 0x243c6e,
          pants: 0x1c2a48,
          cap: true,
          speed: 0.8,
          start: [baseX + 3.5, wz * 0.5],
          path: ring
        },
        {
          name: 'Officer Ngozi',
          line: 'If you see any trouble, report am. We dey patrol.',
          shirt: 0x2c4a80,
          pants: 0x1c2a48,
          cap: true,
          speed: 0.9,
          start: [baseX - 3.0, -wz * 0.3],
          path: ring
        }
      );
    } else if (site.kind === 'club') {
      for (let i = 0; i < 4; i += 1) {
        specs.push({
          name: ['DJ Ayo', 'Dancer Tola', 'Dancer Kele', 'Barman Sunny'][i],
          line: ['Make we groove!', 'The beat dey sweet!', 'Buy me a drink, now now.', 'Cold beer dey here, oga.'][i],
          shirt: [0xff6ad5, 0x4a7fff, 0xd4a12f, 0x2f7f5b][i],
          pants: [0x2a2035, 0x22252e, 0x3a2a40, 0x1a1a22][i],
          speed: 1.1,
          start: [baseX - 4 + i * 3.5, wz * 0.4],
          path: ring
        });
      }
    } else if (site.kind === 'restaurant' || site.kind === 'market' || site.kind === 'shop' || site.kind === 'fuel') {
      for (let i = 0; i < 3; i += 1) {
        specs.push({
          name: ['Customer Dayo', 'Customer Halima', 'Customer Nkechi'][i],
          line: ['Abeg, give me one plate.', 'How much be this one?', 'Add small pepper for me.'][i],
          shirt: [0xc94b33, 0x2f7f5b, 0x63398c][i],
          pants: [0x2c2c30, 0x3f4a5c, 0x6b5b43][i],
          headwrap: i === 2,
          speed: 0.75,
          start: [baseX + 2.0 + i * 2.0, wz * 0.3],
          path: ring
        });
      }
    } else if (site.kind === 'school') {
      for (let i = 0; i < 3; i += 1) {
        specs.push({
          name: ['Student Femi', 'Student Ada', 'Teacher Grace'][i],
          line: ['We dey learn computer today.', 'Teacher say no running inside class.', 'Sit down and open your book.'][i],
          shirt: [0x2f6fa8, 0x2f6fa8, 0xd4a12f][i],
          pants: [0x22304a, 0x22304a, 0x3a3a3a][i],
          glasses: i === 2,
          speed: 0.9,
          start: [baseX - 2.5 + i * 3.5, wz * 0.4],
          path: ring
        });
      }
    } else if (site.kind === 'hotel') {
      specs.push(
        {
          name: 'Bellhop Sunday',
          line: 'Welcome, oga. Your room dey ready upstairs.',
          shirt: 0xf0d878,
          pants: 0x1a2744,
          cap: true,
          speed: 0.8,
          start: [baseX + 4.0, wz * 0.4],
          path: ring
        },
        {
          name: 'Cleaner Ify',
          line: 'Sorry, I dey clean this side. Mind your shoes.',
          shirt: 0x7fb8a0,
          pants: 0x2f4a3a,
          headwrap: true,
          speed: 0.7,
          start: [baseX - 4.0, -wz * 0.2],
          path: ring
        },
        {
          name: 'Guest Nneka',
          line: 'I booked one night. The city no dey sleep, but my room go quiet.',
          shirt: 0x63398c,
          pants: 0x3a2a40,
          headwrap: true,
          speed: 0.55,
          start: [baseX - 8.4, 3.8],
          path: [
            [baseX - 8.4, 3.8],
            [baseX - 6.8, 5.0],
            [baseX - 6.8, 2.6],
            [baseX - 8.4, 2.6]
          ]
        }
      );
    } else if (site.kind === 'garage') {
      specs.push(
        {
          name: 'Apprentice Ife',
          line: 'Bring the motor, I go check the engine.',
          shirt: 0xb03028,
          pants: 0x2f343a,
          speed: 0.8,
          start: [baseX + 2.0, wz * 0.4],
          path: ring
        },
        {
          name: 'Mechanic Sule',
          line: 'This engine don suffer. You get money?',
          shirt: 0x3a3d4a,
          pants: 0x2c2c30,
          cap: true,
          speed: 0.75,
          start: [baseX + 4.0, -wz * 0.25],
          path: ring
        }
      );
    } else if (site.id === 'lemo-mansion') {
      // Keep the household staff in the open eastern half of the ground floor;
      // the generic house ring would walk them through the new partitions.
      specs.push(
        {
          name: 'Steward Chidi',
          line: 'Welcome to Rijiyar Lemo. Mind the stairs — the family rooms upstairs are ready.',
          shirt: 0x24465c,
          pants: 0x2f3540,
          speed: 0.5,
          start: [baseX + 8, 6],
          path: [
            [baseX + 6, 6],
            [baseX + 16, 6],
            [baseX + 16, 11],
            [baseX + 6, 11]
          ]
        },
        {
          name: 'Maid Halima',
          line: 'The parlour is through the arch. Upstairs is for the family.',
          shirt: 0x7c3a5c,
          pants: 0x4a3a63,
          headwrap: true,
          speed: 0.45,
          start: [baseX + 4, -6],
          path: [
            [baseX + 4, -6],
            [baseX + 14, -6],
            [baseX + 14, -1],
            [baseX + 4, -1]
          ]
        }
      );
    } else if (site.kind === 'house') {
      specs.push(
        {
          name: 'Neighbour Yemi',
          line: 'Ah, you enter my parlour? Abeg, no touch anything.',
          shirt: 0xd9d2c2,
          pants: 0x6b5b43,
          speed: 0.6,
          start: [baseX + 3.0, wz * 0.3],
          path: ring
        },
        {
          name: 'Aunty Bola',
          line: 'You don eat? Sit down, food dey warm.',
          shirt: 0x8f2f5c,
          pants: 0x63398c,
          headwrap: true,
          speed: 0.55,
          start: [baseX - 2.0, -wz * 0.3],
          path: ring
        }
      );
    }

    for (const spec of specs) {
      const colors: CharacterColors = {
        skin: pickValue(NPC_SKIN_TONES),
        shirt: spec.shirt,
        pants: spec.pants,
        shoes: 0x18191c,
        accent: 0xf0f0ea,
        hair: 0x14100d
      };
      const female = Math.random() < 0.4;
      const rig = createNpcCharacter(colors, (1.7 + Math.random() * 0.1) * (female ? 0.95 : 1), {
        build: 0.95 + Math.random() * 0.1,
        gender: female ? 'female' : 'male',
        hairStyle: spec.hairStyle ?? (female ? pickValue(['bob', 'long', 'ponytail'] as const) : (Math.random() < 0.3 ? 'afro' : 'fade')),
        cap: spec.cap ?? false,
        capColor: 0xe8e4dc,
        headwrap: spec.headwrap ?? false,
        headwrapColor: pickValue([0xd4a12f, 0xc94b33, 0x2f7f5b, 0x63398c]),
        glasses: spec.glasses ?? false,
        vest: spec.vest ?? false,
        vestColor: pickValue([0x1f2a44, 0x2a2f38, 0x3a3a3a]),
        sleeves: 'short',
        bottoms: 'long',
        earring: female,
        beard: !female && Math.random() < 0.25
      });
      rig.group.position.set(spec.start[0], 0.02, spec.start[1]);
      group.add(rig.group);

      const waypoints = spec.path.map(([x, z]) => new THREE.Vector3(x, 0.02, z));
      actors.push({
        id: `${site.id}-actor-${actors.length}`,
        group: rig.group,
        home: new THREE.Vector3(spec.start[0], 0.02, spec.start[1]),
        rig,
        animator: new HumanoidAnimator(Math.random() * Math.PI * 2),
        name: spec.name,
        line: spec.line,
        speed: spec.speed,
        baseSpeed: spec.speed,
        waypoints,
        waypoint: 0,
        pause: Math.random() * 1.2,
        health: createHealth(40),
        dead: false,
        deadTimer: 0
      });
    }

    void cfg;
    return actors;
  }

  private buildEntranceMarker(site: CitySite): void {
    const marker = new THREE.Group();
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(0.28, 0.7, 8),
      new THREE.MeshBasicMaterial({ color: 0xffd24a, transparent: true, opacity: 0.85 })
    );
    cone.rotation.x = Math.PI;
    marker.add(cone);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.9, 1.3, 26),
      new THREE.MeshBasicMaterial({ color: 0xffd24a, transparent: true, opacity: 0.55, side: THREE.DoubleSide })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -1.45;
    marker.add(ring);
    const y = this.city.groundHeightAt(site.entranceX, site.entranceZ) + 1.6;
    marker.position.set(site.entranceX, y, site.entranceZ);
    marker.userData.baseY = y;
    marker.userData.phase = Math.random() * Math.PI * 2;
    this.markers.add(marker);
  }

  private buildInterior(site: CitySite, index: number): InteriorInstance {
    const cfg = siteConfig(site);
    const group = new THREE.Group();
    const baseX = BASE_X + index * ROOM_GAP;
    const roomW = Math.round(cfg.roomW * ROOM_SCALE_W);
    const roomD = Math.round(cfg.roomD * ROOM_SCALE_D);
    const floorY = 0.02;
    const colliders: InteriorInstance['colliders'] = [];
    const isMansion = site.id === 'lemo-mansion';
    const wallH = isMansion ? 7.6 : WALL_H;
    const walkables: InteriorWalkable[] = [];

    addBox(group, roomW, 0.2, roomD, cfg.floorColor, baseX, floorY - 0.1, 0);

    const wall = (w: number, h: number, d: number, x: number, y: number, z: number): void => {
      addBox(group, w, h, d, cfg.wallColor, x, y, z);
      colliders.push({
        minX: x - w / 2,
        maxX: x + w / 2,
        minZ: z - d / 2,
        maxZ: z + d / 2
      });
    };

    const exitWidth = 2.0;
    const exitSeg = (roomD - exitWidth) / 2;
    const exitX = baseX - roomW / 2;

    wall(roomW, wallH, 0.3, baseX, wallH / 2, -roomD / 2);
    wall(roomW, wallH, 0.3, baseX, wallH / 2, roomD / 2);
    wall(0.3, wallH, roomD, baseX + roomW / 2, wallH / 2, 0);
    // Left wall is split around a real exit doorway.
    wall(0.3, wallH, exitSeg, exitX, wallH / 2, -roomD / 2 + exitSeg / 2);
    wall(0.3, wallH, exitSeg, exitX, wallH / 2, roomD / 2 - exitSeg / 2);
    wall(0.3, wallH - 2.35, exitWidth, exitX, 2.35 + (wallH - 2.35) / 2, 0);
    // Invisible collider keeps the player from walking through the open door.
    colliders.push({
      minX: exitX - 0.15,
      maxX: exitX + 0.15,
      minZ: -exitWidth / 2,
      maxZ: exitWidth / 2
    });

    addBox(group, 0.3, 0.06, 2.2, cfg.accent, baseX - roomW / 2 + 0.18, 0.08, 0);
    addLabel(group, site.label, baseX, wallH - 0.62, roomD / 2 - 0.18, 4.2, Math.PI);

    this.buildInteriorDoor(group, site, exitX, exitWidth);

    addBox(group, 0.18, 0.12, 0.18, 0x8a9096, exitX + 0.28, 1.05, exitWidth / 2 - 0.18);
    addBox(group, 0.18, 0.12, 0.18, 0x8a9096, exitX + 0.28, 1.05, -exitWidth / 2 + 0.18);

    const doorLight = new THREE.PointLight(cfg.accent, 7, 12, 1.8);
    doorLight.position.set(baseX - roomW / 2 + 1.3, 2.4, 0);
    group.add(doorLight);
    const roomLight = new THREE.PointLight(0xfff2d0, 9, isMansion ? 34 : 20, 1.6);
    roomLight.position.set(baseX + roomW * 0.15, isMansion ? 4.4 : 3.1, 0);
    group.add(roomLight);

    const points: InteriorPointDef[] = [];

    const exitPos = new THREE.Vector3(baseX - roomW / 2 + 1.3, 0, 0);
    points.push({
      id: `${site.id}-exit`,
      label: 'LEAVE',
      position: exitPos.clone(),
      kind: 'exit'
    });

    const servicePos = new THREE.Vector3(baseX + 1.2, 0, -roomD / 2 + 1.25);
    if (cfg.service !== 'none') {
      addBox(group, 4.2, 0.95, 1.2, cfg.accent, servicePos.x, 0.52, -roomD / 2 + 1.25);
      addBox(group, 4.4, 0.08, 1.35, 0xe8e2d4, servicePos.x, 1.03, -roomD / 2 + 1.25);
      addBox(group, 4.4, 1.5, 0.16, 0x2a2f33, servicePos.x, 2.2, -roomD / 2 + 0.25);
      this.addNpc(group, cfg, baseX + 1.2, -roomD / 2 + 0.55);
      points.push({
        id: `${site.id}-service`,
        label: `USE ${cfg.service.toUpperCase()} COUNTER`,
        position: servicePos.clone(),
        kind: 'service',
        service: cfg.service,
        npcName: cfg.npcName,
        npcLine: cfg.npcLine
      });
    } else {
      const npcX = isMansion ? baseX + 6 : baseX + 0.8;
      const npcZ = isMansion ? roomD / 2 - 4 : -roomD / 2 + 0.8;
      this.addNpc(group, cfg, npcX, npcZ);
      points.push({
        id: `${site.id}-npc`,
        label: `TALK TO ${cfg.npcName.toUpperCase()}`,
        position: new THREE.Vector3(npcX, 0, npcZ + 0.8),
        kind: 'npc',
        npcName: cfg.npcName,
        npcLine: cfg.npcLine
      });
    }

    if (isMansion) {
      this.buildMansionInterior(group, site, cfg, colliders, points, walkables, baseX, roomW, roomD, wallH);
    } else {
      this.addProps(group, site.id, site.kind, cfg, baseX, roomW, roomD, colliders);
    }
    const actors = this.buildActors(site, cfg, group, baseX, roomW, roomD);

    if (site.kind === 'house' && !isMansion) {
      addBox(group, 0.6, 0.4, 0.4, 0x2b2b2b, baseX + roomW / 2 - 1.4, 0.2, roomD / 2 - 1.2);
      points.push({
        id: `${site.id}-loot`,
        label: 'TAKE CASH',
        position: new THREE.Vector3(baseX + roomW / 2 - 1.4, 0, roomD / 2 - 1.8),
        kind: 'loot',
        reward: 120 + Math.floor(Math.random() * 80)
      });
    }

    const spawn = new THREE.Vector3(baseX - roomW / 2 + 3.6, 0, 0);
    const center = new THREE.Vector3(baseX, 0, 0);

    // Solid ceiling so the outdoor sky never shows above the interior walls.
    addBox(group, roomW, 0.25, roomD, cfg.wallColor, baseX, wallH + 0.125, 0);

    // Batch the static room geometry; doors, actors and instanced light fixtures
    // stay separate so their per-instance transforms survive.
    const instancedFixtureNames = new Set([
      'mansion-light-strips',
      'mansion-downlights',
      'mansion-pendants'
    ]);
    mergeDirectMeshes(
      group,
      'material',
      new Set(group.children.filter((child) => instancedFixtureNames.has(child.name)))
    );

    const floorHeightAt = isMansion
      ? (x: number, z: number, referenceY: number): number => {
        // Walkables are layered: ground floor, stair ramp, upper slabs. Prefer
        // the last surface within a short step of the player's current height;
        // a whole storey away is ignored so walking under the gallery stays
        // downstairs while climbing the ramp lifts the player smoothly.
        let best = floorY;
        for (const area of walkables) {
          if (x < area.minX || x > area.maxX || z < area.minZ || z > area.maxZ) continue;
          const height = area.heightAt(x, z);
          if (Math.abs(referenceY - height) <= 0.6) best = height;
        }
        return best;
      }
      : undefined;

    return {
      site,
      group,
      colliders,
      spawn,
      spawnYaw: Math.PI / 2,
      points,
      center,
      roomW,
      roomD,
      actors,
      ceilingY: isMansion ? wallH : undefined,
      floorHeightAt
    };
  }

  /**
   * Rijiyar Lemo's own ground and upper floor. The room shell is one tall box so
   * the staircase stays save-stable; partitions define real ground-floor rooms,
   * while upstairs dividers are visual only because interior colliders are 2D.
   */
  private buildMansionInterior(
    group: THREE.Group,
    site: CitySite,
    cfg: SiteConfig,
    colliders: InteriorInstance['colliders'],
    points: InteriorPointDef[],
    walkables: InteriorWalkable[],
    baseX: number,
    roomW: number,
    roomD: number,
    wallH: number
  ): void {
    const floorY = 0.02;
    const upperY = 3.62;
    const x0 = baseX - roomW / 2;
    const x1 = baseX + roomW / 2;
    const z0 = -roomD / 2;
    const z1 = roomD / 2;
    const trim = 0x8e7852;
    const marble = 0xe7e1d5;
    const wood = 0x6d4f37;
    const darkWood = 0x4a382a;
    const cream = 0xf0e5cf;
    const gold = 0xd4af63;
    const glass = 0x2d4654;
    const linen = 0x9c7b64;
    const tile = 0xbfd2d2;

    const deco = (w: number, h: number, d: number, color: number, x: number, y: number, z: number): void => {
      addBox(group, w, h, d, color, x, y, z);
    };
    const solidWall = (w: number, h: number, d: number, x: number, y: number, z: number): void => {
      deco(w, h, d, cfg.wallColor, x, y, z);
      colliders.push({ minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2 });
    };
    const furniture = (w: number, h: number, d: number, color: number, x: number, y: number, z: number): void => {
      deco(w, h, d, color, x, y, z);
      colliders.push({ minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2 });
    };
    const upperDeco = (w: number, h: number, d: number, color: number, x: number, y: number, z: number): void => {
      deco(w, h, d, color, x, y, z);
    };

    const partitionX = (x: number, za: number, zb: number, gapZ?: number): void => {
      const h = 3.35;
      const y = h / 2;
      if (gapZ === undefined) {
        if (zb > za) solidWall(0.3, h, zb - za, x, y, (za + zb) / 2);
        return;
      }
      const halfGap = 1.5;
      if (gapZ - halfGap > za) solidWall(0.3, h, gapZ - halfGap - za, x, y, (za + gapZ - halfGap) / 2);
      if (zb > gapZ + halfGap) solidWall(0.3, h, zb - gapZ - halfGap, x, y, (zb + gapZ + halfGap) / 2);
    };
    const partitionZ = (z: number, xa: number, xb: number, gapX?: number): void => {
      const h = 3.35;
      const y = h / 2;
      if (gapX === undefined) {
        if (xb > xa) solidWall(xb - xa, h, 0.3, (xa + xb) / 2, y, z);
        return;
      }
      const halfGap = 1.5;
      if (gapX - halfGap > xa) solidWall(gapX - halfGap - xa, h, 0.3, (xa + gapX - halfGap) / 2, y, z);
      if (xb > gapX + halfGap) solidWall(xb - gapX - halfGap, h, 0.3, (xb + gapX + halfGap) / 2, y, z);
    };

    walkables.push({ minX: x0, maxX: x1, minZ: z0, maxZ: z1, heightAt: () => floorY });

    // Floor finishes: marble foyer and great room, timber study, tiled kitchen.
    deco(10, 0.05, 14, marble, x0 + 5, 0.045, 0);
    deco(13, 0.05, 9, 0x7d5c3a, baseX - 10, 0.045, 5);
    deco(30, 0.05, 28, marble, baseX + 13, 0.045, 0);
    deco(12, 0.055, 14, tile, baseX + 23, 0.05, -8);
    deco(13, 0.05, 9, 0x8a6b52, baseX - 7, 0.045, 13);

    // Ground-floor rooms. Doorways stay aligned with the original openings so
    // entry, stairs, upper-floor save points and the loot spot remain reachable.
    partitionX(baseX - 14, -10, 14, 2);
    partitionZ(-8, x0 + 8, baseX - 14, baseX - 20);
    partitionZ(8, baseX - 14, baseX + 0.4, baseX - 6);
    partitionZ(8, x0 + 1, baseX - 14, x0 + 6);
    partitionX(baseX + 0.4, 8, z1 - 1, 12);

    // Foyer: console, rug, wall panels and a framed welcome piece.
    deco(8, 0.035, 8, 0x8f4f3f, x0 + 5, 0.065, 0);
    furniture(3.8, 0.9, 1.1, darkWood, x0 + 2.6, 0.5, 5.2);
    deco(4, 0.1, 1.25, gold, x0 + 2.6, 0.99, 5.2);
    deco(0.5, 0.62, 0.4, glass, x0 + 2.6, 1.35, 5.2);
    deco(0.16, 1.9, 2.6, trim, x0 + 0.25, 1.75, -4);
    deco(0.16, 1.9, 2.6, trim, x0 + 0.25, 1.75, 4);
    deco(2.6, 1.4, 0.12, gold, x0 + 0.28, 2.2, 0);
    deco(2.2, 1.05, 0.14, 0x3c6b5c, x0 + 0.3, 2.2, 0);

    // Guest WC just off the entrance, kept clear of the stair doorway.
    deco(2.4, 0.04, 2.4, tile, x0 + 2.2, 0.065, -5.5);
    addCylinder(group, 0.38, 0.48, cream, x0 + 2.2, 0.28, -6.2);
    deco(0.7, 0.45, 0.55, cream, x0 + 2.2, 0.32, -5.2);
    deco(0.72, 0.06, 0.6, glass, x0 + 2.2, 1.15, -4.9);
    deco(0.05, 0.9, 0.7, glass, x0 + 3.6, 1.65, -6.2);

    // Study / home office in the south-west corner.
    furniture(4.4, 0.16, 2, darkWood, baseX - 24, 0.82, 13.2);
    for (const dx of [-1.9, 1.9]) {
      deco(0.16, 0.8, 1.8, wood, baseX - 24 + dx, 0.42, 13.2);
    }
    furniture(1.1, 0.85, 1.1, 0x3f4650, baseX - 24, 0.46, 11.5);
    furniture(1.2, 3.1, 0.55, darkWood, x0 + 0.9, 1.6, 12.4);
    for (const y of [0.8, 1.5, 2.2, 2.9]) {
      deco(1, 0.08, 0.58, linen, x0 + 0.95, y, 12.4);
    }
    deco(1.6, 1.1, 0.1, glass, x0 + 0.35, 2.4, 8.5);

    // Grand staircase: eighteen real-height steps leading to the upper landing.
    const stairStartX = x0 + 8;
    const stairRun = 18;
    const stairEndX = stairStartX + stairRun;
    const stairZ0 = z0 + 1.2;
    const stairDepth = 4;
    const stairZ = stairZ0 + stairDepth / 2;
    const stepCount = 18;
    const rise = (upperY - floorY) / stepCount;
    const tread = stairRun / stepCount;
    for (let i = 0; i < stepCount; i += 1) {
      const height = (i + 1) * rise;
      const colour = i % 2 === 0 ? 0xcbb693 : 0xd8c6a5;
      addBox(group, tread, height, stairDepth, colour,
        stairStartX + (i + 0.5) * tread, floorY + height / 2, stairZ);
      deco(tread - 0.08, 0.02, stairDepth - 1.1, 0x8f4f3f,
        stairStartX + (i + 0.5) * tread, floorY + height + 0.01, stairZ);
      if (i % 3 === 0) {
        deco(0.09, 1.0, 0.09, trim,
          stairStartX + (i + 0.5) * tread, floorY + height + 0.52, stairZ0 + 0.18);
      }
    }
    deco(stairRun, 0.09, 0.09, trim, stairStartX + stairRun / 2, upperY * 0.5 + 1.0, stairZ0 + 0.18);
    walkables.push({
      minX: stairStartX,
      maxX: stairEndX,
      minZ: stairZ0,
      maxZ: stairZ0 + stairDepth,
      heightAt: (x) => floorY + ((x - stairStartX) / stairRun) * (upperY - floorY)
    });

    const upperSlabs: Array<[number, number, number, number]> = [
      [stairEndX - 1, baseX + 4, stairZ0, stairZ0 + stairDepth],
      [baseX + 1, x1 - 0.6, z0 + 0.8, z1 - 0.8]
    ];
    for (const [minX, maxX, minZ, maxZ] of upperSlabs) {
      deco(maxX - minX, 0.3, maxZ - minZ, 0xbba47e,
        (minX + maxX) / 2, upperY - 0.15, (minZ + maxZ) / 2);
      walkables.push({ minX, maxX, minZ, maxZ, heightAt: () => upperY });
    }
    upperDeco(28, 0.02, 31, marble, baseX + 15, upperY + 0.005, 0);
    upperDeco(10, 0.025, 11, 0x8a6b52, baseX + 20, upperY + 0.017, -8);
    upperDeco(10, 0.025, 11, tile, baseX + 24, upperY + 0.017, 8);
    upperDeco(9, 0.025, 3.2, 0x8f4f3f, baseX + 8, upperY + 0.017, 8);

    // Living room: two sofas around a low table, media wall, rug and plants.
    deco(12, 0.035, 12, 0xb08a58, baseX + 4, 0.065, 0);
    for (const z of [5, -5]) {
      furniture(7, 0.55, 1.7, linen, baseX + 4, 0.38, z);
      deco(7, 0.95, 0.36, 0x7d6250, baseX + 4, 0.95, z + (z > 0 ? 0.72 : -0.72));
      deco(0.36, 0.75, 1.7, linen, baseX + 0.35, 0.62, z);
      deco(0.36, 0.75, 1.7, linen, baseX + 7.65, 0.62, z);
      for (const dx of [-2.2, 0, 2.2]) {
        deco(1.7, 0.24, 0.65, cream, baseX + 4 + dx, 0.78, z);
      }
    }
    furniture(3.4, 0.42, 1.8, darkWood, baseX + 4, 0.29, 0);
    deco(3.6, 0.08, 2, glass, baseX + 4, 0.53, 0);
    deco(3.2, 0.18, 0.5, 0xa8644d, baseX + 12.6, 0.55, 0);
    deco(3.1, 1.9, 0.12, darkWood, baseX + 12.7, 1.85, 0);
    deco(2.7, 1.55, 0.09, glass, baseX + 12.6, 1.9, 0);
    deco(0.12, 2.6, 9, gold, baseX + 12.75, 1.8, 0);
    for (const z of [-9, 9]) {
      addCylinder(group, 0.42, 1.1, 0xb08a58, baseX + 10, 0.6, z);
      addCylinder(group, 0.95, 1.5, 0x3f7a4f, baseX + 10, 1.85, z);
    }
    for (const z of [-12, 12]) {
      deco(0.16, 3.2, 6, 0x7d6250, x1 - 0.6, 1.8, z);
    }

    // Dining room: a table with six chairs, pendant light and a sideboard.
    furniture(5.4, 0.18, 2.2, darkWood, baseX + 18, 1.02, 8);
    deco(5.6, 0.07, 2.35, marble, baseX + 18, 1.14, 8);
    for (const dx of [-2.2, 0, 2.2]) {
      for (const dz of [-1.5, 1.5]) {
        deco(0.85, 1.0, 0.85, 0x5c4638, baseX + 18 + dx, 0.52, 8 + dz);
        deco(0.9, 0.12, 0.9, linen, baseX + 18 + dx, 1.05, 8 + dz);
      }
    }
    deco(0.5, 0.7, 0.5, glass, baseX + 18, 1.5, 8);
    deco(0.9, 1.2, 0.1, gold, x1 - 0.5, 2.6, 8);
    furniture(4.6, 1.0, 1.3, wood, baseX + 27, 0.55, 8);
    deco(4.7, 0.08, 1.4, marble, baseX + 27, 1.09, 8);
    deco(1.4, 1.0, 0.12, glass, x1 - 0.5, 2.5, 13);

    // Kitchen: cabinets, island, sink, range, hood, fridge and utility corner.
    for (const x of [17, 20, 23, 26]) {
      furniture(2.6, 0.95, 1.5, 0x4f5c68, baseX + x, 0.5, -15.4);
      deco(2.7, 0.1, 1.6, marble, baseX + x, 1.02, -15.4);
      deco(2.6, 1.05, 0.12, cream, baseX + x, 2.55, -14.6);
      deco(2.7, 0.09, 0.14, gold, baseX + x, 2.05, -14.55);
    }
    deco(13, 1.6, 0.08, tile, baseX + 22, 1.85, -14.62);
    furniture(4.8, 0.95, 2.1, 0x4f5c68, baseX + 22, 0.52, -9);
    deco(5, 0.12, 2.25, marble, baseX + 22, 1.06, -9);
    deco(1.3, 0.09, 0.8, glass, baseX + 21, 1.15, -9);
    deco(0.08, 0.55, 0.08, gold, baseX + 21, 1.42, -8.7);
    deco(4.8, 0.75, 0.12, glass, baseX + 22, 1.62, -7.9);
    furniture(1.8, 2.7, 1.5, 0xb8c4cb, baseX + 28.2, 1.37, -12);
    deco(0.12, 0.5, 0.12, gold, baseX + 27.3, 1.6, -12);
    deco(2.4, 0.9, 0.1, 0x5b6670, baseX + 20, 2.85, -14.5);
    deco(2.7, 0.14, 0.16, gold, baseX + 20, 3.34, -14.5);
    deco(1.4, 2.4, 0.5, wood, baseX + 28, 1.25, -2.5);
    for (const y of [0.8, 1.5, 2.2]) deco(1.2, 0.08, 0.55, cream, baseX + 28, y, -2.5);
    deco(1.4, 1.2, 1.3, cream, baseX + 25.5, 0.65, -3);
    deco(1.1, 0.7, 0.08, glass, baseX + 25.5, 1.2, -2.3);

    // Guest bedroom and ensuite on the south-east ground floor.
    furniture(5.4, 0.65, 4.4, linen, baseX - 7, 0.36, 13.4);
    deco(5.6, 0.22, 4.6, cream, baseX - 7, 0.76, 13.4);
    deco(5.6, 1.3, 0.3, darkWood, baseX - 7, 1.1, 11.2);
    for (const dx of [-3.5, 3.5]) {
      furniture(1.1, 0.65, 1.1, wood, baseX - 7 + dx, 0.35, 11.3);
      deco(0.45, 0.45, 0.45, gold, baseX - 7 + dx, 0.88, 11.3);
    }
    deco(6, 0.035, 5, 0x8f4f3f, baseX - 7, 0.065, 13.4);
    furniture(1.2, 3.0, 2.8, darkWood, baseX - 13, 1.55, 13.5);
    deco(1.25, 0.08, 2.9, gold, baseX - 12.3, 1.55, 13.5);
    deco(0.14, 3.2, 5, 0x7d6250, baseX - 2, 1.8, 13);
    addCylinder(group, 0.36, 0.5, cream, baseX - 12.4, 0.28, 9.4);
    deco(0.9, 0.42, 0.6, cream, baseX - 12.4, 0.28, 10.2);
    deco(0.95, 0.6, 0.12, glass, baseX - 11.8, 1.65, 10.2);
    deco(2.3, 0.04, 2.3, tile, baseX - 11.5, 0.065, 9.7);

    addBox(group, 1.1, 0.75, 0.8, 0x3b342c, baseX + 24, 0.4, z1 - 3);
    points.push({
      id: `${site.id}-loot`,
      label: 'TAKE CASH',
      position: new THREE.Vector3(baseX + 24, floorY, z1 - 3.8),
      kind: 'loot',
      reward: 240
    });
    points.push({
      id: `${site.id}-parlour`,
      label: 'ADMIRE THE PARLOUR',
      position: new THREE.Vector3(baseX + 4, floorY, 0),
      kind: 'npc',
      npcName: 'Lemo Parlour',
      npcLine: 'Hand-finished wood, cool marble and enough room for the whole family. Take your time.'
    });
    points.push({
      id: `${site.id}-kitchen`,
      label: 'INSPECT THE KITCHEN',
      position: new THREE.Vector3(baseX + 22, floorY, -8.5),
      kind: 'npc',
      npcName: 'Lemo Kitchen',
      npcLine: 'A proper cooking space: marble counters, a breakfast island and storage for days.'
    });

    // Waist-high rails and a family gallery. Visual only: 2D colliders here
    // would also block the dining room directly underneath.
    const railY = upperY + 0.55;
    deco(0.16, 1.1, stairDepth, trim, baseX + 0.5, railY, stairZ);
    deco(x1 - baseX - 2.2, 1.1, 0.16, trim, (baseX + 1 + x1 - 0.6) / 2, railY, z0 + 0.9);
    deco(x1 - baseX - 2.2, 1.1, 0.16, trim, (baseX + 1 + x1 - 0.6) / 2, railY, z1 - 0.9);

    // Upper-floor partitions are deliberately visual-only; ground-floor
    // colliders must not inherit a wall that belongs to the storey above.
    const upperWallY = upperY + 1.55;
    upperDeco(0.2, 3.1, 13, cream, baseX + 14, upperWallY, -9.5);
    upperDeco(0.2, 3.1, 5, cream, baseX + 14, upperWallY, 0.5);
    upperDeco(13, 3.1, 0.2, cream, baseX + 21.5, upperWallY, 2);
    upperDeco(0.2, 3.1, 11, cream, baseX + 22, upperWallY, 9);

    // Master bedroom: feature wall, premium bed, wardrobe and dressing table.
    upperDeco(0.14, 3.2, 11, 0x9c7b64, baseX + 27.8, upperWallY, -9);
    upperDeco(6, 0.7, 4.6, 0x5c4638, baseX + 19, upperY + 0.38, -8.5);
    upperDeco(6.2, 0.28, 4.8, cream, baseX + 19, upperY + 0.85, -8.5);
    upperDeco(6.2, 1.5, 0.35, darkWood, baseX + 19, upperY + 1.3, -10.9);
    for (const dx of [-3.7, 3.7]) {
      upperDeco(1.1, 0.7, 1.1, wood, baseX + 19 + dx, upperY + 0.38, -10.6);
      upperDeco(0.36, 0.36, 0.36, gold, baseX + 19 + dx, upperY + 0.9, -10.6);
    }
    upperDeco(6, 0.035, 6, 0x8f4f3f, baseX + 19, upperY + 0.025, -6.5);
    upperDeco(0.8, 3.0, 4.6, darkWood, baseX + 28.5, upperY + 1.55, -12);
    upperDeco(3.2, 0.16, 1.4, darkWood, baseX + 25, upperY + 0.85, -4.2);
    upperDeco(3.2, 0.08, 1.5, marble, baseX + 25, upperY + 0.96, -4.2);
    upperDeco(1.6, 1.1, 0.1, glass, baseX + 25, upperY + 1.9, -3.4);
    for (const z of [-15.5, -1.5]) upperDeco(0.15, 3.4, 5, linen, baseX + 19, upperY + 1.75, z);

    // Master bathroom: tub, walk-in shower, double vanity and mirrors.
    upperDeco(5.2, 0.6, 2.4, cream, baseX + 25, upperY + 0.34, 6);
    upperDeco(4.6, 0.12, 1.8, glass, baseX + 25, upperY + 0.67, 6);
    upperDeco(4.2, 0.04, 4.2, tile, baseX + 26.5, upperY + 0.025, 12);
    upperDeco(0.12, 2.7, 4, glass, baseX + 28.4, upperY + 1.4, 12);
    upperDeco(0.1, 0.08, 0.3, gold, baseX + 26.5, upperY + 2.1, 10.2);
    upperDeco(5, 0.9, 1.2, wood, baseX + 19, upperY + 0.48, 10);
    upperDeco(5.2, 0.1, 1.35, marble, baseX + 19, upperY + 0.98, 10);
    for (const dx of [-1.4, 1.4]) {
      upperDeco(0.9, 0.12, 0.7, glass, baseX + 19 + dx, upperY + 1.07, 10);
      upperDeco(1.2, 1.5, 0.1, glass, baseX + 19 + dx, upperY + 2.05, 9.2);
    }

    // Family lounge: low seating, media wall, coffee table and warm rug.
    upperDeco(6.5, 0.55, 1.7, linen, baseX + 8, upperY + 0.38, 8);
    upperDeco(6.6, 0.9, 0.34, 0x7d6250, baseX + 8, upperY + 0.95, 8.75);
    upperDeco(3.2, 0.42, 1.7, darkWood, baseX + 8, upperY + 0.29, 4.2);
    upperDeco(0.12, 2.3, 5, darkWood, baseX + 15, upperY + 1.55, 8);
    upperDeco(4.5, 1.4, 0.1, glass, baseX + 14.9, upperY + 1.6, 8);
    upperDeco(6, 1.1, 0.1, gold, x1 - 0.5, upperY + 2.4, 8);

    // Balcony strip along the south edge with railing, seating and planters.
    upperDeco(27, 0.12, 0.14, trim, baseX + 15, upperY + 1.0, z1 - 0.85);
    for (let x = baseX + 2; x <= x1 - 1; x += 2.4) {
      upperDeco(0.1, 1.1, 0.1, trim, x, upperY + 0.6, z1 - 0.85);
    }
    upperDeco(3.4, 0.7, 1.2, 0xb08a58, baseX + 25, upperY + 0.38, z1 - 2.2);
    upperDeco(1.4, 0.7, 1.4, linen, baseX + 22, upperY + 0.38, z1 - 2.2);
    for (const x of [baseX + 4, baseX + 12, baseX + 20]) {
      upperDeco(0.8, 0.7, 0.8, 0xb08a58, x, upperY + 0.38, z1 - 1.6);
      upperDeco(0.9, 1.2, 0.9, 0x3f7a4f, x, upperY + 1.3, z1 - 1.6);
    }

    // Coffered ceiling bands give both levels a designed ceiling rather than
    // a single flat slab.
    for (const y of [3.35, wallH - 0.45]) {
      for (const x of [-18, -4, 10, 24]) deco(0.22, 0.18, roomD - 2, cream, baseX + x, y, 0);
      for (const z of [-10, 0, 10]) deco(roomW - 3, 0.18, 0.22, cream, baseX, y, z);
    }

    // Gallery and tour points are floor-aware, so the HUD never offers a
    // downstairs interaction while the player is on the upper level.
    deco(5.2, 0.85, 1.4, 0x7a5d3c, baseX + 20, upperY + 0.46, 2);
    deco(1.2, 1.3, 0.16, 0x35404a, baseX + 23, upperY + 0.68, -6);
    points.push({
      id: `${site.id}-gallery`,
      label: 'VIEW THE GRA',
      position: new THREE.Vector3(baseX + 20, upperY, 0),
      kind: 'npc',
      npcName: 'Lemo Gallery',
      npcLine: 'From up here you can see the whole estate. The stairs were worth the climb.'
    });
    points.push({
      id: `${site.id}-master`,
      label: 'VIEW THE MASTER SUITE',
      position: new THREE.Vector3(baseX + 19, upperY, -7),
      kind: 'npc',
      npcName: 'Master Suite',
      npcLine: 'A proper main bedroom: dressed bed, walk-in wardrobe, dressing table and its own bath.'
    });

    // Warm emissive fixtures light both levels without spending point lights.
    const fixtureMaterial = (): THREE.MeshBasicMaterial => new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false
    });
    const warm = new THREE.Color(0xffe0a3);
    const dummy = new THREE.Object3D();

    const strips = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 0.08, 0.26), fixtureMaterial(), 8);
    strips.name = 'mansion-light-strips';
    strips.castShadow = false;
    strips.receiveShadow = false;
    let stripIndex = 0;
    for (const x of [-18, -6, 6, 18]) {
      for (const z of [-7, 7]) {
        const y = x > 0 ? wallH - 0.7 : 3.25;
        dummy.position.set(baseX + x, y, z);
        dummy.scale.set(4, 1, 1);
        dummy.updateMatrix();
        strips.setMatrixAt(stripIndex, dummy.matrix);
        strips.setColorAt(stripIndex, warm);
        stripIndex += 1;
      }
    }
    strips.instanceMatrix.needsUpdate = true;
    if (strips.instanceColor) strips.instanceColor.needsUpdate = true;
    group.add(strips);

    const downlightPositions: Array<[number, number, number]> = [];
    for (const x of [-24, -16, -8, 0, 8, 16, 24]) {
      for (const z of [-11, 0, 11]) downlightPositions.push([baseX + x, 3.32, z]);
    }
    for (const x of [4, 12, 20, 28]) {
      for (const z of [-11, 0, 11]) downlightPositions.push([baseX + x, wallH - 0.5, z]);
    }
    const downlights = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.3, 0.06, 0.3), fixtureMaterial(), downlightPositions.length
    );
    downlights.name = 'mansion-downlights';
    downlights.castShadow = false;
    downlights.receiveShadow = false;
    for (let i = 0; i < downlightPositions.length; i += 1) {
      const [x, y, z] = downlightPositions[i];
      dummy.position.set(x, y, z);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      downlights.setMatrixAt(i, dummy.matrix);
      downlights.setColorAt(i, warm);
    }
    downlights.instanceMatrix.needsUpdate = true;
    if (downlights.instanceColor) downlights.instanceColor.needsUpdate = true;
    group.add(downlights);

    const pendantPositions: Array<[number, number, number]> = [
      [x0 + 4, 3.05, 0],
      [baseX + 18, 3.05, 8],
      [baseX + 22, 3.05, -9],
      [baseX + 19, wallH - 0.8, -7],
      [baseX + 8, wallH - 0.8, 8]
    ];
    const pendants = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.22, 0.22, 0.45, 8), fixtureMaterial(), pendantPositions.length
    );
    pendants.name = 'mansion-pendants';
    pendants.castShadow = false;
    pendants.receiveShadow = false;
    const pendantColor = new THREE.Color(0xffd9a0);
    for (let i = 0; i < pendantPositions.length; i += 1) {
      const [x, y, z] = pendantPositions[i];
      dummy.position.set(x, y, z);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      pendants.setMatrixAt(i, dummy.matrix);
      pendants.setColorAt(i, pendantColor);
      deco(0.04, Math.max(0.4, wallH - y - 0.6), 0.04, gold, x, y + Math.max(0.4, wallH - y - 0.6) / 2 + 0.25, z);
    }
    pendants.instanceMatrix.needsUpdate = true;
    if (pendants.instanceColor) pendants.instanceColor.needsUpdate = true;
    group.add(pendants);
  }

  private buildInteriorDoor(group: THREE.Group, site: CitySite, exitX: number, width: number): void {
    const pivot = new THREE.Group();
    pivot.position.set(exitX + 0.02, 0, -width / 2);
    group.add(pivot);

    const panel = addBox(pivot, 0.09, 2.3, width - 0.04, 0x5c4530, 0.04, 1.15, width / 2);
    panel.material = mat(0x5c4530);
    addBox(pivot, 0.12, 0.85, width - 0.5, 0x2a3b3f, 0.11, 1.72, width / 2);
    addBox(pivot, 0.16, 0.07, 0.24, 0xd9c06a, 0.14, 1.06, width - 0.28);
    addBox(pivot, 0.12, 2.32, 0.12, 0x3a2c1e, 0.02, 1.16, 0.06);

    pivot.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });

    this.doors.set(`in:${site.id}`, {
      pivot,
      target: 0,
      axis: exitX + 0.02
    });
  }

  private addNpc(group: THREE.Group, cfg: SiteConfig, x: number, z: number): void {
    const colors: CharacterColors = {
      skin: NPC_SKIN_TONES[2],
      shirt: cfg.accent,
      pants: 0x2c2c30,
      shoes: 0x18191c,
      accent: 0xf0f0ea,
      hair: 0x14100d
    };
    const rig = createNpcCharacter(colors, 1.78, {
      build: 1,
      hairStyle: 'fade',
      cap: false,
      sleeves: 'short',
      bottoms: 'long',
      beard: true
    });
    rig.group.position.set(x, 0.02, z);
    rig.group.rotation.y = 0;
    group.add(rig.group);
  }

  private addProps(
    group: THREE.Group,
    siteId: string,
    kind: SiteKind,
    cfg: SiteConfig,
    baseX: number,
    roomW: number,
    roomD: number,
    colliders: InteriorInstance['colliders']
  ): void {
    const prop = (w: number, h: number, d: number, color: number, x: number, y: number, z: number): void => {
      addBox(group, w, h, d, color, baseX + x, y, z);
      colliders.push({
        minX: baseX + x - w / 2,
        maxX: baseX + x + w / 2,
        minZ: z - d / 2,
        maxZ: z + d / 2
      });
    };

    if (siteId === 'airport-terminal') {
      // Check-in row beside the shared attendant counter.
      for (const dx of [-8, -5, 5, 8]) {
        prop(2.4, 1.0, 1.2, 0x5c6f80, dx, 0.5, -roomD / 2 + 2.2);
        addBox(group, 2.5, 0.1, 1.3, 0xc8d4dc, baseX + dx, 1.05, -roomD / 2 + 2.2);
        addBox(group, 0.85, 0.5, 0.07, 0x22394d, baseX + dx, 1.38, -roomD / 2 + 1.85);
        addBox(group, 0.6, 0.04, 0.22, 0x90a7b6, baseX + dx, 1.12, -roomD / 2 + 1.55);
      }
      // Yellow floor guide toward the security lane.
      addBox(group, 0.16, 0.03, 8.0, 0xf5cd2e, baseX + 1.2, 0.05, -roomD / 2 + 6.4);
      // Departure board on the far wall, below the room label.
      addBox(group, 10.5, 1.8, 0.12, 0x0e1a24, baseX, 2.25, roomD / 2 - 0.16);
      for (let i = 0; i < 4; i += 1) {
        addBox(group, 8.6, 0.05, 0.04, i % 2 === 0 ? 0x48cae4 : 0x00f5d4,
          baseX - 0.4, 2.72 - i * 0.32, roomD / 2 - 0.08);
      }
      // Security scanner and rope stanchions on the left of the hall.
      prop(1.3, 1.9, 1.0, 0x4a5f70, -10, 0.95, 6.0);
      addBox(group, 1.5, 0.14, 1.2, 0x8fd8ff, baseX - 10, 1.98, 6.0);
      addBox(group, 0.1, 1.5, 0.1, 0x2b4052, baseX - 10.7, 1.05, 5.5);
      addBox(group, 0.1, 1.5, 0.1, 0x2b4052, baseX - 9.3, 1.05, 5.5);
      for (const sz of [3.2, 8.8]) {
        prop(0.16, 1.0, 0.16, 0xd4a12f, -12, 0.5, sz);
        addBox(group, 3.8, 0.05, 0.05, 0xd4a12f, baseX - 10.2, 0.98, sz);
      }
      // Waiting seats along the right wall.
      for (const sx of [11, 14]) {
        for (const sz of [2, 5, 8]) {
          prop(1.1, 0.45, 1.0, 0x3f5a6b, sx, 0.24, sz);
          addBox(group, 1.0, 0.55, 0.1, 0x59788c, baseX + sx, 0.68, sz - 0.42);
        }
      }
      // Luggage cart near the left wall and planters in the far corners.
      prop(1.6, 0.7, 1.2, 0x4a5f70, -14, 0.35, -6.0);
      addBox(group, 0.8, 0.55, 0.75, 0x8a5a36, baseX - 14.3, 0.98, -6.0);
      addBox(group, 0.65, 0.42, 0.65, 0x6b4a2f, baseX - 13.7, 0.91, -6.0);
      for (const [px, pz] of [[-roomW / 2 + 1.5, roomD / 2 - 2.0], [roomW / 2 - 1.5, -roomD / 2 + 2.0]]) {
        prop(0.7, 0.6, 0.7, 0x6a4a2f, px, 0.3, pz);
        addCylinder(group, 0.09, 0.7, 0x3f6b4a, baseX + px, 0.95, pz);
        addBox(group, 0.55, 0.5, 0.55, 0x4f8a5f, baseX + px, 1.3, pz);
      }
      // Lit ceiling strips, check-in counters, board wash and security lane.
      // One instanced batch replaces the old six flat panels so the hall reads
      // as an actual illuminated departure terminal after dark.
      const stripRig = new THREE.Group();
      const strips: Array<[number, number, number, number, number, number]> = [];
      for (const sx of [-12, -4, 4, 12]) {
        for (const sz of [-7, -1, 5]) {
          strips.push([baseX + sx, WALL_H - 0.06, sz, 3.2, 0.9, 0xeaf6ff]);
        }
      }
      strips.push([baseX, 3.2, roomD / 2 - 0.5, 10.5, 0.25, 0x8fd8ff]);
      for (const dx of [-8, -5, 5, 8]) {
        strips.push([baseX + dx, 1.75, -roomD / 2 + 1.85, 2.4, 0.18, 0xfff0c8]);
      }
      strips.push([baseX - 10, 2.2, 6, 1.5, 0.4, 0x8fd8ff]);
      strips.push([baseX + 12.5, 2.2, 5, 1.0, 6, 0xfff0c8]);
      const stripsMesh = new THREE.InstancedMesh(
        TERMINAL_STRIP_GEOMETRY, TERMINAL_STRIP_MATERIAL, strips.length
      );
      stripsMesh.name = 'airport-terminal-light-strips';
      const stripMatrix = new THREE.Matrix4();
      const stripColor = new THREE.Color();
      strips.forEach(([x, y, z, w, d, colorHex], i) => {
        stripsMesh.setMatrixAt(i, stripMatrix.makeScale(w, 1, d).setPosition(x, y, z));
        stripsMesh.setColorAt(i, stripColor.setHex(colorHex));
      });
      stripsMesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      stripsMesh.instanceMatrix.needsUpdate = true;
      if (stripsMesh.instanceColor) stripsMesh.instanceColor.needsUpdate = true;
      stripsMesh.castShadow = false;
      stripsMesh.receiveShadow = false;
      stripsMesh.computeBoundingSphere();
      stripRig.add(stripsMesh);
      group.add(stripRig);

      // A single cool hall light supplements the two generic room lights. It is
      // still culled by Game.ts's global 4 Android / 6 desktop point-light pool.
      const hallLight = new THREE.PointLight(0xbfe6ff, 6, 18, 2);
      hallLight.name = 'airport-terminal-hall-light';
      hallLight.position.set(baseX, WALL_H - 0.7, 0);
      group.add(hallLight);
    } else if (siteId === 'riverbend-offices') {
      // Reception desk sits beside the talk point; the entry lane stays clear.
      prop(4.4, 1.0, 1.1, 0x5a6470, 3.8, 0.5, -roomD / 2 + 2.2);
      addBox(group, 4.5, 0.1, 1.2, 0xd8d2c6, baseX + 3.8, 1.05, -roomD / 2 + 2.2);
      addBox(group, 1.1, 0.62, 0.08, 0x1c2a38, baseX + 3.8, 1.45, -roomD / 2 + 1.9);
      addBox(group, 0.5, 0.08, 0.3, 0x2b3440, baseX + 3.8, 1.12, -roomD / 2 + 1.9);

      // Three workstations along the far wall, with chairs pulled forward.
      for (let i = 0; i < 3; i += 1) {
        const dx = -4.6 + i * 3.2;
        prop(2.2, 0.72, 1.0, 0x7a6248, dx, 0.36, roomD / 2 - 1.8);
        addBox(group, 2.25, 0.08, 1.05, 0xc8b18a, baseX + dx, 0.76, roomD / 2 - 1.8);
        addBox(group, 0.9, 0.55, 0.07, 0x253544, baseX + dx, 1.12, roomD / 2 - 2.05);
        addBox(group, 0.12, 0.3, 0.12, 0x253544, baseX + dx, 0.9, roomD / 2 - 2.05);
        prop(0.62, 0.48, 0.6, 0x344c5b, dx, 0.24, roomD / 2 - 2.9);
        addBox(group, 0.62, 0.5, 0.1, 0x2a4050, baseX + dx, 0.72, roomD / 2 - 3.2);
      }

      // Meeting table and filing cabinets fill the right-hand side.
      prop(2.4, 0.14, 1.4, 0x8a6b45, 3.4, 0.72, 1.6);
      addCylinder(group, 0.09, 0.7, 0x4a4a4a, baseX + 3.4, 0.36, 1.6);
      for (let i = 0; i < 3; i += 1) {
        prop(0.65, 1.35, 0.85, 0x56636d, roomW / 2 - 1.0, 0.68, -1.6 + i * 1.5);
        addBox(group, 0.72, 0.06, 0.9, 0x93a2ad, baseX + roomW / 2 - 1.0, 1.38, -1.6 + i * 1.5);
      }
      addBox(group, roomW * 0.42, 1.6, 0.08, 0x1f3a52, baseX - 1.0, 2.1, roomD / 2 - 0.18);
      addBox(group, roomW * 0.36, 0.08, 0.1, 0xe8e2d4, baseX - 1.0, 2.85, roomD / 2 - 0.13);
      addBox(group, 0.08, 1.5, 0.1, 0xe8e2d4, baseX - 1.0 - roomW * 0.18, 2.1, roomD / 2 - 0.13);
      addBox(group, 0.08, 1.5, 0.1, 0xe8e2d4, baseX - 1.0 + roomW * 0.18, 2.1, roomD / 2 - 0.13);
    } else if (cfg.npcName === 'Garage Receptionist') {
      prop(5.2, 1.05, 1.1, 0x624a32, 4.2, 0.52, -roomD / 2 + 2.4);
      addBox(group, 5.3, 0.12, 1.18, 0xc6a76d, baseX + 4.2, 1.08, -roomD / 2 + 2.4);
      for (let i = 0; i < 4; i += 1) {
        const x = -4.8 + i * 2.7;
        prop(1.7, 0.45, 0.72, 0x3c545b, x, 0.25, 2.2);
        addBox(group, 1.7, 0.62, 0.14, 0x30464d, baseX + x, 0.72, 2.52);
      }
      addBox(group, 0.12, 1.5, 6.2, 0x40525a, baseX + roomW / 2 - 0.4, 1.7, 0);
      addBox(group, 0.12, 0.1, 6.2, 0xd4a12f, baseX + roomW / 2 - 0.32, 2.5, 0);
    } else if (kind === 'house') {
      // Sofa and coffee table on the right of the entry lane.
      prop(1.05, 0.42, 3.2, 0x4a3a2a, -roomW / 2 + 2.2, 0.21, -2.6);
      addBox(group, 0.95, 0.16, 3.0, 0xb8b0a0, baseX - roomW / 2 + 2.2, 0.5, -2.6);
      addBox(group, 0.3, 0.9, 3.2, 0x4a3a2a, baseX - roomW / 2 + 1.8, 0.65, -2.6);
      addBox(group, 0.95, 0.6, 0.24, 0x4a3a2a, baseX - roomW / 2 + 2.2, 0.52, -4.1);
      addBox(group, 0.95, 0.6, 0.24, 0x4a3a2a, baseX - roomW / 2 + 2.2, 0.52, -1.1);
      prop(1.4, 0.42, 0.9, 0x6a4a2f, -roomW / 2 + 5.2, 0.28, -2.6);
      addBox(group, 1.45, 0.08, 0.95, 0x8a6b45, baseX - roomW / 2 + 5.2, 0.53, -2.6);
      // Wall TV opposite the sofa.
      prop(0.16, 1.15, 1.95, 0x1c1c1c, roomW / 2 - 0.2, 1.72, -2.6);
      prop(0.5, 0.6, 1.7, 0x3a2c1e, roomW / 2 - 0.4, 0.3, -2.6);
      // Bed in the far corner and a dining table near the middle.
      prop(1.5, 0.32, 2.1, 0x5a4630, roomW / 2 - 3.2, 0.16, roomD / 2 - 2.6);
      addBox(group, 1.4, 0.2, 2.0, 0xd8d0c0, baseX + roomW / 2 - 3.2, 0.42, roomD / 2 - 2.6);
      addBox(group, 0.9, 0.14, 0.45, 0xf2eee4, baseX + roomW / 2 - 3.2, 0.58, roomD / 2 - 3.3);
      addCylinder(group, 0.65, 0.08, 0x3a2a1a, baseX - 2.0, 0.75, 3.2);
      addCylinder(group, 0.08, 0.7, 0x4a4a4a, baseX - 2.0, 0.38, 3.2);
      for (const dz of [-0.9, 0.9]) {
        prop(0.5, 0.1, 0.5, 0x4a3a2a, -2.0, 0.45, 3.2 + dz);
        addBox(group, 0.5, 0.5, 0.08, 0x4a3a2a, baseX - 2.0, 0.7, 3.2 + dz + (dz > 0 ? 0.21 : -0.21));
      }
    } else if (kind === 'shop' || kind === 'fuel' || kind === 'market') {
      const shelfZ = roomD / 2 - 1.8;
      for (let i = 0; i < 3; i += 1) {
        const sx = -roomW / 2 + 4.2 + i * 2.5;
        prop(1.6, 1.35, 0.7, 0x8a7052, sx, 0.68, shelfZ);
        for (let j = 0; j < 3; j += 1) {
          addBox(group, 1.4, 0.14, 0.6, [0xc94b33, 0x2f7f5b, 0xd4a12f][j % 3], baseX + sx, 0.46 + j * 0.36, shelfZ + 0.02);
        }
      }
      // Produce crates and a display table in the open floor.
      prop(1.7, 0.68, 1.15, 0x5a7a52, roomW / 2 - 3.4, 0.34, 1.6);
      addBox(group, 1.55, 0.2, 1.0, 0x9fbf6a, baseX + roomW / 2 - 3.4, 0.74, 1.6);
      prop(2.0, 0.55, 1.0, 0x6b5232, -roomW / 2 + 3.0, 0.28, 4.6);
      addBox(group, 2.1, 0.1, 1.1, 0x8a6b45, baseX - roomW / 2 + 3.0, 0.6, 4.6);
      if (kind === 'market') {
        const canopyColors = [0xc94b33, 0x2f7f5b, 0xd4a12f, 0x2f6fa8];
        for (let i = 0; i < 4; i += 1) {
          const sx = i % 2 === 0 ? -4.0 : 2.0;
          const sz = i < 2 ? -5.0 : 5.0;
          const color = canopyColors[i];
          prop(2.4, 0.8, 1.2, 0x8a7052, sx, 0.4, sz);
          addBox(group, 2.5, 0.1, 1.3, color, baseX + sx, 0.85, sz);
          for (const [ox, oz] of [[-1.12, -0.5], [1.12, -0.5], [-1.12, 0.5], [1.12, 0.5]]) {
            addBox(group, 0.07, 2.0, 0.07, 0x6a5a44, baseX + sx + ox, 1.0, sz + oz);
          }
          addBox(group, 2.7, 0.14, 1.6, color, baseX + sx, 2.05, sz);
          addBox(group, 0.5, 0.2, 0.4, 0xe0c060, baseX + sx - 0.7, 0.96, sz);
          addBox(group, 0.5, 0.2, 0.4, 0x7fb060, baseX + sx + 0.2, 0.96, sz);
          addBox(group, 0.5, 0.2, 0.4, 0xc94b33, baseX + sx + 0.85, 0.96, sz);
        }
      }
    } else if (kind === 'restaurant') {
      for (let i = 0; i < 3; i += 1) {
        prop(1.1, 0.1, 1.1, 0x8a6b45, -1.6 + i * 2.1, 0.75, 1.2);
        addCylinder(group, 0.09, 0.7, 0x4a4a4a, baseX - 1.6 + i * 2.1, 0.38, 1.2);
        for (const dz of [-0.8, 0.8]) {
          addBox(group, 0.45, 0.5, 0.45, 0xc94b33, baseX - 1.6 + i * 2.1, 0.25, 1.2 + dz);
        }
      }
    } else if (kind === 'school') {
      for (let i = 0; i < 4; i += 1) {
        prop(1.1, 0.1, 0.6, 0x9a7a4a, -1.8 + (i % 2) * 2.6, 0.75, 0.6 + Math.floor(i / 2) * 2.2);
        addBox(group, 0.45, 0.5, 0.45, 0x2f6fa8, baseX - 1.8 + (i % 2) * 2.6, 0.25, 1.2 + Math.floor(i / 2) * 2.2);
      }
      addBox(group, roomW * 0.55, 1.8, 0.08, 0x1f3a2f, baseX, 1.7, roomD / 2 - 0.22);
    } else if (kind === 'hospital') {
      const bedZ = roomD / 2 - 1.6;
      const panelMat = new THREE.MeshBasicMaterial({ color: 0xfff6de });
      const panelGeo = new THREE.BoxGeometry(2.4, 0.06, 1.2);
      const addBed = (bx: number, withTable: boolean): void => {
        // Frame, mattress, pillow, blanket and headboard.
        prop(1.05, 0.42, 2.15, 0xdde4e0, bx, 0.23, bedZ);
        addBox(group, 1.0, 0.18, 2.05, 0xf6f8f6, baseX + bx, 0.53, bedZ);
        addBox(group, 0.74, 0.14, 0.5, 0xffffff, baseX + bx, 0.68, bedZ - 0.7);
        addBox(group, 1.0, 0.12, 1.05, 0x8fc4b0, baseX + bx, 0.67, bedZ + 0.45);
        addBox(group, 1.05, 1.05, 0.1, 0xd2dcd6, baseX + bx, 0.52, bedZ - 1.12);
        // Bedside monitor with a green trace.
        addBox(group, 0.74, 0.48, 0.08, 0x25323a, baseX + bx + 0.2, 1.45, bedZ - 1.12);
        addBox(group, 0.5, 0.04, 0.03, 0x46d6a0, baseX + bx + 0.2, 1.5, bedZ - 1.17);
        // IV stand beside each bed.
        addBox(group, 0.05, 1.65, 0.05, 0x8e989c, baseX + bx + 0.66, 0.82, bedZ - 0.5);
        addBox(group, 0.2, 0.26, 0.14, 0xdfe8e4, baseX + bx + 0.66, 1.62, bedZ - 0.5);
        if (withTable) {
          prop(0.8, 0.4, 0.55, 0x5a6a70, bx + 1.85, 0.2, bedZ + 0.4);
        }
      };
      for (let i = 0; i < 6; i += 1) {
        addBed(-roomW / 2 + 3.4 + i * 2.6, i < 5 && i !== 2);
      }
      // Privacy curtains hang between beds but do not block movement.
      for (let i = 0; i < 5; i += 1) {
        const cx = -roomW / 2 + 3.4 + (i + 0.5) * 2.6;
        addBox(group, 0.05, 1.7, 2.5, 0xa9d4c6, baseX + cx, 1.75, bedZ);
      }
      // Nurse station on the open right side, clear of the ward walks.
      prop(3.2, 0.95, 1.3, 0x5d7b7a, roomW / 2 - 3.4, 0.48, 2.6);
      addBox(group, 3.3, 0.1, 1.4, 0xd8e2dc, baseX + roomW / 2 - 3.4, 1.0, 2.6);
      addBox(group, 0.9, 0.55, 0.08, 0x24343d, baseX + roomW / 2 - 3.4, 1.38, 2.25);
      addBox(group, 0.62, 0.04, 0.22, 0xb9c8c4, baseX + roomW / 2 - 3.4, 1.08, 2.05);
      prop(0.62, 0.48, 0.62, 0x344c5b, roomW / 2 - 3.4, 0.24, 4.1);
      addBox(group, 0.62, 0.5, 0.1, 0x2a4050, baseX + roomW / 2 - 3.4, 0.72, 4.42);
      // Supply trolley and wheelchair in the open ward.
      prop(1.3, 0.8, 0.8, 0x8aa49a, roomW / 2 - 3.6, 0.4, -3.0);
      addBox(group, 1.35, 0.1, 0.85, 0xd8e2dc, baseX + roomW / 2 - 3.6, 0.85, -3.0);
      prop(0.7, 0.9, 0.7, 0x3b5a66, -roomW / 2 + 2.0, 0.45, -1.6);
      prop(1.4, 0.8, 0.7, 0x8aa49a, roomW / 2 - 3.4, 0.4, -roomD / 2 + 2.2);
      addBox(group, 1.45, 0.1, 0.75, 0xd8e2dc, baseX + roomW / 2 - 3.4, 0.85, -roomD / 2 + 2.2);
      // Waiting chairs along the front wall.
      for (let i = 0; i < 6; i += 1) {
        const cx = -roomW / 2 + 3.0 + i * 1.25;
        const cz = -roomD / 2 + 1.35;
        prop(0.52, 0.1, 0.5, 0x4c7480, cx, 0.46, cz);
        addBox(group, 0.5, 0.55, 0.1, 0x3b5a66, baseX + cx, 0.72, cz - 0.2);
      }
      // Medicine cabinet on the left wall with a green cross.
      addBox(group, 0.24, 2.0, 3.0, 0xe3ebe7, baseX - roomW / 2 + 0.34, 1.85, -2.0);
      addBox(group, 0.03, 0.62, 0.16, 0x2f9f7a, baseX - roomW / 2 + 0.49, 1.95, -2.0);
      addBox(group, 0.03, 0.16, 0.62, 0x2f9f7a, baseX - roomW / 2 + 0.49, 1.95, -2.0);
      // Far-wall windows with frames.
      for (let i = 0; i < 3; i += 1) {
        const wz = -4.2 + i * 4.2;
        const wx = baseX + roomW / 2 - 0.09;
        addBox(group, 0.06, 1.5, 2.5, 0x6e93a0, wx, 2.15, wz);
        addBox(group, 0.1, 0.08, 2.7, 0xeef2ee, wx - 0.05, 2.9, wz);
        addBox(group, 0.1, 0.08, 2.7, 0xeef2ee, wx - 0.05, 1.4, wz);
        addBox(group, 0.1, 1.58, 0.08, 0xeef2ee, wx - 0.05, 2.15, wz - 1.31);
        addBox(group, 0.1, 1.58, 0.08, 0xeef2ee, wx - 0.05, 2.15, wz + 1.31);
      }
      // Wall clock and green cross.
      const clock = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.06, 16), mat(0xf4f7f4));
      clock.rotation.x = Math.PI / 2;
      clock.position.set(baseX - 4.5, 2.9, -roomD / 2 + 0.18);
      group.add(clock);
      addBox(group, 0.5, 0.16, 0.06, 0x2f9f7a, baseX - 7.5, 2.85, -roomD / 2 + 0.18);
      addBox(group, 0.16, 0.5, 0.06, 0x2f9f7a, baseX - 7.5, 2.85, -roomD / 2 + 0.18);
      // Ceiling light panels.
      for (let i = 0; i < 4; i += 1) {
        const panel = new THREE.Mesh(panelGeo, panelMat);
        panel.position.set(baseX - 7.5 + (i % 2) * 15, WALL_H - 0.05, i < 2 ? -3.5 : 3.5);
        group.add(panel);
      }
    } else if (kind === 'garage') {
      const liftX = -3.2;
      prop(3.4, 0.16, 5.2, 0x2f343a, liftX, 0.12, 0.8);
      for (const z of [-1.4, 3.0]) {
        addBox(group, 0.12, 2.7, 0.12, 0x6a7278, baseX + liftX - 1.6, 1.35, z);
        addBox(group, 0.12, 2.7, 0.12, 0x6a7278, baseX + liftX + 1.6, 1.35, z);
        addBox(group, 3.4, 0.12, 0.14, 0xd4a12f, baseX + liftX, 1.1, z);
      }
      prop(1.4, 1.3, 0.9, 0xb03028, -roomW / 2 + 2.2, 0.65, -roomD / 2 + 2.2);
      prop(1.2, 0.9, 0.8, 0x3b4148, 2.6, 0.45, roomD / 2 - 2.0);
      prop(0.55, 0.9, 0.55, 0x262a2e, 4.2, 0.45, roomD / 2 - 2.0);

    } else if (kind === 'police') {
      for (let i = 0; i < 3; i += 1) {
        prop(1.8, 0.75, 0.8, 0x3a4a5c, -1.8 + i * 2.1, 0.38, 1.2);
      }
      addBox(group, roomW * 0.4, 1.2, 0.1, 0x1a3060, baseX + roomW * 0.18, 2.1, roomD / 2 - 0.2);
    } else if (kind === 'club') {
      for (let i = 0; i < 4; i += 1) {
        prop(0.9, 0.8, 0.9, 0x2a2035, -1.8 + i * 1.4, 0.4, 1.6);
      }
      addBox(group, 0.5, 1.6, 0.5, 0x1a1420, baseX - roomW / 2 + 1.4, 0.8, -roomD / 2 + 1.4);
      addBox(group, 0.5, 1.6, 0.5, 0x1a1420, baseX + roomW / 2 - 1.4, 0.8, -roomD / 2 + 1.4);
      // Cheap disco rig: four coloured cans in one instanced draw call. The
      // nested group keeps the InstancedMesh out of mergeDirectMeshes, which
      // only flattens direct Mesh children and would lose the instances.
      const rig = new THREE.Group();
      const cans = new THREE.InstancedMesh(DISCO_CAN_GEOMETRY, DISCO_CAN_MATERIAL, 4);
      const matrix = new THREE.Matrix4();
      const color = new THREE.Color();
      const hues = [0xff4fa3, 0x4ad9ff, 0xffd24a, 0x9b6bff];
      const spots: Array<[number, number, number]> = [
        [baseX - roomW * 0.3, WALL_H - 0.32, -roomD * 0.28],
        [baseX - roomW * 0.1, WALL_H - 0.32, roomD * 0.28],
        [baseX + roomW * 0.12, WALL_H - 0.32, -roomD * 0.28],
        [baseX + roomW * 0.3, WALL_H - 0.32, roomD * 0.28]
      ];
      for (let i = 0; i < spots.length; i += 1) {
        const [x, y, z] = spots[i];
        cans.setMatrixAt(i, matrix.makeTranslation(x, y, z));
        cans.setColorAt(i, color.setHex(hues[i]));
      }
      cans.instanceMatrix.setUsage(THREE.StaticDrawUsage);
      cans.instanceMatrix.needsUpdate = true;
      if (cans.instanceColor) cans.instanceColor.needsUpdate = true;
      cans.castShadow = false;
      cans.receiveShadow = false;
      cans.computeBoundingSphere();
      rig.add(cans);
      group.add(rig);
      // Exactly one light pool per club; Game.ts's global point-light budget
      // culls it alongside the other static interior lights.
      const danceLight = new THREE.PointLight(cfg.accent, 6, 12, 2);
      danceLight.position.set(baseX, WALL_H - 0.6, 0);
      group.add(danceLight);
    } else if (kind === 'hotel') {
      const panelMat = new THREE.MeshBasicMaterial({ color: 0xfff0c8 });
      const panelGeo = new THREE.BoxGeometry(2.6, 0.06, 1.2);
      // Lounge suite on the right of the entry lane.
      addBox(group, 5.4, 0.03, 4.6, 0x84384a, baseX + roomW / 2 - 4.0, 0.05, 2.6);
      prop(1.0, 0.52, 3.6, 0x3f5a6b, roomW / 2 - 2.1, 0.27, 2.6);
      addBox(group, 0.85, 0.16, 3.4, 0x6d8b9a, baseX + roomW / 2 - 2.2, 0.6, 2.6);
      addBox(group, 0.28, 0.95, 3.6, 0x3f5a6b, baseX + roomW / 2 - 1.55, 0.74, 2.6);
      for (const az of [0.2, 5.0]) {
        prop(1.1, 0.45, 1.1, 0x5a6f7c, roomW / 2 - 4.4, 0.24, az);
        addBox(group, 0.95, 0.5, 0.12, 0x76909d, baseX + roomW / 2 - 4.8, 0.58, az);
      }
      prop(1.7, 0.1, 1.2, 0x8a6b45, roomW / 2 - 3.5, 0.58, 2.6);
      addCylinder(group, 0.08, 0.52, 0x4a4a4a, baseX + roomW / 2 - 3.5, 0.33, 2.6);
      addBox(group, 0.34, 0.16, 0.34, 0xf0d878, baseX + roomW / 2 - 3.5, 0.65, 2.6);
      // Luggage bench and potted plants keep the left wall from feeling empty.
      prop(2.0, 0.5, 1.4, 0x6a4a2f, -roomW / 2 + 2.8, 0.25, -5.0);
      addBox(group, 0.72, 0.62, 0.9, 0x8a5a36, baseX - roomW / 2 + 2.4, 0.81, -5.0);
      addBox(group, 0.16, 0.12, 0.94, 0xd4a12f, baseX - roomW / 2 + 2.4, 0.83, -5.0);
      for (const [px, pz] of [[-roomW / 2 + 1.5, roomD / 2 - 2.0], [roomW / 2 - 1.5, -roomD / 2 + 2.4]]) {
        prop(0.7, 0.6, 0.7, 0x6a4a2f, px, 0.3, pz);
        addCylinder(group, 0.09, 0.7, 0x3f6b4a, baseX + px, 0.95, pz);
        addBox(group, 0.55, 0.5, 0.55, 0x4f8a5f, baseX + px, 1.3, pz);
      }
      // Reception signage sits just in front of the generic counter board.
      addBox(group, 3.8, 0.55, 0.08, 0xf0d878, baseX + 1.2, 3.05, -roomD / 2 + 0.38);
      addBox(group, 3.2, 0.08, 0.1, 0x1a2744, baseX + 1.2, 3.05, -roomD / 2 + 0.44);
      // Wall art on the far wall, clear of the room label.
      for (const ax of [-6.0, 6.0]) {
        addBox(group, 3.0, 1.6, 0.08, 0x2a3f58, baseX + ax, 2.25, roomD / 2 - 0.18);
        addBox(group, 2.6, 1.2, 0.04, 0xc9a86a, baseX + ax, 2.25, roomD / 2 - 0.12);
        addBox(group, 1.1, 0.7, 0.05, 0x7fb8a0, baseX + ax - 0.4, 2.3, roomD / 2 - 0.08);
      }
      // Ceiling light panels.
      for (let i = 0; i < 4; i += 1) {
        const panel = new THREE.Mesh(panelGeo, panelMat);
        panel.position.set(baseX - 7.5 + (i % 2) * 15, WALL_H - 0.05, i < 2 ? -3.5 : 3.5);
        group.add(panel);
      }
    }

    void cfg;
    void roomD;
  }
}

function pickValue<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}
