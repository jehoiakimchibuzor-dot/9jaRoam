import * as THREE from 'three';
import {
  type CharacterColors,
  type CharacterRig,
  type CharacterStyle,
  HumanoidAnimator
} from './CharacterModel.ts';
import { createNpcCharacter } from './NpcCharacter.ts';
import { NPC_SKIN_TONES } from './CharacterSkin.ts';
import {
  type City,
  CROSS_HALF,
  CROSS_ZS,
  ROAD_HALF,
  airportBlocksZLane,
  airportWestLimitX,
  roadHalfFor,
  SIDE_ROADS,
  SOUTH_CITY_MAX_Z,
  SOUTH_CITY_MIN_Z,
  SOUTH_CROSS_ZS,
  WEST_DISTRICT_MIN_X,
  WORLD_HALF_X
} from '../world/City.ts';
import type { CombatHit } from '../systems/CombatTypes.ts';
import { createHealth, damageHealth, type Health } from '../systems/Health.ts';
import {
  pedActivityFor,
  pedDwellChance,
  pedEndpointDwell,
  pedLinePool,
  pedSpeedScale
} from '../systems/NpcSchedule.ts';
import { IS_ANDROID } from '../platform.ts';
import { getSabonGariRoadLines } from '../world/SabonGariMap.ts';

type PedAxis = 'z' | 'x';
type PropKind = 'tray' | 'bag' | 'backpack' | 'stick' | 'phone';

const VIEW_DISTANCE = IS_ANDROID ? 58 : 95;
const RECYCLE_DISTANCE = IS_ANDROID ? 155 : 230;

/**
 * Pedestrian lanes are straight lines with no collision test, so a lane that
 * intersects the fenced airport would walk through the wall. North-south
 * lanes that cut the circle are re-rolled onto a road that misses it.
 */
function clearSideRoad(): number {
  for (let tries = 0; tries < 6; tries += 1) {
    const road = SIDE_ROADS[Math.floor(Math.random() * SIDE_ROADS.length)];
    if (!airportBlocksZLane(road + roadHalfFor(road) + 3.2)) return road;
  }
  return SIDE_ROADS[SIDE_ROADS.length - 1];
}

export interface Pedestrian {
  group: THREE.Group;
  rig: CharacterRig;
  animator: HumanoidAnimator;
  name: string;
  line: string;
  baseSpeed: number;
  speed: number;
  axis: PedAxis;
  fixed: number;
  along: number;
  dir: 1 | -1;
  min: number;
  max: number;
  pause: number;
  flee: number;
  hitTimer: number;
  health: Health;
  dead: boolean;
  deadTimer: number;
  visible: boolean;
  drift: number;
  /** Last known district name, used by the zero-mesh schedule helper. */
  district: string;
}

interface Archetype {
  shirts: number[];
  pants: number[];
  height: [number, number];
  build: [number, number];
  speed: [number, number];
  headwrap?: number;
  cap?: number;
  glasses?: number;
  vest?: number;
  vestColors?: number[];
  prop?: PropKind;
  propChance?: number;
  sleeves?: Array<'short' | 'tank'>;
  bottoms?: Array<'long' | 'shorts'>;
  beard?: number;
  hair?: Array<'fade' | 'afro' | 'bald' | 'braids'>;
}

const NAMES = [
  'Chinedu', 'Amaka', 'Tunde', 'Bisi', 'Emeka', 'Ngozi', 'Yemi', 'Halima',
  'Segun', 'Funke', 'Musa', 'Ada', 'Kelechi', 'Tola', 'Ifeanyi', 'Zainab',
  'Dayo', 'Chika', 'Bola', 'Femi', 'Aisha', 'Obi', 'Uche', 'Sade',
  'Kunle', 'Rita', 'Bayo', 'Nneka', 'Sule', 'Titi', 'Jide', 'Efe',
  'Hauwa', 'Obinna', 'Lara', 'Wale', 'Esther', 'Ikeme', 'Mariam', 'Dele'
];
const LINES = [
  'How far? You dey find road?',
  'Kano no dey sleep, my brother.',
  'Abeg, no block my way.',
  'You see that okada? Him no dey hear word.',
  'This heat go kill person today.',
  'Make money, no make trouble.',
  'I dey go market. You need anything?',
  'Ah, see as everywhere dry. NEPA don strike again.',
  'If police stop you, just keep cool.',
  'Na God dey protect us for this city.',
  'Oga, you no go buy something?',
  'Traffic hold me for two hours, I tire.',
  'My phone battery don die again.',
  'That danfo driver nearly knock me down.',
  'See fine motor. Na sport car be that?',
  'Abeg, which way go Sabon Gari?',
  'I just land from Abuja this morning.',
  'Food don ready. Come chop.',
  'No worry, everything go dey alright.',
  'Police dey everywhere today. Wetin happen?',
  'Make we hurry before rain fall.',
  'Kurmi Market don full today, no space at all.',
  'Sabon Gari dey sweet tonight. You wan come?',
  'My brother, Kano dry heat no be play.',
  'Na only God know when this road go dry.'
];

const SHOES = [0x18191c, 0xe8e4dc, 0x5a4630, 0xd8d2c2, 0x2a2b2e, 0x8a2f2f];
const ACCENTS = [0xf0f0ea, 0xd7d2c4, 0x232527, 0xc9a227];
const HAIR = [0x14100d, 0x241a12, 0x0f0c09];
const CAPS = [0x17181c, 0xb03028, 0x2f6fa8, 0x2f7f5b, 0x33343a, 0xd4a12f, 0x6b3fa0];
const HEADWRAPS = [0xd4a12f, 0xc94b33, 0x2f7f5b, 0x63398c, 0xe07a2f, 0x2f6fa8, 0x8f2f5c];
const VESTS = [0x2a2f38, 0x3a3f2a, 0x4a2f2f, 0x1f2a44, 0xd4a12f, 0x2f4a3a];

