import * as THREE from 'three';
import type { RoadNetwork } from '../world/RoadNetwork.ts';
import { getSabonGariRoadLines } from '../world/SabonGariMap.ts';
import {
  createBike,
  createCoach,
  createDanfo,
  createJeep,
  createKeke,
  createSportCar,
  createTruck,
  ensureVehicleHealth,
  setVehicleNightLighting,
  type VehicleRig
} from './Vehicle.ts';
import type { SignalInfo } from './Traffic.ts';
import { IS_ANDROID } from '../platform.ts';

export type SabonTrafficKind = 'keke' | 'okada' | 'danfo' | 'sport' | 'jeep' | 'truck' | 'coach';

type RoadEdge = RoadNetwork['edges'][number];

export interface SabonTrafficVehicle {
  id: number;
  kind: SabonTrafficKind;
  rig: VehicleRig;
  edge: RoadEdge;
  /** +1 travels a→b as stored on the edge, -1 travels b→a. */
  dirSign: 1 | -1;
  /** Metres along the stored a→b direction. */
  s: number;
  cruise: number;
  speed: number;
  stop: number;
  hesitation: number;
  hesitationFactor: number;
  scheduledIdle: boolean;
  visible: boolean;
  wreckedAt: number;
  turning: number;
  nextRespawnAt: number;
  crashCooldown: number;
  /** Dominant travel axis/direction, kept for Game's crash-velocity math. */
  axis: 'x' | 'z';
  dir: 1 | -1;
}

const VIEW_DISTANCE = IS_ANDROID ? 230 : 300;
const RECYCLE_DISTANCE = IS_ANDROID ? 340 : 430;
const SEDAN_COLORS = [0x8a8d90, 0x2f5d9e, 0x7a2e2e, 0x39505a, 0xd8d5cc, 0x2e4a38];
const BIKE_COLORS = [0xc23b2e, 0x2456a8, 0x222222, 0xd8a02c];
const JEEP_COLORS = [0x3f5a3a, 0x8a7a5a, 0x4a4a52];

function pickKind(): { kind: SabonTrafficKind; cruise: number } {
  const roll = Math.random();
  if (roll < 0.26) return { kind: 'keke', cruise: 7 };
  if (roll < 0.44) return { kind: 'okada', cruise: 9 };
  if (roll < 0.62) return { kind: 'danfo', cruise: 8 };
  if (roll < 0.80) return { kind: 'sport', cruise: 10 };
  if (roll < 0.89) return { kind: 'jeep', cruise: 9 };
  if (roll < 0.96) return { kind: 'truck', cruise: 7.5 };
  return { kind: 'coach', cruise: 9 };
}

function createRig(kind: SabonTrafficKind): VehicleRig {
  switch (kind) {
    case 'keke': return createKeke();
    case 'okada': return createBike(BIKE_COLORS[Math.floor(Math.random() * BIKE_COLORS.length)]);
    case 'danfo': return createDanfo();
    case 'sport': return createSportCar(SEDAN_COLORS[Math.floor(Math.random() * SEDAN_COLORS.length)]);
    case 'jeep': return createJeep(JEEP_COLORS[Math.floor(Math.random() * JEEP_COLORS.length)]);
    case 'truck': {
      const variants = ['box', 'flatbed', 'tanker'] as const;
      return createTruck(variants[Math.floor(Math.random() * variants.length)]);
    }
    case 'coach': return createCoach();
  }
}

/**
 * Ambient traffic for the real Sabon Gari road network: vehicles drive the
 * graph edge-to-edge, keep right, turn at junctions (preferring straight on)
 * and recycle onto streets near the player. Same public surface the legacy
 * grid Traffic exposes to Game (contains/halt/takeVehicle/damage/…).
 */
export class SabonTraffic {
  readonly list: SabonTrafficVehicle[] = [];
  readonly lightGroup = new THREE.Group();
  onCrash: ((position: THREE.Vector3, speed: number) => void) | null = null;
  onWreck: ((position: THREE.Vector3, yaw: number) => void) | null = null;

