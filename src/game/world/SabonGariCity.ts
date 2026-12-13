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
const ROOF_COLOR = 0xb8aa91;
const PARAPET_COLOR = 0xc3b79f;
const DOOR_FRAME_COLOR = 0x574437;
const DOOR_COLOR = 0x46362d;
const WINDOW_FRAME_COLOR = 0xe0d4bc;
const WINDOW_GLASS_COLOR = 0x344c56;
const AWNING_COLOR = 0xa6553c;
const HOUSE_FOOTPRINT_SCALE = 1.4;

function scaledBuildingFootprint(
  building: (typeof SABON_GARI_MAP.buildings)[number]
): readonly (readonly [number, number])[] {
  const xs = building.points.map(([x]) => x);
  const zs = building.points.map(([, z]) => z);
  const centerX = (Math.min(...xs) + Math.max(...xs)) / 2;
  const centerZ = (Math.min(...zs) + Math.max(...zs)) / 2;
  return building.points.map(([x, z]) => [
    centerX + (x - centerX) * HOUSE_FOOTPRINT_SCALE,
    centerZ + (z - centerZ) * HOUSE_FOOTPRINT_SCALE
  ] as const);
}

const BUILDING_BOUNDS = SABON_GARI_MAP.buildings.map((building) => {
  const points = scaledBuildingFootprint(building);
  const xs = points.map(([x]) => x);
  const zs = points.map(([, z]) => z);
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minZ: Math.min(...zs),
    maxZ: Math.max(...zs)
  };
});

interface BuildingDetails {
  awnings: THREE.Matrix4[];
  balconyRails: THREE.Matrix4[];
  balconySlabs: THREE.Matrix4[];
  doors: THREE.Matrix4[];
  doorFrames: THREE.Matrix4[];
  floorBands: THREE.Matrix4[];
  parapets: THREE.Matrix4[];
  waterTanks: THREE.Matrix4[];
  windowFrames: THREE.Matrix4[];
  windowGlass: THREE.Matrix4[];
  roofs: THREE.BufferGeometry[];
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

function buildingColor(id: string): number {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) | 0;
  }
  return Math.abs(hash) % BUILDING_COLORS.length;
}