const ARCHETYPES: Archetype[] = [
  {
    // Market woman carrying goods on her head.
    shirts: [0xe07a2f, 0xc94b33, 0xd4a12f, 0x2f7f5b, 0x8f2f5c],
    pants: [0x63398c, 0x8f2f5c, 0x2f6fa8, 0x6b5b43],
    height: [1.55, 1.7],
    build: [0.84, 0.96],
    speed: [0.5, 0.9],
    headwrap: 0.9,
    prop: 'tray',
    propChance: 0.75,
    bottoms: ['long'],
    beard: 0,
    hair: ['afro', 'bald', 'braids']
  },
  {
    // Office worker in a waistcoat with a briefcase.
    shirts: [0xe8e4dc, 0x9fc0dc, 0xf0c3a0, 0xd9d9d2, 0x3f8fb0],
    pants: [0x22304a, 0x2c2c30, 0x3a3a3a],
    height: [1.7, 1.9],
    build: [0.98, 1.12],
    speed: [0.9, 1.45],
    cap: 0.08,
    glasses: 0.5,
    vest: 0.65,
    vestColors: [0x1f2a44, 0x2a2f38, 0x3a3a3a, 0x4a3a2a],
    prop: 'bag',
    propChance: 0.6,
    sleeves: ['short'],
    bottoms: ['long'],
    beard: 0.3,
    hair: ['fade', 'bald']
  },
  {
    // Student with a backpack.
    shirts: [0x2f6fa8, 0xb8c94b, 0xe05a6a, 0xe8e4dc, 0xd4a12f],
    pants: [0x22304a, 0x2c2c30, 0x3f4a5c],
    height: [1.55, 1.75],
    build: [0.86, 0.99],
    speed: [0.85, 1.4],
    cap: 0.45,
    prop: 'backpack',
    propChance: 0.72,
    sleeves: ['short', 'tank'],
    bottoms: ['shorts', 'long'],
    beard: 0.1,
    hair: ['fade', 'afro', 'braids']
  },
  {
    // Elder with a walking stick.
    shirts: [0xd9d2c2, 0x7a6a4a, 0x8a8272, 0x2f7f5b, 0xe8e4dc],
    pants: [0x6b5b43, 0x2c2c30, 0x3a3a3a],
    height: [1.55, 1.72],
    build: [0.88, 1.0],
    speed: [0.38, 0.66],
    cap: 0.25,
    glasses: 0.35,
    prop: 'stick',
    propChance: 0.85,
    sleeves: ['short', 'tank'],
    bottoms: ['long'],
    beard: 0.55,
    hair: ['bald', 'fade']
  },
  {
    // Security guard in a dark vest.
    shirts: [0x1f2a44, 0x2a2f38, 0x3a3f2a],
    pants: [0x151c2a, 0x2c2c30],
    height: [1.72, 1.9],
    build: [1.0, 1.14],
    speed: [0.75, 1.1],
    cap: 0.85,
    glasses: 0.15,
    vest: 0.9,
    vestColors: [0x14161a, 0x1f2a44, 0x2a2f38],
    prop: 'phone',
    propChance: 0.3,
    sleeves: ['short'],
    bottoms: ['long'],
    beard: 0.35,
    hair: ['fade', 'bald']
  },
  {
    // Street trader with a tray or a vest.
    shirts: [0xc94b33, 0xe07a2f, 0xd4a12f, 0x2f7f5b, 0x5a3a8a],
    pants: [0x2c2c30, 0x3f4a5c, 0x6b5b43],
    height: [1.6, 1.8],
    build: [0.9, 1.05],
    speed: [0.6, 1.05],
    headwrap: 0.4,
    vest: 0.3,
    prop: 'tray',
    propChance: 0.5,
    sleeves: ['short', 'tank'],
    bottoms: ['long', 'shorts'],
    beard: 0.25,
    hair: ['fade', 'afro', 'bald']
  },
  {
    // Commuter heading home.
    shirts: [0x2f6fa8, 0x63398c, 0x8f2f5c, 0xe8e4dc, 0x3a3d4a, 0x1f8a7a],
    pants: [0x22304a, 0x2c2c30, 0x3f4a5c, 0x6b5b43],
    height: [1.62, 1.86],
    build: [0.92, 1.08],
    speed: [0.9, 1.45],
    cap: 0.3,
    glasses: 0.25,
    prop: 'bag',
    propChance: 0.62,
    sleeves: ['short', 'tank'],
    bottoms: ['long', 'shorts'],
    beard: 0.2,
    hair: ['fade', 'afro']
  },
  {
    // Youth hanging around with a phone.
    shirts: [0xb8c94b, 0xe05a6a, 0x2f6fa8, 0xd4a12f, 0xe8e4dc],
    pants: [0x2c2c30, 0x22304a, 0x3f4a5c],
    height: [1.6, 1.8],
    build: [0.86, 1.0],
    speed: [1.0, 1.55],
    cap: 0.6,
    glasses: 0.2,
    prop: 'phone',
    propChance: 0.55,
    sleeves: ['tank', 'short'],
    bottoms: ['shorts'],
    beard: 0.08,
    hair: ['fade', 'afro', 'bald']
  },
  {
    // Grandmother in a wrapper.
    shirts: [0x63398c, 0x2f7f5b, 0xd4a12f, 0xc94b33, 0xe8e4dc],
    pants: [0x4a3a5c, 0x6b5b43, 0x2f6fa8],
    height: [1.5, 1.66],
    build: [0.84, 0.95],
    speed: [0.38, 0.68],
    headwrap: 0.82,
    glasses: 0.4,
    prop: 'stick',
    propChance: 0.55,
    sleeves: ['short'],
    bottoms: ['long'],
    beard: 0,
    hair: ['afro', 'bald']
  },
  {
    // Musician in a bright tank top.
    shirts: [0xe05a6a, 0x1f8a7a, 0xd4a12f, 0x5a3a8a, 0xe07a2f],
    pants: [0x2c2c30, 0x3a3a3a, 0x22304a],
    height: [1.65, 1.85],
    build: [0.92, 1.05],
    speed: [0.8, 1.25],
    cap: 0.2,
    glasses: 0.45,
    prop: 'bag',
    propChance: 0.3,
    sleeves: ['tank'],
    bottoms: ['long', 'shorts'],
    beard: 0.35,
    hair: ['afro', 'fade']
  },
  {
    // Driver resting between trips.
    shirts: [0x3a3d4a, 0x2f6fa8, 0x7a6a4a, 0xd9d9d2, 0x2f7f5b],
    pants: [0x22304a, 0x2c2c30, 0x3f4a5c],
    height: [1.68, 1.86],
    build: [0.95, 1.1],
    speed: [0.8, 1.15],
    cap: 0.7,
    glasses: 0.2,
    prop: 'phone',
    propChance: 0.35,
    sleeves: ['short'],
    bottoms: ['long'],
    beard: 0.3,
    hair: ['fade', 'bald']
  }
];