  private readonly network: RoadNetwork;
  private readonly edgeGrid = new Map<string, number[]>();
  private readonly edgesByNode = new Map<string, RoadEdge[]>();
  private readonly edgeLengths = new Map<string, number>();
  /** line id -> forced travel direction (+1 stored a->b only, -1 reverse only) */
  private readonly onewayByLine = new Map<string, 1 | -1>();
  private nextId = 1;
  private elapsed = 0;
  private nightMode = false;
  private seededNearPlayer = false;

  constructor(scene: THREE.Scene, network: RoadNetwork, count = IS_ANDROID ? 26 : 34) {
    this.network = network;
    for (const line of getSabonGariRoadLines()) {
      if (line.oneway === 'yes' || line.oneway === 'true') this.onewayByLine.set(line.id, 1);
      else if (line.oneway === '-1') this.onewayByLine.set(line.id, -1);
    }
    {
      // Spatial grid over edge bounding boxes so respawn sampling only ever
      // considers roads near the player (sampling the whole 7,446-edge map
      // almost never lands in the local band, leaving streets empty).
      const CELL = 120;
      this.network.edges.forEach((edge, index) => {
        for (let cx = Math.floor(Math.min(edge.ax, edge.bx) / CELL); cx <= Math.floor(Math.max(edge.ax, edge.bx) / CELL); cx += 1) {
          for (let cz = Math.floor(Math.min(edge.az, edge.bz) / CELL); cz <= Math.floor(Math.max(edge.az, edge.bz) / CELL); cz += 1) {
            const key = `${cx}:${cz}`;
            const cell = this.edgeGrid.get(key) ?? [];
            cell.push(index);
            this.edgeGrid.set(key, cell);
          }
        }
      });
    }
    for (const edge of this.network.edges) {
      this.edgeLengths.set(edge.id, Math.hypot(edge.bx - edge.ax, edge.bz - edge.az));
      for (const node of [edge.from, edge.to]) {
        const list = this.edgesByNode.get(node) ?? [];
        list.push(edge);
        this.edgesByNode.set(node, list);
      }
    }
    for (let i = 0; i < count; i += 1) {
      const { kind, cruise } = pickKind();
      const rig = createRig(kind);
      if (rig.driver) rig.driver.visible = true;
      ensureVehicleHealth(rig);
      scene.add(rig.group);
      const entry: SabonTrafficVehicle = {
        id: this.nextId,
        kind,
        rig,
        edge: this.network.edges[Math.floor(Math.random() * this.network.edges.length)],
        dirSign: 1,
        s: 0,
        cruise,
        speed: cruise,
        stop: 0,
        hesitation: 0,
        hesitationFactor: 1,
        scheduledIdle: false,
        visible: true,
        wreckedAt: -1,
        turning: 0,
        nextRespawnAt: 0,
        crashCooldown: 0,
        axis: 'z',
        dir: 1
      };
      entry.dirSign = this.forcedDirSign(entry.edge) ?? (Math.random() < 0.5 ? 1 : -1);
      this.nextId += 1;
      entry.s = Math.random() * this.edgeLength(entry.edge);
      this.list.push(entry);
      this.place(entry, 0);
    }
  }

  private edgeLength(edge: RoadEdge): number {
    return this.edgeLengths.get(edge.id) ?? Math.hypot(edge.bx - edge.ax, edge.bz - edge.az);
  }

  private forcedDirSign(edge: RoadEdge): 1 | -1 | null {
    const lastColon = edge.id.lastIndexOf(':');
    const byFragment = lastColon > 0 ? this.onewayByLine.get(edge.id.slice(0, lastColon)) : undefined;
    if (byFragment) return byFragment;
    const byWay = this.onewayByLine.get(edge.id.split(':')[0]);
    return byWay ?? null;
  }