function buildingHash(id: string): number {
  let hash = 2166136261;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function buildingStoreys(building: (typeof SABON_GARI_MAP.buildings)[number]): number {
  const xs = building.points.map(([x]) => x);
  const zs = building.points.map(([, z]) => z);
  const width = Math.max(...xs) - Math.min(...xs);
  const depth = Math.max(...zs) - Math.min(...zs);
  const shortSide = Math.min(width, depth);
  const footprintArea = width * depth;
  const roll = buildingHash(building.id) % 100;
  let storeys = roll < 34 ? 1 : roll < 65 ? 2 : roll < 87 ? 3 : roll < 97 ? 4 : 5;

  if (shortSide < 5 || footprintArea < 35) return 1;
  if (shortSide < 7 || footprintArea < 75) return Math.min(storeys, 2);
  if (shortSide < 9 || footprintArea < 130) return Math.min(storeys, 3);
  return storeys;
}

function buildingHeight(storeys: number): number {
  return 3.5 + (storeys - 1) * 3.2;
}

function boxMatrix(
  object: THREE.Object3D,
  x: number,
  y: number,
  z: number,
  width: number,
  height: number,
  depth: number,
  yaw: number
): THREE.Matrix4 {
  object.position.set(x, y, z);
  object.rotation.set(0, yaw, 0);
  object.scale.set(width, height, depth);
  object.updateMatrix();
  return object.matrix.clone();
}

function addBuildingDetails(
  building: (typeof SABON_GARI_MAP.buildings)[number],
  points: readonly (readonly [number, number])[],
  storeys: number,
  height: number,
  network: RoadNetwork,
  details: BuildingDetails,
  transform: THREE.Object3D
): void {
  const centerX = points.reduce((sum, [x]) => sum + x, 0) / points.length;
  const centerZ = points.reduce((sum, [, z]) => sum + z, 0) / points.length;
  const hash = buildingHash(building.id);
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const [x, z] of points) {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z);
    maxZ = Math.max(maxZ, z);
  }

  for (let index = 0; index < points.length; index += 1) {
    const [ax, az] = points[index];
    const [bx, bz] = points[(index + 1) % points.length];
    const dx = bx - ax;
    const dz = bz - az;
    const length = Math.hypot(dx, dz);
    if (length < 1.5) continue;

    details.parapets.push(boxMatrix(
      transform,
      (ax + bx) / 2,
      height + 0.28,
      (az + bz) / 2,
      length + 0.12,
      0.56,
      0.2,
      -Math.atan2(dz, dx)
    ));
  }

  if (maxX - minX < 5 || maxZ - minZ < 5 || height < 3) return;

  let facade: {
    x: number;
    z: number;
    dx: number;
    dz: number;
    length: number;
    roadDistance: number;
  } | null = null;
  for (let index = 0; index < points.length; index += 1) {
    const [ax, az] = points[index];
    const [bx, bz] = points[(index + 1) % points.length];
    const dx = bx - ax;
    const dz = bz - az;
    const length = Math.hypot(dx, dz);
    if (length < 5.2) continue;
    const x = (ax + bx) / 2;
    const z = (az + bz) / 2;
    const roadDistance = nearestRoadPoint(network, x, z).distance;
    if (!facade || roadDistance < facade.roadDistance) {
      facade = { x, z, dx, dz, length, roadDistance };
    }
  }
  if (!facade || facade.roadDistance > 20) return;

  const length = facade.length;
  const alongX = facade.dx / length;
  const alongZ = facade.dz / length;
  let normalX = -alongZ;
  let normalZ = alongX;
  if ((centerX - facade.x) * normalX + (centerZ - facade.z) * normalZ > 0) {
    normalX *= -1;
    normalZ *= -1;
  }
  let yaw = -Math.atan2(facade.dz, facade.dx);
  if (Math.sin(yaw) * normalX + Math.cos(yaw) * normalZ < 0) yaw += Math.PI;

  const doorOffset = (hash & 1 ? 1 : -1) * Math.min(length * 0.22, length / 2 - 0.8);
  const doorX = facade.x + alongX * doorOffset + normalX * 0.1;
  const doorZ = facade.z + alongZ * doorOffset + normalZ * 0.1;
  details.doorFrames.push(boxMatrix(transform, doorX, 1.16, doorZ, 1.3, 2.32, 0.14, yaw));
  details.doors.push(boxMatrix(
    transform,
    doorX + normalX * 0.09,
    1.08,
    doorZ + normalZ * 0.09,
    1.02,
    2.12,
    0.08,
    yaw
  ));

  for (let floor = 1; floor < storeys; floor += 1) {
    const floorBase = 3.5 + (floor - 1) * 3.2;
    details.floorBands.push(boxMatrix(
      transform,
      facade.x + normalX * 0.12,
      floorBase,
      facade.z + normalZ * 0.12,
      length + 0.1,
      0.18,
      0.22,
      yaw
    ));

    if (hash % 3 !== 0 || length < 8) continue;
    const balconyWidth = Math.min(3.2, length * 0.42);
    const balconyX = facade.x + normalX * 0.68;
    const balconyZ = facade.z + normalZ * 0.68;
    details.balconySlabs.push(boxMatrix(
      transform,
      balconyX,
      floorBase + 0.08,
      balconyZ,
      balconyWidth,
      0.16,
      1.35,
      yaw
    ));
    details.balconyRails.push(boxMatrix(
      transform,
      facade.x + normalX * 1.38,
      floorBase + 0.98,
      facade.z + normalZ * 1.38,
      balconyWidth,
      0.08,
      0.08,
      yaw
    ));
    for (let offset = -balconyWidth / 2; offset <= balconyWidth / 2; offset += 0.45) {
      details.balconyRails.push(boxMatrix(
        transform,
        facade.x + alongX * offset + normalX * 1.38,
        floorBase + 0.56,
        facade.z + alongZ * offset + normalZ * 1.38,
        0.06,
        0.84,
        0.06,
        yaw
      ));
    }
  }

  const windowOffsets: number[] = [];
  for (let offset = -length / 2 + 1.15; offset <= length / 2 - 1.15; offset += 2.6) {
    if (Math.abs(offset - doorOffset) >= 1.55 && windowOffsets.length < 4) {
      windowOffsets.push(offset);
    }
  }
  if (!windowOffsets.length) {
    windowOffsets.push(doorOffset < 0 ? length * 0.24 : -length * 0.24);
  }

  const windowRows = Array.from({ length: storeys }, (_, floor) =>
    floor === 0 ? 1.8 : 5.1 + (floor - 1) * 3.2
  );
  for (const offset of windowOffsets) {
    const x = facade.x + alongX * offset + normalX * 0.12;
    const z = facade.z + alongZ * offset + normalZ * 0.12;
    for (const y of windowRows) {
      if (y + 0.62 > height - 0.35) continue;
      details.windowFrames.push(boxMatrix(transform, x, y, z, 1.3, 1.24, 0.12, yaw));
      details.windowGlass.push(boxMatrix(
        transform,
        x + normalX * 0.085,
        y,
        z + normalZ * 0.085,
        1.04,
        0.98,
        0.045,
        yaw
      ));
    }
  }

  if (hash % 5 === 0 && maxX - minX > 6 && maxZ - minZ > 6) {
    const tankX = centerX + (((hash >>> 8) % 101) / 100 - 0.5) * (maxX - minX) * 0.3;
    const tankZ = centerZ + (((hash >>> 16) % 101) / 100 - 0.5) * (maxZ - minZ) * 0.3;
    details.waterTanks.push(boxMatrix(
      transform,
      tankX,
      height + 0.9,
      tankZ,
      0.9,
      1.5,
      0.9,
      0
    ));
  }

  if (hash % 7 === 0 && height >= 3.8) {
    const awningX = facade.x + alongX * doorOffset + normalX * 0.65;
    const awningZ = facade.z + alongZ * doorOffset + normalZ * 0.65;
    details.awnings.push(boxMatrix(
      transform,
      awningX,
      2.85,
      awningZ,
      2.2,
      0.22,
      1.25,
      yaw
    ));
  }
}