interface SabonLane { axis: PedAxis; fixed: number; min: number; max: number }

/**
 * Pavement lanes along the real Sabon Gari streets: each straight run of a
 * road line becomes a walkable lane on both pavements (offset just outside
 * the carriageway). Runs follow the line's own bends by splitting wherever
 * the direction changes.
 */
function buildSabonLanes(): SabonLane[] {
  const lanes: SabonLane[] = [];
  for (const line of getSabonGariRoadLines()) {
    const pts = line.points;
    if (pts.length < 2) continue;
    const emitChunk = (ax: number, az: number, bx: number, bz: number): void => {
      const dx = bx - ax;
      const dz = bz - az;
      if (Math.hypot(dx, dz) < 20) return;
      const offset = line.halfWidth + 1.0;
      if (Math.abs(dx) > Math.abs(dz) * 3) {
        // Lane runs at the average z: reject chunks whose ends would drift
        // more than 1.5 m off the pavement line.
        if (Math.abs(az - bz) / 2 > 1.5) return;
        for (const side of [-1, 1]) {
          lanes.push({
            axis: 'x',
            fixed: (az + bz) / 2 + side * offset,
            min: Math.min(ax, bx) + 2,
            max: Math.max(ax, bx) - 2
          });
        }
      } else if (Math.abs(dz) > Math.abs(dx) * 3) {
        if (Math.abs(ax - bx) / 2 > 1.5) return;
        for (const side of [-1, 1]) {
          lanes.push({
            axis: 'z',
            fixed: (ax + bx) / 2 + side * offset,
            min: Math.min(az, bz) + 2,
            max: Math.max(az, bz) - 2
          });
        }
      }
    };
    const emit = (ax: number, az: number, bx: number, bz: number): void => {
      const length = Math.hypot(bx - ax, bz - az);
      const chunks = Math.max(1, Math.ceil(length / 30));
      for (let i = 0; i < chunks; i += 1) {
        const t0 = i / chunks;
        const t1 = (i + 1) / chunks;
        emitChunk(
          ax + (bx - ax) * t0, az + (bz - az) * t0,
          ax + (bx - ax) * t1, az + (bz - az) * t1
        );
      }
    };
    let runStart = 0;
    let runDx = pts[1][0] - pts[0][0];
    let runDz = pts[1][1] - pts[0][1];
    const runLen = Math.hypot(runDx, runDz) || 1;
    runDx /= runLen;
    runDz /= runLen;
    for (let i = 1; i < pts.length - 1; i += 1) {
      const dx = pts[i + 1][0] - pts[i][0];
      const dz = pts[i + 1][1] - pts[i][1];
      const len = Math.hypot(dx, dz) || 1;
      if ((dx / len) * runDx + (dz / len) * runDz < 0.998) {
        emit(pts[runStart][0], pts[runStart][1], pts[i][0], pts[i][1]);
        runStart = i;
        runDx = dx / len;
        runDz = dz / len;
      }
    }
    emit(pts[runStart][0], pts[runStart][1], pts[pts.length - 1][0], pts[pts.length - 1][1]);
  }
  return lanes;
}

export class Pedestrians {
  readonly list: Pedestrian[] = [];
  private onKilled: ((position: THREE.Vector3) => void) | null = null;
  private desertCleared = false;
  private scheduleHour = -1;
  private sabonLanes: SabonLane[] | null = null;

  private readonly scene: THREE.Scene;
  private readonly city: City;