  private laneOffset(entry: SabonTrafficVehicle): number {
    if (entry.kind === 'keke' || entry.kind === 'okada') return 1.1;
    return Math.min(3, Math.max(1.3, entry.edge.halfWidth * 0.3));
  }

  /** Writes the rig transform for the entry's current edge position. */
  private place(entry: SabonTrafficVehicle, dt: number): void {
    const { edge, rig } = entry;
    const len = Math.max(0.01, this.edgeLength(edge));
    const ux = (edge.bx - edge.ax) / len;
    const uz = (edge.bz - edge.az) / len;
    const travelX = ux * entry.dirSign;
    const travelZ = uz * entry.dirSign;
    entry.axis = Math.abs(travelX) > Math.abs(travelZ) ? 'x' : 'z';
    entry.dir = (entry.axis === 'z' ? travelZ : travelX) >= 0 ? 1 : -1;
    const rightX = travelZ;
    const rightZ = -travelX;
    const offset = this.laneOffset(entry);
    const centreX = edge.ax + ux * entry.s;
    const centreZ = edge.az + uz * entry.s;
    rig.group.position.set(centreX + rightX * offset, 0, centreZ + rightZ * offset);
    const targetYaw = Math.atan2(travelX, travelZ);
    let diff = targetYaw - rig.group.rotation.y;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    rig.group.rotation.y = dt > 0
      ? rig.group.rotation.y + diff * Math.min(1, dt * 3.5)
      : targetYaw;
    entry.turning = Math.abs(diff);
    rig.onFrame?.(dt, entry.speed, THREE.MathUtils.clamp(diff * 0.5, -1, 1));
  }

  private chooseNextEdge(entry: SabonTrafficVehicle): boolean {
    const { edge } = entry;
    const len = this.edgeLength(edge);
    const node = entry.dirSign > 0 ? edge.to : edge.from;
    const travelX = ((edge.bx - edge.ax) / len) * entry.dirSign;
    const travelZ = ((edge.bz - edge.az) / len) * entry.dirSign;
    const allCandidates = (this.edgesByNode.get(node) ?? []).filter((e) => e.id !== edge.id);
    // Respect one-way streets: never enter an edge against its forced direction.
    const candidates = allCandidates.filter((candidate) => {
      const forced = this.forcedDirSign(candidate);
      if (!forced) return true;
      const enteringFromNode = candidate.from === node ? 1 : -1;
      return enteringFromNode === forced;
    });
    const usable = candidates.length ? candidates : allCandidates;
    if (!usable.length) {
      entry.dirSign = entry.dirSign > 0 ? -1 : 1;
      entry.s = entry.dirSign > 0 ? 0 : len;
      return true;
    }
    let best: RoadEdge | null = null;
    let bestScore = -Infinity;
    for (const candidate of usable) {
      const cLen = Math.max(0.01, this.edgeLength(candidate));
      const outSign = candidate.from === node ? 1 : -1;
      const outX = ((candidate.bx - candidate.ax) / cLen) * outSign;
      const outZ = ((candidate.bz - candidate.az) / cLen) * outSign;
      const alignment = outX * travelX + outZ * travelZ;
      const score = alignment + Math.random() * 0.45;
      if (score > bestScore) {
        bestScore = score;
        best = candidate;
      }
    }
    if (!best) return false;
    entry.edge = best;
    entry.dirSign = best.from === node ? 1 : -1;
    entry.s = entry.dirSign > 0 ? 0 : this.edgeLength(best);
    return true;
  }

  /** Edge indexes near a point, via the constructor's spatial grid. */
  private localEdgeIndexes(player: THREE.Vector3, radius: number): number[] {
    const CELL = 120;
    const seen = new Set<number>();
    const out: number[] = [];
    for (let cx = Math.floor((player.x - radius) / CELL); cx <= Math.floor((player.x + radius) / CELL); cx += 1) {
      for (let cz = Math.floor((player.z - radius) / CELL); cz <= Math.floor((player.z + radius) / CELL); cz += 1) {
        for (const index of this.edgeGrid.get(`${cx}:${cz}`) ?? []) {
          if (seen.has(index)) continue;
          seen.add(index);
          out.push(index);
        }
      }
    }
    return out;
  }

