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
  projectSabonGariCoordinate,
  SABON_GARI_MAP
} from './SabonGariMap.ts';

const BUILDING_COLORS = [0x9c927d, 0xb7aa8e, 0x827a6a, 0xc1b59a, 0x777367, 0xada18a];
const BUILDING_BOUNDS = SABON_GARI_MAP.buildings.map((building) => {
  const xs = building.points.map(([x]) => x);
  const zs = building.points.map(([, z]) => z);
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minZ: Math.min(...zs),
    maxZ: Math.max(...zs)
  };
});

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

function makeJunctionSurface(network: RoadNetwork): THREE.BufferGeometry | null {
  const geometries: THREE.BufferGeometry[] = [];
  for (const junction of network.junctions) {
    const radius = Math.max(
      2.5,
      ...junction.edgeIds.map((id) =>
        (network.edges.find((edge) => edge.id === id)?.halfWidth ?? 0) * 0.9
      )
    );
    const geometry = new THREE.CircleGeometry(radius, 12);
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(junction.x, 0.056, junction.z);
    geometries.push(geometry);
  }
  if (!geometries.length) return null;
  const merged = mergeGeometries(geometries, false);
  for (const geometry of geometries) geometry.dispose();
  return merged;
}

function buildingHeight(id: string): number {
  let hash = 2166136261;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return 3.5 + (hash >>> 0) % 70 / 10;
}

function buildingColor(id: string): number {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % BUILDING_COLORS.length;
}

function makeBuildingGeometry(
  colorIndex: number,
  colliders: Collider[],
  buildings: Collider[]
): THREE.BufferGeometry[] {
  const source = SABON_GARI_MAP.buildings.filter((building) => buildingColor(building.id) === colorIndex);
  const chunks: THREE.BufferGeometry[] = [];
  for (let start = 0; start < source.length; start += 250) {
    const batch: THREE.BufferGeometry[] = [];
    for (const building of source.slice(start, start + 250)) {
      const shape = new THREE.Shape();
      building.points.forEach(([x, z], index) => {
        if (index === 0) shape.moveTo(x, -z);
        else shape.lineTo(x, -z);
      });
      shape.closePath();
      const height = buildingHeight(building.id);
      const geometry = new THREE.ExtrudeGeometry(shape, {
        depth: height,
        bevelEnabled: false,
        curveSegments: 1
      });
      geometry.rotateX(-Math.PI / 2);
      batch.push(geometry);

      const xs = building.points.map(([x]) => x);
      const zs = building.points.map(([, z]) => z);
      const collider = {
        minX: Math.min(...xs),
        maxX: Math.max(...xs),
        minZ: Math.min(...zs),
        maxZ: Math.max(...zs)
      };
      buildings.push(collider);
      colliders.push({ ...collider, minY: 0, maxY: height });
    }
    if (batch.length) {
      const merged = mergeGeometries(batch, false);
      for (const geometry of batch) geometry.dispose();
      if (merged) chunks.push(merged);
    }
  }
  return chunks;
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

function makeParkingSpaces(network: RoadNetwork): ParkingSpace[] {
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
        const blocked = BUILDING_BOUNDS.some((building) => {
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
    group.add(new THREE.Mesh(junctionGeometry, roadMaterial));
  }

  for (let colorIndex = 0; colorIndex < BUILDING_COLORS.length; colorIndex += 1) {
    for (const geometry of makeBuildingGeometry(colorIndex, colliders, buildings)) {
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({
          color: BUILDING_COLORS[colorIndex],
          roughness: 0.95,
          flatShading: true
        })
      );
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
  }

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
    parkingSpaces: makeParkingSpaces(network),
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