  constructor(scene: THREE.Scene, city: City, count = 18) {
    this.scene = scene;
    this.city = city;
    if (city.worldType === 'sabon-gari') this.sabonLanes = buildSabonLanes();
    const zLimit = city.maxZ - 14;
    for (let i = 0; i < count; i += 1) {
      const style = i % 7;
      let axis: PedAxis = 'z';
      let fixed = 0;
      let along = 0;
      let min = -zLimit;
      let max = zLimit;

      if (this.sabonLanes && this.sabonLanes.length) {
        const lane = this.sabonLanes[Math.floor(Math.random() * this.sabonLanes.length)];
        axis = lane.axis;
        fixed = lane.fixed;
        min = lane.min;
        max = lane.max;
        along = min + Math.random() * (max - min);
      } else if (style <= 2) {
        const side = i % 2 === 0 ? -1 : 1;
        fixed = side * (ROAD_HALF + 2.5 + Math.random() * 1.3);
        along = i < 14 ? 30 + (Math.random() - 0.5) * 150 : -zLimit + Math.random() * zLimit * 2;
      } else if (style === 3) {
        const road = clearSideRoad();
        const side = Math.random() < 0.5 ? -1 : 1;
        fixed = road + side * (roadHalfFor(road) + 2.2 + Math.random());
        along = -zLimit + Math.random() * zLimit * 2;
      } else if (style === 4) {
        axis = 'x';
        const crossZ = CROSS_ZS[Math.floor(Math.random() * CROSS_ZS.length)];
        fixed = crossZ + (Math.random() < 0.5 ? -1 : 1) * (CROSS_HALF + 1 + Math.random() * 0.8);
        min = WEST_DISTRICT_MIN_X + 2;
        max = Math.min(WORLD_HALF_X - 12, airportWestLimitX(fixed));
        along = min + Math.random() * (max - min);
      } else if (style === 5) {
        const road = clearSideRoad();
        const side = Math.random() < 0.5 ? -1 : 1;
        fixed = road + side * (roadHalfFor(road) + 2.2 + Math.random());
        along = -zLimit + Math.random() * zLimit * 2;
      } else {
        axis = 'x';
        const crossZ = CROSS_ZS[Math.floor(Math.random() * CROSS_ZS.length)];
        fixed = crossZ + (Math.random() < 0.5 ? -1 : 1) * (CROSS_HALF + 1 + Math.random() * 0.8);
        min = WEST_DISTRICT_MIN_X + 2;
        max = Math.min(WORLD_HALF_X - 12, airportWestLimitX(fixed));
        along = min + Math.random() * (max - min);
      }

      const look = this.makeLook();
      const rig = createNpcCharacter(look.colors, look.height, look.style);
      attachProp(rig, look.prop);

      const startX = axis === 'z' ? fixed : along;
      const startZ = axis === 'z' ? along : fixed;
      rig.group.position.set(startX, city.groundHeightAt(startX, startZ, axis), startZ);
      const dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
      rig.group.rotation.y = axis === 'z' ? (dir === 1 ? 0 : Math.PI) : dir === 1 ? Math.PI / 2 : -Math.PI / 2;
      scene.add(rig.group);

      const baseSpeed = look.speed;
      this.list.push({
        group: rig.group,
        rig,
        animator: new HumanoidAnimator(Math.random() * Math.PI * 2),
        name: pick(NAMES),
        line: pick(LINES),
        speed: baseSpeed,
        baseSpeed,
        axis,
        fixed,
        along,
        dir,
        min,
        max,
        pause: Math.random() < 0.3 ? 1 + Math.random() * 3 : 0,
        flee: 0,
        hitTimer: 0,
        health: createHealth(24),
        dead: false,
        deadTimer: 0,
        visible: true,
        drift: Math.random() * Math.PI * 2,
        district: city.districtAt(startX, startZ)
      });
    }
  }

  get count(): number {
    return this.list.length;
  }

  get aliveCount(): number {
    return this.list.filter((p) => !p.dead).length;
  }

  nearby(position: THREE.Vector3, range: number): Pedestrian | null {
    let best: Pedestrian | null = null;
    let bestDistance = range;
    for (const p of this.list) {
      if (p.dead) continue;
      const distance = Math.hypot(
        p.group.position.x - position.x,
        p.group.position.z - position.z
      );
      if (distance < bestDistance) {
        bestDistance = distance;
        best = p;
      }
    }
    return best;
  }

  pushOut(position: THREE.Vector3, radius: number): void {
    for (const p of this.list) {
      if (p.dead) continue;
      const dx = position.x - p.group.position.x;
      const dz = position.z - p.group.position.z;
      const distance = Math.hypot(dx, dz);
      const min = radius + 0.36;
      if (distance >= min || distance < 0.0001) continue;
      const push = (min - distance) / distance;
      position.x += dx * push;
      position.z += dz * push;
    }
  }

  setKilledCallback(callback: (position: THREE.Vector3) => void): void {
    this.onKilled = callback;
  }

  /** Throws a driver out of a hijacked car; he lands beside it and runs. */
  ejectDriver(carPosition: THREE.Vector3, carYaw: number): void {
    const leftX = Math.cos(carYaw);
    const leftZ = -Math.sin(carYaw);
    const x = carPosition.x + leftX * 1.9;
    const z = carPosition.z + leftZ * 1.9;

    const look = this.makeLook();
    const rig = createNpcCharacter(look.colors, look.height, look.style);
    attachProp(rig, look.prop);

    const dir: 1 | -1 = Math.random() < 0.5 ? 1 : -1;
    rig.group.position.set(x, this.city.groundHeightAt(x, z), z);
    rig.group.rotation.y = dir === 1 ? 0 : Math.PI;
    this.scene.add(rig.group);

    const baseSpeed = 3.1 + Math.random() * 0.6;
    this.list.push({
      group: rig.group,
      rig,
      animator: new HumanoidAnimator(Math.random() * Math.PI * 2),
      name: pick(NAMES),
      line: 'Oga, you dey craze!',
      speed: baseSpeed,
      baseSpeed,
      axis: 'z',
      fixed: x,
      along: z,
      dir,
      min: z - 70,
      max: z + 70,
      pause: 0,
      flee: 6,
      hitTimer: 0.35,
      health: createHealth(24),
      dead: false,
      deadTimer: 0,
      visible: true,
      drift: Math.random() * Math.PI * 2,
      district: this.city.districtAt(x, z)
    });
  }