  private respawnNear(entry: SabonTrafficVehicle, player: THREE.Vector3, inner = false): void {
    const edges = this.network.edges;
    // Recycle spawns sit just inside the view edge out to the recycle ring;
    // the first-time seed aims well inside the view radius so the streets
    // around the player are alive from the first second of play.
    // Recycle spawns start BEYOND the view distance so no vehicle ever
    // pops into existence in front of the player — they drive in from
    // the fogged distance and grow naturally into view.
    const minDistance = inner ? 45 : VIEW_DISTANCE + 25;
    const maxDistance = inner ? VIEW_DISTANCE - 15 : RECYCLE_DISTANCE - 10;
    const targetDistance = inner ? VIEW_DISTANCE * 0.55 : (VIEW_DISTANCE + RECYCLE_DISTANCE) / 2;
    // Sample only roads near the player (grid lookup). Sampling the whole
    // 7,446-edge map almost never lands in the local band — that is why
    // streets felt empty even with vehicles technically "nearby".
    const localIndexes = this.localEdgeIndexes(player, RECYCLE_DISTANCE + 60);
    const pool: readonly RoadEdge[] = localIndexes.length
      ? localIndexes.map((index) => edges[index])
      : edges;
    let fallback: { edge: RoadEdge; s: number; dirSign: 1 | -1 } | null = null;
    let fallbackScore = Infinity;
    const consider = (edge: RoadEdge, s: number): number => {
      const len = Math.max(0.01, this.edgeLength(edge));
      const t = s / len;
      const px = edge.ax + (edge.bx - edge.ax) * t;
      const pz = edge.az + (edge.bz - edge.az) * t;
      const distance = Math.hypot(px - player.x, pz - player.z);
      const score = Math.abs(distance - targetDistance);
      if (score < fallbackScore) {
        fallbackScore = score;
        fallback = { edge, s, dirSign: this.forcedDirSign(edge) ?? 1 };
      }
      return distance;
    };
    for (let attempt = 0; attempt < 48; attempt += 1) {
      const edge = pool[Math.floor(Math.random() * pool.length)];
      const s = this.edgeLength(edge) * (0.08 + Math.random() * 0.84);
      const distance = consider(edge, s);
      if (distance < minDistance || distance > maxDistance) continue;
      entry.edge = edge;
      entry.dirSign = this.forcedDirSign(edge) ?? (Math.random() < 0.5 ? 1 : -1);
      entry.s = s;
      entry.speed = entry.cruise;
      entry.stop = 0;
      this.place(entry, 0);
      return;
    }
    // No sampled point landed in the band: deterministic fallback over the
    // local pool at fixed fractions, keeping the point closest to target.
    for (const edge of pool) {
      const len = this.edgeLength(edge);
      for (const fraction of [0.15, 0.35, 0.5, 0.65, 0.85]) consider(edge, len * fraction);
    }
    if (fallback) {
      const chosen = fallback as { edge: RoadEdge; s: number; dirSign: 1 | -1 };
      entry.edge = chosen.edge;
      entry.dirSign = chosen.dirSign;
      entry.s = chosen.s;
      entry.speed = entry.cruise;
      entry.stop = 0;
      this.place(entry, 0);
    }
  }

