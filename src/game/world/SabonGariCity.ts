import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type {
  City,
  CitySite,
  Collider,
  ParkingSpace
} from './City.ts';
import {
  isRoadOnNetwork,
  networkEdgeAt,
  validateRoadNetwork,
  type RoadNetwork
} from './RoadNetwork.ts';
import {
  createSabonGariRoadNetwork,
  getSabonGariRoadLines,
  projectSabonGariCoordinate,
  SABON_GARI_MAP
} from './SabonGariMap.ts';
import { NigerianBuildingFactory } from './NigerianBuildingFactory.ts';
import overridesData from './data/sabon-gari-overrides.json' with { type: 'json' };

/** Manual house removals (Phase 1 overrides): skipped at generation, ids stable. */
const REMOVED_HOUSE_IDS = new Set<string>(
  (overridesData as { removeHouseIds?: string[] }).removeHouseIds ?? []
);

/** Minimum clear ground between neighbouring houses — they never touch. */
const HOUSE_GAP_METRES = 1.2;
/** Depth shrink ladder for row pairs that would touch a road or a neighbour. */
const DEPTH_SCALES = [1, 0.85, 0.7, 0.6] as const;

/**
 * Houses must never sit on the drivable road surface. The ×1.4 footprint
 * enlargement (and generation details like porches, which reach ~1.1 m past
 * the facade) used to push hundreds of homes into the carriageway, leaving
 * streets blocked. Each footprint is therefore shrunk along the scale ladder
 * below until it clears every road corridor by ROAD_CLEARANCE_METRES; a
 * house that still intrudes at the smallest scale is removed entirely.
 */
const ROAD_CLEARANCE_METRES = 1.3;

/** Deep paved forecourt between gate and facade: a car drives in through
 *  the vehicle gate, maneuvers and parks inside the compound. */
const FRONT_YARD_METRES = 15;
/** Width of the side parking strip beside each house, inside its compound.
 *  One car (incl. truck/coach width) drives this strip straight through the
 *  gate beside the house and parks on the pad. */
const PARKING_STRIP_METRES = 5;
/** Pavement strip width by carriageway half-width (mirrors the road furniture). */
function pavementWidthFor(halfWidth: number): number {
  return halfWidth >= 11 ? 3 : halfWidth >= 8 ? 2.4 : 2;
}

/** Oriented wall colliders for one straight segment, chunked at <=5 m so a
 *  diagonal wall never gets big empty AABB corners. Used by the bespoke
 *  site builders (Coolio perimeter) so yards stay drivable right up to the
 *  visible walls — never one solid block over the whole compound. */
function wallSegmentColliders(
  ax: number, az: number, bx: number, bz: number, h: number
): Collider[] {
  const length = Math.hypot(bx - ax, bz - az);
  if (length < 0.01) return [];
  const steps = Math.max(1, Math.ceil(length / 5));
  const ux = (bx - ax) / length;
  const uz = (bz - az) / length;
  const out: Collider[] = [];
  for (let i = 0; i < steps; i += 1) {
    const x0 = ax + ((bx - ax) * i) / steps;
    const z0 = az + ((bz - az) * i) / steps;
    const x1 = ax + ((bx - ax) * (i + 1)) / steps;
    const z1 = az + ((bz - az) * (i + 1)) / steps;
    out.push({
      minX: Math.min(x0, x1) - 0.45,
      maxX: Math.max(x0, x1) + 0.45,
      minZ: Math.min(z0, z1) - 0.45,
      maxZ: Math.max(z0, z1) + 0.45,
      minY: 0,
      maxY: h,
      obb: {
        cx: (x0 + x1) / 2,
        cz: (z0 + z1) / 2,
        hx: length / steps / 2 + 0.1,
        hz: 0.3,
        ux,
        uz
      }
    });
  }
  return out;
}

function pointToSegmentDistance(
  px: number, pz: number, ax: number, az: number, bx: number, bz: number
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz || 1e-9;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

function segmentsIntersect(
  ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, dx: number, dz: number
): boolean {
  const cross = (px: number, pz: number, qx: number, qz: number, rx: number, rz: number): number =>
    (qx - px) * (rz - pz) - (qz - pz) * (rx - px);
  const d1 = cross(ax, az, bx, bz, cx, cz);
  const d2 = cross(ax, az, bx, bz, dx, dz);
  const d3 = cross(cx, cz, dx, dz, ax, az);
  const d4 = cross(cx, cz, dx, dz, bx, bz);
  return Math.sign(d1) * Math.sign(d2) < 0 && Math.sign(d3) * Math.sign(d4) < 0;
}

function segmentSegmentDistance(
  ax: number, az: number, bx: number, bz: number,
  cx: number, cz: number, dx: number, dz: number
): number {
  if (segmentsIntersect(ax, az, bx, bz, cx, cz, dx, dz)) return 0;
  return Math.min(
    pointToSegmentDistance(ax, az, cx, cz, dx, dz),
    pointToSegmentDistance(bx, bz, cx, cz, dx, dz),
    pointToSegmentDistance(cx, cz, ax, az, bx, bz),
    pointToSegmentDistance(dx, dz, ax, az, bx, bz)
  );
}

type RoadEdges = RoadNetwork['edges'];

/** Smallest distance from the ring to any road surface edge (negative = on the road). */
export function buildingRoadClearance(
  ring: readonly { readonly x: number; readonly z: number }[],
  network: RoadNetwork
): number {
  // Edges whose bounding box is farther than their own half-width + 6 m can
  // never produce a clearance near/below zero, so they are skipped — this
  // keeps the check fast on the expanded tile without changing its verdict
  // anywhere near the road-clearance threshold.
  const minX = Math.min(...ring.map((point) => point.x));
  const maxX = Math.max(...ring.map((point) => point.x));
  const minZ = Math.min(...ring.map((point) => point.z));
  const maxZ = Math.max(...ring.map((point) => point.z));
  let best = Infinity;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    for (const edge of network.edges) {
      const grow = edge.halfWidth + 6;
      if (Math.min(edge.ax, edge.bx) > maxX + grow || Math.max(edge.ax, edge.bx) < minX - grow
        || Math.min(edge.az, edge.bz) > maxZ + grow || Math.max(edge.az, edge.bz) < minZ - grow) continue;
      const clearance = segmentSegmentDistance(a.x, a.z, b.x, b.z, edge.ax, edge.az, edge.bx, edge.bz)
        - edge.halfWidth;
      if (clearance < best) best = clearance;
    }
  }
  return best;
}

function ringClearance(
  ring: readonly { readonly x: number; readonly z: number }[],
  edges: RoadEdges
): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    for (const edge of edges) {
      const clearance = segmentSegmentDistance(a.x, a.z, b.x, b.z, edge.ax, edge.az, edge.bx, edge.bz)
        - edge.halfWidth;
      if (clearance < best) best = clearance;
    }
  }
  return best;
}