  /**
   * Checks the car footprint for people and knocks them down.
   * Returns how many were hit, how many died, and impact points for sparks.
   */
  runOver(
    carPosition: THREE.Vector3,
    carYaw: number,
    carWidth: number,
    carLength: number,
    speed: number
  ): { hits: number; killed: number; points: THREE.Vector3[] } {
    const points: THREE.Vector3[] = [];
    let hits = 0;
    let killed = 0;
    if (speed < 3.2) return { hits, killed, points };

    const cos = Math.cos(carYaw);
    const sin = Math.sin(carYaw);
    const halfW = carWidth / 2 + 0.34;
    const halfL = carLength / 2 + 0.55;
    const fwdX = Math.sin(carYaw);
    const fwdZ = Math.cos(carYaw);
    const damage = Math.max(0, speed - 9) * 3.2;

    for (const p of this.list) {
      if (p.dead || p.hitTimer > 0) continue;
      if (Math.abs(p.group.position.y - carPosition.y) > 2.2) continue;
      const dx = p.group.position.x - carPosition.x;
      const dz = p.group.position.z - carPosition.z;
      const lx = dx * cos - dz * sin;
      const lz = dx * sin + dz * cos;
      if (Math.abs(lx) > halfW || Math.abs(lz) > halfL) continue;

      hits += 1;
      const point = p.group.position.clone().setY(0.85);
      const didKill = damage > 0 && this.hitTarget(p, damage, carPosition, true);
      if (didKill) {
        killed += 1;
        // Fling the body a little in the direction the car was moving.
        p.group.position.x += fwdX * (1.1 + speed * 0.05);
        p.group.position.z += fwdZ * (1.1 + speed * 0.05);
        p.group.position.y =
          this.city.groundHeightAt(p.group.position.x, p.group.position.z, p.axis) + 0.12;
        p.group.rotation.x = (Math.random() - 0.5) * 0.5;
      } else {
        p.flee = 5;
        p.speed = 3.4;
        p.pause = 0;
      }
      points.push(point);
    }

    if (hits > 0) this.panic(carPosition, 16);
    return { hits, killed, points };
  }

  panic(at: THREE.Vector3, radius: number): void {
    for (const p of this.list) {
      if (p.dead) continue;
      const dx = p.group.position.x - at.x;
      const dz = p.group.position.z - at.z;
      if (Math.hypot(dx, dz) > radius) continue;
      p.flee = 4.5;
      p.speed = 2.8;
      p.pause = 0;
      const axisDelta = p.axis === 'z' ? dz : dx;
      p.dir = axisDelta >= 0 ? 1 : -1;
      p.group.rotation.y = this.yawFor(p);
    }
  }

  /**
   * Wanted-driven crowd reaction. It reuses the existing flee fields but stays
   * separate from panic(), which mission cues count exactly.
   */
  reactToWanted(at: THREE.Vector3, radius: number, seconds: number, speed: number): number {
    let reacted = 0;
    for (const p of this.list) {
      if (p.dead) continue;
      const dx = p.group.position.x - at.x;
      const dz = p.group.position.z - at.z;
      if (Math.hypot(dx, dz) > radius) continue;
      this.fleeFrom(p, at, seconds);
      p.speed = Math.max(p.speed, speed);
      p.line = 'Police dey come, make we scatter!';
      reacted += 1;
    }
    return reacted;
  }

  punchNear(
    at: THREE.Vector3,
    forward: THREE.Vector3,
    damage: number
  ): { killed: boolean; point: THREE.Vector3 } | null {
    const fx = forward.x;
    const fz = forward.z;
    let target: Pedestrian | null = null;
    let best = Infinity;

    for (const p of this.list) {
      if (p.dead) continue;
      const dx = p.group.position.x - at.x;
      const dz = p.group.position.z - at.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 2.0 || dist < 0.001) continue;
      const facing = (dx * fx + dz * fz) / dist;
      if (facing < 0.35) continue;
      if (dist < best) {
        best = dist;
        target = p;
      }
    }

    if (!target) return null;