  update(
    dt: number,
    playerPos: THREE.Vector3 | null,
    playerCar: VehicleRig | null,
    _playerCarSpeed: number,
    _playerCarYaw: number,
    parkedVehicles: readonly VehicleRig[] = [],
    nightMode = false,
    _hour: number | null = null
  ): void {
    this.elapsed += dt;
    if (nightMode !== this.nightMode) {
      this.nightMode = nightMode;
      for (const entry of this.list) setVehicleNightLighting(entry.rig, nightMode, false);
    }
    // First sight of the player: seed the whole fleet into the recycle
    // band around them. Constructor placement is map-wide random, which
    // left the player's streets empty for the first minutes of play.
    if (playerPos && !this.seededNearPlayer) {
      this.seededNearPlayer = true;
      for (const entry of this.list) this.respawnNear(entry, playerPos, true);
    }
    const obstacles: VehicleRig[] = [...parkedVehicles];
    if (playerCar) obstacles.push(playerCar);

    for (const entry of this.list) {
      const { rig } = entry;
      let distanceToPlayer = Infinity;
      if (playerPos) {
        distanceToPlayer = Math.hypot(
          rig.group.position.x - playerPos.x,
          rig.group.position.z - playerPos.z
        );
        if (distanceToPlayer > RECYCLE_DISTANCE && this.elapsed >= entry.nextRespawnAt) {
          entry.nextRespawnAt = this.elapsed + 0.5;
          if (rig.wrecked) {
            // Repair and reuse distant wrecks instead of losing fleet slots.
            rig.wrecked = false;
            rig.health = rig.maxHealth ?? rig.health;
            rig.burning = 0;
            if (rig.driver) rig.driver.visible = true;
            entry.wreckedAt = -1;
          }
          this.respawnNear(entry, playerPos);
          distanceToPlayer = Math.hypot(
            rig.group.position.x - playerPos.x,
            rig.group.position.z - playerPos.z
          );
        }
      }
      entry.visible = distanceToPlayer < VIEW_DISTANCE;
      rig.group.visible = entry.visible;
      if (rig.wrecked) {
        entry.speed = 0;
        entry.stop = 0;
        continue;
      }
      // Simulate even when invisible: vehicles spawned in the recycle band
      // beyond the view edge must keep driving around the graph and stream
      // into view, not freeze in place until the player finds them.

      // Desired speed from road width, timers and whatever is ahead.
      entry.crashCooldown = Math.max(0, entry.crashCooldown - dt);
      let target = entry.cruise * (entry.edge.halfWidth >= 8 ? 1 : entry.edge.halfWidth >= 5 ? 0.78 : 0.6);
      if (entry.stop > 0) {
        entry.stop -= dt;
        target = 0;
      }
      if (entry.hesitation > 0) {
        entry.hesitation -= dt;
        target *= entry.hesitationFactor;
        if (entry.hesitation <= 0) entry.hesitationFactor = 1;
      }
      const len = Math.max(0.01, this.edgeLength(entry.edge));
      const ux = (entry.edge.bx - entry.edge.ax) / len;
      const uz = (entry.edge.bz - entry.edge.az) / len;
      const travelX = ux * entry.dirSign;
      const travelZ = uz * entry.dirSign;
      for (const obstacle of obstacles) {
        if (obstacle === rig) continue;
        const dx = obstacle.group.position.x - rig.group.position.x;
        const dz = obstacle.group.position.z - rig.group.position.z;
        const ahead = dx * travelX + dz * travelZ;
        const lateral = Math.abs(dx * travelZ - dz * travelX);
        const reach = rig.length / 2 + obstacle.length / 2 + 3.5;
        if (ahead > 0 && ahead < reach && lateral < rig.width / 2 + obstacle.width / 2 + 0.7) {
          target = 0;
          const contact = rig.length / 2 + obstacle.length / 2 + 0.4;
          if (ahead < contact && entry.speed > 2.5 && entry.crashCooldown <= 0) {
            entry.crashCooldown = 1.5;
            this.onCrash?.(rig.group.position.clone(), entry.speed);
          }
          break;
        }
      }
      if (target > 0) {
        for (const other of this.list) {
          if (other === entry || other.edge.id !== entry.edge.id || other.dirSign !== entry.dirSign) continue;
          const gap = (other.s - entry.s) * entry.dirSign;
          if (gap > 0 && gap < 11) target = Math.min(target, other.speed);
          if (gap > 0 && gap < 5.5) target = 0;
        }
      }
      const accel = target > entry.speed ? 3.2 : 7;
      entry.speed += THREE.MathUtils.clamp(target - entry.speed, -accel * dt, accel * dt);
      if (entry.speed < 0.02 && target === 0) entry.speed = 0;

      entry.s += entry.dirSign * entry.speed * dt;
      let guard = 0;
      while ((entry.s < 0 || entry.s > len) && guard < 4) {
        guard += 1;
        const overflow = entry.s > len ? entry.s - len : -entry.s;
        if (!this.chooseNextEdge(entry)) break;
        entry.s = entry.dirSign > 0 ? overflow : this.edgeLength(entry.edge) - overflow;
      }
      entry.s = THREE.MathUtils.clamp(entry.s, 0, this.edgeLength(entry.edge));
      this.place(entry, dt);
    }
  }