function pointInRing(x: number, z: number, ring: readonly { readonly x: number; readonly z: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if ((a.z > z) !== (b.z > z) && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** Minimum distance between two footprint rings (0 when they touch or overlap). */
export function ringDistance(
  first: readonly { readonly x: number; readonly z: number }[],
  second: readonly { readonly x: number; readonly z: number }[]
): number {
  if (first.some((point) => pointInRing(point.x, point.z, second))
    || second.some((point) => pointInRing(point.x, point.z, first))) {
    return 0;
  }
  let best = Infinity;
  for (let i = 0; i < first.length; i += 1) {
    const a = first[i];
    const b = first[(i + 1) % first.length];
    for (let j = 0; j < second.length; j += 1) {
      const c = second[j];
      const d = second[(j + 1) % second.length];
      best = Math.min(best, segmentSegmentDistance(a.x, a.z, b.x, b.z, c.x, c.z, d.x, d.z));
    }
  }
  return best;
}

/**
 * Residential compounds rebuilt from the road centrelines (owner spec):
 * along every street, one row of houses per side faces the carriageway,
 * each inside its own large enclosed compound (front wall + vehicle gate,
 * front yard with parking, side party walls, small backyard to the single
 * shared back wall midway to the opposing row). No house faces a road
 * behind another house's back, and no plot is merged with its neighbours.
 */
export interface GeneratedHouse {
  readonly id: string;
  readonly ring: { readonly x: number; readonly z: number }[];
  /** True for the row facing the street; kept for signage/numbering consumers. */
  readonly frontRow: boolean;
  /** Outward direction the entrance facade faces (toward its street). */
  readonly facing: { readonly x: number; readonly z: number };
  readonly storeys: number;
  /** Street house number: odd on one side of its street, even on the other, sequential along it. */
  readonly number: number;
  /** Full compound width along the street (house + side parking strip). */
  readonly plotWidth: number;
  /** Side (+1/-1 along the street) where the compound's parking strip lies. */
  readonly parkingSide: 1 | -1;
}

function seededRandom(seedText: string): () => number {
  let a = 2166136261 >>> 0;
  for (let i = 0; i < seedText.length; i++) {
    a ^= seedText.charCodeAt(i);
    a = Math.imul(a, 16777619) >>> 0;
  }
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateSabonGariHouses(network: RoadNetwork): GeneratedHouse[] {
  const lines = getSabonGariRoadLines();
  const allSites = makeSites();
  const sitePoints = allSites.map((site) => ({ x: site.x, z: site.z }));
  // Coolio's enlarged compound: no generated house may land inside its
  // (expanded) fence rectangle, including behind the tower.
  const coolioSite = allSites.find((site) => site.id === 'coolio-resto-lounge');
  const coolioFrame = (() => {
    if (!coolioSite) return null;
    const fx = coolioSite.entranceX - coolioSite.x;
    const fz = coolioSite.entranceZ - coolioSite.z;
    const len = Math.hypot(fx, fz) || 1;
    return { x: coolioSite.x, z: coolioSite.z, fx: fx / len, fz: fz / len };
  })();
  const bounds = SABON_GARI_MAP.bounds;
  const CELL = 16;
  const cellsFor = (minX: number, maxX: number, minZ: number, maxZ: number): string[] => {
    const keys: string[] = [];
    for (let cx = Math.floor(minX / CELL); cx <= Math.floor(maxX / CELL); cx += 1) {
      for (let cz = Math.floor(minZ / CELL); cz <= Math.floor(maxZ / CELL); cz += 1) {
        keys.push(`${cx}:${cz}`);
      }
    }
    return keys;
  };
  const ringBounds = (ring: readonly { readonly x: number; readonly z: number }[]) => ({
    minX: Math.min(...ring.map((point) => point.x)),
    maxX: Math.max(...ring.map((point) => point.x)),
    minZ: Math.min(...ring.map((point) => point.z)),
    maxZ: Math.max(...ring.map((point) => point.z))
  });
  const rectRing = (
    cx: number, cz: number, tx: number, tz: number, nx: number, nz: number, width: number, depth: number
  ) => [
    { x: cx - (tx * width) / 2 - (nx * depth) / 2, z: cz - (tz * width) / 2 - (nz * depth) / 2 },
    { x: cx + (tx * width) / 2 - (nx * depth) / 2, z: cz + (tz * width) / 2 - (nz * depth) / 2 },
    { x: cx + (tx * width) / 2 + (nx * depth) / 2, z: cz + (tz * width) / 2 + (nz * depth) / 2 },
    { x: cx - (tx * width) / 2 + (nx * depth) / 2, z: cz - (tz * width) / 2 + (nz * depth) / 2 }
  ];

  const placed: GeneratedHouse[] = [];
  const numberCounters = new Map<string, number>();
  const grid = new Map<string, GeneratedHouse[]>();
  // Road-edge grid: each edge is indexed by the cells its corridor (bbox
  // grown by widest half-width + clearance) touches, so a plot only tests
  // the handful of roads actually near it.
  const edgeGrid = new Map<string, number[]>();
  {
    const growBy = Math.max(...network.edges.map((edge) => edge.halfWidth)) + ROAD_CLEARANCE_METRES + 2;
    network.edges.forEach((edge, index) => {
      for (const key of cellsFor(
        Math.min(edge.ax, edge.bx) - growBy, Math.max(edge.ax, edge.bx) + growBy,
        Math.min(edge.az, edge.bz) - growBy, Math.max(edge.az, edge.bz) + growBy
      )) {
        const cell = edgeGrid.get(key) ?? [];
        cell.push(index);
        edgeGrid.set(key, cell);
      }
    });
  }
  const insert = (house: GeneratedHouse): void => {
    placed.push(house);
    const b = ringBounds(house.ring);
    for (const key of cellsFor(
      b.minX - HOUSE_GAP_METRES, b.maxX + HOUSE_GAP_METRES,
      b.minZ - HOUSE_GAP_METRES, b.maxZ + HOUSE_GAP_METRES
    )) {
      const cell = grid.get(key) ?? [];
      cell.push(house);
      grid.set(key, cell);
    }
  };
  const acceptable = (ring: { x: number; z: number }[]): boolean => {
    const b = ringBounds(ring);
    if (b.minX < bounds.minX - 2 || b.maxX > bounds.maxX + 2
      || b.minZ < bounds.minZ - 2 || b.maxZ > bounds.maxZ + 2) return false;
    if (sitePoints.some((site) =>
      site.x > b.minX - 18 && site.x < b.maxX + 18 && site.z > b.minZ - 18 && site.z < b.maxZ + 18)) return false;
    if (coolioFrame) {
      const centreX = (b.minX + b.maxX) / 2;
      const centreZ = (b.minZ + b.maxZ) / 2;
      const dx = centreX - coolioFrame.x;
      const dz = centreZ - coolioFrame.z;
      const along = dx * coolioFrame.fx + dz * coolioFrame.fz;
      const across = Math.abs(-dx * coolioFrame.fz + dz * coolioFrame.fx);
      if (across <= 24 && along >= -44 && along <= 21) return false;
    }
    const candidateIndexes = new Set<number>();
    for (const key of cellsFor(b.minX, b.maxX, b.minZ, b.maxZ)) {
      for (const index of edgeGrid.get(key) ?? []) candidateIndexes.add(index);
    }
    const candidates = [...candidateIndexes].map((index) => network.edges[index]);
    if (ringClearance(ring, candidates) < ROAD_CLEARANCE_METRES) return false;
    const neighbours = new Set<GeneratedHouse>();
    for (const key of cellsFor(b.minX, b.maxX, b.minZ, b.maxZ)) {
      for (const neighbour of grid.get(key) ?? []) neighbours.add(neighbour);
    }
    return ![...neighbours].some((neighbour) => ringDistance(ring, neighbour.ring) < HOUSE_GAP_METRES);
  };

  for (const line of lines) {
    const cumulative: number[] = [0];
    for (let i = 1; i < line.points.length; i += 1) {
      const [ax, az] = line.points[i - 1];
      const [bx, bz] = line.points[i];
      cumulative.push(cumulative[i - 1] + Math.hypot(bx - ax, bz - az));
    }
    const total = cumulative[cumulative.length - 1];
    if (total < 34) continue;

    for (const sideSign of [1, -1] as const) {
      let cursor = 20;
      let plotIndex = 0;
      while (true) {
        const seedId = `${line.id}:${sideSign > 0 ? 'a' : 'b'}:${plotIndex}`;
        const rnd = seededRandom(seedId);
        const plotWidth = 18 + rnd() * 6;
        const sideGap = 0.3;
        const baseDepth = 8 + rnd() * 3;
        // Predominantly low-rise bungalows (1 storey), some 2-storey homes.
        const storeys = rnd() < 0.78 ? 1 : 2;
        const parkingSide: 1 | -1 = rnd() < 0.5 ? -1 : 1;
        const houseWidth = plotWidth - PARKING_STRIP_METRES;
        const plotCentreAlong = cursor + plotWidth / 2;
        const centerAlong = plotCentreAlong - parkingSide * (PARKING_STRIP_METRES / 2);
        if (plotCentreAlong + plotWidth / 2 > total - 20) break;

        let segment = 0;
        while (segment < cumulative.length - 2 && cumulative[segment + 1] < centerAlong) segment += 1;
        const [ax, az] = line.points[segment];
        const [bx, bz] = line.points[segment + 1];
        const segLength = Math.max(0.01, cumulative[segment + 1] - cumulative[segment]);
        const alongT = (centerAlong - cumulative[segment]) / segLength;
        const roadX = ax + (bx - ax) * alongT;
        const roadZ = az + (bz - az) * alongT;
        const tx = (bx - ax) / segLength;
        const tz = (bz - az) / segLength;
        const nx = -tz * sideSign;
        const nz = tx * sideSign;

        // One house per enclosed compound, facing its street: front wall at
        // the pavement line, then a front yard, then the house. Behind the
        // house is only its small backyard up to the shared back wall.
        for (const depthScale of DEPTH_SCALES) {
          const depth = baseDepth * depthScale;
          const frontOffset = line.halfWidth + pavementWidthFor(line.halfWidth) + 0.4
            + FRONT_YARD_METRES + depth / 2;
          const frontRing = rectRing(roadX + nx * frontOffset, roadZ + nz * frontOffset, tx, tz, nx, nz, houseWidth, depth);
          if (!acceptable(frontRing)) continue;
          if (REMOVED_HOUSE_IDS.has(seedId)) break;
          const numberKey = `${line.id}|${sideSign}`;
          const sequence = numberCounters.get(numberKey) ?? 0;
          numberCounters.set(numberKey, sequence + 1);
          const houseNumber = sideSign > 0 ? 2 * sequence + 1 : 2 * sequence + 2;
          insert({
            id: seedId,
            ring: frontRing,
            frontRow: true,
            facing: { x: -nx, z: -nz },
            storeys,
            number: houseNumber,
            plotWidth,
            parkingSide
          });
          break;
        }

        cursor += plotWidth + sideGap;
        plotIndex += 1;
      }
    }
  }
  return placed;
}


export interface SabonGariSpawn {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
}

function nearestRoadPoint(
  network: RoadNetwork,
  x: number,
  z: number
): SabonGariSpawn & { readonly distance: number; readonly edge: RoadNetwork['edges'][number] } {
  let nearest: (SabonGariSpawn & {
    distance: number;
    edge: RoadNetwork['edges'][number];
  }) | null = null;
  for (const edge of network.edges) {
    const dx = edge.bx - edge.ax;
    const dz = edge.bz - edge.az;
    const lengthSq = dx * dx + dz * dz;
    const t = lengthSq === 0 ? 0 : THREE.MathUtils.clamp(
      ((x - edge.ax) * dx + (z - edge.az) * dz) / lengthSq,
      0,
      1
    );
    const roadX = edge.ax + dx * t;
    const roadZ = edge.az + dz * t;
    const distance = Math.hypot(x - roadX, z - roadZ);
    if (!nearest || distance < nearest.distance) {
      nearest = {
        x: roadX,
        z: roadZ,
        yaw: Math.atan2(dx, dz),
        distance,
        edge
      };
    }
  }
  if (!nearest) throw new Error('Sabon Gari has no driveable road segments');
  return nearest;
}

export function getSabonGariSpawn(): SabonGariSpawn {
  return nearestRoadPoint(createSabonGariRoadNetwork(), 0, 0);
}

function makeRoadSurface(network: RoadNetwork): THREE.BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const edge of network.edges) {
    const dx = edge.bx - edge.ax;
    const dz = edge.bz - edge.az;
    const length = Math.hypot(dx, dz);
    if (length < 0.01) continue;
    const nx = -dz / length * edge.halfWidth;
    const nz = dx / length * edge.halfWidth;
    const base = positions.length / 3;
    positions.push(
      edge.ax + nx, 0.055, edge.az + nz,
      edge.ax - nx, 0.055, edge.az - nz,
      edge.bx - nx, 0.055, edge.bz - nz,
      edge.bx + nx, 0.055, edge.bz + nz
    );
    indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function junctionRadius(
  junction: RoadNetwork['junctions'][number],
  edgeById: ReadonlyMap<string, RoadNetwork['edges'][number]>
): number {
  return Math.max(
    4.5,
    ...junction.edgeIds.map((id) => (edgeById.get(id)?.halfWidth ?? 0) * 1.25)
  );
}

function makeJunctionSurface(network: RoadNetwork): THREE.BufferGeometry | null {
  const edgeById = new Map(network.edges.map((edge) => [edge.id, edge]));
  const geometries: THREE.BufferGeometry[] = [];
  for (const junction of network.junctions) {
    const geometry = new THREE.CircleGeometry(junctionRadius(junction, edgeById), 20);
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(junction.x, 0.056, junction.z);
    geometries.push(geometry);
  }
  if (!geometries.length) return null;
  const merged = mergeGeometries(geometries, false);
  for (const geometry of geometries) geometry.dispose();
  return merged;
}

/** Asphalt discs at bends so the outer corner where ribbons change angle has no notch. */
function makeBendSurface(network: RoadNetwork): THREE.BufferGeometry | null {
  interface NodeInfo { x: number; z: number; dirs: { x: number; z: number; halfWidth: number }[] }
  const nodes = new Map<string, NodeInfo>();
  const addNode = (id: string, x: number, z: number, dirX: number, dirZ: number, halfWidth: number): void => {
    const node = nodes.get(id) ?? { x, z, dirs: [] };
    node.dirs.push({ x: dirX, z: dirZ, halfWidth });
    nodes.set(id, node);
  };
  for (const edge of network.edges) {
    const dx = edge.bx - edge.ax;
    const dz = edge.bz - edge.az;
    const length = Math.hypot(dx, dz);
    if (length < 0.01) continue;
    addNode(edge.from, edge.ax, edge.az, dx / length, dz / length, edge.halfWidth);
    addNode(edge.to, edge.bx, edge.bz, -dx / length, -dz / length, edge.halfWidth);
  }
  const geometries: THREE.BufferGeometry[] = [];
  for (const node of nodes.values()) {
    if (node.dirs.length !== 2) continue;
    const [a, b] = node.dirs;
    // Both dirs point away from the node: a straight continuation has
    // dot ≈ -1, so anything well above that is a genuine bend.
    if (a.x * b.x + a.z * b.z <= -0.99) continue;
    const geometry = new THREE.CircleGeometry(Math.max(a.halfWidth, b.halfWidth) * 1.06, 18);
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(node.x, 0.056, node.z);
    geometries.push(geometry);
  }
  if (!geometries.length) return null;
  const merged = mergeGeometries(geometries, false);
  for (const geometry of geometries) geometry.dispose();
  return merged;
}

/**
 * Pavements and paintwork that make a carriageway read as a street: concrete
 * strips outside both edges, solid edge lines and dashed centre/lane lines
 * (multi-lane on the majors). Everything stops before junction mouths.
 */
function makeRoadFurniture(network: RoadNetwork): { markings: THREE.BufferGeometry | null; pavements: THREE.BufferGeometry | null } {
  const edgeById = new Map(network.edges.map((edge) => [edge.id, edge]));
  interface JunctionInfo { x: number; z: number; r: number }
  const CELL = 30;
  const junctionGrid = new Map<string, JunctionInfo[]>();
  for (const junction of network.junctions) {
    const radius = Math.max(
      4.5,
      ...junction.edgeIds.map((id) => (edgeById.get(id)?.halfWidth ?? 0) * 1.25)
    );
    const key = `${Math.floor(junction.x / CELL)}:${Math.floor(junction.z / CELL)}`;
    const cell = junctionGrid.get(key) ?? [];
    cell.push({ x: junction.x, z: junction.z, r: radius });
    junctionGrid.set(key, cell);
  }
  const nearJunction = (x: number, z: number, extra: number): boolean => {
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    for (let gx = cx - 1; gx <= cx + 1; gx += 1) {
      for (let gz = cz - 1; gz <= cz + 1; gz += 1) {
        for (const junction of junctionGrid.get(`${gx}:${gz}`) ?? []) {
          if (Math.hypot(x - junction.x, z - junction.z) < junction.r + extra) return true;
        }
      }
    }
    return false;
  };

  const markingPositions: number[] = [];
  const markingIndices: number[] = [];
  const pavementPositions: number[] = [];
  const pavementIndices: number[] = [];
  const pushStrip = (
    positions: number[],
    indices: number[],
    corners: readonly [number, number][],
    y: number
  ): void => {
    const base = positions.length / 3;
    for (const [x, z] of corners) positions.push(x, y, z);
    indices.push(base, base + 2, base + 1, base, base + 3, base + 2);
  };

  for (const edge of network.edges) {
    const dx = edge.bx - edge.ax;
    const dz = edge.bz - edge.az;
    const length = Math.hypot(dx, dz);
    if (length < 0.01) continue;
    const ux = dx / length;
    const uz = dz / length;
    const nx = -uz;
    const nz = ux;
    const half = edge.halfWidth;
    const at = (s: number, o: number): [number, number] => [
      edge.ax + ux * s + nx * o,
      edge.az + uz * s + nz * o
    ];
    const strip = (
      positions: number[], indices: number[], s0: number, s1: number, o0: number, o1: number, y: number
    ): void => {
      pushStrip(positions, indices, [at(s0, o0), at(s0, o1), at(s1, o1), at(s1, o0)], y);
    };

    // Pavement strips just outside the carriageway, broken at junctions.
    const pavementWidth = half >= 11 ? 3 : half >= 8 ? 2.4 : 2;
    const chunkLength = 14;
    const chunks = Math.max(1, Math.ceil(length / chunkLength));
    for (let i = 0; i < chunks; i += 1) {
      const s0 = i * chunkLength;
      const s1 = Math.min(length, (i + 1) * chunkLength);
      const [midX, midZ] = at((s0 + s1) / 2, 0);
      if (!nearJunction(midX, midZ, pavementWidth + 1)) {
        strip(pavementPositions, pavementIndices, s0, s1, half, half + pavementWidth, 0.07);
        strip(pavementPositions, pavementIndices, s0, s1, -half, -(half + pavementWidth), 0.07);
      }
      // Solid edge lines on all but the narrowest streets.
      if (half >= 5 && !nearJunction(midX, midZ, 2)) {
        strip(markingPositions, markingIndices, s0, s1, half - 0.59, half - 0.41, 0.09);
        strip(markingPositions, markingIndices, s0, s1, -(half - 0.59), -(half - 0.41), 0.09);
      }
    }

    // Dashed centre line everywhere cars drive; wider streets (18 m+)
    // get lane dividers too. Airport Road's twin carriageways each get
    // their own centre dash, and the paved gap between them reads as median.
    if (half >= 5) {
      const offsets = half >= 9 ? [-half / 3, 0, half / 3] : [0];
      for (let s = 0; s < length; s += 7.5) {
        const e = Math.min(s + 3, length);
        const [midX, midZ] = at((s + e) / 2, 0);
        if (nearJunction(midX, midZ, 2)) continue;
        for (const offset of offsets) {
          strip(markingPositions, markingIndices, s, e, offset - 0.09, offset + 0.09, 0.09);
        }
      }
    }
  }

  const build = (positions: number[], indices: number[]): THREE.BufferGeometry | null => {
    if (!indices.length) return null;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    return geometry;
  };
  return {
    markings: build(markingPositions, markingIndices),
    pavements: build(pavementPositions, pavementIndices)
  };
}

function makeSites(): CitySite[] {
  const place = (
    id: string,
    kind: CitySite['kind'],
    label: string,
    lat: number,
    lon: number,
    network: RoadNetwork,
    width = 18,
    depth = 14,
    /** Distance from the building centre to its front fence/wall, when the
     *  plot must be pushed back so the frontage clears the carriageway. */
    frontOffset = 0,
    /** Frontage street by its Google Maps name, when the nearest OSM road is
     *  not the street the building actually faces (Coolio fronts Court Road). */
    roadName?: string,
    /** Shift the entrance projection along the frontage road (metres, + in
     *  the road's stored direction) before the setback is applied. */
    alongShift = 0
  ): CitySite => {
    const [x, z] = projectSabonGariCoordinate(lat, lon);
    const nearest = nearestRoadPoint(network, x, z);
    let entranceX = nearest.x;
    let entranceZ = nearest.z;
    let yaw = nearest.yaw;
    let roadHalf = nearest.edge.halfWidth;
    if (roadName) {
      let best: { x: number; z: number; yaw: number; halfWidth: number; distance: number } | null = null;
      for (const line of getSabonGariRoadLines()) {
        if (line.name !== roadName) continue;
        for (let i = 0; i < line.points.length - 1; i += 1) {
          const [ax, az] = line.points[i];
          const [bx, bz] = line.points[i + 1];
          const dx = bx - ax;
          const dz = bz - az;
          const lenSq = dx * dx + dz * dz || 1e-9;
          const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / lenSq));
          const px = ax + dx * t;
          const pz = az + dz * t;
          const distance = Math.hypot(x - px, z - pz);
          if (!best || distance < best.distance) {
            best = { x: px, z: pz, yaw: Math.atan2(dx, dz), halfWidth: line.halfWidth, distance };
          }
        }
      }
      if (best) {
        entranceX = best.x;
        entranceZ = best.z;
        yaw = best.yaw;
        roadHalf = best.halfWidth;
      }
    }
    if (alongShift !== 0) {
      entranceX += Math.sin(yaw) * alongShift;
      entranceZ += Math.cos(yaw) * alongShift;
    }
    const side = Math.sign((x - entranceX) * Math.cos(yaw) - (z - entranceZ) * Math.sin(yaw)) || 1;
    let siteX = x;
    let siteZ = z;
    if (frontOffset > 0) {
      // Re-centre the plot squarely behind its frontage road: the front
      // fence/wall lands beyond the carriageway edge plus a pavement strip,
      // instead of the mapped pin (which can sit on the road itself).
      const px = Math.cos(yaw);
      const pz = -Math.sin(yaw);
      const target = roadHalf + 3 + frontOffset + 1;
      siteX = entranceX + px * side * target;
      siteZ = entranceZ + pz * side * target;
    }
    return {
      id,
      kind,
      label,
      x: siteX,
      z: siteZ,
      side,
      width,
      depth,
      entranceX,
      entranceZ,
      facing: yaw,
      buildShell: false
    };
  };
  const network = createSabonGariRoadNetwork();
  return [
    // alongShift -24 (not -12): the enlarged compound's Balat Hughes side
    // moves 12 m further from that side street so neither tower nor fence
    // touches its carriageway (audited: worst clearance +2.75 m).
    place('coolio-resto-lounge', 'restaurant', 'COOLIO RESTO LOUNGE', 12.0257965, 8.5344666, network, 30, 19, 16.5, 'Court Road', -24),
    place('cacid-hotels', 'hotel', 'CACID HOTELS', 12.0265157, 8.5296294, network, 30, 18, 13),
    place('royal-park-sabon-gari', 'hotel', 'ROYAL PARK', 12.0203166, 8.5349497, network, 30, 18, 13.5),
    // Real hotels located from OSM/Google listings (exact coordinates):
    // alongShift 18 + smaller plot: the mapped plot's corners crossed the
    // tertiary street behind it and a service-road bend at its left side.
    place('chilla-luxury-suites', 'hotel', 'CHILLA LUXURY SUITES', 11.9941, 8.5446, network, 30, 18, 14.5, undefined, 60),
    place('milton-park-hotel', 'hotel', 'MILTON PARK HOTEL', 12.031183, 8.53228, network, 34, 20),
    place('denco-hotel', 'hotel', 'DENCO HOTEL', 12.0162087, 8.5344175, network, 26, 16, 12.5),
    place('gab-hotel-yakasai', 'hotel', 'GAB HOTEL', 11.9960227, 8.5335703, network, 26, 16),
    place('central-hotel-kano', 'hotel', 'CENTRAL HOTEL', 12.0041583, 8.5453718, network, 30, 18),
    place('gab-hotel-city-road', 'hotel', 'GAB HOTEL', 12.0000403, 8.5341658, network, 26, 16),
    place('royal-tropicana', 'hotel', 'ROYAL TROPICANA', 12.0046864, 8.5363667, network, 28, 18)
  ];
}

function makeParkingSpaces(
  network: RoadNetwork,
  buildingBounds: readonly { minX: number; maxX: number; minZ: number; maxZ: number }[]
): ParkingSpace[] {
  const bounds = SABON_GARI_MAP.bounds;
  // Spatial grid over building bounds so the blocked check stays local even
  // with tens of thousands of generated houses in the expanded tile.
  const CELL = 20;
  const boundsGrid = new Map<string, number[]>();
  buildingBounds.forEach((building, index) => {
    for (let cx = Math.floor((building.minX - 2) / CELL); cx <= Math.floor((building.maxX + 2) / CELL); cx += 1) {
      for (let cz = Math.floor((building.minZ - 2) / CELL); cz <= Math.floor((building.maxZ + 2) / CELL); cz += 1) {
        const key = `${cx}:${cz}`;
        const cell = boundsGrid.get(key) ?? [];
        cell.push(index);
        boundsGrid.set(key, cell);
      }
    }
  });
  const candidates: ParkingSpace[] = [];
  const acceptedGrid = new Map<string, ParkingSpace[]>();
  const acceptCell = (x: number, z: number): string => `${Math.floor(x / 8)}:${Math.floor(z / 8)}`;
  for (const edge of network.edges) {
    if (edge.kind !== 'cross-street' && edge.kind !== 'connector') continue;
    const dx = edge.bx - edge.ax;
    const dz = edge.bz - edge.az;
    const length = Math.hypot(dx, dz);
    if (length < 18) continue;
    const yaw = Math.atan2(dx, dz);
    for (const t of [0.2, 0.4, 0.6, 0.8]) {
      const centerX = edge.ax + dx * t;
      const centerZ = edge.az + dz * t;
      for (const side of [-1, 1]) {
        const x = centerX + dz / length * side * (edge.halfWidth - 1.3);
        const z = centerZ - dx / length * side * (edge.halfWidth - 1.3);
        if (
          x < bounds.minX + 6 || x > bounds.maxX - 6 ||
          z < bounds.minZ + 6 || z > bounds.maxZ - 6
        ) continue;
        const nearby = boundsGrid.get(`${Math.floor(x / CELL)}:${Math.floor(z / CELL)}`) ?? [];
        const blocked = nearby.some((index) => {
          const building = buildingBounds[index];
          return x > building.minX - 2 && x < building.maxX + 2 &&
            z > building.minZ - 2 && z < building.maxZ + 2;
        });
        if (blocked) continue;
        // Keep starter bays at least 8 m apart (grid-deduped, stays local).
        const cellX = Math.floor(x / 8);
        const cellZ = Math.floor(z / 8);
        let tooClose = false;
        for (let cx = cellX - 1; cx <= cellX + 1 && !tooClose; cx += 1) {
          for (let cz = cellZ - 1; cz <= cellZ + 1 && !tooClose; cz += 1) {
            for (const space of acceptedGrid.get(`${cx}:${cz}`) ?? []) {
              if (Math.hypot(space.x - x, space.z - z) < 12) tooClose = true;
            }
          }
        }
        if (tooClose) continue;
        const space: ParkingSpace = { x, z, yaw, surfaceY: 0 };
        candidates.push(space);
        const key = acceptCell(x, z);
        const cell = acceptedGrid.get(key) ?? [];
        cell.push(space);
        acceptedGrid.set(key, cell);
      }
    }
  }
  candidates.sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
  if (candidates.length < 7) throw new Error('Sabon Gari map has fewer than seven valid starter parking spaces');
  return candidates.slice(0, 7);
}

/* ---------------------------------------------------------------------------
 * Hotels, street signs and house numbers (real-map layer)
 * ------------------------------------------------------------------------- */

function makeCanvasTexture(
  width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  draw(ctx);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 2;
  return texture;
}

let cachedWindowTexture: THREE.CanvasTexture | null | undefined;
function hotelWindowTexture(): THREE.CanvasTexture | null {
  if (cachedWindowTexture !== undefined) return cachedWindowTexture;
  cachedWindowTexture = makeCanvasTexture(128, 128, (ctx) => {
    ctx.fillStyle = '#e0d4bc';
    ctx.fillRect(0, 0, 128, 128);
    const gradient = ctx.createLinearGradient(0, 8, 0, 120);
    gradient.addColorStop(0, '#46636f');
    gradient.addColorStop(1, '#2a3f48');
    ctx.fillStyle = gradient;
    ctx.fillRect(10, 10, 108, 108);
    ctx.fillStyle = '#d6cab2';
    ctx.fillRect(61, 10, 6, 108);
    ctx.fillStyle = '#1f2326';
    for (const x of [26, 44, 82, 100]) ctx.fillRect(x - 2, 6, 4, 116);
    ctx.fillRect(6, 62, 116, 4);
  });
  return cachedWindowTexture;
}

function hotelSignTexture(label: string): THREE.CanvasTexture | null {
  return makeCanvasTexture(1024, 128, (ctx) => {
    ctx.fillStyle = '#14213d';
    ctx.fillRect(0, 0, 1024, 128);
    ctx.strokeStyle = '#f2c14e';
    ctx.lineWidth = 6;
    ctx.strokeRect(6, 6, 1012, 116);
    ctx.fillStyle = '#f2c14e';
    ctx.font = `bold ${label.length > 18 ? 52 : 68}px Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, 512, 68);
  });
}

/**
 * Bespoke Cacid Hotels exterior, modelled from the real building's photo
 * (No.1 Sarkin Yaki by Burma Road): stepped white wings either side of a
 * projecting black-glass corner bay, gold CACID HOTEL letters low on the
 * right block, a rooftop bar terrace with pink neon tucked behind the
 * glass bay, black front fence with gate and a gated parking forecourt.
 */
function buildCacidHotel(site: CitySite): { group: THREE.Group; bounds: { minX: number; maxX: number; minZ: number; maxZ: number }; height: number; colliders: Collider[] } {
  const height = 17.6;
  const facingX = site.entranceX - site.x;
  const facingZ = site.entranceZ - site.z;
  const facingLength = Math.hypot(facingX, facingZ) || 1;
  const yaw = Math.atan2(facingX / facingLength, facingZ / facingLength);

  const group = new THREE.Group();
  group.name = `hotel:${site.id}`;
  group.position.set(site.x, 0, site.z);
  group.rotation.y = yaw;

  const white = new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.95 });
  const roofMaterial = new THREE.MeshStandardMaterial({ color: 0xb8aa91, roughness: 1 });
  const addBlock = (w: number, h: number, d: number, x: number, z: number): THREE.Mesh => {
    const block = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), white);
    block.position.set(x, h / 2, z);
    block.castShadow = true;
    block.receiveShadow = true;
    group.add(block);
    const slab = new THREE.Mesh(new THREE.BoxGeometry(w + 0.7, 0.4, d + 0.7), roofMaterial);
    slab.position.set(x, h + 0.2, z);
    slab.castShadow = true;
    group.add(slab);
    return block;
  };
  // Right block (tallest, x 0..15), left wing (lower, set back, x -17..-4,
  // front face z=6), and the glass bay between them projecting furthest
  // forward (front face z=9.5) — the stepped frontage in the photo.
  addBlock(15, height, 15, 7.5, 0);
  addBlock(13, 15.4, 18, -10.5, -3);

  // Dark reflective glass corner wrapping the front-left of the tower. The
  // gradient texture fakes the sunset reflections seen in the front photo
  // (no environment map is loaded, so a flat metal would render pure black).
  const glassTexture = makeCanvasTexture(256, 256, (ctx) => {
    const gradient = ctx.createLinearGradient(0, 0, 0, 256);
    gradient.addColorStop(0, '#3d2c22');
    gradient.addColorStop(0.45, '#7a4a2a');
    gradient.addColorStop(0.72, '#2a2f38');
    gradient.addColorStop(1, '#14181f');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 256, 256);
    ctx.fillStyle = 'rgba(255,214,170,0.35)';
    ctx.beginPath();
    ctx.moveTo(30, 256);
    ctx.lineTo(110, 0);
    ctx.lineTo(150, 0);
    ctx.lineTo(70, 256);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,190,140,0.18)';
    ctx.beginPath();
    ctx.moveTo(130, 256);
    ctx.lineTo(200, 0);
    ctx.lineTo(225, 0);
    ctx.lineTo(155, 256);
    ctx.fill();
  });
  const glassMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: glassTexture ?? undefined, metalness: 0.35, roughness: 0.28
  });
  // Projecting glass bay between the wings: full-height dark glass front
  // (front face z=9.5) with a mullion grid and a black band under the roof.
  const glassCorner = new THREE.Mesh(new THREE.BoxGeometry(9.5, height, 8), glassMaterial);
  glassCorner.position.set(-1.5, height / 2, 5.5);
  glassCorner.castShadow = true;
  glassCorner.receiveShadow = true;
  group.add(glassCorner);
  const mullionMaterial = new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.5, metalness: 0.4 });
  for (const mx of [-5.5, -3.5, -1.5, 0.5, 2.5]) {
    const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.16, height, 0.1), mullionMaterial);
    mullion.position.set(mx, height / 2, 9.55);
    group.add(mullion);
  }
  for (const my of [4.4, 8.8, 13.2]) {
    const band = new THREE.Mesh(new THREE.BoxGeometry(9.5, 0.22, 0.1), mullionMaterial);
    band.position.set(-1.5, my, 9.55);
    group.add(band);
  }
  const glassTopBand = new THREE.Mesh(new THREE.BoxGeometry(9.7, 0.9, 8.2), mullionMaterial);
  glassTopBand.position.set(-1.5, height - 0.45, 5.5);
  group.add(glassTopBand);
  const glassRoofSlab = new THREE.Mesh(new THREE.BoxGeometry(10.2, 0.4, 8.7), roofMaterial);
  glassRoofSlab.position.set(-1.5, height + 0.2, 5.5);
  group.add(glassRoofSlab);

  // Windows on the white wings (front right + left elevation), merged planes.
  const windowTexture = hotelWindowTexture();
  if (windowTexture) {
    const windowGeometries: THREE.BufferGeometry[] = [];
    const dummy = new THREE.Object3D();
    const addWindow = (x: number, y: number, z: number, rotY: number): void => {
      const geometry = new THREE.PlaneGeometry(0.95, 1.6);
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, rotY, 0);
      dummy.updateMatrix();
      geometry.applyMatrix4(dummy.matrix);
      windowGeometries.push(geometry);
    };
    // Left wing front (z=6) + its long side elevation (x=-17): rows of
    // warm-lit room windows as in the photo.
    for (const y of [4.2, 8.2, 12.2]) {
      for (const x of [-14, -11, -8]) addWindow(x, y, 6.06, 0);
    }
    for (const y of [3.6, 7.1, 10.6, 13.6]) {
      for (const z of [-9, -5.5, -2, 1.5, 4.5]) addWindow(-17.06, y, z, -Math.PI / 2);
    }
    // Right block rear elevation.
    for (const y of [4.5, 8.9, 13.3]) {
      for (const x of [3, 7.5, 12]) addWindow(x, y, -7.56, Math.PI);
    }
    const mergedWindows = mergeGeometries(windowGeometries, false);
    for (const geometry of windowGeometries) geometry.dispose();
    if (mergedWindows) {
      group.add(new THREE.Mesh(mergedWindows, new THREE.MeshLambertMaterial({ map: windowTexture })));
    }
  }

  // Right block: tall narrow slot windows (front columns + the side
  // elevation column visible in the photo), dark glass boxes.
  const slotMaterial = new THREE.MeshStandardMaterial({ color: 0x1b2129, roughness: 0.35, metalness: 0.3 });
  for (const y of [4.5, 8.9, 13.3]) {
    for (const x of [4.5, 11.5]) {
      const slot = new THREE.Mesh(new THREE.BoxGeometry(0.62, 2.3, 0.08), slotMaterial);
      slot.position.set(x, y, 7.54);
      group.add(slot);
    }
    const sideSlot = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.3, 0.62), slotMaterial);
    sideSlot.position.set(15.04, y, 3);
    group.add(sideSlot);
  }
  // Black ground-floor band along the left wing front, as in the photo.
  const groundBand = new THREE.Mesh(new THREE.BoxGeometry(13, 2.9, 0.14), slotMaterial);
  groundBand.position.set(-10.5, 1.45, 6.05);
  group.add(groundBand);

  // Rooftop bar terrace tucked behind the glass bay (visible above its
  // roofline from the street): dark deck, open pergola frame with warm
  // bulb strings, black railing, and the pink neon "Cacid" script.
  const rooftop = new THREE.Group();
  rooftop.name = 'cacid-rooftop-bar';
  const deck = new THREE.Mesh(
    new THREE.BoxGeometry(13, 0.4, 6),
    new THREE.MeshStandardMaterial({ color: 0x2e2a24, roughness: 0.95 })
  );
  deck.position.set(-1.5, height + 0.25, -0.5);
  deck.castShadow = true;
  rooftop.add(deck);
  const postMaterial = new THREE.MeshStandardMaterial({ color: 0x241c14, roughness: 0.8 });
  for (const px of [-7.2, -1.5, 4.2]) {
    for (const pz of [-3.1, 2.1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.7, 0.18), postMaterial);
      post.position.set(px, height + 1.8, pz);
      rooftop.add(post);
    }
  }
  // Open pergola beams (no solid roof — bulbs hang under the front beam).
  for (const pz of [-3.1, 2.1]) {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(12.4, 0.2, 0.22), postMaterial);
    beam.position.set(-1.5, height + 3.2, pz);
    rooftop.add(beam);
  }
  for (const px of [-7.2, 4.2]) {
    const beam = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.2, 5.6), postMaterial);
    beam.position.set(px, height + 3.2, -0.5);
    rooftop.add(beam);
  }
  const railMaterial = new THREE.MeshStandardMaterial({ color: 0x1c1e22, roughness: 0.6 });
  const railFront = new THREE.Mesh(new THREE.BoxGeometry(13, 0.95, 0.14), railMaterial);
  railFront.position.set(-1.5, height + 0.95, 2.45);
  rooftop.add(railFront);
  const neonTexture = makeCanvasTexture(512, 160, (ctx) => {
    ctx.clearRect(0, 0, 512, 160);
    ctx.font = 'italic bold 88px Georgia, serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = '#ff5da2';
    ctx.shadowBlur = 26;
    ctx.fillStyle = '#ff8fc0';
    ctx.fillText('Cacid', 256, 62);
    ctx.font = 'bold 30px Arial, sans-serif';
    ctx.fillStyle = '#ffb3d4';
    ctx.fillText('ROOFTOP BAR', 256, 126);
  });
  if (neonTexture) {
    const neon = new THREE.Mesh(
      new THREE.PlaneGeometry(6.8, 2.1),
      new THREE.MeshBasicMaterial({ map: neonTexture, transparent: true })
    );
    neon.name = 'cacid-neon-sign';
    neon.position.set(-1.5, height + 2.1, -3.35);
    rooftop.add(neon);
  }
  // Warm bulb strings: under the pergola front beam and along the right
  // block's roof edge (the dotted lights in the photo), one merged mesh.
  {
    const bulbGeometries: THREE.BufferGeometry[] = [];
    const bulbDummy = new THREE.Object3D();
    const addBulb = (x: number, y: number, z: number, r: number) => {
      const geo = new THREE.SphereGeometry(r, 8, 6);
      bulbDummy.position.set(x, y, z);
      bulbDummy.rotation.set(0, 0, 0);
      bulbDummy.scale.set(1, 1, 1);
      bulbDummy.updateMatrix();
      geo.applyMatrix4(bulbDummy.matrix);
      bulbGeometries.push(geo);
    };
    for (let i = 0; i < 10; i += 1) addBulb(-7 + i * 1.25, height + 3.05, 2.1, 0.1);
    for (let i = 0; i < 11; i += 1) addBulb(1 + i * 1.35, height + 0.55, 7.62, 0.075);
    const mergedBulbs = mergeGeometries(bulbGeometries, false);
    for (const geo of bulbGeometries) geo.dispose();
    if (mergedBulbs) {
      const bulbs = new THREE.Mesh(mergedBulbs, new THREE.MeshBasicMaterial({ color: 0xffb45c }));
      bulbs.name = 'cacid-rooftop-bulbs';
      rooftop.add(bulbs);
    }
  }
  group.add(rooftop);

  // Gold wall letters on the right wing, as in the photo.
  const signTexture = makeCanvasTexture(768, 128, (ctx) => {
    ctx.clearRect(0, 0, 768, 128);
    ctx.font = 'bold 72px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = '#f2c14e';
    ctx.shadowBlur = 14;
    ctx.fillStyle = '#f2c14e';
    ctx.fillText('CACID HOTEL', 384, 68);
  });
  if (signTexture) {
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(7.5, 1.25),
      new THREE.MeshBasicMaterial({ map: signTexture, transparent: true })
    );
    sign.name = 'cacid-sign';
    sign.position.set(7.5, 5.4, 7.58);
    group.add(sign);
  }

  // Entrance on the right block beside the glass bay: double doors under a
  // canopy slab, with the lit vertical sign pillar next to them (photo).
  const canopy = new THREE.Mesh(
    new THREE.BoxGeometry(5, 0.25, 2),
    new THREE.MeshStandardMaterial({ color: 0x2b2f36, roughness: 0.7 })
  );
  canopy.position.set(2.8, 3.35, 8.2);
  group.add(canopy);
  const doorMaterial = new THREE.MeshStandardMaterial({ color: 0x241a12, roughness: 0.55 });
  for (const sideX of [2.2, 3.4]) {
    const door = new THREE.Mesh(new THREE.BoxGeometry(1.1, 3.0, 0.12), doorMaterial);
    door.position.set(sideX, 1.5, 7.56);
    group.add(door);
  }
  const pillar = new THREE.Mesh(
    new THREE.BoxGeometry(0.5, 3.4, 0.2),
    new THREE.MeshBasicMaterial({ color: 0xf5ead0 })
  );
  pillar.position.set(4.7, 1.7, 7.6);
  group.add(pillar);
  const pillarStripe = new THREE.Mesh(
    new THREE.BoxGeometry(0.34, 0.5, 0.22),
    new THREE.MeshBasicMaterial({ color: 0xc22430 })
  );
  pillarStripe.position.set(4.7, 2.9, 7.6);
  group.add(pillarStripe);

  // Black metal front fence with a closed gate on the right (photo), hedge
  // row inside it, and the paved parking forecourt between fence and doors.
  const gateMaterial = new THREE.MeshStandardMaterial({ color: 0x141518, roughness: 0.6, metalness: 0.4 });
  const fenceZ = 13;
  const addFenceRun = (x1: number, x2: number): void => {
    const run = new THREE.Mesh(new THREE.BoxGeometry(x2 - x1, 1.15, 0.1), gateMaterial);
    run.position.set((x1 + x2) / 2, 0.58, fenceZ);
    run.castShadow = true;
    group.add(run);
    const rail = new THREE.Mesh(new THREE.BoxGeometry(x2 - x1, 0.09, 0.16), gateMaterial);
    rail.position.set((x1 + x2) / 2, 1.18, fenceZ);
    group.add(rail);
  };
  addFenceRun(-17, 7.5);
  addFenceRun(12, 15.5);
  const gate = new THREE.Mesh(new THREE.BoxGeometry(4.5, 2.6, 0.15), gateMaterial);
  gate.position.set(9.75, 1.3, fenceZ);
  group.add(gate);
  for (let i = 0; i < 9; i += 1) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.08, 2.6, 0.06), gateMaterial);
    bar.position.set(7.8 + i * 0.5, 1.3, fenceZ + 0.1);
    group.add(bar);
  }
  const hedgeMaterial = new THREE.MeshStandardMaterial({ color: 0x1d2b1e, roughness: 1 });
  for (let i = 0; i < 10; i += 1) {
    const hedge = new THREE.Mesh(new THREE.SphereGeometry(0.8, 10, 8), hedgeMaterial);
    hedge.scale.set(1.35, 0.8, 0.8);
    hedge.position.set(-15 + i * 2.2, 0.55, fenceZ - 0.9);
    hedge.castShadow = true;
    group.add(hedge);
  }

  // Paved parking forecourt between the fence and the building front.
  const forecourt = new THREE.Mesh(
    new THREE.BoxGeometry(34, 0.12, 4.5),
    new THREE.MeshStandardMaterial({ color: 0x8a7a63, roughness: 1 })
  );
  forecourt.position.set(-1, 0.06, 11.2);
  forecourt.receiveShadow = true;
  group.add(forecourt);

  const toWorld = (lx: number, lz: number) => ({
    x: site.x + lx * Math.cos(yaw) + lz * Math.sin(yaw),
    z: site.z - lx * Math.sin(yaw) + lz * Math.cos(yaw)
  });
  const localCorners = [
    [-17, -12], [15, -12],
    [15, 13.5], [-17, 13.5]
  ].map(([lx, lz]) => toWorld(lx, lz));
  const bounds = {
    minX: Math.min(...localCorners.map((corner) => corner.x)),
    maxX: Math.max(...localCorners.map((corner) => corner.x)),
    minZ: Math.min(...localCorners.map((corner) => corner.z)),
    maxZ: Math.max(...localCorners.map((corner) => corner.z))
  };
  const obbCentre = toWorld(-1, -1.25);
  const fenceSeg = (x1: number, x2: number, h: number) => {
    const a = toWorld(x1, fenceZ);
    const b = toWorld(x2, fenceZ);
    return wallSegmentColliders(a.x, a.z, b.x, b.z, h);
  };
  return {
    group,
    bounds,
    height: height + 3.4,
    // Building footprint OBB (wings + glass bay) only — the fenced
    // forecourt in front stays open ground up to the fence/gate colliders.
    colliders: [
      {
        ...bounds,
        minY: 0,
        maxY: height + 3.4,
        obb: {
          cx: obbCentre.x,
          cz: obbCentre.z,
          hx: 16.2,
          hz: 10.95,
          ux: Math.cos(yaw),
          uz: -Math.sin(yaw)
        }
      },
      ...fenceSeg(-17, 7.5, 1.3),
      ...fenceSeg(12, 15.5, 1.3),
      ...fenceSeg(7.5, 12, 2.7)
    ]
  };
}

/**
 * Bespoke Coolio Resto Lounge exterior, modelled from the real building's
 * front photo: light-grey tower with a dark vertical glass slot, quilted
 * diamond-pattern facade panels, black top fascia with COOLIO lettering,
 * dark ground floor behind a black metal fence on a sandy forecourt.
 */
function buildCoolioLounge(site: CitySite): { group: THREE.Group; bounds: { minX: number; maxX: number; minZ: number; maxZ: number }; height: number; colliders: Collider[] } {
  const width = 30;
  const depth = 19;
  const height = 21.2;
  const facingX = site.entranceX - site.x;
  const facingZ = site.entranceZ - site.z;
  const facingLength = Math.hypot(facingX, facingZ) || 1;
  const yaw = Math.atan2(facingX / facingLength, facingZ / facingLength);

  const group = new THREE.Group();
  group.name = 'coolio-lounge';
  group.position.set(site.x, 0, site.z);
  group.rotation.y = yaw;

  const wallMaterial = new THREE.MeshStandardMaterial({ color: 0xdcdcdc, roughness: 0.95 });
  const tower = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), wallMaterial);
  tower.position.y = height / 2;
  tower.castShadow = true;
  tower.receiveShadow = true;
  group.add(tower);

  const roofMaterial = new THREE.MeshStandardMaterial({ color: 0xb8aa91, roughness: 1 });
  const roofSlab = new THREE.Mesh(new THREE.BoxGeometry(width + 0.6, 0.45, depth + 0.6), roofMaterial);
  roofSlab.position.y = height + 0.22;
  group.add(roofSlab);
  const parapet = new THREE.MeshStandardMaterial({ color: 0xc3b79f, roughness: 1 });
  const parapetSpecs: [number, number, number, number, number, number][] = [
    [0, height + 0.65, depth / 2 + 0.24, width + 0.6, 0.55, 0.28],
    [0, height + 0.65, -depth / 2 - 0.24, width + 0.6, 0.55, 0.28],
    [width / 2 + 0.24, height + 0.65, 0, 0.28, 0.55, depth + 0.6],
    [-width / 2 - 0.24, height + 0.65, 0, 0.28, 0.55, depth + 0.6]
  ];
  for (const [x, y, z, sx, sy, sz] of parapetSpecs) {
    const piece = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), parapet);
    piece.position.set(x, y, z);
    group.add(piece);
  }
  // Small roof bulkhead + water tank, as seen above the parapet line.
  const bulkhead = new THREE.Mesh(new THREE.BoxGeometry(5, 2.2, 4), wallMaterial);
  bulkhead.position.set(7, height + 1.3, -3);
  group.add(bulkhead);
  const roofTank = new THREE.Mesh(
    new THREE.CylinderGeometry(0.85, 0.85, 1.5, 14),
    new THREE.MeshStandardMaterial({ color: 0x2b2b2b, roughness: 0.8 })
  );
  roofTank.position.set(-8, height + 1.1, -4);
  group.add(roofTank);

  // Dark vertical glass slot on the front-left of the facade.
  const glassSlot = new THREE.Mesh(
    new THREE.BoxGeometry(3, height - 2.2, 0.3),
    new THREE.MeshStandardMaterial({ color: 0x1a2129, metalness: 0.45, roughness: 0.28 })
  );
  glassSlot.position.set(-10.5, height / 2 + 0.6, depth / 2 + 0.12);
  group.add(glassSlot);

  // Quilted diamond-pattern facade panel (canvas texture, no external files).
  const diamondTexture = makeCanvasTexture(512, 512, (ctx) => {
    ctx.fillStyle = '#d9d9d9';
    ctx.fillRect(0, 0, 512, 512);
    ctx.strokeStyle = '#9a9a9a';
    ctx.lineWidth = 5;
    for (let i = -512; i < 1024; i += 64) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i + 512, 512);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(i + 512, 0);
      ctx.lineTo(i, 512);
      ctx.stroke();
    }
    ctx.fillStyle = '#8f8f8f';
    for (let gx = 0; gx <= 512; gx += 64) {
      for (let gy = 0; gy <= 512; gy += 64) {
        ctx.beginPath();
        ctx.arc(gx, gy, 5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  });
  if (diamondTexture) {
    const diamondPanel = new THREE.Mesh(
      new THREE.BoxGeometry(15, 15, 0.25),
      new THREE.MeshStandardMaterial({ map: diamondTexture, roughness: 0.9 })
    );
    diamondPanel.position.set(6.5, height / 2 + 0.8, depth / 2 + 0.1);
    group.add(diamondPanel);
  }

  // Black top fascia band with COOLIO lettering at its right end.
  const fascia = new THREE.Mesh(
    new THREE.BoxGeometry(width + 0.4, 1.9, 0.28),
    new THREE.MeshStandardMaterial({ color: 0x101216, roughness: 0.6 })
  );
  fascia.position.set(0, height - 0.95, depth / 2 + 0.12);
  group.add(fascia);
  const coolioSignTexture = makeCanvasTexture(512, 128, (ctx) => {
    ctx.clearRect(0, 0, 512, 128);
    ctx.font = 'bold 64px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#f4f4f4';
    ctx.fillText('COOLIO', 256, 48);
    ctx.font = 'bold 34px Arial, sans-serif';
    ctx.fillStyle = '#f2c14e';
    ctx.fillText('RESTO LOUNGE', 256, 98);
  });
  if (coolioSignTexture) {
    const sign = new THREE.Mesh(
      new THREE.PlaneGeometry(6.4, 1.6),
      new THREE.MeshBasicMaterial({ map: coolioSignTexture, transparent: true })
    );
    sign.name = 'coolio-sign';
    sign.position.set(10, height - 0.95, depth / 2 + 0.28);
    group.add(sign);
  }

  // Windows: small barred units on the white wings and the left elevation.
  const windowTexture = hotelWindowTexture();
  if (windowTexture) {
    const windowGeometries: THREE.BufferGeometry[] = [];
    const dummy = new THREE.Object3D();
    const addWindow = (x: number, y: number, z: number, rotY: number): void => {
      const geometry = new THREE.PlaneGeometry(0.95, 1.5);
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, rotY, 0);
      dummy.updateMatrix();
      geometry.applyMatrix4(dummy.matrix);
      windowGeometries.push(geometry);
    };
    for (const y of [5.2, 9.6, 14]) {
      for (const x of [-14, -6, 14]) addWindow(x, y, depth / 2 + 0.06, 0);
      for (const z of [-4, 1, 6]) addWindow(-width / 2 - 0.06, y, z, -Math.PI / 2);
      addWindow(width / 2 + 0.06, y, 2, Math.PI / 2);
    }
    const mergedWindows = mergeGeometries(windowGeometries, false);
    for (const geometry of windowGeometries) geometry.dispose();
    if (mergedWindows) {
      group.add(new THREE.Mesh(mergedWindows, new THREE.MeshLambertMaterial({ map: windowTexture })));
    }
  }

  // Dark ground floor, recessed double-door entrance, black metal fence.
  const groundBand = new THREE.Mesh(
    new THREE.BoxGeometry(width, 3.4, 0.2),
    new THREE.MeshStandardMaterial({ color: 0x1c1e22, roughness: 0.8 })
  );
  groundBand.position.set(0, 1.7, depth / 2 + 0.08);
  group.add(groundBand);
  const doorMaterial = new THREE.MeshStandardMaterial({ color: 0x3a2c1e, roughness: 0.55 });
  for (const sideX of [-4.6, -3.4]) {
    const door = new THREE.Mesh(new THREE.BoxGeometry(1.1, 2.9, 0.12), doorMaterial);
    door.position.set(sideX, 1.45, depth / 2 + 0.2);
    group.add(door);
  }
  // High ash wall round the plot — taller at the front with the black gate —
  // dividing Coolio's compound (tower + annex behind it) from the houses
  // either side, as every Sabon Gari house plot is fenced from its neighbours.
  const ashWallMaterial = new THREE.MeshStandardMaterial({ color: 0x9b978e, roughness: 1 });
  const blackMetalMaterial = new THREE.MeshStandardMaterial({ color: 0x141518, roughness: 0.6, metalness: 0.4 });
  const fenceHalfWidth = width / 2 + 6;            // generous compound round the tower
  const fenceFrontZ = depth / 2 + 7;               // 7 m forecourt inside the front wall
  const fenceRearZ = -38;                        // extended back behind the annex
  const gateCenterX = -4;
  const gateHalf = 2.6;
  const fenceGroup = new THREE.Group();
  fenceGroup.name = 'coolio-perimeter-fence';
  const addWall = (centerX: number, centerZ: number, length: number, wallHeight: number, alongX: boolean): void => {
    const wall = new THREE.Mesh(
      new THREE.BoxGeometry(alongX ? length : 0.35, wallHeight, alongX ? 0.35 : length),
      ashWallMaterial
    );
    wall.position.set(centerX, wallHeight / 2, centerZ);
    wall.castShadow = true;
    wall.receiveShadow = true;
    fenceGroup.add(wall);
    const coping = new THREE.Mesh(
      new THREE.BoxGeometry(alongX ? length : 0.5, 0.12, alongX ? 0.5 : length),
      ashWallMaterial
    );
    coping.position.set(centerX, wallHeight + 0.06, centerZ);
    fenceGroup.add(coping);
  };
  const frontWallHeight = 3.0;
  const sideWallHeight = 2.4;
  // Front ash wall in two runs either side of the gate opening.
  addWall((-fenceHalfWidth + (gateCenterX - gateHalf)) / 2, fenceFrontZ, gateCenterX - gateHalf + fenceHalfWidth, frontWallHeight, true);
  addWall(((gateCenterX + gateHalf) + fenceHalfWidth) / 2, fenceFrontZ, fenceHalfWidth - (gateCenterX + gateHalf), frontWallHeight, true);
  // Side and rear ash walls close the compound.
  const sideLength = fenceFrontZ - fenceRearZ;
  const sideCenterZ = (fenceFrontZ + fenceRearZ) / 2;
  addWall(-fenceHalfWidth, sideCenterZ, sideLength, sideWallHeight, false);
  addWall(fenceHalfWidth, sideCenterZ, sideLength, sideWallHeight, false);
  addWall(0, fenceRearZ, fenceHalfWidth * 2, sideWallHeight, true);
  // Piers at the corners and flanking the gate.
  const addPier = (x: number, z: number, pierHeight: number): void => {
    const pier = new THREE.Mesh(new THREE.BoxGeometry(0.5, pierHeight, 0.5), ashWallMaterial);
    pier.position.set(x, pierHeight / 2, z);
    pier.castShadow = true;
    fenceGroup.add(pier);
    const cap = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.14, 0.68), ashWallMaterial);
    cap.position.set(x, pierHeight + 0.07, z);
    fenceGroup.add(cap);
  };
  addPier(-fenceHalfWidth, fenceFrontZ, 3.3);
  addPier(fenceHalfWidth, fenceFrontZ, 3.3);
  addPier(gateCenterX - gateHalf - 0.25, fenceFrontZ, 3.3);
  addPier(gateCenterX + gateHalf + 0.25, fenceFrontZ, 3.3);
  addPier(-fenceHalfWidth, fenceRearZ, 2.7);
  addPier(fenceHalfWidth, fenceRearZ, 2.7);
  // Black metal gate, closed, in the front wall opening.
  const gate = new THREE.Group();
  gate.name = 'coolio-gate';
  const gateWidth = gateHalf * 2;
  for (const railY of [2.55, 0.22]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(gateWidth, 0.1, 0.07), blackMetalMaterial);
    rail.position.set(gateCenterX, railY, fenceFrontZ);
    gate.add(rail);
  }
  const gateBarCount = 12;
  for (let i = 0; i <= gateBarCount; i += 1) {
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.055, 2.5, 0.055), blackMetalMaterial);
    bar.position.set(gateCenterX - gateHalf + (gateWidth * i) / gateBarCount, 1.4, fenceFrontZ);
    gate.add(bar);
  }
  const brace = new THREE.Mesh(
    new THREE.BoxGeometry(Math.hypot(gateWidth, 2.3), 0.08, 0.05),
    blackMetalMaterial
  );
  brace.position.set(gateCenterX, 1.4, fenceFrontZ);
  brace.rotation.z = Math.atan2(2.3, gateWidth);
  gate.add(brace);
  fenceGroup.add(gate);
  group.add(fenceGroup);

  // Annex building behind the tower, inside the same fence: Coolio's second
  // block, facing the main tower across a narrow courtyard.
  const annex = new THREE.Group();
  annex.name = 'coolio-annex';
  const annexWidth = 18;
  const annexDepth = 8;
  const annexHeight = 7.2;
  annex.position.set(0, 0, -20);
  const annexBody = new THREE.Mesh(
    new THREE.BoxGeometry(annexWidth, annexHeight, annexDepth),
    new THREE.MeshStandardMaterial({ color: 0xd4d4d2, roughness: 0.95 })
  );
  annexBody.position.y = annexHeight / 2;
  annexBody.castShadow = true;
  annexBody.receiveShadow = true;
  annex.add(annexBody);
  const annexRoof = new THREE.Mesh(
    new THREE.BoxGeometry(annexWidth + 0.5, 0.35, annexDepth + 0.5),
    new THREE.MeshStandardMaterial({ color: 0xb8aa91, roughness: 1 })
  );
  annexRoof.position.y = annexHeight + 0.17;
  annex.add(annexRoof);
  const annexTank = new THREE.Mesh(
    new THREE.CylinderGeometry(0.8, 0.8, 1.4, 12),
    new THREE.MeshStandardMaterial({ color: 0x2b2b2b, roughness: 0.8 })
  );
  annexTank.position.set(5, annexHeight + 1.0, -1.5);
  annex.add(annexTank);
  const annexBand = new THREE.Mesh(
    new THREE.BoxGeometry(annexWidth, 2.6, 0.18),
    new THREE.MeshStandardMaterial({ color: 0x1c1e22, roughness: 0.8 })
  );
  annexBand.position.set(0, 1.3, annexDepth / 2 + 0.06);
  annex.add(annexBand);
  const annexDoor = new THREE.Mesh(new THREE.BoxGeometry(1.1, 2.6, 0.12), doorMaterial);
  annexDoor.position.set(0, 1.3, annexDepth / 2 + 0.16);
  annex.add(annexDoor);
  const annexWindowTexture = hotelWindowTexture();
  if (annexWindowTexture) {
    const annexWindowGeometries: THREE.BufferGeometry[] = [];
    const annexDummy = new THREE.Object3D();
    for (const wx of [-5, -2.5, 2.5, 5]) {
      const geometry = new THREE.PlaneGeometry(0.95, 1.5);
      annexDummy.position.set(wx, 5.1, annexDepth / 2 + 0.06);
      annexDummy.rotation.set(0, 0, 0);
      annexDummy.updateMatrix();
      geometry.applyMatrix4(annexDummy.matrix);
      annexWindowGeometries.push(geometry);
    }
    const mergedAnnexWindows = mergeGeometries(annexWindowGeometries, false);
    for (const geometry of annexWindowGeometries) geometry.dispose();
    if (mergedAnnexWindows) {
      annex.add(new THREE.Mesh(mergedAnnexWindows, new THREE.MeshLambertMaterial({ map: annexWindowTexture })));
    }
  }
  group.add(annex);

  // Sandy compound inside the fence, running round the tower.
  const compound = new THREE.Mesh(
    new THREE.BoxGeometry(fenceHalfWidth * 2 + 0.4, 0.12, fenceFrontZ - fenceRearZ + 0.4),
    new THREE.MeshStandardMaterial({ color: 0x9a8567, roughness: 1 })
  );
  compound.position.set(0, 0.06, (fenceFrontZ + fenceRearZ) / 2);
  compound.receiveShadow = true;
  group.add(compound);

  // Returned bounds cover the building ensemble (tower front to annex rear);
  // the surrounding fence/yard is open ground with its own wall colliders.
  const localCorners = [
    [-width / 2, -20 - annexDepth / 2], [width / 2, -20 - annexDepth / 2],
    [width / 2, depth / 2], [-width / 2, depth / 2]
  ].map(([lx, lz]) => ({
    x: site.x + lx * Math.cos(yaw) + lz * Math.sin(yaw),
    z: site.z - lx * Math.sin(yaw) + lz * Math.cos(yaw)
  }));
  return {
    group,
    bounds: {
      minX: Math.min(...localCorners.map((corner) => corner.x)),
      maxX: Math.max(...localCorners.map((corner) => corner.x)),
      minZ: Math.min(...localCorners.map((corner) => corner.z)),
      maxZ: Math.max(...localCorners.map((corner) => corner.z))
    },
    height: height + 0.9,
    // Real colliders only: tower + annex footprints and the perimeter wall
    // runs (closed gate across the opening). The compound yard itself stays
    // open ground up to those walls — previously one solid OBB filled the
    // whole plot as an invisible block.
    colliders: (() => {
      const toWorld = (lx: number, lz: number) => ({
        x: site.x + lx * Math.cos(yaw) + lz * Math.sin(yaw),
        z: site.z - lx * Math.sin(yaw) + lz * Math.cos(yaw)
      });
      const aabbOf = (corners: { x: number; z: number }[]) => ({
        minX: Math.min(...corners.map((c) => c.x)),
        maxX: Math.max(...corners.map((c) => c.x)),
        minZ: Math.min(...corners.map((c) => c.z)),
        maxZ: Math.max(...corners.map((c) => c.z))
      });
      const towerCorners = [
        toWorld(-width / 2, -depth / 2), toWorld(width / 2, -depth / 2),
        toWorld(width / 2, depth / 2), toWorld(-width / 2, depth / 2)
      ];
      const annexCentre = toWorld(0, -20);
      const annexCorners = [
        toWorld(-annexWidth / 2, -20 - annexDepth / 2), toWorld(annexWidth / 2, -20 - annexDepth / 2),
        toWorld(annexWidth / 2, -20 + annexDepth / 2), toWorld(-annexWidth / 2, -20 + annexDepth / 2)
      ];
      const seg = (ax: number, az: number, bx: number, bz: number, h: number) => {
        const a = toWorld(ax, az);
        const b = toWorld(bx, bz);
        return wallSegmentColliders(a.x, a.z, b.x, b.z, h);
      };
      return [
        {
          ...aabbOf(towerCorners),
          minY: 0,
          maxY: height + 0.9,
          obb: {
            cx: site.x, cz: site.z,
            hx: width / 2 + 0.2, hz: depth / 2 + 0.2,
            ux: Math.cos(yaw), uz: -Math.sin(yaw)
          }
        },
        {
          ...aabbOf(annexCorners),
          minY: 0,
          maxY: annexHeight + 0.9,
          obb: {
            cx: annexCentre.x, cz: annexCentre.z,
            hx: annexWidth / 2 + 0.2, hz: annexDepth / 2 + 0.2,
            ux: Math.cos(yaw), uz: -Math.sin(yaw)
          }
        },
        ...seg(-fenceHalfWidth, fenceFrontZ, gateCenterX - gateHalf, fenceFrontZ, frontWallHeight),
        ...seg(gateCenterX + gateHalf, fenceFrontZ, fenceHalfWidth, fenceFrontZ, frontWallHeight),
        ...seg(-fenceHalfWidth, fenceFrontZ, -fenceHalfWidth, fenceRearZ, sideWallHeight),
        ...seg(fenceHalfWidth, fenceFrontZ, fenceHalfWidth, fenceRearZ, sideWallHeight),
        ...seg(-fenceHalfWidth, fenceRearZ, fenceHalfWidth, fenceRearZ, sideWallHeight),
        // Closed gate: Coolio is exterior-only for now, so the opening is blocked.
        ...seg(gateCenterX - gateHalf, fenceFrontZ, gateCenterX + gateHalf, fenceFrontZ, 2.7)
      ];
    })()
  };
}

/**
 * Distinct larger hotel block at a real hotel site: cream walls, parapet
 * roof, gridded windows, entrance canopy and a name sign over the front.
 * Returns its AABB collider bounds for the city collision lists.
 */
function buildHotelExterior(site: CitySite): { group: THREE.Group; bounds: { minX: number; maxX: number; minZ: number; maxZ: number }; height: number; colliders: Collider[] } {
  if (site.id === 'cacid-hotels') return buildCacidHotel(site);
  if (site.id === 'coolio-resto-lounge') return buildCoolioLounge(site);
  const width = site.width + 4;
  const depth = site.depth + 4;
  const floors = site.id.includes('chilla') || site.id.includes('milton') ? 5 : 4;
  const height = floors * 4.4;
  const facingX = site.entranceX - site.x;
  const facingZ = site.entranceZ - site.z;
  const facingLength = Math.hypot(facingX, facingZ) || 1;
  const yaw = Math.atan2(facingX / facingLength, facingZ / facingLength);

  const group = new THREE.Group();
  group.name = `hotel:${site.id}`;
  group.position.set(site.x, 0, site.z);
  group.rotation.y = yaw;

  const wallColors = [0xf2ead8, 0xe6dbc2, 0xdcc7a8, 0xe9e2d2];
  let hash = 0;
  for (let i = 0; i < site.id.length; i += 1) hash = (hash * 31 + site.id.charCodeAt(i)) | 0;
  const wallMaterial = new THREE.MeshStandardMaterial({
    color: wallColors[Math.abs(hash) % wallColors.length],
    roughness: 0.92
  });
  const walls = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), wallMaterial);
  walls.position.y = height / 2;
  walls.castShadow = true;
  walls.receiveShadow = true;
  group.add(walls);

  const roofMaterial = new THREE.MeshStandardMaterial({ color: 0xb8aa91, roughness: 1 });
  const roofSlab = new THREE.Mesh(new THREE.BoxGeometry(width + 0.8, 0.45, depth + 0.8), roofMaterial);
  roofSlab.position.y = height + 0.22;
  group.add(roofSlab);
  const parapet = new THREE.MeshStandardMaterial({ color: 0xc3b79f, roughness: 1 });
  const parapetSpecs: [number, number, number, number, number, number][] = [
    [0, height + 0.65, depth / 2 + 0.28, width + 0.8, 0.55, 0.3],
    [0, height + 0.65, -depth / 2 - 0.28, width + 0.8, 0.55, 0.3],
    [width / 2 + 0.28, height + 0.65, 0, 0.3, 0.55, depth + 0.8],
    [-width / 2 - 0.28, height + 0.65, 0, 0.3, 0.55, depth + 0.8]
  ];
  for (const [x, y, z, sx, sy, sz] of parapetSpecs) {
    const piece = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), parapet);
    piece.position.set(x, y, z);
    group.add(piece);
  }

  const windowTexture = hotelWindowTexture();
  if (windowTexture) {
    const windowGeometries: THREE.BufferGeometry[] = [];
    const dummy = new THREE.Object3D();
    const addWindow = (x: number, y: number, z: number, rotY: number): void => {
      const geometry = new THREE.PlaneGeometry(1.5, 1.7);
      dummy.position.set(x, y, z);
      dummy.rotation.set(0, rotY, 0);
      dummy.updateMatrix();
      geometry.applyMatrix4(dummy.matrix);
      windowGeometries.push(geometry);
    };
    for (let f = 0; f < floors; f += 1) {
      const y = 2.2 + f * 4.4;
      for (let c = 0; c < 6; c += 1) {
        const x = -width / 2 + 3 + c * ((width - 6) / 5);
        addWindow(x, y, depth / 2 + 0.06, 0);
        addWindow(x, y, -depth / 2 - 0.06, Math.PI);
      }
      for (let c = 0; c < 3; c += 1) {
        const z = -depth / 2 + 3 + c * ((depth - 6) / 2);
        addWindow(width / 2 + 0.06, y, z, Math.PI / 2);
        addWindow(-width / 2 - 0.06, y, z, -Math.PI / 2);
      }
    }
    const mergedWindows = mergeGeometries(windowGeometries, false);
    for (const geometry of windowGeometries) geometry.dispose();
    if (mergedWindows) {
      const mesh = new THREE.Mesh(
        mergedWindows,
        new THREE.MeshLambertMaterial({ map: windowTexture })
      );
      group.add(mesh);
    }
  }

  const canopy = new THREE.Mesh(
    new THREE.BoxGeometry(7, 0.25, 2.4),
    new THREE.MeshStandardMaterial({ color: 0xa6553c, roughness: 0.85 })
  );
  canopy.position.set(0, 3.35, depth / 2 + 1.1);
  group.add(canopy);
  const doorMaterial = new THREE.MeshStandardMaterial({ color: 0x2e2118, roughness: 0.65 });
  for (const sideX of [-0.62, 0.62]) {
    const door = new THREE.Mesh(new THREE.BoxGeometry(1.15, 3.0, 0.12), doorMaterial);
    door.position.set(sideX, 1.5, depth / 2 + 0.07);
    group.add(door);
  }

  const signTexture = hotelSignTexture(site.label);
  if (signTexture) {
    const sign = new THREE.Mesh(
      new THREE.BoxGeometry(13, 1.5, 0.15),
      new THREE.MeshLambertMaterial({ map: signTexture })
    );
    sign.position.set(0, height - 1.3, depth / 2 + 0.12);
    group.add(sign);
  }

  const cos = Math.abs(Math.cos(yaw));
  const sin = Math.abs(Math.sin(yaw));
  const halfX = (width * cos + depth * sin) / 2 + 0.5;
  const halfZ = (width * sin + depth * cos) / 2 + 0.5;
  return {
    group,
    bounds: { minX: site.x - halfX, maxX: site.x + halfX, minZ: site.z - halfZ, maxZ: site.z + halfZ },
    height: height + 0.9,
    colliders: [{
      minX: site.x - halfX, maxX: site.x + halfX, minZ: site.z - halfZ, maxZ: site.z + halfZ,
      minY: 0,
      maxY: height + 0.9,
      obb: {
        cx: site.x,
        cz: site.z,
        hx: width / 2 + 0.2,
        hz: depth / 2 + 0.2,
        ux: Math.cos(yaw),
        uz: -Math.sin(yaw)
      }
    }]
  };
}

interface StreetSignPlacement {
  position: { x: number; z: number };
  boards: { name: string; tangent: { x: number; z: number } }[];
}

/**
 * Fingerpost-style street signs on the corners of every junction: a shared
 * instanced post, with one board per intersecting street (grouped by street
 * name so each name is a single draw call with its own canvas texture).
 */
function buildStreetSigns(
  network: RoadNetwork,
  houses: readonly GeneratedHouse[]
): { group: THREE.Group; placements: StreetSignPlacement[] } {
  const group = new THREE.Group();
  group.name = 'street signs';
  const placements: StreetSignPlacement[] = [];
  const lines = getSabonGariRoadLines();
  const nameByLineId = new Map(lines.map((line) => [line.id, line.name ?? 'Street']));
  const nameForEdge = (edge: RoadNetwork['edges'][number]): string => {
    const lineId = edge.id.slice(0, edge.id.lastIndexOf(':'));
    return nameByLineId.get(lineId) ?? 'Street';
  };
  const edgeById = new Map(network.edges.map((edge) => [edge.id, edge]));

  // House-bounds grid for corner placement away from generated homes.
  const CELL = 20;
  const houseGrid = new Map<string, number[]>();
  const houseBounds = houses.map((house) => ({
    minX: Math.min(...house.ring.map((point) => point.x)),
    maxX: Math.max(...house.ring.map((point) => point.x)),
    minZ: Math.min(...house.ring.map((point) => point.z)),
    maxZ: Math.max(...house.ring.map((point) => point.z))
  }));
  houseBounds.forEach((b, index) => {
    for (let cx = Math.floor((b.minX - 1) / CELL); cx <= Math.floor((b.maxX + 1) / CELL); cx += 1) {
      for (let cz = Math.floor((b.minZ - 1) / CELL); cz <= Math.floor((b.maxZ + 1) / CELL); cz += 1) {
        const key = `${cx}:${cz}`;
        const cell = houseGrid.get(key) ?? [];
        cell.push(index);
        houseGrid.set(key, cell);
      }
    }
  });
  const insideHouse = (x: number, z: number): boolean => {
    for (const index of houseGrid.get(`${Math.floor(x / CELL)}:${Math.floor(z / CELL)}`) ?? []) {
      const b = houseBounds[index];
      if (x > b.minX - 1 && x < b.maxX + 1 && z > b.minZ - 1 && z < b.maxZ + 1) return true;
    }
    return false;
  };
  // Grid over edges inflated by 62 m: same verdicts as scanning all edges
  // for the <0.8 m clearance checks below, without the full scans.
  const signGrid = new Map<string, RoadNetwork['edges'][number][]>();
  for (const edge of network.edges) {
    const inflate = 62;
    const minX = Math.min(edge.ax, edge.bx) - inflate;
    const maxX = Math.max(edge.ax, edge.bx) + inflate;
    const minZ = Math.min(edge.az, edge.bz) - inflate;
    const maxZ = Math.max(edge.az, edge.bz) + inflate;
    for (let cx = Math.floor(minX / 50); cx <= Math.floor(maxX / 50); cx += 1) {
      for (let cz = Math.floor(minZ / 50); cz <= Math.floor(maxZ / 50); cz += 1) {
        const key = `${cx}:${cz}`;
        const cell = signGrid.get(key) ?? [];
        cell.push(edge);
        signGrid.set(key, cell);
      }
    }
  }
  const roadClearanceAt = (x: number, z: number): number => {
    const cell = signGrid.get(`${Math.floor(x / 50)}:${Math.floor(z / 50)}`) ?? [];
    let best = Infinity;
    for (const edge of cell) {
      best = Math.min(best, pointToSegmentDistance(x, z, edge.ax, edge.az, edge.bx, edge.bz) - edge.halfWidth);
    }
    return best;
  };

  const boardEntries: { name: string; matrix: THREE.Matrix4 }[] = [];
  const dummy = new THREE.Object3D();
  const townBounds = SABON_GARI_MAP.bounds;

  for (const junction of network.junctions) {
    const incident = junction.edgeIds
      .map((id) => edgeById.get(id))
      .filter((edge): edge is NonNullable<typeof edge> => Boolean(edge));
    if (!incident.length) continue;
    const ranked = [...incident].sort((a, b) =>
      (b.halfWidth * Math.hypot(b.bx - b.ax, b.bz - b.az)) - (a.halfWidth * Math.hypot(a.bx - a.ax, a.bz - a.az)));
    const boardStreets: { name: string; tangent: { x: number; z: number } }[] = [];
    for (const edge of ranked) {
      const name = nameForEdge(edge);
      if (boardStreets.some((entry) => entry.name === name)) continue;
      const dx = edge.bx - edge.ax;
      const dz = edge.bz - edge.az;
      const length = Math.hypot(dx, dz) || 1;
      boardStreets.push({ name, tangent: { x: dx / length, z: dz / length } });
      if (boardStreets.length >= 2) break;
    }
    const maxHalf = Math.max(...incident.map((edge) => edge.halfWidth));
    const dominant = ranked[0];
    const dominantAngle = Math.atan2(dominant.bx - dominant.ax, dominant.bz - dominant.az);
    let placed: { x: number; z: number } | null = null;
    // Corner point must clear BOTH road edges: a diagonal point needs
    // ~(halfWidth + margin) / sin(45°) from the junction centre.
    for (const distanceScale of [1.45, 1.9, 2.4]) {
      if (placed) break;
      for (let k = 0; k < 4 && !placed; k += 1) {
        const angle = dominantAngle + Math.PI / 4 + (k * Math.PI) / 2;
        const dirX = Math.sin(angle);
        const dirZ = Math.cos(angle);
        const distance = (maxHalf + 2.4) * distanceScale;
        const px = junction.x + dirX * distance;
        const pz = junction.z + dirZ * distance;
        if (px < townBounds.minX + 2 || px > townBounds.maxX - 2
          || pz < townBounds.minZ + 2 || pz > townBounds.maxZ - 2) continue;
        if (roadClearanceAt(px, pz) < 0.8) continue;
        if (insideHouse(px, pz)) continue;
        placed = { x: px, z: pz };
      }
    }
    if (!placed) continue;
    placements.push({ position: placed, boards: boardStreets });
    boardStreets.forEach((street, boardIndex) => {
      dummy.position.set(
        placed.x + street.tangent.x * (boardIndex === 0 ? 0.09 : -0.09),
        3.0 - boardIndex * 0.58,
        placed.z + street.tangent.z * (boardIndex === 0 ? 0.09 : -0.09)
      );
      dummy.rotation.set(0, Math.atan2(street.tangent.x, street.tangent.z), 0);
      dummy.updateMatrix();
      boardEntries.push({ name: street.name, matrix: dummy.matrix.clone() });
    });
  }

  const postGeometry = new THREE.CylinderGeometry(0.05, 0.05, 3.4, 6);
  const postMaterial = new THREE.MeshStandardMaterial({ color: 0x3b3f42, roughness: 0.6, metalness: 0.4 });
  const posts = new THREE.InstancedMesh(postGeometry, postMaterial, placements.length);
  posts.name = 'street sign posts';
  placements.forEach((placement, index) => {
    dummy.position.set(placement.position.x, 1.7, placement.position.z);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    posts.setMatrixAt(index, dummy.matrix);
  });
  posts.instanceMatrix.needsUpdate = true;
  group.add(posts);

  // All boards share one atlas texture (one cell per distinct street name)
  // and merge into a single draw call, with per-board UVs into their cell.
  const distinctNames = [...new Set(boardEntries.map((entry) => entry.name))];
  const ATLAS_COLS = 16;
  const ATLAS_CELL_W = 256;
  const ATLAS_CELL_H = 48;
  const atlasRows = Math.ceil(distinctNames.length / ATLAS_COLS);
  const atlasTexture = makeCanvasTexture(ATLAS_COLS * ATLAS_CELL_W, atlasRows * ATLAS_CELL_H, (ctx) => {
    ctx.fillStyle = '#14532d';
    ctx.fillRect(0, 0, ATLAS_COLS * ATLAS_CELL_W, atlasRows * ATLAS_CELL_H);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    distinctNames.forEach((name, index) => {
      const col = index % ATLAS_COLS;
      const row = Math.floor(index / ATLAS_COLS);
      const x = col * ATLAS_CELL_W;
      const y = row * ATLAS_CELL_H;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3;
      ctx.strokeRect(x + 3, y + 3, ATLAS_CELL_W - 6, ATLAS_CELL_H - 6);
      ctx.fillStyle = '#ffffff';
      ctx.font = `bold ${name.length > 16 ? 24 : 30}px Arial, sans-serif`;
      ctx.fillText(name.toUpperCase().slice(0, 22), x + ATLAS_CELL_W / 2, y + ATLAS_CELL_H / 2 + 1);
    });
  });
  if (atlasTexture && boardEntries.length) {
    const nameCell = new Map(distinctNames.map((name, index) => [name, index]));
    const geometries = boardEntries.map((entry) => {
      const geometry = new THREE.BoxGeometry(2.6, 0.48, 0.07);
      const cell = nameCell.get(entry.name) ?? 0;
      const col = cell % ATLAS_COLS;
      const row = Math.floor(cell / ATLAS_COLS);
      const uv = geometry.getAttribute('uv');
      for (let i = 0; i < uv.count; i += 1) {
        uv.setXY(i, (col + uv.getX(i)) / ATLAS_COLS, 1 - (row + 1) / atlasRows + uv.getY(i) / atlasRows);
      }
      geometry.applyMatrix4(entry.matrix);
      return geometry;
    });
    const merged = mergeGeometries(geometries, false);
    for (const geometry of geometries) geometry.dispose();
    if (merged) {
      const boards = new THREE.Mesh(merged, new THREE.MeshLambertMaterial({ map: atlasTexture }));
      boards.name = 'street sign boards';
      group.add(boards);
    }
  }
  return { group, placements };
}

/**
 * Visible house-number plates: one merged geometry for the whole city,
 * textured from a 32Ã—16 atlas holding numbers 1â€“512. Plates sit on the
 * entrance facade beside the door line.
 */
/** One auto-opening compound gate: two hinged leaves in a single instanced
 *  mesh plus the collider that blocks the opening while the gate is closed. */
interface HouseGateRecord {
  centreX: number;
  centreZ: number;
  /** Along-wall (lateral) axis of the plot frontage. */
  tx: number;
  tz: number;
  /** Outward axis (tow toward the street). */
  fx: number;
  fz: number;
  gateHalf: number;
  hinge1: { x: number; z: number };
  hinge2: { x: number; z: number };
  /** 0 = closed, 1 = fully swung in. */
  angle: number;
  target: number;
  /** True while the collider is shrunk away (gate swung clear). */
  open: boolean;
  collider: Collider;
  closedMinX: number;
  closedMaxX: number;
  closedMinZ: number;
  closedMaxZ: number;
}

/** Unit gate leaf: x 0..1 from the hinge, y 0..1, barred metalwork. */
function makeGateLeafGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const addBox = (sx: number, sy: number, sz: number, x: number, y: number, z: number, rotZ = 0) => {
    const geo = new THREE.BoxGeometry(sx, sy, sz);
    if (rotZ) geo.rotateZ(rotZ);
    geo.translate(x, y, z);
    parts.push(geo);
  };
  // Rails + stiles.
  for (const y of [0.07, 0.5, 0.93]) addBox(1, 0.07, 0.055, 0.5, y, 0);
  addBox(0.07, 1, 0.06, 0.035, 0.5, 0);
  addBox(0.07, 1, 0.06, 0.965, 0.5, 0);
  // Vertical bars.
  for (const x of [0.2, 0.38, 0.56, 0.74, 0.87]) addBox(0.04, 0.92, 0.045, x, 0.5, 0);
  // Diagonal brace.
  addBox(1.12, 0.06, 0.05, 0.5, 0.5, 0.01, 0.55);
  const merged = mergeGeometries(parts, false);
  for (const part of parts) part.dispose();
  return merged ?? new THREE.BoxGeometry(1, 1, 0.06).translate(0.5, 0.5, 0);
}

/** Writes one leaf instance matrix: hinged at the gate edge, swung inward
 *  (toward -facing) by `swing01` of its full ~83° travel. */
function setGateLeafMatrix(
  dummy: THREE.Object3D, gate: HouseGateRecord, side: 1 | -1, swing01: number
): void {
  const swing = swing01 * 1.45;
  const cos = Math.cos(swing);
  const sin = Math.sin(swing);
  // Left leaf (side -1) closes along +t from hinge1; right leaf along -t.
  const dirSign = side < 0 ? 1 : -1;
  const dx = dirSign * gate.tx * cos - gate.fx * sin;
  const dz = dirSign * gate.tz * cos - gate.fz * sin;
  const hinge = side < 0 ? gate.hinge1 : gate.hinge2;
  dummy.position.set(hinge.x, 0, hinge.z);
  // Local +X must land on (dx, dz): yaw maps +X to (cos yaw, -sin yaw).
  dummy.rotation.set(0, Math.atan2(-dz, dx), 0);
  dummy.scale.set(gate.gateHalf, 2.25, 1);
  dummy.updateMatrix();
}

/**
 * Compound walls for every generated house plot, following the Sabon Gari
 * block structure: a high front wall with a gate on the street each house
 * faces, party walls dividing every house from its neighbours, and ONE
 * single very high shared back wall down the middle where the back-to-back
 * rows meet — no road behind the houses, only that shared wall with the
 * small backyards of both rows touching its two sides.
 */
/**
 * One attempted compound fence segment, recorded during the build for the
 * Phase 0 audit (scripts/audit-houses-fences.mjs) and the ?audit-fences
 * debug overlay. `built` is false when the road-clearance guard dropped the
 * segment (leaving a hole in the enclosure); `shrunk` marks spine segments
 * shortened to clear a carriageway. Recording changes no geometry.
 */
export interface CompoundFenceSegment {
  readonly houseId: string;
  readonly counterpartId?: string;
  readonly kind: 'front' | 'gate' | 'party' | 'spine' | 'chamfer';
  readonly x1: number; readonly z1: number;
  readonly x2: number; readonly z2: number;
  readonly height: number;
  readonly built: boolean;
  readonly shrunk?: boolean;
}

function buildCompoundWalls(
  houses: readonly GeneratedHouse[],
  colliders: Collider[],
  network: RoadNetwork,
  keepOutPolys: readonly (readonly { x: number; z: number }[])[] = []
): { group: THREE.Group; updateGates: (dt: number, focus?: THREE.Vector3 | null) => void; bulbs: THREE.Points | null; segments: CompoundFenceSegment[]; lots: { houseId: string; polygon: { x: number; z: number }[] }[] } {
  const group = new THREE.Group();
  group.name = 'Sabon Gari compound walls group';
  const segments: CompoundFenceSegment[] = [];
  const ashMaterial = new THREE.MeshStandardMaterial({ color: 0x9b978e, roughness: 1, side: THREE.DoubleSide });
  const gateMaterial = new THREE.MeshStandardMaterial({ color: 0x15161a, roughness: 0.6, metalness: 0.45, side: THREE.DoubleSide });
  const wallPositions: number[] = [];
  const wallIndices: number[] = [];
  const gates: HouseGateRecord[] = [];
  const treePlacements: { x: number; z: number; scale: number; rot: number }[] = [];
  const bulbPositions: number[] = [];
  const pathPositions: number[] = [];
  const pathIndices: number[] = [];
  const pavingPositions: number[] = [];
  const pavingIndices: number[] = [];
  const pushQuad = (
    positions: number[], indices: number[], x1: number, z1: number, x2: number, z2: number, h: number
  ): void => {
    const base = positions.length / 3;
    positions.push(x1, 0, z1, x2, 0, z2, x2, h, z2, x1, h, z1);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const pushGroundQuad = (
    x1: number, z1: number, x2: number, z2: number, x3: number, z3: number, x4: number, z4: number
  ): void => {
    const base = pathPositions.length / 3;
    pathPositions.push(x1, 0.04, z1, x2, 0.04, z2, x3, 0.04, z3, x4, 0.04, z4);
    pathIndices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const pushPavingQuad = (
    x1: number, z1: number, x2: number, z2: number, x3: number, z3: number, x4: number, z4: number
  ): void => {
    const base = pavingPositions.length / 3;
    pavingPositions.push(x1, 0.02, z1, x2, 0.02, z2, x3, 0.02, z3, x4, 0.02, z4);
    pavingIndices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  const addWallCollider = (x1: number, z1: number, x2: number, z2: number, h: number, hz = 0.375): void => {
    // Subdivide long/rotated segments into short oriented chunks so the
    // axis-aligned envelope stays tight (no big empty blocking corners).
    const length = Math.hypot(x2 - x1, z2 - z1);
    const steps = Math.max(1, Math.ceil(length / 5));
    const ux = length > 0 ? (x2 - x1) / length : 1;
    const uz = length > 0 ? (z2 - z1) / length : 0;
    for (let i = 0; i < steps; i += 1) {
      const ax = x1 + ((x2 - x1) * i) / steps;
      const az = z1 + ((z2 - z1) * i) / steps;
      const bx = x1 + ((x2 - x1) * (i + 1)) / steps;
      const bz = z1 + ((z2 - z1) * (i + 1)) / steps;
      colliders.push({
        minX: Math.min(ax, bx) - 0.4,
        maxX: Math.max(ax, bx) + 0.4,
        minZ: Math.min(az, bz) - 0.4,
        maxZ: Math.max(az, bz) + 0.4,
        minY: 0,
        maxY: h,
        obb: {
          cx: (ax + bx) / 2,
          cz: (az + bz) / 2,
          hx: length / steps / 2 + 0.2,
          hz,
          ux,
          uz
        }
      });
    }
  };

  // Road-clearance guard: no wall segment may enter a carriageway. Edges are
  // indexed in a coarse grid inflated past the widest half-width so a point
  // query only inspects edges that could be within carriageway distance.
  const CLEARANCE_CELL = 25;
  const roadGrid = new Map<string, RoadNetwork['edges'][number][]>();
  for (const edge of network.edges) {
    const inflate = edge.halfWidth + 4;
    const minX = Math.min(edge.ax, edge.bx) - inflate;
    const maxX = Math.max(edge.ax, edge.bx) + inflate;
    const minZ = Math.min(edge.az, edge.bz) - inflate;
    const maxZ = Math.max(edge.az, edge.bz) + inflate;
    for (let cx = Math.floor(minX / CLEARANCE_CELL); cx <= Math.floor(maxX / CLEARANCE_CELL); cx += 1) {
      for (let cz = Math.floor(minZ / CLEARANCE_CELL); cz <= Math.floor(maxZ / CLEARANCE_CELL); cz += 1) {
        const key = `${cx}:${cz}`;
        const cell = roadGrid.get(key) ?? [];
        cell.push(edge);
        roadGrid.set(key, cell);
      }
    }
  }
  const roadClearanceAt = (x: number, z: number): number => {
    const cell = roadGrid.get(`${Math.floor(x / CLEARANCE_CELL)}:${Math.floor(z / CLEARANCE_CELL)}`) ?? [];
    let best = Infinity;
    for (const edge of cell) {
      const dx = edge.bx - edge.ax;
      const dz = edge.bz - edge.az;
      const lenSq = dx * dx + dz * dz || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - edge.ax) * dx + (z - edge.az) * dz) / lenSq));
      const clearance = Math.hypot(x - (edge.ax + dx * t), z - (edge.az + dz * t)) - edge.halfWidth;
      if (clearance < best) best = clearance;
    }
    return best;
  };
  const segmentClearOfRoad = (x1: number, z1: number, x2: number, z2: number, minClearance = 0.2): boolean => {
    const length = Math.hypot(x2 - x1, z2 - z1);
    const steps = Math.min(48, Math.max(5, Math.ceil(length / 2) + 1));
    for (let i = 0; i < steps; i += 1) {
      const t = i / (steps - 1);
      if (roadClearanceAt(x1 + (x2 - x1) * t, z1 + (z2 - z1) * t) < minClearance) return false;
    }
    return true;
  };

  // Phase 1 lot-based fence clipping: every fence segment is clipped
  // against road carriageways (keep >= 0.2 m clear, sampled) and against
  // every house/hotel footprint (exact convex interval subtraction), so a
  // built span can never enter a carriageway or a building. Boundary-hugging
  // runs (a party wall flush along a side wall, midpoint on the boundary)
  // are kept — they are the lot edge, not a penetration.
  interface FenceSpan { x1: number; z1: number; x2: number; z2: number }
  type RingPts = readonly { x: number; z: number }[];
  interface KeepOutEntry { ring: RingPts; minX: number; maxX: number; minZ: number; maxZ: number }
  const keepOutGrid = new Map<string, KeepOutEntry[]>();
  {
    const CELL = 16;
    const addRing = (ring: RingPts): void => {
      if (ring.length < 3) return;
      const entry: KeepOutEntry = {
        ring,
        minX: Math.min(...ring.map((p) => p.x)) - 0.5,
        maxX: Math.max(...ring.map((p) => p.x)) + 0.5,
        minZ: Math.min(...ring.map((p) => p.z)) - 0.5,
        maxZ: Math.max(...ring.map((p) => p.z)) + 0.5
      };
      for (let cx = Math.floor(entry.minX / CELL); cx <= Math.floor(entry.maxX / CELL); cx += 1) {
        for (let cz = Math.floor(entry.minZ / CELL); cz <= Math.floor(entry.maxZ / CELL); cz += 1) {
          const key = `${cx}:${cz}`;
          const cell = keepOutGrid.get(key) ?? [];
          cell.push(entry);
          keepOutGrid.set(key, cell);
        }
      }
    };
    for (const house of houses) addRing(house.ring);
    for (const poly of keepOutPolys) addRing(poly);
  }
  // Candidate rings near a segment: sample the segment every 4 m and take
  // the 3x3 cells around each sample (a house the segment passes through
  // is always within one cell of a sample on the segment).
  const keepOutCandidates = (x1: number, z1: number, x2: number, z2: number): RingPts[] => {
    const seen = new Set<KeepOutEntry>();
    const len = Math.hypot(x2 - x1, z2 - z1);
    const steps = Math.max(1, Math.ceil(len / 4));
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const px = x1 + (x2 - x1) * t;
      const pz = z1 + (z2 - z1) * t;
      const ccx = Math.floor(px / 16);
      const ccz = Math.floor(pz / 16);
      for (let cx = ccx - 1; cx <= ccx + 1; cx += 1) {
        for (let cz = ccz - 1; cz <= ccz + 1; cz += 1) {
          for (const entry of keepOutGrid.get(`${cx}:${cz}`) ?? []) seen.add(entry);
        }
      }
    }
    const segMinX = Math.min(x1, x2); const segMaxX = Math.max(x1, x2);
    const segMinZ = Math.min(z1, z2); const segMaxZ = Math.max(z1, z2);
    const out: RingPts[] = [];
    for (const entry of seen) {
      if (entry.maxX < segMinX || entry.minX > segMaxX || entry.maxZ < segMinZ || entry.minZ > segMaxZ) continue;
      out.push(entry.ring);
    }
    return out;
  };
  function segmentInsideInterval(
    x1: number, z1: number, x2: number, z2: number, ring: RingPts
  ): [number, number] | null {
    const cx = ring.reduce((s, p) => s + p.x, 0) / ring.length;
    const cz = ring.reduce((s, p) => s + p.z, 0) / ring.length;
    const dx = x2 - x1; const dz = z2 - z1;
    let t0 = 0; let t1 = 1;
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i]; const b = ring[(i + 1) % ring.length];
      let nx = -(b.z - a.z); let nz = b.x - a.x;
      const nl = Math.hypot(nx, nz) || 1;
      nx /= nl; nz /= nl;
      if (nx * (cx - a.x) + nz * (cz - a.z) < 0) { nx = -nx; nz = -nz; }
      const denom = nx * dx + nz * dz;
      const value0 = nx * (x1 - a.x) + nz * (z1 - a.z);
      if (Math.abs(denom) < 1e-9) {
        if (value0 < -0.01) return null;
        continue;
      }
      const tc = -value0 / denom;
      if (denom > 0) t0 = Math.max(t0, tc); else t1 = Math.min(t1, tc);
      if (t0 > t1) return null;
    }
    if (t0 > t1) return null;
    // Boundary-hugging run (flush along an edge): keep only when the whole
    // inside interval stays within 2 cm of the boundary AND runs parallel
    // to the edge nearest its midpoint. Flush lot edges are collinear to
    // float precision; angled grazes and endpoint-inside penetrations fail
    // one of these and are clipped.
    const edgeDistAt = (px: number, pz: number): number => {
      let best = Infinity;
      for (let i = 0; i < ring.length; i += 1) {
        const a = ring[i]; const b = ring[(i + 1) % ring.length];
        best = Math.min(best, pointToSegmentDistance(px, pz, a.x, a.z, b.x, b.z));
      }
      return best;
    };
    let maxSampleDist = 0;
    for (const f of [0, 0.25, 0.5, 0.75, 1]) {
      const ts = t0 + (t1 - t0) * f;
      maxSampleDist = Math.max(maxSampleDist, edgeDistAt(x1 + dx * ts, z1 + dz * ts));
    }
    if (maxSampleDist < 0.02) {
      const segLen = Math.hypot(dx, dz) || 1;
      const segUx = dx / segLen; const segUz = dz / segLen;
      const tm = (t0 + t1) / 2;
      const mx = x1 + dx * tm; const mz = z1 + dz * tm;
      let nearIdx = 0; let nearDist = Infinity;
      for (let i = 0; i < ring.length; i += 1) {
        const a = ring[i]; const b = ring[(i + 1) % ring.length];
        const dEdge = pointToSegmentDistance(mx, mz, a.x, a.z, b.x, b.z);
        if (dEdge < nearDist) { nearDist = dEdge; nearIdx = i; }
      }
      const ea = ring[nearIdx]; const eb = ring[(nearIdx + 1) % ring.length];
      const ex = eb.x - ea.x; const ez = eb.z - ea.z;
      const el = Math.hypot(ex, ez) || 1;
      if (Math.abs((ex / el) * segUx + (ez / el) * segUz) >= 0.9995) return null;
    }
    return [t0, t1];
  }
  const clipFenceSegment = (x1: number, z1: number, x2: number, z2: number): FenceSpan[] => {
    const dx = x2 - x1; const dz = z2 - z1;
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) return [];
    let pieces: [number, number][] = [[0, 1]];
    const candidates = keepOutCandidates(x1, z1, x2, z2);
    for (const ring of candidates) {
      const iv = segmentInsideInterval(x1, z1, x2, z2, ring);
      if (!iv) continue;
      const grow = 0.03 / len;
      const cut0 = Math.max(0, iv[0] - grow);
      const cut1 = Math.min(1, iv[1] + grow);
      const next: [number, number][] = [];
      for (const [p0, p1] of pieces) {
        if (cut1 <= p0 || cut0 >= p1) { next.push([p0, p1]); continue; }
        if (cut0 > p0) next.push([p0, cut0]);
        if (cut1 < p1) next.push([cut1, p1]);
      }
      pieces = next;
      if (!pieces.length) break;
    }
    const spans: FenceSpan[] = [];
    for (const [t0, t1] of pieces) {
      const subLen = (t1 - t0) * len;
      if (subLen < 0.4) continue;
      const steps = Math.max(1, Math.ceil(subLen / 1));
      let runStart: number | null = null;
      let prevT = t0;
      for (let i = 0; i <= steps; i += 1) {
        const t = t0 + (t1 - t0) * (i / steps);
        const clear = roadClearanceAt(x1 + dx * t, z1 + dz * t) >= 0.2;
        if (clear && runStart === null) runStart = t;
        if (!clear && runStart !== null) {
          if ((prevT - runStart) * len >= 0.4) {
            spans.push({ x1: x1 + dx * runStart, z1: z1 + dz * runStart, x2: x1 + dx * prevT, z2: z1 + dz * prevT });
          }
          runStart = null;
        }
        prevT = t;
      }
      if (runStart !== null && (1 - 0) && (prevT - runStart) * len >= 0.4) {
        spans.push({ x1: x1 + dx * runStart, z1: z1 + dz * runStart, x2: x1 + dx * prevT, z2: z1 + dz * prevT });
      }
    }
    return spans;
  };
  // Clip + record one fence segment: built span records plus dropped gap
  // records for whatever the roads/houses cut away. Returns the spans so the
  // caller can push geometry/colliders per kind.
  const recordSpans = (
    houseIds: readonly string[],
    kind: CompoundFenceSegment['kind'],
    x1: number, z1: number, x2: number, z2: number,
    height: number,
    spans: FenceSpan[],
    opts: { shrunk?: boolean } = {}
  ): FenceSpan[] => {
    const dx = x2 - x1; const dz = z2 - z1;
    const lenSq = dx * dx + dz * dz || 1e-9;
    const paramOf = (px: number, pz: number): number => ((px - x1) * dx + (pz - z1) * dz) / lenSq;
    const covered = spans
      .map((s) => { const a = paramOf(s.x1, s.z1); const b = paramOf(s.x2, s.z2); return a <= b ? [a, b] as [number, number] : [b, a] as [number, number]; })
      .sort((a, b) => a[0] - b[0]);
    const gaps: [number, number][] = [];
    let cursor = 0;
    for (const [a, b] of covered) {
      if (a > cursor) gaps.push([cursor, a]);
      cursor = Math.max(cursor, b);
    }
    if (cursor < 1) gaps.push([cursor, 1]);
    for (const houseId of houseIds) {
      const counterpartId = houseIds.length > 1 ? houseIds.find((id) => id !== houseId) : undefined;
      for (const span of spans) {
        segments.push({ houseId, counterpartId, kind, x1: span.x1, z1: span.z1, x2: span.x2, z2: span.z2, height, built: true, shrunk: opts.shrunk });
      }
      for (const [g0, g1] of gaps) {
        if ((g1 - g0) * Math.sqrt(lenSq) < 0.05) continue;
        segments.push({
          houseId, counterpartId, kind,
          x1: x1 + dx * g0, z1: z1 + dz * g0, x2: x1 + dx * g1, z2: z1 + dz * g1,
          height, built: false
        });
      }
    }
    return spans;
  };
  const emitFence = (
    houseIds: readonly string[],
    kind: CompoundFenceSegment['kind'],
    x1: number, z1: number, x2: number, z2: number,
    height: number,
    opts: { shrunk?: boolean } = {}
  ): FenceSpan[] => recordSpans(houseIds, kind, x1, z1, x2, z2, height, clipFenceSegment(x1, z1, x2, z2), opts);
  const frontSpansByHouse = new Map<string, FenceSpan[]>();
  const frontCornersByHouse = new Map<string, { x: number; z: number }[]>();
  const partySpansByHouse = new Map<string, { cornerIndex: number; spans: FenceSpan[] }[]>();
  const spineSpansByHouse = new Map<string, FenceSpan[]>();
  const spineRotById = new Map<string, number>();
  const lots: { houseId: string; polygon: { x: number; z: number }[] }[] = [];

  interface HouseGeom {
    frontMidX: number; frontMidZ: number;
    wallMidX: number; wallMidZ: number;
    rearMidX: number; rearMidZ: number;
    tx: number; tz: number; len: number;
    cx: number; cz: number; fx: number; fz: number;
    plotLen: number; parkingSide: 1 | -1;
    corners: { x: number; z: number }[];
  }
  const geomOf = (house: GeneratedHouse): HouseGeom | null => {
    const ring = house.ring;
    if (ring.length < 3) return null;
    const centerX = ring.reduce((sum, p) => sum + p.x, 0) / ring.length;
    const centerZ = ring.reduce((sum, p) => sum + p.z, 0) / ring.length;
    let best: { midX: number; midZ: number; tx: number; tz: number; length: number } | null = null;
    let bestDot = -Infinity;
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const midX = (a.x + b.x) / 2;
      const midZ = (a.z + b.z) / 2;
      const outX = midX - centerX;
      const outZ = midZ - centerZ;
      const outLen = Math.hypot(outX, outZ) || 1;
      const dot = (outX / outLen) * house.facing.x + (outZ / outLen) * house.facing.z;
      if (dot > bestDot) {
        bestDot = dot;
        const edgeLen = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        best = { midX, midZ, tx: (b.x - a.x) / edgeLen, tz: (b.z - a.z) / edgeLen, length: edgeLen };
      }
    }
    if (!best) return null;
    let minProj = Infinity;
    let maxProj = -Infinity;
    for (const p of ring) {
      const proj = p.x * house.facing.x + p.z * house.facing.z;
      minProj = Math.min(minProj, proj);
      maxProj = Math.max(maxProj, proj);
    }
    const depth = maxProj - minProj;
    return {
      frontMidX: best.midX,
      frontMidZ: best.midZ,
      wallMidX: best.midX + house.facing.x * FRONT_YARD_METRES,
      wallMidZ: best.midZ + house.facing.z * FRONT_YARD_METRES,
      rearMidX: best.midX - house.facing.x * depth,
      rearMidZ: best.midZ - house.facing.z * depth,
      tx: best.tx,
      tz: best.tz,
      len: best.length,
      cx: centerX,
      cz: centerZ,
      fx: house.facing.x,
      fz: house.facing.z,
      plotLen: house.plotWidth,
      parkingSide: house.parkingSide,
      corners: [
        { x: best.midX - best.tx * (best.length / 2), z: best.midZ - best.tz * (best.length / 2) },
        { x: best.midX + best.tx * (best.length / 2), z: best.midZ + best.tz * (best.length / 2) }
      ]
    };
  };

  const geoms = new Map<string, HouseGeom>();
  for (const house of houses) {
    const geom = geomOf(house);
    if (!geom) continue;
    geoms.set(house.id, geom);
    // Front compound wall spanning the whole plot at the pavement line,
    // with a vehicle-width gate over the parking strip and an entrance
    // path from the gate across the front yard to the house door.
    const plotWallMidX = geom.wallMidX + geom.tx * geom.parkingSide * (PARKING_STRIP_METRES / 2);
    const plotWallMidZ = geom.wallMidZ + geom.tz * geom.parkingSide * (PARKING_STRIP_METRES / 2);
    const gateHalf = 2.45;
    // Gate far hinge lands exactly on the plot corner: no 0.05 m stub wall.
    const gateCentreX = plotWallMidX + geom.tx * geom.parkingSide * (geom.plotLen / 2 - gateHalf);
    const gateCentreZ = plotWallMidZ + geom.tz * geom.parkingSide * (geom.plotLen / 2 - gateHalf);
    const x1 = plotWallMidX - geom.tx * (geom.plotLen / 2);
    const z1 = plotWallMidZ - geom.tz * (geom.plotLen / 2);
    const x2 = plotWallMidX + geom.tx * (geom.plotLen / 2);
    const z2 = plotWallMidZ + geom.tz * (geom.plotLen / 2);
    frontCornersByHouse.set(house.id, [{ x: x1, z: z1 }, { x: x2, z: z2 }]);
    if (geom.plotLen > 5) {
      const gx1 = gateCentreX - geom.tx * gateHalf;
      const gz1 = gateCentreZ - geom.tz * gateHalf;
      const gx2 = gateCentreX + geom.tx * gateHalf;
      const gz2 = gateCentreZ + geom.tz * gateHalf;
      const frontSpans: FenceSpan[] = [];
      if (Math.hypot(gx1 - x1, gz1 - z1) > 0.3) {
        frontSpans.push(...emitFence([house.id], 'front', x1, z1, gx1, gz1, 2.8));
      }
      if (Math.hypot(x2 - gx2, z2 - gz2) > 0.3) {
        frontSpans.push(...emitFence([house.id], 'front', gx2, gz2, x2, z2, 2.8));
      }
      frontSpansByHouse.set(house.id, frontSpans);
      for (const span of frontSpans) {
        pushQuad(wallPositions, wallIndices, span.x1, span.z1, span.x2, span.z2, 2.8);
        addWallCollider(span.x1, span.z1, span.x2, span.z2, 2.8);
      }
      const gateOuterClear = roadClearanceAt(gateCentreX, gateCentreZ) >= 0.2
        && roadClearanceAt(gx1, gz1) >= 0.2 && roadClearanceAt(gx2, gz2) >= 0.2;
      if (gateOuterClear) {
        // Real hinged gate, closed by default: the instanced leaves swing
        // inward automatically when the player (on foot or driving) is in
        // the gate corridor. Its collider blocks the opening only while
        // the leaves are near-closed, so a car can never ghost through a
        // shut gate and never meets an invisible gate when it is open.
        const leaf1X = gx1 - geom.fx * 2.4 + geom.tx * 0.5;
        const leaf1Z = gz1 - geom.fz * 2.4 + geom.tz * 0.5;
        const leaf2X = gx2 - geom.fx * 2.4 - geom.tx * 0.5;
        const leaf2Z = gz2 - geom.fz * 2.4 - geom.tz * 0.5;
        const gateBuilt = roadClearanceAt(leaf1X, leaf1Z) >= 0.2 && roadClearanceAt(leaf2X, leaf2Z) >= 0.2
          && segmentClearOfRoad(gx1, gz1, gx2, gz2)
          && clipFenceSegment(gx1, gz1, gx2, gz2)
            .reduce((sum, sp) => sum + Math.hypot(sp.x2 - sp.x1, sp.z2 - sp.z1), 0) >= gateHalf * 2 * 0.99;
        segments.push({ houseId: house.id, kind: 'gate', x1: gx1, z1: gz1, x2: gx2, z2: gz2, height: 2.6, built: gateBuilt });
        if (gateBuilt) {
          const closed = {
            minX: Math.min(gx1, gx2) - 0.35,
            maxX: Math.max(gx1, gx2) + 0.35,
            minZ: Math.min(gz1, gz2) - 0.35,
            maxZ: Math.max(gz1, gz2) + 0.35
          };
          const gateCollider: Collider = {
            ...closed,
            minY: 0,
            maxY: 2.6,
            obb: {
              cx: gateCentreX,
              cz: gateCentreZ,
              hx: gateHalf + 0.15,
              hz: 0.28,
              ux: geom.tx,
              uz: geom.tz
            }
          };
          colliders.push(gateCollider);
          gates.push({
            centreX: gateCentreX,
            centreZ: gateCentreZ,
            tx: geom.tx,
            tz: geom.tz,
            fx: geom.fx,
            fz: geom.fz,
            gateHalf,
            hinge1: { x: gx1, z: gz1 },
            hinge2: { x: gx2, z: gz2 },
            angle: 0,
            target: 0,
            open: false,
            collider: gateCollider,
            closedMinX: closed.minX,
            closedMaxX: closed.maxX,
            closedMinZ: closed.minZ,
            closedMaxZ: closed.maxZ
          });
        }
      }
      if (!gateOuterClear) {
        segments.push({ houseId: house.id, kind: 'gate', x1: gx1, z1: gz1, x2: gx2, z2: gz2, height: 2.6, built: false });
      }
      // One shade tree beside the house, in the front-yard corner opposite
      // the parking strip (clear of the gate swing and the entrance path).
      {
        const treeRnd = seededRandom(`${house.id}:tree`);
        const treeX = plotWallMidX - geom.tx * geom.parkingSide * (geom.plotLen / 2 - 1.7) - geom.fx * 2.1;
        const treeZ = plotWallMidZ - geom.tz * geom.parkingSide * (geom.plotLen / 2 - 1.7) - geom.fz * 2.1;
        if (roadClearanceAt(treeX, treeZ) >= 0.8) {
          treePlacements.push({
            x: treeX,
            z: treeZ,
            scale: 0.85 + treeRnd() * 0.5,
            rot: treeRnd() * Math.PI * 2
          });
          colliders.push({
            minX: treeX - 0.24, maxX: treeX + 0.24,
            minZ: treeZ - 0.24, maxZ: treeZ + 0.24,
            minY: 0, maxY: 3
          });
        }
      }
      // Porch bulb beside the front door for night.
      bulbPositions.push(
        geom.frontMidX + geom.tx * geom.len * 0.3 + geom.fx * 0.4,
        2.7,
        geom.frontMidZ + geom.tz * geom.len * 0.3 + geom.fz * 0.4
      );
      // Entrance path: gate -> house door across the front yard. Both long
      // edges are sampled so a diagonal path cannot clip a junction corner.
      if (segmentClearOfRoad(
        gateCentreX - geom.tx * 0.8, gateCentreZ - geom.tz * 0.8,
        geom.frontMidX - geom.tx * 0.8, geom.frontMidZ - geom.tz * 0.8
      ) && segmentClearOfRoad(
        gateCentreX + geom.tx * 0.8, gateCentreZ + geom.tz * 0.8,
        geom.frontMidX + geom.tx * 0.8, geom.frontMidZ + geom.tz * 0.8
      )) {
        pushGroundQuad(
          gateCentreX - geom.tx * 0.8, gateCentreZ - geom.tz * 0.8,
          gateCentreX + geom.tx * 0.8, gateCentreZ + geom.tz * 0.8,
          geom.frontMidX + geom.tx * 0.8, geom.frontMidZ + geom.tz * 0.8,
          geom.frontMidX - geom.tx * 0.8, geom.frontMidZ - geom.tz * 0.8
        );
      }
    } else {
      const frontSpans = emitFence([house.id], 'front', x1, z1, x2, z2, 2.8);
      frontSpansByHouse.set(house.id, frontSpans);
      for (const span of frontSpans) {
        pushQuad(wallPositions, wallIndices, span.x1, span.z1, span.x2, span.z2, 2.8);
        addWallCollider(span.x1, span.z1, span.x2, span.z2, 2.8);
      }
    }
  }

  // One shared high back wall per block: match each house to the opposing
  // row across the block (the row facing the next parallel street). The
  // spine sits midway between the two backyard ends, so both rows' small
  // backyards touch the same single wall — no road behind any house.
  const BACKYARD_DEPTH = 7;
  interface SpineGeom extends HouseGeom { id: string }
  const spineGeoms: SpineGeom[] = [];
  for (const house of houses) {
    const geom = geoms.get(house.id);
    if (geom) spineGeoms.push({ ...geom, id: house.id });
  }
  const SPINE_CELL = 20;
  const spineGrid = new Map<string, SpineGeom[]>();
  for (const geom of spineGeoms) {
    const key = `${Math.floor(geom.cx / SPINE_CELL)}:${Math.floor(geom.cz / SPINE_CELL)}`;
    const cell = spineGrid.get(key) ?? [];
    cell.push(geom);
    spineGrid.set(key, cell);
  }
  const backWalls: { x: number; z: number; len: number; rotY: number }[] = [];
  const spineByKey = new Map<string, { x: number; z: number; len: number; rotY: number }>();
  const spineSegmentByHouse = new Map<string, { x: number; z: number; len: number; rotY: number }>();
  const spineCentreById = new Map<string, { x: number; z: number }>();
  const spineLenById = new Map<string, number>();
  for (const geom of spineGeoms) {
    const backX = -geom.fx;
    const backZ = -geom.fz;
    const myYardEndX = geom.rearMidX + backX * BACKYARD_DEPTH;
    const myYardEndZ = geom.rearMidZ + backZ * BACKYARD_DEPTH;
    // Nearest opposing house behind this one (across the block) — but never
    // across a road: if the ray to a candidate crosses a carriageway, that
    // candidate (and everything beyond it) is blocked, and this house keeps
    // its own yard-end back wall instead of a shared spine across the road.
    const candidates: { geom: SpineGeom; longitudinal: number }[] = [];
    const seen = new Set<string>();
    for (let d = 12; d <= 130; d += 10) {
      const sampleX = geom.rearMidX + backX * d;
      const sampleZ = geom.rearMidZ + backZ * d;
      const cellX = Math.floor(sampleX / SPINE_CELL);
      const cellZ = Math.floor(sampleZ / SPINE_CELL);
      for (let gx = cellX - 1; gx <= cellX + 1; gx += 1) {
        for (let gz = cellZ - 1; gz <= cellZ + 1; gz += 1) {
          for (const candidate of spineGrid.get(`${gx}:${gz}`) ?? []) {
            if (candidate.id === geom.id || seen.has(candidate.id)) continue;
            seen.add(candidate.id);
            if (candidate.fx * geom.fx + candidate.fz * geom.fz > -0.8) continue;
            const vx = candidate.cx - geom.rearMidX;
            const vz = candidate.cz - geom.rearMidZ;
            const longitudinal = vx * backX + vz * backZ;
            const lateral = Math.abs(vx * geom.tx + vz * geom.tz);
            if (longitudinal <= 0 || lateral > geom.len * 0.75 + 2) continue;
            candidates.push({ geom: candidate, longitudinal });
          }
        }
      }
    }
    candidates.sort((a, b) => a.longitudinal - b.longitudinal);
    let counterpart: SpineGeom | null = null;
    for (const candidate of candidates) {
      const toX = candidate.geom.cx - geom.rearMidX;
      const toZ = candidate.geom.cz - geom.rearMidZ;
      const dist = Math.hypot(toX, toZ) || 1;
      let crossesRoad = false;
      for (let d = 5; d < dist - 3; d += 4) {
        if (roadClearanceAt(geom.rearMidX + (toX * d) / dist, geom.rearMidZ + (toZ * d) / dist) < 1.2) {
          crossesRoad = true;
          break;
        }
      }
      if (crossesRoad) break;
      counterpart = candidate.geom;
      break;
    }
    let spineX = myYardEndX;
    let spineZ = myYardEndZ;
    let key = geom.id;
    if (counterpart) {
      const otherYardEndX = counterpart.rearMidX - counterpart.fx * BACKYARD_DEPTH;
      const otherYardEndZ = counterpart.rearMidZ - counterpart.fz * BACKYARD_DEPTH;
      const halfDist = ((otherYardEndX - myYardEndX) * backX + (otherYardEndZ - myYardEndZ) * backZ) / 2;
      spineX = myYardEndX + backX * halfDist;
      spineZ = myYardEndZ + backZ * halfDist;
      key = [geom.id, counterpart.id].sort().join('|');
    }
    // Snap the spine laterally onto this plot's centreline so segments from
    // neighbouring plots line up into one continuous wall.
    const plotRearMidX = geom.rearMidX + geom.tx * geom.parkingSide * (PARKING_STRIP_METRES / 2);
    const plotRearMidZ = geom.rearMidZ + geom.tz * geom.parkingSide * (PARKING_STRIP_METRES / 2);
    const snappedDist = (spineX - plotRearMidX) * backX + (spineZ - plotRearMidZ) * backZ;
    spineX = plotRearMidX + backX * snappedDist;
    spineZ = plotRearMidZ + backZ * snappedDist;
    // Clamp the spine off the carriageway: walk back toward the house until
    // the wall point clears every road by at least 1.2 m.
    if (roadClearanceAt(spineX, spineZ) < 1.2) {
      for (let d = Math.max(2, snappedDist - 1); d >= 2; d -= 1) {
        const cx = plotRearMidX + backX * d;
        const cz = plotRearMidZ + backZ * d;
        if (roadClearanceAt(cx, cz) >= 1.2) {
          spineX = cx;
          spineZ = cz;
          break;
        }
      }
    }
    spineCentreById.set(geom.id, { x: spineX, z: spineZ });
    // Asymmetric pairing adoption: if the chosen counterpart already has a
    // spine segment (it chose someone else first), adopt that ONE segment
    // instead of building a second, crossing spine wall for this house.
    const ownSegment = spineSegmentByHouse.get(geom.id);
    const adoptedSegment = !spineByKey.has(key) && !ownSegment && counterpart
      ? spineSegmentByHouse.get(counterpart.id)
      : undefined;
    if (adoptedSegment && counterpart) {
      spineSegmentByHouse.set(geom.id, adoptedSegment);
      spineCentreById.set(geom.id, { x: adoptedSegment.x, z: adoptedSegment.z });
      spineLenById.set(geom.id, adoptedSegment.len);
      spineRotById.set(geom.id, adoptedSegment.rotY);
      const adoptedSpans = spineSpansByHouse.get(counterpart.id) ?? [];
      spineSpansByHouse.set(geom.id, adoptedSpans);
      for (const span of adoptedSpans) {
        segments.push({
          houseId: geom.id, counterpartId: counterpart.id, kind: 'spine',
          x1: span.x1, z1: span.z1, x2: span.x2, z2: span.z2, height: 3.4, built: true
        });
      }
    } else if (!spineByKey.has(key) && !ownSegment) {
      let segmentLen = (counterpart ? Math.max(geom.plotLen, counterpart.plotLen) : geom.plotLen) + 1;
      const attemptedLen = segmentLen;
      // Shrink until both spine endpoints clear every carriageway; a spine
      // segment that cannot clear at minimum length is skipped entirely.
      while (segmentLen > 3) {
        const ax = spineX - geom.tx * (segmentLen / 2);
        const az = spineZ - geom.tz * (segmentLen / 2);
        const bx = spineX + geom.tx * (segmentLen / 2);
        const bz = spineZ + geom.tz * (segmentLen / 2);
        let clear = true;
        for (let t = 0; t <= 1.001; t += 0.125) {
          if (roadClearanceAt(ax + (bx - ax) * t, az + (bz - az) * t) < 0.8) {
            clear = false;
            break;
          }
        }
        if (clear) break;
        segmentLen -= 1;
      }
      if (segmentLen > 3) {
        const segment = {
          x: spineX,
          z: spineZ,
          len: segmentLen,
          rotY: Math.atan2(-geom.tz, geom.tx)
        };
        spineByKey.set(key, segment);
        spineSegmentByHouse.set(geom.id, segment);
        if (counterpart) spineSegmentByHouse.set(counterpart.id, segment);
        // Canonical centre for BOTH houses of the pair: party walls from
        // either side must land on this one built segment.
        spineCentreById.set(geom.id, { x: segment.x, z: segment.z });
        spineLenById.set(geom.id, segment.len);
        if (counterpart) {
          spineCentreById.set(counterpart.id, { x: segment.x, z: segment.z });
          spineLenById.set(counterpart.id, segment.len);
        }
        spineRotById.set(geom.id, segment.rotY);
        if (counterpart) spineRotById.set(counterpart.id, segment.rotY);
        const ex1 = spineX - geom.tx * (segment.len / 2);
        const ez1 = spineZ - geom.tz * (segment.len / 2);
        const ex2 = spineX + geom.tx * (segment.len / 2);
        const ez2 = spineZ + geom.tz * (segment.len / 2);
        const shrunk = attemptedLen > segmentLen + 0.01;
        const spineIds = counterpart ? [geom.id, counterpart.id] : [geom.id];
        const spineSpans = emitFence(spineIds, 'spine', ex1, ez1, ex2, ez2, 3.4, { shrunk });
        for (const id of spineIds) spineSpansByHouse.set(id, spineSpans);
        for (const span of spineSpans) {
          const spanLen = Math.hypot(span.x2 - span.x1, span.z2 - span.z1);
          backWalls.push({
            x: (span.x1 + span.x2) / 2, z: (span.z1 + span.z2) / 2, len: spanLen,
            rotY: Math.atan2(-(span.z2 - span.z1), span.x2 - span.x1)
          });
          addWallCollider(span.x1, span.z1, span.x2, span.z2, 3.4);
        }
      } else {
        segments.push({
          houseId: geom.id, counterpartId: counterpart?.id, kind: 'spine',
          x1: spineX - geom.tx * (attemptedLen / 2), z1: spineZ - geom.tz * (attemptedLen / 2),
          x2: spineX + geom.tx * (attemptedLen / 2), z2: spineZ + geom.tz * (attemptedLen / 2),
          height: 3.4, built: false
        });
        if (counterpart) {
          segments.push({
            houseId: counterpart.id, counterpartId: geom.id, kind: 'spine',
            x1: spineX - geom.tx * (attemptedLen / 2), z1: spineZ - geom.tz * (attemptedLen / 2),
            x2: spineX + geom.tx * (attemptedLen / 2), z2: spineZ + geom.tz * (attemptedLen / 2),
            height: 3.4, built: false
          });
        }
      }
    } else {
      const segment = spineSegmentByHouse.get(geom.id) ?? spineByKey.get(key);
      if (segment) {
        spineSegmentByHouse.set(geom.id, segment);
        spineCentreById.set(geom.id, { x: segment.x, z: segment.z });
        spineLenById.set(geom.id, segment.len);
        spineRotById.set(geom.id, segment.rotY);
        // Attribute the already-built spans to this house too (geometry is
        // pushed once, at creation).
        const existingSpans = spineSpansByHouse.get(geom.id);
        if (existingSpans?.length) {
          for (const span of existingSpans) {
            segments.push({
              houseId: geom.id, counterpartId: counterpart?.id, kind: 'spine',
              x1: span.x1, z1: span.z1, x2: span.x2, z2: span.z2, height: 3.4, built: true
            });
          }
        } else {
          const segDirX = Math.cos(segment.rotY);
          const segDirZ = -Math.sin(segment.rotY);
          segments.push({
            houseId: geom.id, counterpartId: counterpart?.id, kind: 'spine',
            x1: segment.x - segDirX * (segment.len / 2), z1: segment.z - segDirZ * (segment.len / 2),
            x2: segment.x + segDirX * (segment.len / 2), z2: segment.z + segDirZ * (segment.len / 2),
            height: 3.4, built: true
          });
        }
      }
    }
  }
  // Party walls: frontage corner -> spine corner, dividing every house
  // from its neighbours through its whole plot depth.
  for (const geom of spineGeoms) {
    const spineCentre = spineCentreById.get(geom.id);
    if (!spineCentre) continue;
    const spineLen = spineLenById.get(geom.id) ?? geom.plotLen;
    const spineRot = spineRotById.get(geom.id) ?? Math.atan2(-geom.tz, geom.tx);
    const spineDirX = Math.cos(spineRot);
    const spineDirZ = -Math.sin(spineRot);
    const spineCorners = [
      { x: spineCentre.x - spineDirX * (spineLen / 2), z: spineCentre.z - spineDirZ * (spineLen / 2) },
      { x: spineCentre.x + spineDirX * (spineLen / 2), z: spineCentre.z + spineDirZ * (spineLen / 2) }
    ];
    const plotWallMidX = geom.wallMidX + geom.tx * geom.parkingSide * (PARKING_STRIP_METRES / 2);
    const plotWallMidZ = geom.wallMidZ + geom.tz * geom.parkingSide * (PARKING_STRIP_METRES / 2);
    const wallCorners = [
      { x: plotWallMidX - geom.tx * (geom.plotLen / 2), z: plotWallMidZ - geom.tz * (geom.plotLen / 2) },
      { x: plotWallMidX + geom.tx * (geom.plotLen / 2), z: plotWallMidZ + geom.tz * (geom.plotLen / 2) }
    ];
    // Lot polygon (Phase 1 land-use layer): frontage corners + spine corners.
    lots.push({ houseId: geom.id, polygon: [wallCorners[0], wallCorners[1], spineCorners[1], spineCorners[0]] });
    // Party walls follow the lot edges: parallel to the house axis from the
    // frontage corner to the spine line (never diagonally to a far spine
    // corner), capped at 40 m, thin (0.2 m) colliders, clipped by the same
    // road/house guard as every other fence span.
    const partyEntries: { cornerIndex: number; spans: FenceSpan[] }[] = [];
    const backX = -geom.fx;
    const backZ = -geom.fz;
    wallCorners.forEach((corner, cornerIndex) => {
      const nX = -spineDirZ;
      const nZ = spineDirX;
      const denom = backX * nX + backZ * nZ;
      let endX: number;
      let endZ: number;
      const tHit = Math.abs(denom) > 0.2
        ? ((spineCentre.x - corner.x) * nX + (spineCentre.z - corner.z) * nZ) / denom
        : -1;
      if (tHit > 0) {
        const cappedT = Math.min(tHit, 40);
        endX = corner.x + backX * cappedT;
        endZ = corner.z + backZ * cappedT;
      } else {
        // Degenerate pairing (spine line not reachable along the house
        // axis): parallel stub stopping short of the nearest spine corner,
        // so it can never overshoot and cross the spine wall.
        let nearestDist = Infinity;
        for (const candidate of spineCorners) {
          nearestDist = Math.min(nearestDist, Math.hypot(candidate.x - corner.x, candidate.z - corner.z));
        }
        const stubLen = Math.min(40, Math.max(2, nearestDist * 0.85));
        endX = corner.x + backX * stubLen;
        endZ = corner.z + backZ * stubLen;
      }
      const spans = emitFence([geom.id], 'party', corner.x, corner.z, endX, endZ, 2.8);
      partyEntries.push({ cornerIndex, spans });
      for (const span of spans) {
        pushQuad(wallPositions, wallIndices, span.x1, span.z1, span.x2, span.z2, 2.8);
        addWallCollider(span.x1, span.z1, span.x2, span.z2, 2.8, 0.1);
      }
    });
    partySpansByHouse.set(geom.id, partyEntries);
    // Parking pad: concrete strip beside the house, from the facade line
    // back to the spine wall — a car parks inside the compound, off the road.
    const padFrontInnerX = geom.frontMidX + geom.tx * geom.parkingSide * (geom.len / 2);
    const padFrontInnerZ = geom.frontMidZ + geom.tz * geom.parkingSide * (geom.len / 2);
    const padFrontOuterX = geom.frontMidX + geom.tx * geom.parkingSide * (geom.len / 2 + PARKING_STRIP_METRES);
    const padFrontOuterZ = geom.frontMidZ + geom.tz * geom.parkingSide * (geom.len / 2 + PARKING_STRIP_METRES);
    const padBackOuterX = spineCentre.x + geom.tx * geom.parkingSide * (geom.plotLen / 2);
    const padBackOuterZ = spineCentre.z + geom.tz * geom.parkingSide * (geom.plotLen / 2);
    const padBackInnerX = spineCentre.x + geom.tx * geom.parkingSide * (geom.plotLen / 2 - PARKING_STRIP_METRES);
    const padBackInnerZ = spineCentre.z + geom.tz * geom.parkingSide * (geom.plotLen / 2 - PARKING_STRIP_METRES);
    if (
      roadClearanceAt(padFrontInnerX, padFrontInnerZ) >= 0.2
      && roadClearanceAt(padFrontOuterX, padFrontOuterZ) >= 0.2
      && roadClearanceAt(padBackOuterX, padBackOuterZ) >= 0.2
      && roadClearanceAt(padBackInnerX, padBackInnerZ) >= 0.2
    ) {
      pushGroundQuad(
        padFrontInnerX, padFrontInnerZ, padFrontOuterX, padFrontOuterZ,
        padBackOuterX, padBackOuterZ, padBackInnerX, padBackInnerZ
      );
    }
    // Whole-plot paving: the compound interior is paved yard (driveway,
    // forecourt and parking), like the reference photo — not bare ground.
    if (wallCorners.every((c) => roadClearanceAt(c.x, c.z) >= 0.2)
      && spineCorners.every((c) => roadClearanceAt(c.x, c.z) >= 0.2)) {
      pushPavingQuad(
        wallCorners[0].x, wallCorners[0].z, wallCorners[1].x, wallCorners[1].z,
        spineCorners[1].x, spineCorners[1].z, spineCorners[0].x, spineCorners[0].z
      );
    }
  }

  // Chamfered corners: where road/house clipping trimmed a fence end near a
  // lot corner, close the corner with a straight chamfer segment (itself
  // clipped) instead of leaving a hole. Skipped on the gate-side front
  // corner (the gate leaf fills that corner) and whenever the connector
  // would cross an existing span of the same house.
  for (const geom of spineGeoms) {
    const houseId = geom.id;
    const frontCorners = frontCornersByHouse.get(houseId);
    const spineCentre = spineCentreById.get(houseId);
    if (!frontCorners || !spineCentre) continue;
    const spineLen = spineLenById.get(houseId) ?? geom.plotLen;
    const spineRot = spineRotById.get(houseId) ?? Math.atan2(-geom.tz, geom.tx);
    const spineDirX = Math.cos(spineRot);
    const spineDirZ = -Math.sin(spineRot);
    const spineCorners = [
      { x: spineCentre.x - spineDirX * (spineLen / 2), z: spineCentre.z - spineDirZ * (spineLen / 2) },
      { x: spineCentre.x + spineDirX * (spineLen / 2), z: spineCentre.z + spineDirZ * (spineLen / 2) }
    ];
    const ownSpans: FenceSpan[] = [
      ...(frontSpansByHouse.get(houseId) ?? []),
      ...(partySpansByHouse.get(houseId) ?? []).flatMap((entry) => entry.spans),
      ...(spineSpansByHouse.get(houseId) ?? [])
    ];
    const nearestEndpoint = (
      spans: readonly FenceSpan[], pt: { x: number; z: number }
    ): { x: number; z: number } | undefined => {
      let best: { x: number; z: number } | undefined;
      let bestDist = Infinity;
      for (const span of spans) {
        for (const end of [{ x: span.x1, z: span.z1 }, { x: span.x2, z: span.z2 }]) {
          const d = Math.hypot(end.x - pt.x, end.z - pt.z);
          if (d < bestDist) { bestDist = d; best = end; }
        }
      }
      return best;
    };
    const tryChamfer = (a: { x: number; z: number } | undefined, b: { x: number; z: number } | undefined): void => {
      if (!a || !b) return;
      const gapDist = Math.hypot(b.x - a.x, b.z - a.z);
      if (gapDist < 0.35 || gapDist > 15) return;
      const preview = clipFenceSegment(a.x, a.z, b.x, b.z);
      const keptLen = preview.reduce((sum, s) => sum + Math.hypot(s.x2 - s.x1, s.z2 - s.z1), 0);
      if (keptLen < gapDist * 0.5) return;
      for (const span of preview) {
        for (const existing of ownSpans) {
          if (segmentsIntersect(span.x1, span.z1, span.x2, span.z2, existing.x1, existing.z1, existing.x2, existing.z2)) return;
        }
      }
      // Checks passed: record the preview spans (no second clip) + build.
      const spans = recordSpans([houseId], 'chamfer', a.x, a.z, b.x, b.z, 2.8, preview);
      for (const span of spans) {
        pushQuad(wallPositions, wallIndices, span.x1, span.z1, span.x2, span.z2, 2.8);
        addWallCollider(span.x1, span.z1, span.x2, span.z2, 2.8, 0.1);
        ownSpans.push(span);
      }
    };
    const gateCornerIndex = geom.parkingSide > 0 ? 1 : 0;
    const partyEntries = partySpansByHouse.get(houseId) ?? [];
    for (let cornerIndex = 0; cornerIndex < 2; cornerIndex += 1) {
      const partySpans = partyEntries.find((entry) => entry.cornerIndex === cornerIndex)?.spans ?? [];
      if (cornerIndex !== gateCornerIndex) {
        tryChamfer(
          nearestEndpoint(frontSpansByHouse.get(houseId) ?? [], frontCorners[cornerIndex]),
          nearestEndpoint(partySpans, frontCorners[cornerIndex])
        );
      }
      tryChamfer(
        nearestEndpoint(partySpans, spineCorners[cornerIndex]),
        nearestEndpoint(spineSpansByHouse.get(houseId) ?? [], spineCorners[cornerIndex])
      );
    }
  }

  const buildPlanes = (positions: number[], indices: number[], material: THREE.Material, name: string): void => {
    if (!indices.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = name;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  buildPlanes(wallPositions, wallIndices, ashMaterial, 'Sabon Gari compound walls');
  buildPlanes(
    pathPositions,
    pathIndices,
    new THREE.MeshStandardMaterial({ color: 0xb8b2a4, roughness: 1, side: THREE.DoubleSide }),
    'Sabon Gari entrance paths'
  );
  buildPlanes(
    pavingPositions,
    pavingIndices,
    new THREE.MeshStandardMaterial({ color: 0x96907f, roughness: 1, side: THREE.DoubleSide }),
    'Sabon Gari compound paving'
  );

  if (backWalls.length) {
    const mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({ color: 0x9b978e, roughness: 1 }),
      backWalls.length
    );
    mesh.name = 'Sabon Gari shared back walls';
    const dummy = new THREE.Object3D();
    backWalls.forEach((wall, i) => {
      dummy.position.set(wall.x, 1.7, wall.z);
      dummy.rotation.set(0, wall.rotY, 0);
      dummy.scale.set(wall.len, 3.4, 0.35);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }

  // Compound trees beside the houses, tile-bucketed (256 m) so off-screen
  // tiles frustum-cull exactly like the building factory output.
  if (treePlacements.length) {
    const TREE_TILE = 256;
    const tiles = new Map<string, typeof treePlacements>();
    for (const tree of treePlacements) {
      const key = `${Math.floor(tree.x / TREE_TILE)}:${Math.floor(tree.z / TREE_TILE)}`;
      const list = tiles.get(key) ?? [];
      list.push(tree);
      tiles.set(key, list);
    }
    const trunkGeo = new THREE.CylinderGeometry(0.13, 0.21, 2.4, 5);
    trunkGeo.translate(0, 1.2, 0);
    const canopyGeo = new THREE.IcosahedronGeometry(1.55, 0);
    canopyGeo.translate(0, 3.35, 0);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2f, roughness: 1 });
    const canopyMat = new THREE.MeshStandardMaterial({ color: 0x3d6b2a, roughness: 1, flatShading: true });
    const dummy = new THREE.Object3D();
    for (const list of tiles.values()) {
      const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, list.length);
      const canopyMesh = new THREE.InstancedMesh(canopyGeo, canopyMat, list.length);
      trunkMesh.name = 'Sabon Gari compound tree trunks';
      canopyMesh.name = 'Sabon Gari compound tree canopies';
      let cx = 0;
      let cz = 0;
      for (const tree of list) { cx += tree.x; cz += tree.z; }
      cx /= list.length;
      cz /= list.length;
      let radius = 0;
      list.forEach((tree, i) => {
        dummy.position.set(tree.x, 0, tree.z);
        dummy.rotation.set(0, tree.rot, 0);
        dummy.scale.set(tree.scale, tree.scale, tree.scale);
        dummy.updateMatrix();
        trunkMesh.setMatrixAt(i, dummy.matrix);
        canopyMesh.setMatrixAt(i, dummy.matrix);
        radius = Math.max(radius, Math.hypot(tree.x - cx, tree.z - cz));
      });
      const sphere = new THREE.Sphere(new THREE.Vector3(cx, 2, cz), radius + 5);
      trunkMesh.boundingSphere = sphere;
      canopyMesh.boundingSphere = sphere;
      trunkMesh.frustumCulled = true;
      canopyMesh.frustumCulled = true;
      canopyMesh.castShadow = true;
      group.add(trunkMesh);
      group.add(canopyMesh);
    }
  }

  // Porch bulbs beside every front door (night glow, one Points draw).
  let bulbs: THREE.Points | null = null;
  if (bulbPositions.length) {
    const glowTexture = makeCanvasTexture(128, 128, (ctx) => {
      const gradient = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
      gradient.addColorStop(0, 'rgba(255,255,255,1)');
      gradient.addColorStop(0.4, 'rgba(255,255,255,0.45)');
      gradient.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 128, 128);
    });
    const bulbGeo = new THREE.BufferGeometry();
    bulbGeo.setAttribute('position', new THREE.Float32BufferAttribute(bulbPositions, 3));
    const bulbMat = new THREE.PointsMaterial({
      size: 1.6,
      map: glowTexture ?? undefined,
      color: new THREE.Color(0xffc978).multiplyScalar(1.6),
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
      fog: false
    });
    bulbs = new THREE.Points(bulbGeo, bulbMat);
    bulbs.name = 'house porch bulbs';
    bulbs.frustumCulled = false;
    bulbs.renderOrder = 4;
    bulbs.visible = false;
    group.add(bulbs);
  }

  // Auto-opening gates: one instanced mesh for every leaf in the city. Only
  // gates near the focus animate; their colliders shrink away once swung
  // clear (hysteresis so a gate never snaps shut on a car in the gateway).
  let gateMesh: THREE.InstancedMesh | null = null;
  const gateDummy = new THREE.Object3D();
  const writeGate = (index: number): void => {
    if (!gateMesh) return;
    const gate = gates[index];
    setGateLeafMatrix(gateDummy, gate, -1, gate.angle);
    gateMesh.setMatrixAt(index * 2, gateDummy.matrix);
    setGateLeafMatrix(gateDummy, gate, 1, gate.angle);
    gateMesh.setMatrixAt(index * 2 + 1, gateDummy.matrix);
  };
  if (gates.length) {
    gateMesh = new THREE.InstancedMesh(makeGateLeafGeometry(), gateMaterial, gates.length * 2);
    gateMesh.name = 'Sabon Gari house gates';
    gateMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    gateMesh.frustumCulled = false;
    gateMesh.castShadow = true;
    gateMesh.receiveShadow = true;
    for (let i = 0; i < gates.length; i += 1) writeGate(i);
    gateMesh.instanceMatrix.needsUpdate = true;
    group.add(gateMesh);
  }
  const GATE_CELL = 16;
  const gateGrid = new Map<string, number[]>();
  gates.forEach((gate, index) => {
    const key = `${Math.floor(gate.centreX / GATE_CELL)}:${Math.floor(gate.centreZ / GATE_CELL)}`;
    const cell = gateGrid.get(key) ?? [];
    cell.push(index);
    gateGrid.set(key, cell);
  });
  const activeGates = new Set<number>();
  const updateGates = (dt: number, focus?: THREE.Vector3 | null): void => {
    if (!focus || !gateMesh) return;
    const near = new Set<number>(activeGates);
    const range = 20;
    for (let cx = Math.floor((focus.x - range) / GATE_CELL); cx <= Math.floor((focus.x + range) / GATE_CELL); cx += 1) {
      for (let cz = Math.floor((focus.z - range) / GATE_CELL); cz <= Math.floor((focus.z + range) / GATE_CELL); cz += 1) {
        for (const index of gateGrid.get(`${cx}:${cz}`) ?? []) near.add(index);
      }
    }
    let dirty = false;
    for (const index of near) {
      const gate = gates[index];
      const dx = focus.x - gate.centreX;
      const dz = focus.z - gate.centreZ;
      const alongOut = dx * gate.fx + dz * gate.fz;
      const lateral = dx * gate.tx + dz * gate.tz;
      const distance = Math.hypot(dx, dz);
      // Open for an aligned approach from the street, while passing through,
      // and while parked/driving inside the yard corridor; also at touching
      // distance from any side (pedestrian at the gate).
      const inCorridor = Math.abs(lateral) <= gate.gateHalf + 1.7
        && alongOut >= -(FRONT_YARD_METRES + 12)
        && alongOut <= 13;
      gate.target = inCorridor || distance < 6 ? 1 : 0;
      const step = Math.max(0, dt) * 1.5;
      const delta = gate.target - gate.angle;
      const previous = gate.angle;
      gate.angle += Math.max(-step, Math.min(step, delta));
      if (gate.angle !== previous) {
        writeGate(index);
        dirty = true;
      }
      const collider = gate.collider;
      if (!gate.open && gate.angle > 0.45) {
        gate.open = true;
        collider.minX = gate.hinge1.x - 0.1;
        collider.maxX = gate.hinge1.x + 0.1;
        collider.minZ = gate.hinge1.z - 0.1;
        collider.maxZ = gate.hinge1.z + 0.1;
        if (collider.obb) {
          collider.obb.cx = gate.hinge1.x;
          collider.obb.cz = gate.hinge1.z;
          collider.obb.hx = 0.06;
          collider.obb.hz = 0.06;
        }
      } else if (gate.open && gate.angle < 0.25) {
        gate.open = false;
        collider.minX = gate.closedMinX;
        collider.maxX = gate.closedMaxX;
        collider.minZ = gate.closedMinZ;
        collider.maxZ = gate.closedMaxZ;
        if (collider.obb) {
          collider.obb.cx = gate.centreX;
          collider.obb.cz = gate.centreZ;
          collider.obb.hx = gate.gateHalf + 0.15;
          collider.obb.hz = 0.28;
        }
      }
      if (gate.angle <= 0 && gate.target <= 0 && !gate.open) activeGates.delete(index);
      else activeGates.add(index);
    }
    if (dirty) gateMesh.instanceMatrix.needsUpdate = true;
  };
  return { group, updateGates, bulbs, segments, lots };
}

/**
 * Debug overlay for the Phase 0 fence audit (?audit-fences in Game.ts).
 * Colour key: green = built & clear, amber = built but within 0.8 m of a
 * carriageway, red = built segment entering a carriageway, orange = segment
 * dropped by the road-clearance guard (enclosure hole), yellow = shrunk
 * spine, magenta = house footprints whose bounding boxes overlap. Dropped
 * segments float at 2.6 m so the holes are visible from above.
 */
export function createSabonGariFenceAuditOverlay(
  segments: readonly CompoundFenceSegment[],
  houses: readonly GeneratedHouse[],
  network: RoadNetwork
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'Sabon Gari fence audit overlay';
  const CELL = 25;
  const roadGrid = new Map<string, RoadNetwork['edges'][number][]>();
  for (const edge of network.edges) {
    const inflate = edge.halfWidth + 4;
    const minX = Math.min(edge.ax, edge.bx) - inflate;
    const maxX = Math.max(edge.ax, edge.bx) + inflate;
    const minZ = Math.min(edge.az, edge.bz) - inflate;
    const maxZ = Math.max(edge.az, edge.bz) + inflate;
    for (let cx = Math.floor(minX / CELL); cx <= Math.floor(maxX / CELL); cx += 1) {
      for (let cz = Math.floor(minZ / CELL); cz <= Math.floor(maxZ / CELL); cz += 1) {
        const key = `${cx}:${cz}`;
        const cell = roadGrid.get(key) ?? [];
        cell.push(edge);
        roadGrid.set(key, cell);
      }
    }
  }
  const clearanceAt = (x: number, z: number): number => {
    let best = Infinity;
    for (const edge of roadGrid.get(`${Math.floor(x / CELL)}:${Math.floor(z / CELL)}`) ?? []) {
      const dx = edge.bx - edge.ax;
      const dz = edge.bz - edge.az;
      const lenSq = dx * dx + dz * dz || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - edge.ax) * dx + (z - edge.az) * dz) / lenSq));
      best = Math.min(best, Math.hypot(x - (edge.ax + dx * t), z - (edge.az + dz * t)) - edge.halfWidth);
    }
    return best;
  };
  const positions: number[] = [];
  const colors: number[] = [];
  const pushLine = (x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, g: number, b: number): void => {
    positions.push(x1, y1, z1, x2, y2, z2);
    colors.push(r, g, b, r, g, b);
  };
  for (const segment of segments) {
    const length = Math.hypot(segment.x2 - segment.x1, segment.z2 - segment.z1);
    let minClearance = Infinity;
    const steps = Math.max(2, Math.ceil(length / 2) + 1);
    for (let i = 0; i < steps; i += 1) {
      const t = i / (steps - 1);
      minClearance = Math.min(minClearance,
        clearanceAt(segment.x1 + (segment.x2 - segment.x1) * t, segment.z1 + (segment.z2 - segment.z1) * t));
    }
    const y = segment.built ? 1.5 : 2.6;
    if (!segment.built) pushLine(segment.x1, y, segment.z1, segment.x2, y, segment.z2, 1, 0.45, 0);
    else if (segment.shrunk) pushLine(segment.x1, y, segment.z1, segment.x2, y, segment.z2, 1, 0.85, 0);
    else if (minClearance < 0) pushLine(segment.x1, y, segment.z1, segment.x2, y, segment.z2, 1, 0.1, 0.1);
    else if (minClearance < 0.8) pushLine(segment.x1, y, segment.z1, segment.x2, y, segment.z2, 1, 0.65, 0);
    else pushLine(segment.x1, y, segment.z1, segment.x2, y, segment.z2, 0.1, 1, 0.35);
  }
  // Magenta outlines where house bounding boxes overlap (candidate pairs).
  const HOUSE_CELL = 40;
  const houseGrid = new Map<string, number[]>();
  const boxes = houses.map((house) => ({
    minX: Math.min(...house.ring.map((p) => p.x)), maxX: Math.max(...house.ring.map((p) => p.x)),
    minZ: Math.min(...house.ring.map((p) => p.z)), maxZ: Math.max(...house.ring.map((p) => p.z))
  }));
  boxes.forEach((box, index) => {
    for (let cx = Math.floor(box.minX / HOUSE_CELL); cx <= Math.floor(box.maxX / HOUSE_CELL); cx += 1) {
      for (let cz = Math.floor(box.minZ / HOUSE_CELL); cz <= Math.floor(box.maxZ / HOUSE_CELL); cz += 1) {
        const key = `${cx}:${cz}`;
        const cell = houseGrid.get(key) ?? [];
        cell.push(index);
        houseGrid.set(key, cell);
      }
    }
  });
  const flagged = new Set<number>();
  for (let i = 0; i < houses.length; i += 1) {
    const a = boxes[i];
    const seen = new Set<number>();
    for (let cx = Math.floor(a.minX / HOUSE_CELL); cx <= Math.floor(a.maxX / HOUSE_CELL); cx += 1) {
      for (let cz = Math.floor(a.minZ / HOUSE_CELL); cz <= Math.floor(a.maxZ / HOUSE_CELL); cz += 1) {
        for (const j of houseGrid.get(`${cx}:${cz}`) ?? []) {
          if (j <= i || seen.has(j)) continue;
          seen.add(j);
          const b = boxes[j];
          if (a.minX <= b.maxX && a.maxX >= b.minX && a.minZ <= b.maxZ && a.maxZ >= b.minZ) {
            flagged.add(i);
            flagged.add(j);
          }
        }
      }
    }
  }
  for (const index of flagged) {
    const ring = houses[index].ring;
    for (let i = 0; i < ring.length; i += 1) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      pushLine(p.x, 3.2, p.z, q.x, 3.2, q.z, 1, 0.15, 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
    vertexColors: true, transparent: true, opacity: 0.95, depthTest: false, fog: false
  }));
  lines.renderOrder = 999;
  lines.frustumCulled = false;
  group.add(lines);
  return group;
}

/**
 * Street lights along every carriageway: a pole on the pavement with an arm
 * reaching over the road, spaced ~38 m alternating sides, kept clear of
 * junctions and of each other (19 m dedupe cells). Tile-bucketed instanced
 * meshes with real bounding spheres, like the compound trees. Poles carry
 * small colliders that match the visible pole exactly.
 */
function buildStreetLights(
  network: RoadNetwork,
  colliders: Collider[]
): { group: THREE.Group; headMaterial: THREE.MeshStandardMaterial; pools: THREE.InstancedMesh | null; glows: THREE.Points | null; heads: THREE.Vector3[] } {
  const group = new THREE.Group();
  group.name = 'street lights';
  const JUNCTION_CELL = 24;
  const junctionGrid = new Map<string, { x: number; z: number }[]>();
  for (const junction of network.junctions) {
    const key = `${Math.floor(junction.x / JUNCTION_CELL)}:${Math.floor(junction.z / JUNCTION_CELL)}`;
    const cell = junctionGrid.get(key) ?? [];
    cell.push(junction);
    junctionGrid.set(key, cell);
  }
  const nearJunction = (x: number, z: number, radius: number): boolean => {
    for (let cx = Math.floor((x - radius) / JUNCTION_CELL); cx <= Math.floor((x + radius) / JUNCTION_CELL); cx += 1) {
      for (let cz = Math.floor((z - radius) / JUNCTION_CELL); cz <= Math.floor((z + radius) / JUNCTION_CELL); cz += 1) {
        for (const junction of junctionGrid.get(`${cx}:${cz}`) ?? []) {
          if (Math.hypot(x - junction.x, z - junction.z) < radius) return true;
        }
      }
    }
    return false;
  };
  // All-roads clearance guard: an offset from one carriageway can land on a
  // parallel twin (Airport Road pair) or a repaired overlapping edge, so a
  // pole is only placed when it clears EVERY carriageway by >= 0.6 m.
  const CLEARANCE_CELL = 25;
  const roadGrid = new Map<string, RoadNetwork['edges'][number][]>();
  for (const edge of network.edges) {
    const inflate = edge.halfWidth + 6;
    const minX = Math.min(edge.ax, edge.bx) - inflate;
    const maxX = Math.max(edge.ax, edge.bx) + inflate;
    const minZ = Math.min(edge.az, edge.bz) - inflate;
    const maxZ = Math.max(edge.az, edge.bz) + inflate;
    for (let cx = Math.floor(minX / CLEARANCE_CELL); cx <= Math.floor(maxX / CLEARANCE_CELL); cx += 1) {
      for (let cz = Math.floor(minZ / CLEARANCE_CELL); cz <= Math.floor(maxZ / CLEARANCE_CELL); cz += 1) {
        const key = `${cx}:${cz}`;
        const cell = roadGrid.get(key) ?? [];
        cell.push(edge);
        roadGrid.set(key, cell);
      }
    }
  }
  const roadClearanceAt = (x: number, z: number): number => {
    const cell = roadGrid.get(`${Math.floor(x / CLEARANCE_CELL)}:${Math.floor(z / CLEARANCE_CELL)}`) ?? [];
    let best = Infinity;
    for (const edge of cell) {
      const dx = edge.bx - edge.ax;
      const dz = edge.bz - edge.az;
      const lenSq = dx * dx + dz * dz || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - edge.ax) * dx + (z - edge.az) * dz) / lenSq));
      best = Math.min(best, Math.hypot(x - (edge.ax + dx * t), z - (edge.az + dz * t)) - edge.halfWidth);
    }
    return best;
  };
  // Some lamps are dead (typical Nigerian street: stretches of working
  // lights, stretches gone dark). Deterministic position hash so the same
  // lamps are broken on every load; broken lamps get a dark head, no pool,
  // no glow halo and no point light.
  const lampHash01 = (x: number, z: number): number => {
    const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
    return s - Math.floor(s);
  };
  const placements: { x: number; z: number; yaw: number; working: boolean }[] = [];
  const occupied = new Set<string>();
  network.edges.forEach((edge, edgeIndex) => {
    const dx = edge.bx - edge.ax;
    const dz = edge.bz - edge.az;
    const length = Math.hypot(dx, dz);
    if (length < 20) return;
    const dirX = dx / length;
    const dirZ = dz / length;
    const normalX = dz / length;
    const normalZ = -dx / length;
    const offset = edge.halfWidth + pavementWidthFor(edge.halfWidth) * 0.55 + 0.3;
    let stepIndex = 0;
    for (let s = 20; s < length - 8; s += 38, stepIndex += 1) {
      const side = (stepIndex + edgeIndex) % 2 === 0 ? 1 : -1;
      const x = edge.ax + dirX * s + normalX * side * offset;
      const z = edge.az + dirZ * s + normalZ * side * offset;
      if (nearJunction(x, z, edge.halfWidth + 7)) continue;
      if (roadClearanceAt(x, z) < 0.6) continue;
      const cellKey = `${Math.floor(x / 19)}:${Math.floor(z / 19)}`;
      if (occupied.has(cellKey)) continue;
      occupied.add(cellKey);
      // Local +Z (arm direction) points back over the carriageway.
      const yaw = Math.atan2(-normalX * side, -normalZ * side);
      placements.push({ x, z, yaw, working: lampHash01(x, z) >= 0.25 });
      colliders.push({
        minX: x - 0.17, maxX: x + 0.17,
        minZ: z - 0.17, maxZ: z + 0.17,
        minY: 0, maxY: 5.4
      });
    }
  });
  const LAMP_TILE = 256;
  const tiles = new Map<string, typeof placements>();
  for (const lamp of placements) {
    const key = `${Math.floor(lamp.x / LAMP_TILE)}:${Math.floor(lamp.z / LAMP_TILE)}`;
    const list = tiles.get(key) ?? [];
    list.push(lamp);
    tiles.set(key, list);
  }
  const poleParts: THREE.BufferGeometry[] = [];
  const poleGeo = new THREE.CylinderGeometry(0.09, 0.13, 5.4, 6);
  poleGeo.translate(0, 2.7, 0);
  poleParts.push(poleGeo);
  const armGeo = new THREE.BoxGeometry(0.09, 0.09, 2.5);
  armGeo.translate(0, 5.25, 1.15);
  poleParts.push(armGeo);
  const poleMerged = mergeGeometries(poleParts, false);
  for (const part of poleParts) part.dispose();
  const headGeo = new THREE.BoxGeometry(0.34, 0.13, 0.75);
  headGeo.translate(0, 5.18, 2.35);
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x2f3338, roughness: 0.6, metalness: 0.5 });
  const headMat = new THREE.MeshStandardMaterial({
    color: 0xf5e9c8, roughness: 0.4, emissive: 0xffc26b, emissiveIntensity: 0.35, fog: false
  });
  // Dead lamps: dirty dark lens, never glows (the typical-Nigerian touch).
  const brokenHeadMat = new THREE.MeshStandardMaterial({
    color: 0x4a4d45, roughness: 0.9, metalness: 0.1
  });
  const workingPlacements = placements.filter((lamp) => lamp.working);
  const dummy = new THREE.Object3D();
  for (const list of tiles.values()) {
    const workingList = list.filter((lamp) => lamp.working);
    const brokenList = list.filter((lamp) => !lamp.working);
    const poleMesh = new THREE.InstancedMesh(poleMerged ?? poleGeo, poleMat, list.length);
    const headMesh = new THREE.InstancedMesh(headGeo, headMat, Math.max(1, workingList.length));
    poleMesh.name = 'street light poles';
    headMesh.name = 'street light heads';
    let cx = 0;
    let cz = 0;
    for (const lamp of list) { cx += lamp.x; cz += lamp.z; }
    cx /= list.length;
    cz /= list.length;
    let radius = 0;
    list.forEach((lamp, i) => {
      dummy.position.set(lamp.x, 0, lamp.z);
      dummy.rotation.set(0, lamp.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poleMesh.setMatrixAt(i, dummy.matrix);
      if (lamp.working) headMesh.setMatrixAt(workingList.indexOf(lamp), dummy.matrix);
      radius = Math.max(radius, Math.hypot(lamp.x - cx, lamp.z - cz));
    });
    const sphere = new THREE.Sphere(new THREE.Vector3(cx, 3, cz), radius + 5);
    poleMesh.boundingSphere = sphere;
    headMesh.boundingSphere = sphere;
    poleMesh.frustumCulled = true;
    headMesh.frustumCulled = true;
    poleMesh.castShadow = true;
    group.add(poleMesh);
    if (workingList.length) group.add(headMesh);
    if (brokenList.length) {
      const brokenMesh = new THREE.InstancedMesh(headGeo, brokenHeadMat, brokenList.length);
      brokenMesh.name = 'street light heads (broken)';
      brokenList.forEach((lamp, i) => {
        dummy.position.set(lamp.x, 0, lamp.z);
        dummy.rotation.set(0, lamp.yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        brokenMesh.setMatrixAt(i, dummy.matrix);
      });
      brokenMesh.boundingSphere = sphere;
      brokenMesh.frustumCulled = true;
      group.add(brokenMesh);
    }
  }
  // Fake light pools under every lamp head (one instanced draw, night only):
  // a soft additive disc where the arm reaches over the carriageway. Real
  // point lights per lamp would blow the lighting budget at city scale.
  let pools: THREE.InstancedMesh | null = null;
  let glows: THREE.Points | null = null;
  if (placements.length) {
    const poolTexture = makeCanvasTexture(128, 128, (ctx) => {
      const gradient = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
      gradient.addColorStop(0, 'rgba(255,255,255,1)');
      gradient.addColorStop(0.45, 'rgba(255,255,255,0.42)');
      gradient.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 128, 128);
    });
    const poolGeo = new THREE.CircleGeometry(5.2, 20);
    poolGeo.rotateX(-Math.PI / 2);
    const poolMat = new THREE.MeshBasicMaterial({
      map: poolTexture ?? undefined,
      color: 0xffc978,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false
    });
    poolMat.color.multiplyScalar(2.4);
    pools = new THREE.InstancedMesh(poolGeo, poolMat, workingPlacements.length);
    pools.name = 'street light pools';
    workingPlacements.forEach((lamp, i) => {
      dummy.position.set(
        lamp.x + Math.sin(lamp.yaw) * 2.35,
        0.1,
        lamp.z + Math.cos(lamp.yaw) * 2.35
      );
      dummy.rotation.set(0, lamp.yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      pools!.setMatrixAt(i, dummy.matrix);
    });
    pools.instanceMatrix.needsUpdate = true;
    pools.frustumCulled = false;
    pools.renderOrder = 3;
    pools.visible = false;
    group.add(pools);
    // Glow halo at every WORKING lamp head: one Points draw for the city.
    const glowPositions = new Float32Array(workingPlacements.length * 3);
    workingPlacements.forEach((lamp, i) => {
      glowPositions[i * 3] = lamp.x + Math.sin(lamp.yaw) * 2.35;
      glowPositions[i * 3 + 1] = 5.18;
      glowPositions[i * 3 + 2] = lamp.z + Math.cos(lamp.yaw) * 2.35;
    });
    const glowGeo = new THREE.BufferGeometry();
    glowGeo.setAttribute('position', new THREE.BufferAttribute(glowPositions, 3));
    const glowMat = new THREE.PointsMaterial({
      size: 5.2,
      map: poolTexture ?? undefined,
      color: new THREE.Color(0xffc978).multiplyScalar(2.6),
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
      fog: false
    });
    glows = new THREE.Points(glowGeo, glowMat);
    glows.name = 'street light glows';
    glows.frustumCulled = false;
    glows.renderOrder = 4;
    glows.visible = false;
    group.add(glows);
  }
  const heads = workingPlacements.map((lamp) => new THREE.Vector3(
    lamp.x + Math.sin(lamp.yaw) * 2.35,
    5.18,
    lamp.z + Math.cos(lamp.yaw) * 2.35
  ));
  return { group, headMaterial: headMat, pools, glows, heads };
}

function buildHouseNumberPlates(houses: readonly GeneratedHouse[]): THREE.Mesh | null {
  const COLS = 32;
  const ROWS = 16;
  const texture = makeCanvasTexture(2048, 1024, (ctx) => {
    ctx.fillStyle = '#17352a';
    ctx.fillRect(0, 0, 2048, 1024);
    ctx.font = 'bold 36px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let n = 1; n <= COLS * ROWS; n += 1) {
      const col = (n - 1) % COLS;
      const row = Math.floor((n - 1) / COLS);
      const x = col * 64;
      const y = row * 64;
      ctx.strokeStyle = '#e8e0c8';
      ctx.lineWidth = 3;
      ctx.strokeRect(x + 3, y + 3, 58, 58);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(String(n), x + 32, y + 36);
    }
  });
  if (!texture) return null;

  const geometries: THREE.BufferGeometry[] = [];
  const dummy = new THREE.Object3D();
  for (const house of houses) {
    const ring = house.ring;
    const centerX = ring.reduce((sum, point) => sum + point.x, 0) / ring.length;
    const centerZ = ring.reduce((sum, point) => sum + point.z, 0) / ring.length;
    let bestEdge: { midX: number; midZ: number; tx: number; tz: number; length: number } | null = null;
    let bestDot = -Infinity;
    for (let i = 0; i < ring.length; i += 1) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const midX = (a.x + b.x) / 2;
      const midZ = (a.z + b.z) / 2;
      const outX = midX - centerX;
      const outZ = midZ - centerZ;
      const outLength = Math.hypot(outX, outZ) || 1;
      const dot = (outX / outLength) * house.facing.x + (outZ / outLength) * house.facing.z;
      if (dot > bestDot) {
        bestDot = dot;
        const edgeLength = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        bestEdge = {
          midX, midZ,
          tx: (b.x - a.x) / edgeLength,
          tz: (b.z - a.z) / edgeLength,
          length: edgeLength
        };
      }
    }
    if (!bestEdge) continue;
    const along = -(bestEdge.length / 2 - 0.85);
    const plateX = bestEdge.midX + house.facing.x * 0.08 + bestEdge.tx * along;
    const plateZ = bestEdge.midZ + house.facing.z * 0.08 + bestEdge.tz * along;
    const geometry = new THREE.PlaneGeometry(0.72, 0.5);
    const uv = geometry.getAttribute('uv');
    const cell = (house.number - 1) % (COLS * ROWS);
    const col = cell % COLS;
    const row = Math.floor(cell / COLS);
    for (let i = 0; i < uv.count; i += 1) {
      uv.setXY(i, (col + uv.getX(i)) / COLS, 1 - (row + 1) / ROWS + uv.getY(i) / ROWS);
    }
    dummy.position.set(plateX, 1.9, plateZ);
    dummy.lookAt(plateX + house.facing.x, 1.9, plateZ + house.facing.z);
    dummy.updateMatrix();
    geometry.applyMatrix4(dummy.matrix);
    geometries.push(geometry);
  }
  if (!geometries.length) return null;
  const merged = mergeGeometries(geometries, false);
  for (const geometry of geometries) geometry.dispose();
  if (!merged) return null;
  const mesh = new THREE.Mesh(
    merged,
    new THREE.MeshStandardMaterial({ map: texture, roughness: 0.85 })
  );
  mesh.name = 'house number plates';
  return mesh;
}

export function createSabonGariCity(): City {
  const network = createSabonGariRoadNetwork();
  const group = new THREE.Group();
  const colliders: Collider[] = [];
  const buildings: Collider[] = [];
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(
      SABON_GARI_MAP.bounds.maxX - SABON_GARI_MAP.bounds.minX,
      SABON_GARI_MAP.bounds.maxZ - SABON_GARI_MAP.bounds.minZ
    ),
    new THREE.MeshStandardMaterial({ color: 0x827d6d, roughness: 1 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(
    (SABON_GARI_MAP.bounds.minX + SABON_GARI_MAP.bounds.maxX) / 2,
    -0.02,
    (SABON_GARI_MAP.bounds.minZ + SABON_GARI_MAP.bounds.maxZ) / 2
  );
  ground.receiveShadow = true;
  group.add(ground);

  const roadMaterial = new THREE.MeshStandardMaterial({
    color: 0x414347,
    roughness: 0.92,
    side: THREE.DoubleSide
  });
  const roadMesh = new THREE.Mesh(makeRoadSurface(network), roadMaterial);
  roadMesh.receiveShadow = true;
  group.add(roadMesh);
  const junctionGeometry = makeJunctionSurface(network);
  if (junctionGeometry) {
    const junctionMesh = new THREE.Mesh(junctionGeometry, roadMaterial);
    junctionMesh.name = 'Sabon Gari road junctions';
    group.add(junctionMesh);
  }
  const bendGeometry = makeBendSurface(network);
  if (bendGeometry) {
    const bendMesh = new THREE.Mesh(bendGeometry, roadMaterial);
    bendMesh.name = 'Sabon Gari road bends';
    bendMesh.receiveShadow = true;
    group.add(bendMesh);
  }
  const roadFurniture = makeRoadFurniture(network);
  if (roadFurniture.pavements) {
    const pavementMesh = new THREE.Mesh(
      roadFurniture.pavements,
      new THREE.MeshStandardMaterial({ color: 0xb5ad9c, roughness: 1, side: THREE.DoubleSide })
    );
    pavementMesh.name = 'Sabon Gari road pavements';
    pavementMesh.receiveShadow = true;
    group.add(pavementMesh);
  }
  if (roadFurniture.markings) {
    const markingMesh = new THREE.Mesh(
      roadFurniture.markings,
      new THREE.MeshStandardMaterial({ color: 0xf5f5f0, roughness: 0.85, side: THREE.DoubleSide })
    );
    markingMesh.name = 'Sabon Gari road markings';
    markingMesh.receiveShadow = true;
    group.add(markingMesh);
  }
  const generatedHouses = generateSabonGariHouses(network);
  const buildingBounds = generatedHouses.map(({ ring }) => ({
    minX: Math.min(...ring.map((point) => point.x)),
    maxX: Math.max(...ring.map((point) => point.x)),
    minZ: Math.min(...ring.map((point) => point.z)),
    maxZ: Math.max(...ring.map((point) => point.z))
  }));
  // Spatial grid over road edges so the factory's per-facade road queries
  // stay local (the expanded tile has ~6,700 edges). Expanding-radius search
  // is exact: once the best edge is closer than the search radius, no edge
  // outside the searched box can beat it.
  const ROAD_CELL = 50;
  const roadGrid = new Map<string, number[]>();
  network.edges.forEach((edge, index) => {
    const minX = Math.min(edge.ax, edge.bx);
    const maxX = Math.max(edge.ax, edge.bx);
    const minZ = Math.min(edge.az, edge.bz);
    const maxZ = Math.max(edge.az, edge.bz);
    for (let cx = Math.floor(minX / ROAD_CELL); cx <= Math.floor(maxX / ROAD_CELL); cx += 1) {
      for (let cz = Math.floor(minZ / ROAD_CELL); cz <= Math.floor(maxZ / ROAD_CELL); cz += 1) {
        const key = `${cx}:${cz}`;
        const cell = roadGrid.get(key) ?? [];
        cell.push(index);
        roadGrid.set(key, cell);
      }
    }
  });
  const nearestRoadFast = (x: number, z: number): { distance: number; halfWidth: number } => {
    for (let radius = 60; radius <= 5120; radius *= 2) {
      let bestDistance = Infinity;
      let bestHalfWidth = 0;
      const seen = new Set<number>();
      for (let cx = Math.floor((x - radius) / ROAD_CELL); cx <= Math.floor((x + radius) / ROAD_CELL); cx += 1) {
        for (let cz = Math.floor((z - radius) / ROAD_CELL); cz <= Math.floor((z + radius) / ROAD_CELL); cz += 1) {
          for (const index of roadGrid.get(`${cx}:${cz}`) ?? []) {
            if (seen.has(index)) continue;
            seen.add(index);
            const edge = network.edges[index];
            const distance = pointToSegmentDistance(x, z, edge.ax, edge.az, edge.bx, edge.bz);
            if (distance < bestDistance) {
              bestDistance = distance;
              bestHalfWidth = edge.halfWidth;
            }
          }
        }
      }
      if (bestDistance < radius) return { distance: bestDistance, halfWidth: bestHalfWidth };
    }
    const road = nearestRoadPoint(network, x, z);
    return { distance: road.distance, halfWidth: road.edge.halfWidth };
  };
  // One factory per 256 m tile: instanced detail meshes get real bounding
  // spheres and frustum culling drops off-screen tiles entirely (the city
  // is ~6.9M triangles; uncullable, every frame paid for all of it).
  const FACTORY_TILE = 256;
  const factoryOpts = {
    roadAt: (x: number, z: number) => {
      const road = nearestRoadFast(x, z);
      return { distance: road.distance, major: road.halfWidth >= 11 };
    }
  };
  const tileFactories = new Map<string, NigerianBuildingFactory>();
  for (const building of generatedHouses) {
    const centroidX = building.ring.reduce((sum, p) => sum + p.x, 0) / building.ring.length;
    const centroidZ = building.ring.reduce((sum, p) => sum + p.z, 0) / building.ring.length;
    const tileKey = `${Math.floor(centroidX / FACTORY_TILE)}:${Math.floor(centroidZ / FACTORY_TILE)}`;
    let buildingFactory = tileFactories.get(tileKey);
    if (!buildingFactory) {
      buildingFactory = new NigerianBuildingFactory(factoryOpts);
      tileFactories.set(tileKey, buildingFactory);
    }
    const generated = buildingFactory.add({
      id: building.id,
      ring: [...building.ring],
      frontNormal: { ...building.facing },
      storeys: building.storeys
    });
    if (!generated) continue;
    const bounds = {
      minX: generated.minX,
      maxX: generated.maxX,
      minZ: generated.minZ,
      maxZ: generated.maxZ
    };
    buildings.push(bounds);
    // True oriented footprint (rotated houses): AABB remains only as the
    // spatial-grid envelope; collision uses the OBB so diagonal streets
    // don't get invisible corner blockers from the AABB triangles.
    const ring = building.ring;
    const axisXLen = Math.hypot(ring[1].x - ring[0].x, ring[1].z - ring[0].z) || 1;
    const axisZLen = ring.length > 3 ? Math.hypot(ring[3].x - ring[0].x, ring[3].z - ring[0].z) : axisXLen;
    const obb = {
      cx: ring.reduce((sum, p) => sum + p.x, 0) / ring.length,
      cz: ring.reduce((sum, p) => sum + p.z, 0) / ring.length,
      hx: axisXLen / 2 + 0.35,
      hz: axisZLen / 2 + 0.35,
      ux: (ring[1].x - ring[0].x) / axisXLen,
      uz: (ring[1].z - ring[0].z) / axisXLen
    };
    colliders.push({ ...bounds, minY: 0, maxY: generated.height, obb });
  }
  for (const tileFactory of tileFactories.values()) group.add(tileFactory.finish());

  const sites = makeSites();
  const hotelLayers: { siteId: string; kind: string; label: string; bounds: typeof buildings[number]; colliders: Collider[] }[] = [];
  for (const site of sites) {
    if (site.kind !== 'hotel' && site.id !== 'coolio-resto-lounge') continue;
    const hotel = buildHotelExterior(site);
    group.add(hotel.group);
    buildings.push(hotel.bounds);
    colliders.push(...hotel.colliders);
    hotelLayers.push({ siteId: site.id, kind: site.kind, label: site.label, bounds: hotel.bounds, colliders: hotel.colliders });
  }
  // Phase 0b audit: other building-like layers (hotels/Coolio footprints).
  group.userData.sabonGariHotelLayers = hotelLayers;
  group.userData.sabonGariSites = sites;
  group.add(buildStreetSigns(network, generatedHouses).group);
  const numberPlates = buildHouseNumberPlates(generatedHouses);
  if (numberPlates) group.add(numberPlates);
  // Hotel footprint polygons are fence keep-outs (Phase 1): no fence span
  // may be built through a rendered hotel/Coolio building.
  const hotelKeepOutPolys: { x: number; z: number }[][] = [];
  for (const layer of hotelLayers) {
    for (const c of layer.colliders) {
      if ((c.maxY ?? 0) <= 4) continue;
      if (c.obb) {
        const { cx, cz, hx, hz, ux, uz } = c.obb;
        const px = -uz; const pz = ux;
        hotelKeepOutPolys.push([
          { x: cx - ux * hx - px * hz, z: cz - uz * hx - pz * hz },
          { x: cx + ux * hx - px * hz, z: cz + uz * hx - pz * hz },
          { x: cx + ux * hx + px * hz, z: cz + uz * hx + pz * hz },
          { x: cx - ux * hx + px * hz, z: cz - uz * hx + pz * hz }
        ]);
      } else {
        hotelKeepOutPolys.push([
          { x: c.minX, z: c.minZ }, { x: c.maxX, z: c.minZ },
          { x: c.maxX, z: c.maxZ }, { x: c.minX, z: c.maxZ }
        ]);
      }
    }
  }
  const compounds = buildCompoundWalls(generatedHouses, colliders, network, hotelKeepOutPolys);
  group.add(compounds.group);
  // Audit instrumentation (Phase 0): recorded fence segments + houses for
  // scripts/audit-houses-fences.mjs and the ?audit-fences overlay in Game.ts.
  group.userData.sabonGariFenceSegments = compounds.segments;
  group.userData.sabonGariHouses = generatedHouses;
  group.userData.sabonGariNetwork = network;
  // Phase 1 land-use layer: per-house lot polygons (frontage + spine corners)
  // for Phase 2 hotel compounds and Phase 3 vacant-land/vegetation work.
  group.userData.sabonGariLots = compounds.lots;
  // Front doors recorded by the building factory while it placed the
  // entrance doors — the interior system enters through exactly these.
  const entrances = [...tileFactories.values()].flatMap((factory) => factory.entrances);
  const streetLights = buildStreetLights(network, colliders);
  group.add(streetLights.group);
  // Real point lights for the nearest lamps (a small pool reassigned as the
  // player moves) so street lights genuinely illuminate the road, walls
  // and characters around you — the emissive heads/pools alone only fake it.
  const lampLights: THREE.PointLight[] = [];
  for (let i = 0; i < 12; i += 1) {
    const light = new THREE.PointLight(0xffb45c, 450, 52, 1.5);
    light.visible = false;
    group.add(light);
    lampLights.push(light);
  }
  let lampLightsOn = false;
  let lampRetargetTimer = 0;
  const lampFocus = new THREE.Vector3(1e9, 0, 1e9);
  const updateLampLights = (dt: number, focus: THREE.Vector3): void => {
    if (!lampLightsOn) return;
    lampRetargetTimer -= dt;
    if (lampRetargetTimer > 0 && lampFocus.distanceToSquared(focus) < 100) return;
    lampRetargetTimer = 0.25;
    lampFocus.copy(focus);
    const nearest = streetLights.heads
      .map((head) => ({ head, d: head.distanceToSquared(focus) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, lampLights.length);
    lampLights.forEach((light, i) => {
      const spot = nearest[i];
      if (!spot) {
        light.visible = false;
        return;
      }
      light.position.copy(spot.head);
      light.position.y -= 0.25;
      light.visible = true;
    });
  };
  // Illuminated sign materials (Cacid gold letters + pink neon, Coolio
  // fascia letters): unlit basic materials whose colour we overdrive at
  // night so the names shine like LEDs.
  const signMaterials: THREE.MeshBasicMaterial[] = [];
  {
    const seen = new Set<THREE.Material>();
    group.traverse((object) => {
      if (object.name !== 'cacid-sign' && object.name !== 'cacid-neon-sign' && object.name !== 'coolio-sign') return;
      const mesh = object as THREE.Mesh;
      const material = mesh.material as THREE.MeshBasicMaterial;
      if (!material || seen.has(material)) return;
      seen.add(material);
      signMaterials.push(material);
    });
  }
  // Window materials that glow at night (factory windows + hotel windows):
  // pre-bind the emissive map now so toggling is intensity-only.
  const nightWindowMaterials: Array<THREE.MeshLambertMaterial | THREE.MeshStandardMaterial> = [];
  {
    const hotelTex = hotelWindowTexture();
    const seen = new Set<THREE.Material>();
    group.traverse((object) => {
      const meshObject = object as THREE.Mesh;
      if (!meshObject.isMesh) return;
      const material = meshObject.material as THREE.MeshLambertMaterial | THREE.MeshStandardMaterial;
      if (!material || Array.isArray(material) || seen.has(material)) return;
      const isFactoryWindow = meshObject.name === 'windows';
      const map = (material as THREE.MeshStandardMaterial).map;
      if (!isFactoryWindow && map !== hotelTex) return;
      if (!('emissive' in material)) return;
      seen.add(material);
      material.emissiveMap = map ?? null;
      material.emissive.setHex(0xffb45c);
      material.emissiveIntensity = 0;
      nightWindowMaterials.push(material);
    });
  }
  const bounds = SABON_GARI_MAP.bounds;
  const districts = [{
    name: 'SABON GARI',
    x: (bounds.minX + bounds.maxX) / 2,
    z: (bounds.minZ + bounds.maxZ) / 2,
    radius: Math.hypot(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ) / 2
  }];
  const noWater = (): null => null;
  return {
    worldType: 'sabon-gari',
    entrances,
    group,
    colliders,
    buildings,
    roadHalfWidth: 4.5,
    sidewalkTop: 0,
    minZ: bounds.minZ,
    maxZ: bounds.maxZ,
    worldMinX: bounds.minX,
    worldMaxX: bounds.maxX,
    worldMinZ: bounds.minZ,
    worldMaxZ: bounds.maxZ,
    landmarks: [],
    sites,
    properties: [],
    propertySigns: {},
    scenicRoads: [],
    roadNetwork: network,
    validateRoadNetwork: () => validateRoadNetwork(network),
    districts,
    atms: [],
    posStands: [],
    transitStops: [],
    railStations: [],
    parkingSpaces: makeParkingSpaces(network, buildingBounds),
    crossZs: [],
    sideRoads: [],
    checkpoints: [],
    footballFields: [],
    river: {
      minX: bounds.minX,
      maxX: bounds.minX,
      minZ: bounds.minZ,
      maxZ: bounds.maxZ,
      surfaceY: -10
    },
    waterAt: noWater,
    update: (dt, focus) => {
      compounds.updateGates(dt, focus);
      if (focus) updateLampLights(dt, focus);
    },
    setNightMode: (enabled: boolean) => {
      lampLightsOn = enabled;
      lampRetargetTimer = 0;
      for (const light of lampLights) light.visible = enabled;
      streetLights.headMaterial.emissiveIntensity = enabled ? 14 : 0.35;
      if (streetLights.pools) streetLights.pools.visible = enabled;
      if (streetLights.glows) streetLights.glows.visible = enabled;
      if (compounds.bulbs) compounds.bulbs.visible = enabled;
      for (const material of signMaterials) material.color.setScalar(enabled ? 2.4 : 1);
      for (const material of nightWindowMaterials) {
        material.emissiveIntensity = enabled ? 0.9 : 0;
      }
    },
    isRoad: (x, z) => isRoadOnNetwork(network, x, z),
    groundHeightAt: () => 0,
    roadSurfaceAt: (x, z) => ({
      height: networkEdgeAt(network, x, z) ? 0.08 : 0,
      layer: 'ground',
      onDeck: false
    }),
    deckHeightAt: () => 0,
    districtAt: (x, z) =>
      x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ
        ? 'SABON GARI'
        : 'KANO'
  };
}
