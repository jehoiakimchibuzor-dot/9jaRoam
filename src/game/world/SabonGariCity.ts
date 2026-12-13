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
import { NigerianBuildingFactory, storeysFor } from './NigerianBuildingFactory.ts';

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
  let best = Infinity;
  for (let i = 0; i < ring.length; i += 1) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    for (const edge of network.edges) {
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
 * Street layout, rebuilt from the road centrelines (owner spec):
 * along every street there are two parallel rows of houses back-to-back.
 * The front row fronts the carriageway; directly behind each front house,
 * backs separated by a clear gap, stands its matching back-row twin,
 * rotated 180Â° to face away from the front street. Every house keeps
 * ROAD_CLEARANCE_METRES off the tarmac and HOUSE_GAP_METRES clear of every
 * neighbour â€” plots that cannot satisfy both rules are skipped, never squeezed.
 */
export interface GeneratedHouse {
  readonly id: string;
  readonly ring: { readonly x: number; readonly z: number }[];
  /** True for the row facing the street; false for the back-to-back twin behind it. */
  readonly frontRow: boolean;
  /** Outward direction the entrance facade faces (front row: toward the street; back row: opposite). */
  readonly facing: { readonly x: number; readonly z: number };
  readonly storeys: number;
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
  const sitePoints = makeSites().map((site) => ({ x: site.x, z: site.z }));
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
  const grid = new Map<string, GeneratedHouse[]>();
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
      site.x > b.minX - 6 && site.x < b.maxX + 6 && site.z > b.minZ - 6 && site.z < b.maxZ + 6)) return false;
    const grow = Math.hypot(b.maxX - b.minX, b.maxZ - b.minZ) * 0.3 + 18;
    const candidates = network.edges.filter((edge) =>
      Math.min(edge.ax, edge.bx) <= b.maxX + grow
      && Math.max(edge.ax, edge.bx) >= b.minX - grow
      && Math.min(edge.az, edge.bz) <= b.maxZ + grow
      && Math.max(edge.az, edge.bz) >= b.minZ - grow);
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
      let cursor = 14;
      let plotIndex = 0;
      while (true) {
        const seedId = `${line.id}:${sideSign > 0 ? 'a' : 'b'}:${plotIndex}`;
        const rnd = seededRandom(seedId);
        const width = 8 + rnd() * 6;
        const sideGap = 1.6 + rnd() * 1.6;
        const baseDepth = 7 + rnd() * 3;
        const centerAlong = cursor + width / 2;
        if (centerAlong + width / 2 > total - 14) break;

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
        const storeys = storeysFor(seedId, width * baseDepth);

        for (const depthScale of DEPTH_SCALES) {
          const depth = baseDepth * depthScale;
          const frontOffset = line.halfWidth + ROAD_CLEARANCE_METRES + depth / 2;
          const backOffset = frontOffset + depth + HOUSE_GAP_METRES;
          const frontRing = rectRing(roadX + nx * frontOffset, roadZ + nz * frontOffset, tx, tz, nx, nz, width, depth);
          const backRing = rectRing(roadX + nx * backOffset, roadZ + nz * backOffset, tx, tz, nx, nz, width, depth);
          if (!acceptable(frontRing) || !acceptable(backRing)) continue;
          insert({
            id: `${seedId}:front`,
            ring: frontRing,
            frontRow: true,
            facing: { x: -nx, z: -nz },
            storeys
          });
          insert({
            id: `${seedId}:back`,
            ring: backRing,
            frontRow: false,
            facing: { x: nx, z: nz },
            storeys
          });
          break;
        }

        cursor += width + sideGap;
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
  network: RoadNetwork
): number {
  return Math.max(
    4.5,
    ...junction.edgeIds.map((id) =>
      (network.edges.find((edge) => edge.id === id)?.halfWidth ?? 0) * 1.25
    )
  );
}

function makeJunctionSurface(network: RoadNetwork): THREE.BufferGeometry | null {
  const geometries: THREE.BufferGeometry[] = [];
  for (const junction of network.junctions) {
    const geometry = new THREE.CircleGeometry(junctionRadius(junction, network), 12);
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(junction.x, 0.056, junction.z);
    geometries.push(geometry);
  }
  if (!geometries.length) return null;
  const merged = mergeGeometries(geometries, false);
  for (const geometry of geometries) geometry.dispose();
  return merged;
}

function makeSites(): CitySite[] {
  const place = (
    id: string,
    kind: CitySite['kind'],
    label: string,
    lat: number,
    lon: number,
    network: RoadNetwork
  ): CitySite => {
    const [x, z] = projectSabonGariCoordinate(lat, lon);
    const road = nearestRoadPoint(network, x, z);
    const side = Math.sign((x - road.x) * Math.cos(road.yaw) - (z - road.z) * Math.sin(road.yaw)) || 1;
    return {
      id,
      kind,
      label,
      x,
      z,
      side,
      width: 18,
      depth: 14,
      entranceX: road.x,
      entranceZ: road.z,
      facing: road.yaw,
      buildShell: false
    };
  };
  const network = createSabonGariRoadNetwork();
  return [
    place('coolio-resto-lounge', 'restaurant', 'COOLIO RESTO LOUNGE', 12.0257965, 8.5344666, network),
    place('cacid-hotels', 'hotel', 'CACID HOTELS', 12.0265157, 8.5296294, network),
    place('royal-park-sabon-gari', 'hotel', 'ROYAL PARK', 12.0203166, 8.5349497, network)
  ];
}

function makeParkingSpaces(
  network: RoadNetwork,
  buildingBounds: readonly { minX: number; maxX: number; minZ: number; maxZ: number }[]
): ParkingSpace[] {
  const bounds = SABON_GARI_MAP.bounds;
  const candidates: ParkingSpace[] = [];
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
        const x = centerX + dz / length * side * (edge.halfWidth + 4.2);
        const z = centerZ - dx / length * side * (edge.halfWidth + 4.2);
        if (
          x < bounds.minX + 6 || x > bounds.maxX - 6 ||
          z < bounds.minZ + 6 || z > bounds.maxZ - 6
        ) continue;
        const blocked = buildingBounds.some((building) => {
          return x > building.minX - 2 && x < building.maxX + 2 &&
            z > building.minZ - 2 && z < building.maxZ + 2;
        });
        if (!blocked && !candidates.some((space) => Math.hypot(space.x - x, space.z - z) < 8)) {
          candidates.push({ x, z, yaw, surfaceY: 0 });
        }
      }
    }
  }
  candidates.sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z));
  if (candidates.length < 7) throw new Error('Sabon Gari map has fewer than seven valid starter parking spaces');
  return candidates.slice(0, 7);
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
  const generatedHouses = generateSabonGariHouses(network);
  const buildingBounds = generatedHouses.map(({ ring }) => ({
    minX: Math.min(...ring.map((point) => point.x)),
    maxX: Math.max(...ring.map((point) => point.x)),
    minZ: Math.min(...ring.map((point) => point.z)),
    maxZ: Math.max(...ring.map((point) => point.z))
  }));
  const buildingFactory = new NigerianBuildingFactory({
    roadAt: (x, z) => {
      const road = nearestRoadPoint(network, x, z);
      return { distance: road.distance, major: road.edge.halfWidth >= 11 };
    }
  });
  for (const building of generatedHouses) {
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
    colliders.push({ ...bounds, minY: 0, maxY: generated.height });
  }
  group.add(buildingFactory.finish());

  const sites = makeSites();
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
    update: () => {},
    setNightMode: () => {},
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