  contains(rig: VehicleRig): boolean {
    return this.list.some((v) => v.rig === rig);
  }

  findNear(point: THREE.Vector3, range: number): VehicleRig | null {
    let best: VehicleRig | null = null;
    let bestDistance = range;
    for (const v of this.list) {
      if (v.rig.wrecked) continue;
      const distance = Math.hypot(
        v.rig.group.position.x - point.x,
        v.rig.group.position.z - point.z
      );
      if (distance < bestDistance) {
        bestDistance = distance;
        best = v.rig;
      }
    }
    return best;
  }

  nearestSignal(_point: THREE.Vector3): SignalInfo | null {
    return null;
  }

  halt(rig: VehicleRig): void {
    const entry = this.list.find((v) => v.rig === rig);
    if (!entry) return;
    entry.speed = 0;
    entry.stop = 0;
    entry.hesitation = 0;
    entry.hesitationFactor = 1;
  }

  takeVehicle(rig: VehicleRig): boolean {
    const index = this.list.findIndex((v) => v.rig === rig);
    if (index < 0) return false;
    this.list.splice(index, 1);
    return true;
  }

  stopNear(point: THREE.Vector3, range: number): void {
    for (const v of this.list) {
      const distance = Math.hypot(
        v.rig.group.position.x - point.x,
        v.rig.group.position.z - point.z
      );
      if (distance < range) v.stop = 2.5;
    }
  }

  hesitateNear(point: THREE.Vector3, range: number, factor: number, seconds: number): void {
    const slowed = THREE.MathUtils.clamp(Number.isFinite(factor) ? factor : 1, 0, 1);
    const duration = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
    if (duration <= 0 || slowed >= 1) return;
    for (const v of this.list) {
      if (v.rig.wrecked) continue;
      const distance = Math.hypot(
        v.rig.group.position.x - point.x,
        v.rig.group.position.z - point.z
      );
      if (distance >= range) continue;
      v.hesitation = Math.max(v.hesitation, duration);
      v.hesitationFactor = Math.min(v.hesitationFactor, slowed);
    }
  }

  damage(rig: VehicleRig, amount: number): boolean {
    ensureVehicleHealth(rig);
    if (rig.wrecked) return false;
    rig.health = Math.max(0, (rig.health ?? 0) - amount);
    if (rig.health > 0) return false;
    rig.wrecked = true;
    if (rig.driver) rig.driver.visible = false;
    const entry = this.list.find((v) => v.rig === rig);
    if (entry) {
      entry.wreckedAt = this.elapsed;
      entry.speed = 0;
      entry.stop = 0;
      entry.hesitation = 0;
      entry.hesitationFactor = 1;
    }
    this.onWreck?.(rig.group.position.clone(), rig.group.rotation.y);
    return true;
  }

  get count(): number {
    return this.list.length;
  }

  get activeCount(): number {
    return this.list.length;
  }

  get rigs(): VehicleRig[] {
    return this.list.map((v) => v.rig);
  }
}