    this.panic(at, 5.5);
    const point = target.group.position.clone().setY(1.05);
    const killed = this.hitTarget(target, damage, at);
    return { killed, point };
  }

  raycast(origin: THREE.Vector3, dir: THREE.Vector3, range: number): CombatHit | null {
    let target: Pedestrian | null = null;
    let best = Infinity;
    let bestPoint: THREE.Vector3 | null = null;

    for (const p of this.list) {
      if (p.dead) continue;
      const center = p.group.position.clone().setY(1.0);
      const to = center.clone().sub(origin);
      const along = to.dot(dir);
      if (along < 0.5 || along > range || along >= best) continue;
      const closest = origin.clone().addScaledVector(dir, along);
      if (closest.distanceTo(center) > 0.55) continue;
      best = along;
      target = p;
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
      label: 'Civilian',
      hit: (damage) => {
        if (victim.dead) return false;
        this.panic(from, 6);
        return this.hitTarget(victim, damage, from);
      }
    };
  }

  private hitTarget(target: Pedestrian, damage: number, at: THREE.Vector3, quiet = false): boolean {
    target.hitTimer = 0.55;
    target.flee = 5;
    target.speed = 3.2;
    target.pause = 0;
    const axisDelta = target.axis === 'z' ? target.group.position.z - at.z : target.group.position.x - at.x;
    target.dir = axisDelta >= 0 ? 1 : -1;
    target.group.rotation.y = this.yawFor(target);
    const killed = damageHealth(target.health, damage, performance.now() / 1000);
    if (!killed) return false;
    target.dead = true;
    target.speed = 0;
    target.group.rotation.z = (Math.random() < 0.5 ? 1 : -1) * (Math.PI / 2 - 0.1);
    target.group.position.y += 0.12;
    if (!quiet) this.onKilled?.(target.group.position.clone());
    return true;
  }

  update(
    dt: number,
    city: City,
    playerPosition: THREE.Vector3 | null,
    vehiclePosition: THREE.Vector3 | null,
    hour: number | null = null
  ): void {
    // The eastern drylands are a lonely stretch of road: no city pedestrians
    // wander out here, only traffic.
    const inDesert = playerPosition ? playerPosition.x > WORLD_HALF_X - 10 : false;
    if (inDesert) {
      if (!this.desertCleared) {
        this.desertCleared = true;
        for (const p of this.list) {
          p.visible = false;
          p.group.visible = false;
        }
      }
      return;
    }
    this.desertCleared = false;

    // One dialogue refresh per game hour. The clock comes from Game, never the
    // UI theme, and this reuses the existing line string on each character.
    if (hour !== null && Number.isFinite(hour)) {
      const bucket = Math.floor(((hour % 24) + 24) % 24);
      if (bucket !== this.scheduleHour) {
        this.scheduleHour = bucket;
        for (let index = 0; index < this.list.length; index += 1) {
          const p = this.list[index];
          if (p.flee > 0 || p.hitTimer > 0 || p.line === 'Oga, you dey craze!') continue;
          p.district = city.districtAt(p.group.position.x, p.group.position.z);
          const activity = pedActivityFor(index, hour, p.district);
          p.line = pick(pedLinePool(activity, hour));
        }
      }
    }

    const clockHour = hour !== null && Number.isFinite(hour) ? hour : null;

    for (let index = 0; index < this.list.length; index += 1) {
      const p = this.list[index];
      if (p.dead) {
        p.deadTimer += dt;
        continue;
      }

      p.hitTimer = Math.max(0, p.hitTimer - dt);

      if (playerPosition) {
        const distance = Math.hypot(
          p.group.position.x - playerPosition.x,
          p.group.position.z - playerPosition.z
        );
        if (distance > RECYCLE_DISTANCE && p.flee <= 0 && p.hitTimer <= 0) {
          this.recycle(p, playerPosition, city);
          p.visible = false;
          p.group.visible = false;
          continue;
        }
        p.visible = distance < VIEW_DISTANCE;
        p.group.visible = p.visible;
        if (!p.visible) continue;

        if (!vehiclePosition && distance < 0.95) p.pause = Math.max(p.pause, 0.45);

        if (vehiclePosition) {
          const vehicleDistance = Math.hypot(
            p.group.position.x - vehiclePosition.x,
            p.group.position.z - vehiclePosition.z
          );
          if (vehicleDistance < 4.5 && p.flee <= 0) this.fleeFrom(p, vehiclePosition, 3);
        }
      }

      if (p.flee > 0) {
        p.flee -= dt;
        this.advance(p, city, p.dir * p.speed * dt);
        p.animator.update(p.rig, dt, p.speed, 1.8);
        this.applyHitRecoil(p);
        if (p.flee <= 0) {
          p.speed = clockHour === null
            ? p.baseSpeed
            : p.baseSpeed * pedSpeedScale(pedActivityFor(index, clockHour, p.district), clockHour);
          p.pause = 0.5 + Math.random();
        }
        continue;
      }

      if (p.pause > 0) {
        p.pause -= dt;
        p.animator.update(p.rig, dt, 0, 1.8);
        this.applyHitRecoil(p);
        if (p.pause <= 0 && Math.random() < 0.55) {
          p.dir = p.dir === 1 ? -1 : 1;
          p.group.rotation.y = this.yawFor(p);
        }
        continue;
      }

      const activity = clockHour === null ? null : pedActivityFor(index, clockHour, p.district);
      if (activity) p.speed = p.baseSpeed * pedSpeedScale(activity, clockHour!);

      const bounced = this.advance(p, city, p.dir * p.speed * dt);
      p.animator.update(p.rig, dt, p.speed, 1.8);
      this.applyHitRecoil(p);

      const dwell = activity ? pedDwellChance(activity, clockHour!) : 0.035;
      if (Math.random() < dt * dwell) p.pause = 1.2 + Math.random() * 3.4;
      if (bounced && activity) {
        p.pause = Math.max(
          p.pause,
          pedEndpointDwell(activity, clockHour!) * (0.85 + Math.random() * 0.3)
        );
      }
    }
  }

  private fleeFrom(p: Pedestrian, from: THREE.Vector3, seconds: number): void {
    p.flee = seconds;
    p.speed = 2.7;
    p.pause = 0;
    const axisDelta = p.axis === 'z' ? p.group.position.z - from.z : p.group.position.x - from.x;
    p.dir = axisDelta >= 0 ? 1 : -1;
    p.group.rotation.y = this.yawFor(p);
  }

  /** Move a far-away pedestrian to a road just outside the view distance. */
  private recycle(p: Pedestrian, player: THREE.Vector3, city: City): void {
    if (this.sabonLanes && this.sabonLanes.length) {
      const lanes = this.sabonLanes;
      let lane: SabonLane | null = null;
      let along = 0;
      for (let attempt = 0; attempt < 12 && !lane; attempt += 1) {
        const candidate = lanes[Math.floor(Math.random() * lanes.length)];
        const playerAlong = candidate.axis === 'z' ? player.z : player.x;
        const playerFixed = candidate.axis === 'z' ? player.x : player.z;
        if (Math.abs(candidate.fixed - playerFixed) > 180) continue;
        const dirSign = Math.random() < 0.5 ? 1 : -1;
        const target = THREE.MathUtils.clamp(
          playerAlong + dirSign * (VIEW_DISTANCE + 18 + Math.random() * 55),
          candidate.min + 1,
          candidate.max - 1
        );
        const px = candidate.axis === 'z' ? candidate.fixed : target;
        const pz = candidate.axis === 'z' ? target : candidate.fixed;
        if (Math.hypot(px - player.x, pz - player.z) < VIEW_DISTANCE * 0.75) continue;
        lane = candidate;
        along = target;
      }
      if (!lane) {
        let bestDistance = Infinity;
        let fallbackLane: SabonLane | null = null;
        let fallbackAlong = 0;
        for (const candidate of lanes) {
          const playerAlong = candidate.axis === 'z' ? player.z : player.x;
          const playerFixed = candidate.axis === 'z' ? player.x : player.z;
          const clamped = THREE.MathUtils.clamp(playerAlong, candidate.min, candidate.max);
          const distance = Math.hypot(candidate.fixed - playerFixed, clamped - playerAlong);
          if (distance < bestDistance) {
            bestDistance = distance;
            fallbackLane = candidate;
            fallbackAlong = clamped;
          }
        }
        // Never materialize on top of the player: if even the nearest lane
        // is inside the view distance, keep the pedestrian where it was.
        if (fallbackLane && bestDistance >= VIEW_DISTANCE * 0.75) {
          lane = fallbackLane;
          along = fallbackAlong;
        }
      }
      if (lane) {
        p.axis = lane.axis;
        p.fixed = lane.fixed;
        p.min = lane.min;
        p.max = lane.max;
        p.along = along;
      }
      p.dir = Math.random() < 0.5 ? 1 : -1;
      p.hitTimer = 0;
      p.flee = 0;
      p.speed = p.baseSpeed;
      p.pause = Math.random() < 0.4 ? 0.5 + Math.random() * 3 : 0;
      const x = p.axis === 'z' ? p.fixed : p.along;
      const z = p.axis === 'z' ? p.along : p.fixed;
      p.group.position.set(x, city.groundHeightAt(x, z, p.axis), z);
      p.district = city.districtAt(x, z);
      p.group.rotation.y = this.yawFor(p);
      p.group.rotation.z = 0;
      p.animator.phase = Math.random() * Math.PI * 2;
      return;
    }
    // The same roster serves both cities: walkers follow the player into the
    // south-bank state instead of being recycled back to the original grid.
    const south = player.z > SOUTH_CITY_MIN_Z - 160;
    const zLimit = city.maxZ - 16;
    const zMin = south ? SOUTH_CITY_MIN_Z + 14 : -zLimit;
    const zMax = south ? SOUTH_CITY_MAX_Z - 14 : zLimit;
    const xLimit = WORLD_HALF_X - 12;
    const roll = Math.random();

    if (roll < 0.58) {
      p.axis = 'z';
      if (roll < 0.34) {
        const side = Math.random() < 0.5 ? -1 : 1;
        p.fixed = side * (ROAD_HALF + 2.5 + Math.random() * 1.2);
      } else {
        const road = clearSideRoad();
        const side = Math.random() < 0.5 ? -1 : 1;
        p.fixed = road + side * (roadHalfFor(road) + 2.2 + Math.random());
      }
      p.min = zMin;
      p.max = zMax;
      p.along = this.nearbyCoordinate(player.z, zMin, zMax, 70, 125);
    } else {
      p.axis = 'x';
      const crossings = south ? SOUTH_CROSS_ZS : CROSS_ZS;
      let nearest = crossings[0];
      for (const cz of crossings) {
        if (Math.abs(cz - player.z) < Math.abs(nearest - player.z)) nearest = cz;
      }
      const side = Math.random() < 0.5 ? -1 : 1;
      p.fixed = nearest + side * (CROSS_HALF + 1 + Math.random() * 0.8);
      p.min = south ? -xLimit : WEST_DISTRICT_MIN_X + 2;
      p.max = south ? xLimit : Math.min(xLimit, airportWestLimitX(p.fixed));
      p.along = this.nearbyCoordinate(player.x, p.min, p.max, 70, 125);
    }

    p.dir = Math.random() < 0.5 ? 1 : -1;
    p.hitTimer = 0;
    p.flee = 0;
    p.speed = p.baseSpeed;
    p.pause = Math.random() < 0.4 ? 0.5 + Math.random() * 3 : 0;
    const x = p.axis === 'z' ? p.fixed : p.along;
    const z = p.axis === 'z' ? p.along : p.fixed;
    p.group.position.set(x, city.groundHeightAt(x, z, p.axis), z);
    p.district = city.districtAt(x, z);
    p.group.rotation.y = this.yawFor(p);
    p.group.rotation.z = 0;
    p.animator.phase = Math.random() * Math.PI * 2;
  }

  private nearbyCoordinate(
    centre: number,
    min: number,
    max: number,
    minGap: number,
    maxGap: number
  ): number {
    if (max <= min) return (min + max) / 2;
    const dir = Math.random() < 0.5 ? 1 : -1;
    const gap = minGap + Math.random() * (maxGap - minGap);
    let candidate = centre + dir * gap;
    if (candidate > max || candidate < min) candidate = centre - dir * gap;
    return Math.max(min, Math.min(max, candidate));
  }

  /** Returns true when the walker bounced off a lane end (a schedule waypoint). */
  private advance(p: Pedestrian, city: City, delta: number): boolean {
    p.along += delta;
    let bounced = false;
    if (p.along > p.max) {
      p.dir = -1;
      p.along = p.max;
      p.group.rotation.y = this.yawFor(p);
      bounced = true;
    } else if (p.along < p.min) {
      p.dir = 1;
      p.along = p.min;
      p.group.rotation.y = this.yawFor(p);
      bounced = true;
    }

    const drift = Math.sin(p.along * 0.08 + p.drift) * 0.22;
    const x = p.axis === 'z' ? p.fixed + drift : p.along;
    const z = p.axis === 'z' ? p.along : p.fixed + drift;
    p.group.position.x = x;
    p.group.position.z = z;
    p.group.position.y = city.groundHeightAt(x, z, p.axis);
    return bounced;
  }

  private yawFor(p: Pedestrian): number {
    if (p.axis === 'z') return p.dir === 1 ? 0 : Math.PI;
    return p.dir === 1 ? Math.PI / 2 : -Math.PI / 2;
  }

  private applyHitRecoil(p: Pedestrian): void {
    if (p.hitTimer <= 0) return;
    const k = p.hitTimer / 0.55;
    p.rig.torso.rotation.x -= 0.42 * k;
    p.rig.head.rotation.x -= 0.18 * k;
    p.rig.torso.rotation.z += (p.dir === 1 ? 1 : -1) * 0.12 * k;
  }

  private makeLook(archetype?: Archetype): {
    colors: CharacterColors;
    height: number;
    style: CharacterStyle;
    prop: PropKind | null;
    speed: number;
  } {
    const a = archetype ?? pick(ARCHETYPES);
    const gender = Math.random() < 0.42 ? 'female' : 'male';
    const headwrap = Math.random() < (gender === 'female' ? Math.max(a.headwrap ?? 0, 0.18) : (a.headwrap ?? 0));
    const reflectiveVest = Math.random() < 0.1;
    const outfitOptions: Array<NonNullable<CharacterStyle['outfit']>> = [
      'graphic-tee',
      'graphic-tee',
      'senator',
      'kaftan',
      'button-up'
    ];
    const outfit = reflectiveVest ? 'agbero-vest' : pick(outfitOptions);
    const style: CharacterStyle = {
      build: rand(a.build),
      gender,
      bodyType: gender === 'female'
        ? pick(['average', 'athletic'])
        : pick(['average', 'athletic', 'muscular', 'heavy']),
      outfit,
      footwear: Math.random() < 0.32 ? 'slides' : 'sneakers',
      hairStyle: gender === 'female'
        ? pick(['bob', 'long', 'ponytail', 'braids'])
        : pick(a.hair ?? ['fade', 'afro', 'bald']),
      cap: !headwrap && Math.random() < (a.cap ?? 0.2),
      capColor: pick(CAPS),
      capStyle: Math.random() < 0.3 ? 'northern' : 'snapback',
      headwrap,
      headwrapColor: pick(HEADWRAPS),
      glasses: Math.random() < (a.glasses ?? 0.12),
      vest: reflectiveVest || Math.random() < (a.vest ?? 0),
      reflectiveVest,
      vestColor: pick(a.vestColors ?? VESTS),
      sleeves: outfit === 'senator' ? 'long' : pick(a.sleeves ?? ['short', 'short', 'tank']),
      bottoms: outfit === 'senator' ? 'long' : pick(a.bottoms ?? ['long', 'long', 'shorts']),
      beard: gender === 'male' && Math.random() < (a.beard ?? 0.22),
      earring: gender === 'female' && Math.random() < 0.5,
      print: outfit === 'graphic-tee' ? pick([0xd4a12f, 0x2f6fa8, 0x8f2f5c, 0x2f7f5b]) : undefined
    };
    const prop = Math.random() < (a.propChance ?? 0) ? (a.prop ?? null) : null;
    return {
      colors: {
        skin: pick(NPC_SKIN_TONES),
        shirt: pick(a.shirts),
        pants: pick(a.pants),
        shoes: pick(SHOES),
        accent: pick(ACCENTS),
        hair: pick(HAIR)
      },
      height: rand(a.height) * (gender === 'female' ? 0.94 : 1),
      style,
      prop,
      speed: rand(a.speed)
    };
  }
}