function addInstancedDetails(
  group: THREE.Group,
  name: string,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  matrices: readonly THREE.Matrix4[]
): void {
  if (matrices.length === 0) return;
  const mesh = new THREE.InstancedMesh(geometry, material, matrices.length);
  mesh.name = name;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  matrices.forEach((matrix, index) => mesh.setMatrixAt(index, matrix));
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  group.add(mesh);
}

function makeBuildingGeometry(
  colorIndex: number,
  colliders: Collider[],
  buildings: Collider[],
  network: RoadNetwork,
  details: BuildingDetails
): THREE.BufferGeometry[] {
  const source = SABON_GARI_MAP.buildings.filter((building) => buildingColor(building.id) === colorIndex);
  const chunks: THREE.BufferGeometry[] = [];
  const detailTransform = new THREE.Object3D();
  for (let start = 0; start < source.length; start += 250) {
    const batch: THREE.BufferGeometry[] = [];
    const roofBatch: THREE.BufferGeometry[] = [];
    for (const building of source.slice(start, start + 250)) {
      const points = scaledBuildingFootprint(building);
      const shape = new THREE.Shape();
      points.forEach(([x, z], index) => {
        if (index === 0) shape.moveTo(x, -z);
        else shape.lineTo(x, -z);
      });
      shape.closePath();
      const storeys = buildingStoreys(building);
      const height = buildingHeight(storeys);
      const geometry = new THREE.ExtrudeGeometry(shape, {
        depth: height,
        bevelEnabled: false,
        curveSegments: 1
      });
      geometry.rotateX(-Math.PI / 2);
      batch.push(geometry);
      const roof = new THREE.ShapeGeometry(shape);
      roof.rotateX(-Math.PI / 2);
      roof.translate(0, height + 0.025, 0);
      roofBatch.push(roof);
      addBuildingDetails(building, points, storeys, height, network, details, detailTransform);

      const xs = points.map(([x]) => x);
      const zs = points.map(([, z]) => z);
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
    if (roofBatch.length) {
      const mergedRoof = mergeGeometries(roofBatch, false);
      for (const geometry of roofBatch) geometry.dispose();
      if (mergedRoof) details.roofs.push(mergedRoof);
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
  const buildingDetails: BuildingDetails = {
    awnings: [],
    balconyRails: [],
    balconySlabs: [],
    doors: [],
    doorFrames: [],
    floorBands: [],
    parapets: [],
    waterTanks: [],
    windowFrames: [],
    windowGlass: [],
    roofs: []
  };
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

  for (let colorIndex = 0; colorIndex < BUILDING_COLORS.length; colorIndex += 1) {
    for (const geometry of makeBuildingGeometry(
      colorIndex,
      colliders,
      buildings,
      network,
      buildingDetails
    )) {
      const mesh = new THREE.Mesh(
        geometry,
        new THREE.MeshStandardMaterial({
          color: BUILDING_COLORS[colorIndex],
          roughness: 0.95,
          flatShading: true
        })
      );
      mesh.name = 'Sabon Gari building shells';
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
  }

  for (const geometry of buildingDetails.roofs) {
    const roof = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({ color: ROOF_COLOR, roughness: 1, flatShading: true })
    );
    roof.name = 'Sabon Gari flat roofs';
    roof.castShadow = false;
    roof.receiveShadow = false;
    group.add(roof);
  }

  const detailBox = new THREE.BoxGeometry(1, 1, 1);
  const detailMaterials = [
    new THREE.MeshStandardMaterial({ color: PARAPET_COLOR, roughness: 1 }),
    new THREE.MeshStandardMaterial({ color: 0x777a79, roughness: 0.85 }),
    new THREE.MeshStandardMaterial({ color: 0xb9ae9a, roughness: 0.95 }),
    new THREE.MeshStandardMaterial({ color: 0xd1c4aa, roughness: 1 }),
    new THREE.MeshStandardMaterial({ color: DOOR_FRAME_COLOR, roughness: 1 }),
    new THREE.MeshStandardMaterial({ color: DOOR_COLOR, roughness: 0.9 }),
    new THREE.MeshStandardMaterial({ color: WINDOW_FRAME_COLOR, roughness: 0.95 }),
    new THREE.MeshStandardMaterial({
      color: WINDOW_GLASS_COLOR,
      roughness: 0.35,
      metalness: 0.12
    }),
    new THREE.MeshStandardMaterial({ color: AWNING_COLOR, roughness: 0.9 }),
    new THREE.MeshStandardMaterial({ color: 0x38616a, roughness: 0.75 })
  ];
  addInstancedDetails(group, 'Sabon Gari roof parapets', detailBox, detailMaterials[0], buildingDetails.parapets);
  addInstancedDetails(group, 'Sabon Gari balcony rails', detailBox, detailMaterials[1], buildingDetails.balconyRails);
  addInstancedDetails(group, 'Sabon Gari balcony slabs', detailBox, detailMaterials[2], buildingDetails.balconySlabs);
  addInstancedDetails(group, 'Sabon Gari storey bands', detailBox, detailMaterials[3], buildingDetails.floorBands);
  addInstancedDetails(group, 'Sabon Gari entrance frames', detailBox, detailMaterials[4], buildingDetails.doorFrames);
  addInstancedDetails(group, 'Sabon Gari doors', detailBox, detailMaterials[5], buildingDetails.doors);
  addInstancedDetails(group, 'Sabon Gari window frames', detailBox, detailMaterials[6], buildingDetails.windowFrames);
  addInstancedDetails(group, 'Sabon Gari windows', detailBox, detailMaterials[7], buildingDetails.windowGlass);
  addInstancedDetails(group, 'Sabon Gari shop awnings', detailBox, detailMaterials[8], buildingDetails.awnings);
  addInstancedDetails(
    group,
    'Sabon Gari rooftop water tanks',
    new THREE.CylinderGeometry(0.5, 0.5, 1, 8),
    detailMaterials[9],
    buildingDetails.waterTanks
  );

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