function attachProp(rig: CharacterRig, prop: PropKind | null): void {
  if (!prop) return;
  if (prop === 'tray') {
    const trayMat = new THREE.MeshStandardMaterial({ color: 0x8a6a3a, roughness: 0.9 });
    const tray = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.035, 0.34), trayMat);
    tray.position.set(0, 0.29, 0.01);
    rig.head.add(tray);
    const colours = [0xd94b32, 0xf0b23a, 0x4a8f3c];
    for (let i = 0; i < 3; i += 1) {
      const item = new THREE.Mesh(
        new THREE.SphereGeometry(0.034, 8, 6),
        new THREE.MeshStandardMaterial({ color: colours[i], roughness: 0.8 })
      );
      item.position.set((i - 1) * 0.12, 0.32, 0.02);
      rig.head.add(item);
    }
    return;
  }
  if (prop === 'bag') {
    const bag = new THREE.Mesh(
      new THREE.BoxGeometry(0.16, 0.2, 0.07),
      new THREE.MeshStandardMaterial({ color: 0x3a2a1f, roughness: 0.85 })
    );
    bag.position.set(0.01, -0.34, 0.02);
    rig.leftElbow.add(bag);
    return;
  }
  if (prop === 'backpack') {
    const pack = new THREE.Mesh(
      new THREE.BoxGeometry(0.3, 0.38, 0.15),
      new THREE.MeshStandardMaterial({ color: 0x2f4a6a, roughness: 0.9 })
    );
    pack.position.set(0, 0.27, -0.17);
    rig.torso.add(pack);
    return;
  }
  if (prop === 'stick') {
    const stick = new THREE.Mesh(
      new THREE.CylinderGeometry(0.016, 0.02, 1.0, 6),
      new THREE.MeshStandardMaterial({ color: 0x5a3a1f, roughness: 0.9 })
    );
    stick.position.set(0.03, -0.62, 0.03);
    rig.rightElbow.add(stick);
    return;
  }
  const phone = new THREE.Mesh(
    new THREE.BoxGeometry(0.055, 0.1, 0.014),
    new THREE.MeshStandardMaterial({ color: 0x101216, roughness: 0.4 })
  );
  phone.position.set(0, -0.3, 0.07);
  rig.rightElbow.add(phone);
}

function pick<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

function rand(range: [number, number]): number {
  return range[0] + Math.random() * (range[1] - range[0]);
}
