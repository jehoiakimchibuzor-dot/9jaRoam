import * as THREE from 'three';
import {
  buildRoadNetwork,
  crossingAt,
  crossingSurfaceAt,
  isRoadOnNetwork,
  roadSurfaceOnNetwork,
  validateRoadNetwork,
  type RoadLayer as NetworkRoadLayer,
  type RoadNetwork
} from './RoadNetwork.ts';

/** Set once by createCity(); the world is generated deterministically. */
let activeRoadNetwork: RoadNetwork | null = null;

import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { IS_ANDROID } from '../platform.ts';
import type { BuildingEntrance } from './NigerianBuildingFactory.ts';

export interface ColliderObb {
  cx: number;
  cz: number;
  /** Half-extent along local X axis. */
  hx: number;
  /** Half-extent along local Z axis. */
  hz: number;
  /** Local X axis in world XZ (unit vector). */
  ux: number;
  uz: number;
}

export interface Collider {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** Optional height band. Colliders without these stay vertically infinite. */
  minY?: number;
  maxY?: number;
  /** Oriented box (rotated footprint). When present, collision uses the OBB
   *  and the AABB fields only bound the spatial-grid envelope. */
  obb?: ColliderObb;
}

export type SiteKind =
  | 'hotel'
  | 'club'
  | 'police'
  | 'market'
  | 'school'
  | 'hospital'
  | 'garage'
  | 'restaurant'
  | 'shop'
  | 'house'
  | 'fuel';

export interface LandmarkZone {
  name: SiteKind;
  /** Unique id for sites that share a kind (nightclubs, shops). */
  id?: string;
  /** Optional sign text override. */
  label?: string;
  side: number;
  z: number;
  width: number;
  depth: number;
}

export interface CitySite {
  id: string;
  kind: SiteKind;
  label: string;
  x: number;
  z: number;
  side: number;
  width: number;
  depth: number;
  entranceX: number;
  entranceZ: number;
  facing: number;
  buildShell: boolean;
}

/**
 * A house the player can buy. The catalogue is static so prices and locations
 * never drift between saves; only the ownership flags live in the save file.
 */
export interface PropertyDefinition {
  siteId: string;
  label: string;
  district: string;
  price: number;
  zone: LandmarkZone;
}

export interface PropertyListing extends PropertyDefinition {
  x: number;
  z: number;
  entranceX: number;
  entranceZ: number;
}

export interface ScenicRoadLine {
  points: Array<[number, number]>;
  halfWidth: number;
  /** Painted with the high-bridge palette on the map. */
  elevated?: boolean;
}

export const PROPERTY_DEFINITIONS: PropertyDefinition[] = [
  {
    siteId: 'house-maple', label: 'MAPLE COURT', district: 'KANO NORTH', price: 1500,
    zone: { name: 'house', id: 'house-maple', label: 'MAPLE COURT', side: -1, z: 196, width: 11, depth: 9 }
  },
  {
    siteId: 'house-cedar', label: 'CEDAR VILLA', district: 'KANO NORTH', price: 2400,
    zone: { name: 'house', id: 'house-cedar', label: 'CEDAR VILLA', side: 1, z: 196, width: 12, depth: 9 }
  },
  {
    siteId: 'house-baobab', label: 'BAOBAB HOUSE', district: 'KANO WEST', price: 3200,
    zone: { name: 'house', id: 'house-baobab', label: 'BAOBAB HOUSE', side: -1, z: -80, width: 12, depth: 10 }
  },
  {
    siteId: 'house-estate', label: 'ESTATE GATE', district: 'KANO EAST', price: 4800,
    zone: { name: 'house', id: 'house-estate', label: 'ESTATE GATE', side: 1, z: 320, width: 13, depth: 10 }
  }
];

export function fuelPumpApproach(site: CitySite): { x: number; z: number } {
  return {
    x: site.entranceX - site.side * 3.5,
    z: site.entranceZ
  };
}

export interface District {
  name: string;
  x: number;
  z: number;
  radius: number;
}

/** Roadside service point the player can walk up to (ATM or POS stand). */
export interface ServiceSpot {
  id: string;
  kind: 'atm' | 'pos';
  label: string;
  x: number;
  z: number;
  facing: number;
  withdrawalAmount: number;
}

export interface TransitStop {
  id: string;
  label: string;
  x: number;
  z: number;
}

/** A roadside military post the player can stop at and talk through. */
export interface Checkpoint {
  id: string;
  label: string;
  x: number;
  z: number;
  yaw: number;
  /** Side of the road the booth sits on, used for the map marker. */
  side: number;
}

/** A playable-looking neighbourhood pitch; no match logic, just a real place. */
export interface FootballField {
  id: string;
  label: string;
  x: number;
  z: number;
  width: number;
  depth: number;
}

export interface RailStation {
  id: string;
  label: string;
  x: number;
  z: number;
  accessX: number;
  accessZ: number;
}

export interface ParkingSpace {
  x: number;
  z: number;
  yaw: number;
  surfaceY: number;
}

export interface AirportGate {
  group: THREE.Group;
  armGroup: THREE.Group;
  boothPosition: THREE.Vector3;
  open: boolean;
  angle: number;
  update(dt: number, playerPos: THREE.Vector3, playerSpeed: number): { open: boolean; breached: boolean };
}

export interface City {
  worldType?: 'kano' | 'sabon-gari';
  /** Front doors recorded by the building factory (for house interiors). */
  entrances?: BuildingEntrance[];
  group: THREE.Group;
  colliders: Collider[];
  buildings: Collider[];
  roadHalfWidth: number;
  sidewalkTop: number;
  minZ: number;
  maxZ: number;
  worldMinX: number;
  worldMaxX: number;
  worldMinZ: number;
  worldMaxZ: number;
  landmarks: LandmarkZone[];
  sites: CitySite[];
  /** Buyable houses, resolved to their world positions. */
  properties: PropertyListing[];
  /** Sale boards, hidden by the game once their house has been bought. */
  propertySigns: Record<string, THREE.Object3D>;
  /** Road centrelines used by the map and height queries. */
  scenicRoads: ScenicRoadLine[];
  /** Authoritative road graph, junctions and crossing definitions. */
  roadNetwork: RoadNetwork;
  /** topology validation result; empty means the network is internally sound. */
  validateRoadNetwork(): ReadonlyArray<{ readonly code: string; readonly detail: string }>;
  districts: District[];
  atms: ServiceSpot[];
  posStands: ServiceSpot[];
  transitStops: TransitStop[];
  railStations: RailStation[];
  parkingSpaces: ParkingSpace[];
  crossZs: number[];
  sideRoads: number[];
  /** Interactive military posts at the main city and state entrances. */
  checkpoints: Checkpoint[];
  /** Marked five-a-side/full pitches in the neighbourhoods and new states. */
  footballFields: FootballField[];
  airportGate?: AirportGate;
  radarGroup?: THREE.Group;
  windsockGroup?: THREE.Group;
  /** The Kano river cutting the east side of the map. Null-safe bounds set. */
  river: { minX: number; maxX: number; minZ: number; maxZ: number; surfaceY: number };
  /** Water surface height at a point, or null when on dry land. */
  waterAt(
    x: number,
    z: number,
    axis?: 'x' | 'z',
    referenceY?: number,
    layer?: RoadLayer
  ): number | null;
  /** Animates water, boats, river traffic and (Sabon Gari) house gates.
   *  `focus` is the player's current position (vehicle position while
   *  driving) so proximity-driven city props can react locally. */
  update(dt: number, focus?: THREE.Vector3 | null): void;
  /** Turns the city's window lights and rooftop beacons on at night. */
  setNightMode(enabled: boolean): void;
  isRoad(x: number, z: number): boolean;
  groundHeightAt(x: number, z: number, axis?: 'x' | 'z', referenceY?: number): number;
  /** Height of an elevated road at a point, optionally for its travel axis. */
  deckHeightAt(x: number, z: number, axis?: 'x' | 'z', referenceY?: number): number;
  /** Layer-aware surface for vehicles; use this instead of snapping to any deck. */
  roadSurfaceAt(
    x: number,
    z: number,
    axis: 'x' | 'z',
    layer: RoadLayer,
    referenceY?: number
  ): RoadSurfaceSample;
  districtAt(x: number, z: number): string;
}

export function constrainVehicleToBridge(
  position: THREE.Vector3,
  halfWidthX: number,
  halfWidthZ: number,
  layer: RoadLayer = 'ground'
): void {
  // Elevated Lake Chad traffic is held between the parapets; every legacy
  // layer keeps the old ground-level street rails.
  if (onLakeCrossing(position.x, position.z) && layer === 'lake-high-bridge') {
    const limit = LAKE_FLYOVER_HALF_WIDTH - 0.15 - halfWidthX;
    position.x = THREE.MathUtils.clamp(
      position.x,
      LAKE_FLYOVER_X - Math.max(0, limit),
      LAKE_FLYOVER_X + Math.max(0, limit)
    );
  }
  if (
    position.x >= WEST_DISTRICT_MAX_X &&
    position.x <= WEST_SHORE_X &&
    Math.abs(position.y) <= 1.25
  ) {
    for (const crossing of CROSS_ZS) {
      const railZ = CROSS_HALF + 3.1;
      if (Math.abs(position.z - crossing) > railZ + halfWidthZ) continue;
      const maxOffset = railZ - 0.1 - halfWidthZ;
      position.z = crossing + Math.sign(position.z - crossing || 1) *
        Math.min(Math.abs(position.z - crossing), maxOffset);
    }
  }

  if (
    position.x >= RIVER_MIN_X - 5 &&
    position.x <= RIVER_MAX_X + 5 &&
    Math.abs(position.y) <= 1.25
  ) {
    for (const crossing of CROSS_ZS) {
      const railZ = CROSS_HALF + 2.1;
      if (Math.abs(position.z - crossing) > railZ + halfWidthZ) continue;
      const maxOffset = railZ - 0.32 - halfWidthZ;
      position.z = crossing + Math.sign(position.z - crossing || 1) *
        Math.min(Math.abs(position.z - crossing), maxOffset);
    }
  }
}

export function constrainPlayerToFootbridge(position: THREE.Vector3, radius: number): void {
  if (
    Math.abs(position.y - FOOTBRIDGE_DECK_Y) > 0.85 ||
    Math.abs(position.z - FOOTBRIDGE_Z) > FOOTBRIDGE_DECK_HALF_Z + radius
  ) return;

  position.x = THREE.MathUtils.clamp(
    position.x,
    -FOOTBRIDGE_DECK_HALF_X + radius,
    FOOTBRIDGE_DECK_HALF_X - radius
  );
  const onStairLane = [-1, 1].some(
    (side) =>
      Math.abs(position.x - side * FOOTBRIDGE_STAIR_X) <=
      FOOTBRIDGE_STAIR_HALF_W - radius
  );
  if (!onStairLane) {
    position.z = THREE.MathUtils.clamp(
      position.z,
      FOOTBRIDGE_Z - FOOTBRIDGE_DECK_HALF_Z + radius,
      FOOTBRIDGE_Z + FOOTBRIDGE_DECK_HALF_Z - radius
    );
  }
}

// Wide six-lane boulevard with a proper city grid around it.
export const ROAD_HALF = 11;
export const ROAD_LENGTH = 1040;
export const WORLD_HALF_X = 520;
export const DESERT_HIGHWAY_START_X = WORLD_HALF_X;
export const DESERT_HIGHWAY_END_X = 1240;
export const DESERT_HIGHWAY_Z = 412;
export const DESERT_HIGHWAY_HALF_WIDTH = 12;
// A quieter frontage road runs parallel to the highway with a pair of
// connectors, so the drylands feel like a real road network instead of a
// single ribbon of tarmac.
export const DESERT_FRONTAGE_START_X = 592;
export const DESERT_FRONTAGE_END_X = 1226;
export const DESERT_FRONTAGE_Z = 360;
export const DESERT_FRONTAGE_HALF_WIDTH = 9;
export const DESERT_CONNECTOR_XS = [700, 1000];
export const DESERT_CONNECTOR_HALF_WIDTH = 8;
export const SIDE_ROAD_X = 64;
export const SIDE_HALF = 9;
export const OUTER_ROAD_X = 136;
export const OUTER_HALF = 8;
export const FAR_ROAD_X = 208;
export const FAR_HALF = 8;
// East-bank avenues, reached by crossing the river bridges.
export const EAST_ROAD_X = 372;
export const EAST_FAR_X = 468;
export const RIVER_MIN_X = 250;
export const RIVER_MAX_X = 310;
export const RIVER_SURFACE_Y = -1.15;
export const CROSS_HALF = 9;
export const CROSS_ZS = [-488, -336, -180, -12, 128, 264, 412];
// The international airport sits on the far east coast, well past the last row
// of east-bank buildings, with open desert between the city edge and the
// perimeter fence. Nothing else may be generated inside this circle.
export const AIRPORT_X = 810;
export const AIRPORT_Z = -200;
export const AIRPORT_R = 320;
/** Where the access road meets the perimeter: the north-west corner. */
export const AIRPORT_GATE_ANGLE = Math.PI * 1.25;
/** The cross street the airport access road branches off, at the east city edge. */
export const AIRPORT_ACCESS_Z = CROSS_ZS[1];
/** How far east a lane at this z may run before it would enter the airport circle. */
export function airportWestLimitX(z: number): number {
  const dz = z - AIRPORT_Z;
  if (Math.abs(dz) >= AIRPORT_R) return Infinity;
  return AIRPORT_X - Math.sqrt(AIRPORT_R * AIRPORT_R - dz * dz) - 6;
}
/** True when a north-south lane at this x would cut straight through the airport. */
export function airportBlocksZLane(x: number): boolean {
  return Math.abs(x - AIRPORT_X) < AIRPORT_R + 8;
}

/**
 * Walled mansion compound in the Rijiyar Lemo GRA. It sits between the two
 * east-bank avenues with a real verge on both sides, so no lane crosses the
 * fence. Its entrance site is appended last so no property order changes here.
 * The villa sits slightly east of the plot centre because its deep west portico
 * otherwise makes the whole building look crowded against the gate.
 */
export const MANSION_X = 418;
export const MANSION_Z = -258;
export const MANSION_PLOT_HALF_X = 30;
export const MANSION_PLOT_HALF_Z = 32;
/** House centre, offset so shell + west portico are centred inside the fence. */
export const MANSION_HOUSE_X = MANSION_X + 3.5;
export const MANSION_HOUSE_WIDTH = 42;
export const MANSION_HOUSE_DEPTH = 28;
/** Keeps street blocks from crowding the compound on any side. */
export const MANSION_SETBACK = 24;
export function inMansionPlot(x: number, z: number, margin = 0): boolean {
  return (
    Math.abs(x - MANSION_X) <= MANSION_PLOT_HALF_X + margin &&
    Math.abs(z - MANSION_Z) <= MANSION_PLOT_HALF_Z + margin
  );
}

// ───────────────────────────────────────────────────────────── Kofar Mata
// Historic old-city quarter: a stretch of the ancient city wall with its
// namesake gate, the indigo dye pits (rigs), and low mud-brick compounds.
// The quarter sits on the west bank between the z=-336 and z=-180 cross
// streets, so no tarmac cuts through it. Procedural blocks are skipped here.
export const KOFAR_MATA_CENTER_X = -92;
export const KOFAR_MATA_CENTER_Z = -258;
export const KOFAR_MATA_MIN_X = -152;
export const KOFAR_MATA_MAX_X = -28;
export const KOFAR_MATA_MIN_Z = -314;
export const KOFAR_MATA_MAX_Z = -202;
export function inKofarMata(x: number, z: number, margin = 0): boolean {
  return (
    x >= KOFAR_MATA_MIN_X - margin && x <= KOFAR_MATA_MAX_X + margin &&
    z >= KOFAR_MATA_MIN_Z - margin && z <= KOFAR_MATA_MAX_Z + margin
  );
}

// ─────────────────────────────────────────────────────────── The States
// Four expansion regions beyond Kano, laid out around the eastern desert.
// Every region has its own height/water behaviour so groundHeightAt and
// waterAt can stay simple lookups. Terrain meshes are generated to match.

// Plateau State — an alpine massif north of the desert, crossed by a
// winding pass road. Peaks are Gaussian bumps blended with an edge fade.
export const PLATEAU_MIN_X = 560;
export const PLATEAU_MAX_X = 1240;
export const PLATEAU_MIN_Z = -1300;
export const PLATEAU_MAX_Z = -660;
const PLATEAU_PEAKS = [
  { x: 720, z: -880, h: 46, s: 150 },
  { x: 1010, z: -1060, h: 64, s: 200 },
  { x: 1130, z: -740, h: 40, s: 130 },
  { x: 660, z: -1160, h: 38, s: 120 },
  { x: 900, z: -900, h: 30, s: 110 }
];

/** Lake Chad Basin — a broad inland sea south of the highway. */
export const LAKE_MIN_X = 600;
export const LAKE_MAX_X = 1240;
export const LAKE_MIN_Z = 660;
export const LAKE_MAX_Z = 1340;
export const LAKE_SURFACE_Y = -0.2;
export const LAKE_BOTTOM_Y = -3.4;
const LAKE_CX = (LAKE_MIN_X + LAKE_MAX_X) / 2;
const LAKE_CZ = (LAKE_MIN_Z + LAKE_MAX_Z) / 2;
const LAKE_RX = (LAKE_MAX_X - LAKE_MIN_X) / 2;
const LAKE_RZ = (LAKE_MAX_Z - LAKE_MIN_Z) / 2;

/** Kaduna savanna — rolling woodlands west of the river. */
export const SAVANNA_MIN_X = -1300;
export const SAVANNA_MAX_X = -660;
export const SAVANNA_MIN_Z = -700;
export const SAVANNA_MAX_Z = 700;

/** Katsina dunes — a sandy border state north-west of Kano. */
export const DUNES_MIN_X = -660;
export const DUNES_MAX_X = 0;
export const DUNES_MIN_Z = -1300;
export const DUNES_MAX_Z = -700;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function inPlateau(x: number, z: number): boolean {
  return x >= PLATEAU_MIN_X && x <= PLATEAU_MAX_X && z >= PLATEAU_MIN_Z && z <= PLATEAU_MAX_Z;
}

/** Terrain height of the Plateau massif at a point, or 0 outside it. */
export function plateauHeightAt(x: number, z: number): number {
  if (!inPlateau(x, z)) return 0;
  let h = 0;
  for (const peak of PLATEAU_PEAKS) {
    const dx = x - peak.x;
    const dz = z - peak.z;
    h += peak.h * Math.exp(-(dx * dx + dz * dz) / (2 * peak.s * peak.s));
  }
  // Fade to the flat desert at every edge so the terrain meets the road cleanly.
  const fx = smoothstep(0, 110, x - PLATEAU_MIN_X) * smoothstep(0, 110, PLATEAU_MAX_X - x);
  const fz = smoothstep(0, 110, z - PLATEAU_MIN_Z) * smoothstep(0, 110, PLATEAU_MAX_Z - z);
  return h * fx * fz;
}

/** Gentle rolling height for the Kaduna savanna. */
export function savannaHeightAt(x: number, z: number): number {
  if (x < SAVANNA_MIN_X || x > SAVANNA_MAX_X || z < SAVANNA_MIN_Z || z > SAVANNA_MAX_Z) return 0;
  const fx = smoothstep(0, 90, x - SAVANNA_MIN_X) * smoothstep(0, 90, SAVANNA_MAX_X - x);
  const fz = smoothstep(0, 90, z - SAVANNA_MIN_Z) * smoothstep(0, 90, SAVANNA_MAX_Z - z);
  return (
    6 * Math.sin(x * 0.011) * Math.cos(z * 0.009) +
    3 * Math.sin(x * 0.024 + z * 0.017)
  ) * fx * fz;
}

/** Dune ridges for the Katsina desert. */
export function duneHeightAt(x: number, z: number): number {
  if (x < DUNES_MIN_X || x > DUNES_MAX_X || z < DUNES_MIN_Z || z > DUNES_MAX_Z) return 0;
  const fx = smoothstep(0, 80, x - DUNES_MIN_X) * smoothstep(0, 80, DUNES_MAX_X - x);
  const fz = smoothstep(0, 80, z - DUNES_MIN_Z) * smoothstep(0, 80, DUNES_MAX_Z - z);
  return (4.5 * Math.sin(x * 0.035 + z * 0.008) + 2 * Math.sin(z * 0.05)) * fx * fz;
}

export function inLakeChad(x: number, z: number): boolean {
  const dx = (x - LAKE_CX) / LAKE_RX;
  const dz = (z - LAKE_CZ) / LAKE_RZ;
  return dx * dx + dz * dz < 1;
}

/** Combined terrain height used by every entity in the world. */
export function terrainHeightAt(x: number, z: number): number {
  return Math.max(plateauHeightAt(x, z), savannaHeightAt(x, z), duneHeightAt(x, z), 0);
}

// ─────────────────────────────────────────── Scenic road / bridge surfaces
// Ribbon roads need a matching height lookup or entities walk straight through
// them. Every scenic road declares its own elevation function, which also lets
// bridges carry a flat deck with sloped approach ramps.

interface ScenicRoad {
  points: Array<[number, number]>;
  halfWidth: number;
  heightAt: (x: number, z: number) => number;
  minX: number; maxX: number; minZ: number; maxZ: number;
}

const MOUNTAIN_PASS_POINTS: Array<[number, number]> = [
  [468, -520], [500, -520], [560, -520], [620, -566], [690, -622], [706, -660], [742, -686],
  [792, -708], [822, -750], [790, -798], [744, -834], [742, -880],
  [790, -918], [858, -942], [916, -970], [946, -1018], [1014, -1050],
  [1078, -1064], [1130, -1102], [1168, -1156], [1180, -1210]
];

/**
 * Most bridges stay at street level for save compatibility, but the Lake Chad
 * crossing is now a real high bridge with ramps at both ends. Legacy layer
 * names still resolve to the old flat route; only `lake-high-bridge` uses this
 * deck.
 */
const FLAT_BRIDGE_Y = 0.1;
export const LAKE_HIGH_BRIDGE_DECK_Y = 18;
const LAKE_DECK_Y = LAKE_HIGH_BRIDGE_DECK_Y;
const LAKE_RAMP_IN_END_Z = 700;
const LAKE_RAMP_OUT_START_Z = 1260;
export const LAKE_FLYOVER_X = 1000;
export const LAKE_FLYOVER_HALF_WIDTH = 7;
export const LAKE_FLYOVER_START_Z = 620;
export const LAKE_FLYOVER_END_Z = 1380;
function onLakeCrossing(x: number, z: number): boolean {
  return Math.abs(x - LAKE_FLYOVER_X) <= LAKE_FLYOVER_HALF_WIDTH &&
    z >= LAKE_FLYOVER_START_Z && z <= LAKE_FLYOVER_END_Z;
}
/** Ramped deck profile of the high bridge over Lake Chad. */
export function lakeHighBridgeHeightAt(_x: number, z: number): number {
  if (z < LAKE_FLYOVER_START_Z || z > LAKE_FLYOVER_END_Z) return 0;
  if (z <= LAKE_RAMP_IN_END_Z) {
    return LAKE_DECK_Y * (z - LAKE_FLYOVER_START_Z) / (LAKE_RAMP_IN_END_Z - LAKE_FLYOVER_START_Z);
  }
  if (z >= LAKE_RAMP_OUT_START_Z) {
    return LAKE_DECK_Y * (LAKE_FLYOVER_END_Z - z) / (LAKE_FLYOVER_END_Z - LAKE_RAMP_OUT_START_Z);
  }
  return LAKE_DECK_Y;
}
function lakeBridgeHeightAt(_x: number, z: number): number {
  return lakeHighBridgeHeightAt(_x, z);
}

// ───────────────────────────────── South Lake State (duplicate city across Lake Chad)
// The new state keeps the Kano x-coordinates so every avenue, ring road, width
// lookup and map projection still works. Only the z grid is translated, which
// keeps behaviour identical while giving the south shore its own city.
export const SOUTH_CITY_CENTER_Z = 2000;
export const SOUTH_CITY_MIN_Z = SOUTH_CITY_CENTER_Z - ROAD_LENGTH / 2;
export const SOUTH_CITY_MAX_Z = SOUTH_CITY_CENTER_Z + ROAD_LENGTH / 2;
export const SOUTH_CROSS_ZS = CROSS_ZS.map((z) => z + SOUTH_CITY_CENTER_Z);
export const SOUTH_STATE_MIN_X = -640;
export const SOUTH_STATE_MAX_X = DESERT_HIGHWAY_END_X;
/**
 * The first duplicate stays at z=2000 for save compatibility. A second copy of
 * the Kano grid sits further south; both reuse the same x roads, so no road
 * width, map projection or saved coordinate meaning changes.
 */
export const EXTRA_CITY_CENTER_Z = 3080;
export const DUPLICATE_CITY_CENTER_ZS = [SOUTH_CITY_CENTER_Z, EXTRA_CITY_CENTER_Z];
export const ALL_DUPLICATE_CROSS_ZS = DUPLICATE_CITY_CENTER_ZS.flatMap((centre) =>
  CROSS_ZS.map((z) => z + centre)
);
export const SOUTH_STATE_MIN_Z = LAKE_MAX_Z;
export const SOUTH_STATE_MAX_Z = EXTRA_CITY_CENTER_Z + ROAD_LENGTH / 2 + 120;
export const SOUTH_CONNECTOR_HALF_WIDTH = 7;
/** Flat shore road joining the Lake Chad crossing to the new city grid. */
export const SOUTH_CONNECTOR_POINTS: Array<[number, number]> = [
  // Starts with the bridge's heading (+z), then sweeps west into the south
  // city cross street. The old route doubled back at a near-140 degree corner.
  [LAKE_FLYOVER_X, 1420], [LAKE_FLYOVER_X, 1445], [972, 1465], [920, 1482],
  [840, 1498], [740, 1508], [620, 1512], [468, 1512]
];
/** Flat boulevard link between the two duplicated city grids. */
export const INTERCITY_CONNECTOR_POINTS: Array<[number, number]> = [
  [0, SOUTH_CITY_MAX_Z - 24], [0, EXTRA_CITY_CENTER_Z - ROAD_LENGTH / 2 + 24]
];

export function inSouthState(x: number, z: number): boolean {
  return (
    x >= SOUTH_STATE_MIN_X && x <= SOUTH_STATE_MAX_X &&
    z >= SOUTH_STATE_MIN_Z && z <= SOUTH_STATE_MAX_Z
  );
}

export function inSouthCity(x: number, z: number): boolean {
  if (x < -WORLD_HALF_X || x > WORLD_HALF_X) return false;
  return DUPLICATE_CITY_CENTER_ZS.some((centre) =>
    z >= centre - ROAD_LENGTH / 2 && z <= centre + ROAD_LENGTH / 2
  );
}

/** Centre line of the duplicated grid a point belongs to, if any. */
export function duplicateCityCenterAt(x: number, z: number): number | null {
  if (!inSouthCity(x, z)) return null;
  let best = DUPLICATE_CITY_CENTER_ZS[0];
  for (const centre of DUPLICATE_CITY_CENTER_ZS) {
    if (Math.abs(z - centre) < Math.abs(z - best)) best = centre;
  }
  return best;
}

function scenicRoad(
  points: Array<[number, number]>,
  halfWidth: number,
  heightAt: (x: number, z: number) => number
): ScenicRoad {
  return {
    points,
    halfWidth,
    heightAt,
    minX: Math.min(...points.map((p) => p[0])),
    maxX: Math.max(...points.map((p) => p[0])),
    minZ: Math.min(...points.map((p) => p[1])),
    maxZ: Math.max(...points.map((p) => p[1]))
  };
}

const SOUTH_CONNECTOR_ROAD = scenicRoad(
  SOUTH_CONNECTOR_POINTS, SOUTH_CONNECTOR_HALF_WIDTH, () => 0
);
const INTERCITY_CONNECTOR_ROAD = scenicRoad(
  INTERCITY_CONNECTOR_POINTS, ROAD_HALF, () => 0
);

const SCENIC_ROADS: ScenicRoad[] = [
  scenicRoad(MOUNTAIN_PASS_POINTS, 7, plateauHeightAt),
  scenicRoad(
    [[LAKE_FLYOVER_X, DESERT_HIGHWAY_Z], [LAKE_FLYOVER_X, LAKE_FLYOVER_START_Z]],
    DESERT_CONNECTOR_HALF_WIDTH,
    () => 0
  ),
  scenicRoad(
    [
      [LAKE_FLYOVER_X, LAKE_FLYOVER_START_Z], [LAKE_FLYOVER_X, 660],
      [LAKE_FLYOVER_X, 780], [LAKE_FLYOVER_X, 1000], [LAKE_FLYOVER_X, 1220],
      [LAKE_FLYOVER_X, 1340], [LAKE_FLYOVER_X, LAKE_FLYOVER_END_Z]
    ],
    LAKE_FLYOVER_HALF_WIDTH, lakeBridgeHeightAt
  ),
  scenicRoad(
    [[LAKE_FLYOVER_X, LAKE_FLYOVER_END_Z], [LAKE_FLYOVER_X, 1420]],
    LAKE_FLYOVER_HALF_WIDTH,
    () => 0
  ),
  // Appended last: buildLakeCrossing still reads the fixed indices 1-3.
  SOUTH_CONNECTOR_ROAD,
  INTERCITY_CONNECTOR_ROAD
];

/** Surface height of a scenic road at a point, or null when off the ribbon. */
export function scenicRoadHeightAt(
  x: number,
  z: number,
  roads: readonly ScenicRoad[] = SCENIC_ROADS
): number | null {
  for (const road of roads) {
    if (
      x < road.minX - road.halfWidth || x > road.maxX + road.halfWidth ||
      z < road.minZ - road.halfWidth || z > road.maxZ + road.halfWidth
    ) continue;

    let bestDist = Infinity;
    let bestT = 0;
    let bestSegment = -1;
    for (let i = 0; i < road.points.length - 1; i += 1) {
      const [ax, az] = road.points[i];
      const [bx, bz] = road.points[i + 1];
      const dx = bx - ax;
      const dz = bz - az;
      const lengthSq = dx * dx + dz * dz;
      if (lengthSq === 0) continue;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / lengthSq));
      const px = ax + dx * t;
      const pz = az + dz * t;
      const d = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (d < bestDist) {
        bestDist = d;
        bestT = t;
        bestSegment = i;
      }
    }
    if (bestSegment < 0 || Math.sqrt(bestDist) > road.halfWidth) continue;

    const [ax, az] = road.points[bestSegment];
    const [bx, bz] = road.points[bestSegment + 1];
    return road.heightAt(ax + (bx - ax) * bestT, az + (bz - az) * bestT) + 0.08;
  }
  return null;
}

/** True on the flat shore road between Lake Chad and the new city. */
export function onSouthConnector(x: number, z: number): boolean {
  return scenicRoadHeightAt(x, z, [SOUTH_CONNECTOR_ROAD]) !== null;
}

/** True on the boulevard that joins the two duplicated grids. */
export function onIntercityConnector(x: number, z: number): boolean {
  return scenicRoadHeightAt(x, z, [INTERCITY_CONNECTOR_ROAD]) !== null;
}

// Ocean beyond the city edges.
export const OCEAN_EDGE = 1600;
export const OCEAN_SURFACE_Y = -0.35;
export const SHORE_BLEND = 40;
// The western third of the map is open ocean: the city ground stops at this
// shoreline and everything west of it is deep water.
export const WEST_SHORE_X = -240;
// A second compact district sits beyond the bay causeway.
export const WEST_DISTRICT_MIN_X = -640;
// A street-level causeway carries traffic north-south across that water. Its
// approaches tie straight into the cross streets on both banks; no ramp climbs.
export const CAUSEWAY_X = -344;
export const CAUSEWAY_HALF_W = 9;
const CAUSEWAY_APPROACH_START_X = CAUSEWAY_X + CAUSEWAY_HALF_W;
// Keep the old 60 m district setback so the flat approach still has room.
export const CAUSEWAY_WEST_RAMP_LENGTH = 60;
export const WEST_DISTRICT_MAX_X = CAUSEWAY_X - CAUSEWAY_HALF_W - CAUSEWAY_WEST_RAMP_LENGTH;
export const CAUSEWAY_DECK_Y = FLAT_BRIDGE_Y;
export const CAUSEWAY_APPROACH_ZS = [CROSS_ZS[0], CROSS_ZS[CROSS_ZS.length - 1]];
export const HIGH_BRIDGE_CROSSINGS = [CROSS_ZS[2], CROSS_ZS[4]];
// These avenue coordinates still mark where the flat west-bay bridge starts and
// ends, so traffic and mission gates keep the same familiar route.
export const HIGH_BRIDGE_WEST_APPROACH_LENGTH = WEST_DISTRICT_MAX_X + 480;
export const HIGH_BRIDGE_EAST_APPROACH_LENGTH = 104;
export const HIGH_BRIDGE_DECK_Y = FLAT_BRIDGE_Y;
export const HIGH_BRIDGE_WEST_END_X = WEST_DISTRICT_MAX_X - HIGH_BRIDGE_WEST_APPROACH_LENGTH;
export const HIGH_BRIDGE_EAST_END_X = WEST_SHORE_X + HIGH_BRIDGE_EAST_APPROACH_LENGTH;
export const SUBWAY_RAIL_HEIGHT = -4.6;
export const SUBWAY_PLATFORM_HEIGHT = SUBWAY_RAIL_HEIGHT - 0.71;
const SUBWAY_STAIR_BOTTOM_Z_OFFSET = -1;
const SUBWAY_STAIR_HALF_WIDTH = 1.25;
const SUBWAY_ENTRANCE_HALF_WIDTH = 1.6;
const RAIL_STATIONS: RailStation[] = [
  { id: 'kano-central', label: 'KANO CENTRAL', x: EAST_ROAD_X, z: -336, accessX: EAST_ROAD_X + 12, accessZ: -318 },
  { id: 'kofar-wambai-rail', label: 'KOFAR WAMBAI', x: EAST_ROAD_X, z: -12, accessX: EAST_ROAD_X + 12, accessZ: 6 },
  { id: 'sabon-gari-rail', label: 'SABON GARI', x: EAST_ROAD_X, z: 264, accessX: EAST_ROAD_X + 12, accessZ: 282 }
];
export const SIDE_ROADS = [
  -624,
  -552,
  -480,
  -408,
  -FAR_ROAD_X,
  -OUTER_ROAD_X,
  -SIDE_ROAD_X,
  SIDE_ROAD_X,
  OUTER_ROAD_X,
  FAR_ROAD_X,
  EAST_ROAD_X,
  EAST_FAR_X
];
/** True when the point is out on the river (bridges stay dry because they are roads). */
export function isRiverAt(x: number, z: number, halfZ = ROAD_LENGTH / 2): boolean {
  return x > RIVER_MIN_X && x < RIVER_MAX_X && Math.abs(z) < halfZ;
}
/** Timber piers that reach out over the water from both banks. */
export const JETTY_ZS = [42, -262];
const JETTY_DECK_IN = 3.0;
const JETTY_DECK_OUT = 6.0;
export function onJettyDeck(x: number, z: number): boolean {
  if (!JETTY_ZS.some((jz) => Math.abs(z - jz) < 3.2)) return false;
  const west = x > RIVER_MIN_X - JETTY_DECK_IN && x < RIVER_MIN_X + JETTY_DECK_OUT;
  const east = x < RIVER_MAX_X + JETTY_DECK_IN && x > RIVER_MAX_X - JETTY_DECK_OUT;
  return west || east;
}

/** True when the point sits on the causeway deck or one of its bank approaches. */
export function onCauseway(x: number, z: number): boolean {
  if (
    Math.abs(x - CAUSEWAY_X) <= CAUSEWAY_HALF_W &&
    z > -ROAD_LENGTH / 2 &&
    z < ROAD_LENGTH / 2
  ) {
    return true;
  }
  for (const az of CAUSEWAY_APPROACH_ZS) {
    if (Math.abs(z - az) >= CAUSEWAY_HALF_W) continue;
    if (x >= WEST_DISTRICT_MAX_X && x <= CAUSEWAY_X - CAUSEWAY_HALF_W) return true;
    if (x >= CAUSEWAY_APPROACH_START_X && x < WEST_SHORE_X) return true;
  }
  return false;
}

/** Legacy deck helper; the causeway is a flat road, so there is no deck. */
export function causewayDeckY(_x: number, _z: number): number {
  return 0;
}

/** Legacy deck helper; the west-bay crossings are flat, so there is no deck. */
export function highBridgeDeckY(_x: number, _z: number): number {
  return 0;
}

/**
 * The two west-bay crossings are wider than normal cross streets, so buildings
 * keep a wider setback there even though the road is now street level.
 */
const HIGH_BRIDGE_CLEAR_HALF = CROSS_HALF + 3.2;

function overlapsHighBridgeCorridor(
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  margin = 0
): boolean {
  const half = HIGH_BRIDGE_CLEAR_HALF + margin;
  return HIGH_BRIDGE_CROSSINGS.some((cz) =>
    maxX >= HIGH_BRIDGE_WEST_END_X - margin &&
    minX <= HIGH_BRIDGE_EAST_END_X + margin &&
    maxZ >= cz - half &&
    minZ <= cz + half
  );
}

/** Deck height used by walkers, or null when they are under/beside the span. */
export function lakeHighBridgeWalkHeightAt(x: number, z: number, referenceY?: number): number | null {
  if (!onLakeCrossing(x, z)) return null;
  const deck = lakeHighBridgeHeightAt(x, z);
  // Ground-level actors under the span stay on the water; only walkers already
  // on a ramp or the deck itself climb. The ramp foot reads as height zero.
  if (referenceY !== undefined && Math.abs(deck - referenceY) > 4) return null;
  return deck;
}

function bridgeDeckYAt(x: number, z: number, _axis?: 'x' | 'z', referenceY?: number): number {
  const deck = lakeHighBridgeWalkHeightAt(x, z, referenceY);
  return deck ?? 0;
}

// --- Explicit road layers -------------------------------------------------
// The four old names are kept only so version 1 saves stay readable and always
// resolve to street level. `lake-high-bridge` is the one real elevated route.
/** Kept for existing imports; the definition lives in the canonical model. */
export type RoadLayer = NetworkRoadLayer;

export interface RoadSurfaceSample {
  height: number;
  layer: RoadLayer;
  onDeck: boolean;
}

/** Legacy flyover helper; old saves resolve to the old flat route. */
export function lakeFlyoverHeightAt(_x: number, _z: number): number | null {
  return null;
}

/** Best guess for a restored vehicle that has no saved road-layer state. */
export function inferRoadLayer(
  x: number,
  z: number,
  referenceY: number,
  savedLayer?: RoadLayer
): RoadLayer {
  if (savedLayer === 'lake-high-bridge' && onLakeCrossing(x, z)) return 'lake-high-bridge';
  if (onLakeCrossing(x, z) && referenceY > 4) return 'lake-high-bridge';
  return 'ground';
}

/** Layer-aware surface under a vehicle, with a real elevated Lake Chad deck. */
export function resolveRoadSurface(
  x: number,
  z: number,
  _axis: 'x' | 'z',
  previousLayer: RoadLayer,
  baseHeight: number,
  referenceY?: number
): RoadSurfaceSample {
  void _axis;
  if (!activeRoadNetwork) return { height: baseHeight, layer: 'ground', onDeck: false };
  return roadSurfaceOnNetwork(activeRoadNetwork, x, z, previousLayer, baseHeight, referenceY);
}

/** Width of the avenue/ring road nearest to an x coordinate. */
export function roadHalfFor(x: number): number {
  const ax = Math.abs(x);
  if (ax >= FAR_ROAD_X - 1) return FAR_HALF;
  if (ax >= OUTER_ROAD_X - 1) return OUTER_HALF;
  return SIDE_HALF;
}
/** Distance from the boulevard centre to the front of the sidewalk buildings. */
export const BUILD_LINE = ROAD_HALF + 6.15;
const SIDEWALK_TOP = 0.18;

// ---------------------------------------------------------------- footbridge
// Pedestrian bridge over the boulevard at z = 60. Both ends get a real flight
// of stairs on each side of the deck, so you can climb up and come down again.
export const FOOTBRIDGE_Z = 60;
export const FOOTBRIDGE_DECK_Y = 6.3;
export const FOOTBRIDGE_DECK_HALF_X = 14;
export const FOOTBRIDGE_DECK_HALF_Z = 1.8;
/** Centre line of each stair flight, measured from the boulevard centre. */
export const FOOTBRIDGE_STAIR_X = 12.6;
export const FOOTBRIDGE_STAIR_HALF_W = 1.35;
export const FOOTBRIDGE_STEP_RISE = 0.18;
export const FOOTBRIDGE_STEP_RUN = 0.34;
export const FOOTBRIDGE_STEP_COUNT = 34;
export const FOOTBRIDGE_STAIR_RUN = FOOTBRIDGE_STEP_COUNT * FOOTBRIDGE_STEP_RUN;
/** Height of the walking surface of the footbridge, 0 when off it. */
export function footbridgeHeightAt(x: number, z: number): number {
  if (
    Math.abs(x) <= FOOTBRIDGE_DECK_HALF_X &&
    Math.abs(z - FOOTBRIDGE_Z) <= FOOTBRIDGE_DECK_HALF_Z
  ) {
    return FOOTBRIDGE_DECK_Y;
  }
  const stairInner = FOOTBRIDGE_STAIR_X - FOOTBRIDGE_STAIR_HALF_W;
  const stairOuter = FOOTBRIDGE_STAIR_X + FOOTBRIDGE_STAIR_HALF_W;
  const ax = Math.abs(x);
  if (ax < stairInner || ax > stairOuter) return 0;
  const edge = FOOTBRIDGE_DECK_HALF_Z;
  // Distance travelled away from the deck on whichever side of z we are on.
  const run = Math.abs(z - FOOTBRIDGE_Z) - edge;
  if (run < 0 || run > FOOTBRIDGE_STAIR_RUN) return 0;
  const step = Math.min(FOOTBRIDGE_STEP_COUNT - 1, Math.floor(run / FOOTBRIDGE_STEP_RUN));
  return FOOTBRIDGE_DECK_Y - step * FOOTBRIDGE_STEP_RISE;
}

const unitBox = new THREE.BoxGeometry(1, 1, 1);
const unitPlane = new THREE.PlaneGeometry(1, 1);
const tankGeometry = new THREE.CylinderGeometry(0.5, 0.5, 1.1, 10);
const palmTrunkGeometry = new THREE.CylinderGeometry(0.14, 0.2, 4.4, 7);
const poleGeometry = new THREE.CylinderGeometry(0.09, 0.12, 6.4, 8);
const binGeometry = new THREE.CylinderGeometry(0.28, 0.24, 0.8, 10);
const lampGeometry = new THREE.SphereGeometry(0.14, 8, 6);
const dyePitRimGeometry = new THREE.CylinderGeometry(3.4, 3.6, 0.85, 16);
const dyePitWaterGeometry = new THREE.CylinderGeometry(3.0, 3.0, 0.09, 16);

interface InstanceBatch {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  matrices: THREE.Matrix4[];
  colors: number[] | null;
  castShadow: boolean;
  receiveShadow: boolean;
  renderOrder: number;
}

const batches = new Map<string, InstanceBatch>();
const materialCache = new Map<string, THREE.MeshStandardMaterial>();
const glowCache = new Map<string, THREE.MeshStandardMaterial>();
const batchMaterialCache = new Map<number, THREE.MeshStandardMaterial>();
// Lit windows and rooftop beacons are collected while the city is built, then
// flushed into one instanced mesh each and toggled as a unit at night.
const windowLightMatrices: THREE.Matrix4[] = [];
const windowLightColors: number[] = [];
const beaconMatrices: THREE.Matrix4[] = [];
// Street-lamp fixtures glow as one instanced batch inside the night group.
// They are pure emissive geometry and never enter the point-light budget.
const streetGlowMatrices: THREE.Matrix4[] = [];
// Airport, club and shop lighting is also emissive-only: one per-instance
// coloured mesh, never a fleet of PointLights on Android.
const featureGlowMatrices: THREE.Matrix4[] = [];
const featureGlowColors: number[] = [];

/** White base material so per-instance colors can carry the real tint. */
function batchMat(roughness: number): THREE.MeshStandardMaterial {
  let material = batchMaterialCache.get(roughness);
  if (!material) {
    material = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness,
      metalness: 0,
      flatShading: true
    });
    batchMaterialCache.set(roughness, material);
  }
  return material;
}

function mat(color: number, roughness = 0.95): THREE.MeshStandardMaterial {
  const key = `${color}:${roughness}`;
  let material = materialCache.get(key);
  if (!material) {
    material = new THREE.MeshStandardMaterial({ color, roughness, metalness: 0, flatShading: true });
    materialCache.set(key, material);
  }
  return material;
}

function glowMat(lampColor: number): THREE.MeshStandardMaterial {
  const key = `${lampColor}`;
  let material = glowCache.get(key);
  if (!material) {
    material = new THREE.MeshStandardMaterial({
      color: 0xf5f0e0,
      emissive: lampColor,
      emissiveIntensity: 1.3
    });
    glowCache.set(key, material);
  }
  return material;
}

const scratchPosition = new THREE.Vector3();
const scratchScale = new THREE.Vector3();
const scratchEuler = new THREE.Euler();
const scratchQuaternion = new THREE.Quaternion();
const scratchColor = new THREE.Color();

function transform(
  x: number,
  y: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  rx: number,
  ry: number,
  rz: number
): THREE.Matrix4 {
  scratchPosition.set(x, y, z);
  scratchScale.set(sx, sy, sz);
  scratchQuaternion.setFromEuler(scratchEuler.set(rx, ry, rz));
  return new THREE.Matrix4().compose(scratchPosition, scratchQuaternion, scratchScale);
}

function pushBatch(
  key: string,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  matrix: THREE.Matrix4,
  castShadow: boolean,
  receiveShadow: boolean,
  renderOrder = 0,
  color?: number
): void {
  const id = `${key}|${castShadow ? 1 : 0}|${receiveShadow ? 1 : 0}|${renderOrder}|${color === undefined ? 'n' : 'c'}`;
  let batch = batches.get(id);
  if (!batch) {
    batch = {
      geometry,
      material,
      matrices: [],
      colors: color === undefined ? null : [],
      castShadow,
      receiveShadow,
      renderOrder
    };
    batches.set(id, batch);
  }
  batch.matrices.push(matrix);
  if (color !== undefined && batch.colors) batch.colors.push(color);
}

interface ShapeOptions {
  cast?: boolean;
  receive?: boolean;
  rx?: number;
  ry?: number;
  rz?: number;
}

function box(
  color: number,
  roughness: number,
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  options: ShapeOptions = {}
): void {
  const { cast = true, receive = true, rx = 0, ry = 0, rz = 0 } = options;
  pushBatch(
    `box:${roughness}`,
    unitBox,
    batchMat(roughness),
    transform(x, y, z, w, h, d, rx, ry, rz),
    cast,
    receive,
    0,
    color
  );
}

/** Coloured night-only geometry, batched into one instanced mesh. */
function addFeatureGlow(
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  color: number,
  ry = 0
): void {
  featureGlowMatrices.push(transform(x, y, z, w, h, d, 0, ry, 0));
  featureGlowColors.push(color);
}

function addEmissiveLight(
  parent: THREE.Group,
  w: number,
  h: number,
  d: number,
  color: number,
  emissiveColor: number,
  intensity: number,
  x: number,
  y: number,
  z: number
): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(w, h, d),
    new THREE.MeshStandardMaterial({
      color,
      emissive: emissiveColor,
      emissiveIntensity: intensity,
      roughness: 0.3
    })
  );
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

/** Static, unshadowed floodlight for airport roofs and the control tower.
 *  Game.ts keeps these in the shared 4 Android / 6 desktop point-light budget
 *  and dims them by day so they read as real airport floods at night. */
function addAirportFloodLight(
  parent: THREE.Group,
  name: string,
  color: number,
  intensity: number,
  distance: number,
  x: number,
  y: number,
  z: number
): void {
  const light = new THREE.PointLight(color, intensity, distance, 2);
  light.name = name;
  light.position.set(x, y, z);
  light.castShadow = false;
  light.userData.isAirportFlood = true;
  light.userData.maxIntensity = intensity;
  parent.add(light);
}

function cylinder(
  key: string,
  geometry: THREE.BufferGeometry,
  color: number,
  roughness: number,
  x: number,
  y: number,
  z: number,
  options: ShapeOptions = {}
): void {
  const { cast = true, receive = true, rx = 0, ry = 0, rz = 0 } = options;
  pushBatch(
    `cyl:${key}:${roughness}`,
    geometry,
    batchMat(roughness),
    transform(x, y, z, 1, 1, 1, rx, ry, rz),
    cast,
    receive,
    0,
    color
  );
}

function flushBatches(parent: THREE.Group): void {
  for (const batch of batches.values()) {
    if (batch.matrices.length === 0) continue;
    const mesh = new THREE.InstancedMesh(batch.geometry, batch.material, batch.matrices.length);
    for (let i = 0; i < batch.matrices.length; i += 1) mesh.setMatrixAt(i, batch.matrices[i]);
    if (batch.colors) {
      for (let i = 0; i < batch.colors.length; i += 1) {
        mesh.setColorAt(i, scratchColor.setHex(batch.colors[i]));
      }
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
    mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = batch.castShadow;
    mesh.receiveShadow = batch.receiveShadow;
    mesh.renderOrder = batch.renderOrder;
    mesh.computeBoundingSphere();
    parent.add(mesh);
  }
  batches.clear();
}

/** One instanced mesh of lit windows plus one of rooftop beacons. */
function buildCityNightLights(parent: THREE.Group): THREE.Group {
  const group = new THREE.Group();
  group.name = 'city-night-lights';

  if (windowLightMatrices.length > 0) {
    const material = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
      side: THREE.DoubleSide
    });
    const windows = new THREE.InstancedMesh(
      unitPlane,
      material,
      windowLightMatrices.length
    );
    for (let i = 0; i < windowLightMatrices.length; i += 1) {
      windows.setMatrixAt(i, windowLightMatrices[i]);
      windows.setColorAt(i, scratchColor.setHex(windowLightColors[i]));
    }
    windows.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    if (windows.instanceColor) windows.instanceColor.needsUpdate = true;
    windows.castShadow = false;
    windows.receiveShadow = false;
    windows.computeBoundingSphere();
    group.add(windows);
  }

  if (beaconMatrices.length > 0) {
    const beacons = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.34, 6, 5),
      new THREE.MeshBasicMaterial({ color: 0xff3a22, toneMapped: false }),
      beaconMatrices.length
    );
    for (let i = 0; i < beaconMatrices.length; i += 1) {
      beacons.setMatrixAt(i, beaconMatrices[i]);
    }
    beacons.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    beacons.castShadow = false;
    beacons.receiveShadow = false;
    beacons.computeBoundingSphere();
    group.add(beacons);
  }

  if (streetGlowMatrices.length > 0) {
    const streetGlow = new THREE.InstancedMesh(
      unitBox,
      new THREE.MeshBasicMaterial({
        color: 0xffe0ad,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false
      }),
      streetGlowMatrices.length
    );
    for (let i = 0; i < streetGlowMatrices.length; i += 1) {
      streetGlow.setMatrixAt(i, streetGlowMatrices[i]);
    }
    streetGlow.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    streetGlow.instanceMatrix.needsUpdate = true;
    streetGlow.castShadow = false;
    streetGlow.receiveShadow = false;
    streetGlow.computeBoundingSphere();
    streetGlow.name = 'street-night-lights';
    group.add(streetGlow);
  }

  if (featureGlowMatrices.length > 0) {
    const features = new THREE.InstancedMesh(
      unitBox,
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.95,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false
      }),
      featureGlowMatrices.length
    );
    for (let i = 0; i < featureGlowMatrices.length; i += 1) {
      features.setMatrixAt(i, featureGlowMatrices[i]);
      features.setColorAt(i, scratchColor.setHex(featureGlowColors[i]));
    }
    features.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    features.instanceMatrix.needsUpdate = true;
    if (features.instanceColor) features.instanceColor.needsUpdate = true;
    features.castShadow = false;
    features.receiveShadow = false;
    features.computeBoundingSphere();
    features.name = 'feature-night-lights';
    group.add(features);
  }

  group.visible = false;
  parent.add(group);
  return group;
}

let blobMaterial: THREE.MeshBasicMaterial | null = null;

function getBlobTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(size / 2, size / 2, 4, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0.38)');
    grad.addColorStop(0.55, 'rgba(0, 0, 0, 0.16)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  return new THREE.CanvasTexture(canvas);
}

function getBlobMaterial(): THREE.MeshBasicMaterial {
  if (!blobMaterial) {
    blobMaterial = new THREE.MeshBasicMaterial({
      map: getBlobTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.8,
      // These blobs sit only a couple of centimetres above the surface they
      // darken. At aerial distance that is inside the depth buffer's rounding
      // error, so bias them forward instead of letting them z-fight in fans.
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -4
    });
  }
  return blobMaterial;
}

let junctionMaterial: THREE.MeshBasicMaterial | null = null;

/**
 * Painted yellow box junction, the kind found all over Nigerian cities.
 * Border only: the old dense diagonal lattice read as railway tracks from
 * inside a vehicle, and a filled panel glowed like a slab at night.
 */
function getJunctionMaterial(): THREE.MeshBasicMaterial {
  if (junctionMaterial) return junctionMaterial;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    ctx.strokeStyle = 'rgba(238, 194, 44, 0.5)';
    ctx.lineWidth = 7;
    ctx.strokeRect(4, 4, size - 8, size - 8);
    ctx.strokeStyle = 'rgba(238, 194, 44, 0.16)';
    ctx.lineWidth = 2;
    ctx.strokeRect(13, 13, size - 26, size - 26);
  }
  const tex = new THREE.CanvasTexture(canvas);
  junctionMaterial = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    opacity: 0.85
  });
  return junctionMaterial;
}

function contactShadow(
  w: number,
  d: number,
  x: number,
  z: number,
  y = SIDEWALK_TOP + 0.005
): void {
  pushBatch(
    'contact-shadow',
    unitPlane,
    getBlobMaterial(),
    transform(x, y, z, w, d, 1, -Math.PI / 2, 0, 0),
    false,
    false,
    1
  );
}

function seededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

let chainLinkMaterial: THREE.MeshStandardMaterial | null = null;

/**
 * Woven chain-link sheeting for the airport perimeter. Painted on canvas so
 * the diamonds carry a hand-drawn wobble and a few rust freckles where the
 * galvanising has failed, then cut out with alphaTest so the whole ring can
 * merge into a single mesh without transparent depth-sorting artefacts.
 */
function getChainLinkMaterial(): THREE.MeshStandardMaterial {
  if (chainLinkMaterial) return chainLinkMaterial;
  const size = 256;
  const step = 32;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, size, size);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // A fat dark strand first, a slim bright one on top: the pair reads as
    // wire with a drawn outline instead of a flat, perfect lattice.
    const strand = (dir: number, color: string, width: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      for (let c = -size; c <= size * 2; c += step) {
        ctx.beginPath();
        ctx.moveTo(c, 0);
        ctx.lineTo(c + dir * size, size);
        ctx.stroke();
      }
    };
    strand(1, 'rgba(26, 31, 36, 0.9)', 5.5);
    strand(-1, 'rgba(26, 31, 36, 0.9)', 5.5);
    strand(1, 'rgba(174, 182, 189, 0.98)', 2.6);
    strand(-1, 'rgba(174, 182, 189, 0.98)', 2.6);

    // Rust only lands where wire already exists, never floating in the holes.
    ctx.globalCompositeOperation = 'source-atop';
    const rnd = seededRandom(0x5eed17);
    for (let i = 0; i < 30; i += 1) {
      const x = rnd() * size;
      const y = rnd() * size;
      const r = 3 + rnd() * 10;
      const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, 'rgba(146, 82, 44, 0.6)');
      grad.addColorStop(1, 'rgba(146, 82, 44, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  chainLinkMaterial = new THREE.MeshStandardMaterial({
    map: tex,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
    roughness: 0.6,
    metalness: 0.2
  });
  return chainLinkMaterial;
}

let razorWireMaterial: THREE.MeshStandardMaterial | null = null;

function getRazorWireMaterial(): THREE.MeshStandardMaterial {
  if (!razorWireMaterial) {
    razorWireMaterial = new THREE.MeshStandardMaterial({
      color: 0xb7bcc0,
      roughness: 0.52,
      metalness: 0.38,
      flatShading: true
    });
  }
  return razorWireMaterial;
}

/**
 * Concertina coil that tracks the fence polygon vertex for vertex, so the
 * wire sits on exactly the same line as the panels instead of drifting off
 * the faceted ring, and closes seamlessly back onto its own start.
 */
class PerimeterCoilCurve extends THREE.Curve<THREE.Vector3> {
  private readonly vx: number[];
  private readonly vz: number[];
  private readonly cx: number;
  private readonly cz: number;
  private readonly baseY: number;
  private readonly coilRadius: number;
  private readonly loops: number;

  constructor(
    cx: number,
    cz: number,
    radius: number,
    baseY: number,
    coilRadius: number,
    loops: number,
    segments: number,
    startAngle = 0,
    angleSpan = Math.PI * 2
  ) {
    super();
    this.cx = cx;
    this.cz = cz;
    this.baseY = baseY;
    this.coilRadius = coilRadius;
    this.loops = loops;
    this.vx = [];
    this.vz = [];
    for (let i = 0; i <= segments; i += 1) {
      const a = startAngle + (i / segments) * angleSpan;
      this.vx.push(cx + Math.cos(a) * radius);
      this.vz.push(cz + Math.sin(a) * radius);
    }
  }

  getPoint(t: number, target = new THREE.Vector3()): THREE.Vector3 {
    const last = this.vx.length - 1;
    const u = t * last;
    const i = Math.min(last - 1, Math.floor(u));
    const f = u - i;
    const px = this.vx[i] + (this.vx[i + 1] - this.vx[i]) * f;
    const pz = this.vz[i] + (this.vz[i + 1] - this.vz[i]) * f;
    let nx = px - this.cx;
    let nz = pz - this.cz;
    const len = Math.hypot(nx, nz) || 1;
    nx /= len;
    nz /= len;
    const phase = t * this.loops * Math.PI * 2;
    const off = this.coilRadius * Math.cos(phase);
    return target.set(
      px + nx * off,
      this.baseY + this.coilRadius * Math.sin(phase),
      pz + nz * off
    );
  }
}

const signTextureCache = new Map<string, THREE.CanvasTexture>();

function makeSignTexture(text: string, bg: string, fg: string): THREE.CanvasTexture {
  const cacheKey = `${text}|${bg}|${fg}`;
  const cached = signTextureCache.get(cacheKey);
  if (cached) return cached;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 512, 128);
    ctx.strokeStyle = fg;
    ctx.lineWidth = 8;
    ctx.strokeRect(6, 6, 500, 116);
    ctx.fillStyle = fg;
    let fontSize = 72;
    ctx.font = `bold ${fontSize}px Arial, sans-serif`;
    while (ctx.measureText(text).width > 462 && fontSize > 22) {
      fontSize -= 3;
      ctx.font = `bold ${fontSize}px Arial, sans-serif`;
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 256, 68);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.anisotropy = 4;
  signTextureCache.set(cacheKey, tex);
  return tex;
}

function addSign(
  parent: THREE.Object3D,
  text: string,
  bg: string,
  fg: string,
  x: number,
  y: number,
  z: number,
  facing: number,
  width = 4.4
): THREE.Mesh {
  const tex = makeSignTexture(text, bg, fg);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(width, width / 4),
    new THREE.MeshBasicMaterial({ map: tex })
  );
  mesh.position.set(x, y, z);
  mesh.rotation.y = facing;
  parent.add(mesh);
  return mesh;
}

/** A real road-side welcome gantry: twin piers, a beam and two sign panels. */
function addWelcomeGantry(
  group: THREE.Object3D,
  title: string,
  subtitle: string,
  x: number,
  z: number,
  facing: number,
  span = 20,
  baseY = 0
): void {
  for (const side of [-1, 1]) {
    const px = x + Math.cos(facing) * side * span / 2;
    const pz = z - Math.sin(facing) * side * span / 2;
    box(0xd9d6cd, 0.9, 0.6, 4.9, 0.6, px, baseY + 2.45, pz);
    box(0x303b36, 0.8, 0.75, 0.4, 0.75, px, baseY + 5.0, pz);
  }
  box(0x303b36, 0.8, span + 0.8, 0.42, 0.7, x, baseY + 5.2, z, { ry: facing });
  addSign(group, title, '#24402f', '#f7e6a8', x, baseY + 6.1, z, facing, 11);
  addSign(group, subtitle, '#16281f', '#cfe8d6', x, baseY + 4.6, z, facing, 7.5);
}

interface BuildingOptions {
  width: number;
  depth: number;
  height: number;
  color: number;
  trim: number;
  /** -1/1 = facade faces the boulevard; 0 = facade faces a cross street. */
  side: number;
  style?: number;
  /** Cross streets used to orient side=0 facades; defaults to the Kano grid. */
  crossZs?: readonly number[];
}

const WINDOW_LIGHT_COLORS = [
  0xffd28f, 0xffe2ac, 0xfff0cf, 0xf7c27a, 0xd6e6ff, 0xffe9c9
];

/**
 * Tall blocks get a grid of lit windows and, on the tallest, a red rooftop
 * beacon. They are only one instanced mesh, toggled with the night cycle.
 */
function addWindowLights(
  x: number,
  z: number,
  width: number,
  depth: number,
  height: number,
  side: number,
  rnd: () => number
): void {
  if (height < 6) return;
  const lowRise = height < 12;
  const bands = lowRise ? 1 : Math.max(1, Math.min(5, Math.floor((height - 2.5) / 3.0)));
  const windowOn = (px: number, py: number, pz: number, ry: number): void => {
    // Shops and small flats only light a few rooms; towers stay much busier.
    if (rnd() > (lowRise ? 0.32 : 0.66)) return;
    const color = WINDOW_LIGHT_COLORS[Math.floor(rnd() * WINDOW_LIGHT_COLORS.length)];
    windowLightMatrices.push(transform(px, py, pz, 0.78, 1.08, 1, 0, ry, 0));
    windowLightColors.push(color);
  };

  if (side !== 0) {
    const columns = Math.max(1, Math.floor((depth - 1.4) / 1.8));
    const spacing = (depth - 1.4) / columns;
    for (const fx of [x - side * (width / 2 + 0.055), x + side * (width / 2 + 0.055)]) {
      for (let row = 0; row < bands; row += 1) {
        const y = 2.5 + row * 3.0;
        for (let col = 0; col < columns; col += 1) {
          windowOn(fx, y, z - depth / 2 + 0.7 + spacing * (col + 0.5), Math.PI / 2);
        }
      }
    }
    // Side elevations, so the blocks are not blank when seen from a cross street.
    const sideColumns = Math.max(1, Math.floor((width - 1.4) / 1.8));
    const sideSpacing = (width - 1.4) / sideColumns;
    for (const fz of [z - depth / 2 - 0.055, z + depth / 2 + 0.055]) {
      for (let row = 0; row < bands; row += 1) {
        const y = 2.5 + row * 3.0;
        for (let col = 0; col < sideColumns; col += 1) {
          windowOn(x - width / 2 + 0.7 + sideSpacing * (col + 0.5), y, fz, 0);
        }
      }
    }
  } else {
    const columns = Math.max(1, Math.floor((width - 1.4) / 1.8));
    const spacing = (width - 1.4) / columns;
    for (const fz of [z - depth / 2 - 0.055, z + depth / 2 + 0.055]) {
      for (let row = 0; row < bands; row += 1) {
        const y = 2.5 + row * 3.0;
        for (let col = 0; col < columns; col += 1) {
          windowOn(x - width / 2 + 0.7 + spacing * (col + 0.5), y, fz, 0);
        }
      }
    }
    const sideColumns = Math.max(1, Math.floor((depth - 1.4) / 1.8));
    const sideSpacing = (depth - 1.4) / sideColumns;
    for (const fx of [x - width / 2 - 0.055, x + width / 2 + 0.055]) {
      for (let row = 0; row < bands; row += 1) {
        const y = 2.5 + row * 3.0;
        for (let col = 0; col < sideColumns; col += 1) {
          windowOn(fx, y, z - depth / 2 + 0.7 + sideSpacing * (col + 0.5), Math.PI / 2);
        }
      }
    }
  }

  if (height >= 16) {
    beaconMatrices.push(transform(x, height + 0.9, z, 0.3, 0.3, 0.3, 0, 0, 0));
  }
}

function addBuilding(
  colliders: Collider[],
  buildings: Collider[],
  x: number,
  z: number,
  options: BuildingOptions,
  rnd: () => number
): void {
  const { width, depth, height, color, trim, side } = options;
  const style = options.style ?? Math.floor(rnd() * 6);

  // Keep every procedural block out of the wide west-bay crossing corridor.
  // The old cross-street setback left buildings poking into the road edge.
  if (overlapsHighBridgeCorridor(
    x - width / 2,
    x + width / 2,
    z - depth / 2,
    z + depth / 2,
    2.4
  )) return;

  const footprint: Collider = {
    minX: x - width / 2,
    maxX: x + width / 2,
    minZ: z - depth / 2,
    maxZ: z + depth / 2
  };
  colliders.push({ ...footprint, minY: 0, maxY: height });
  buildings.push({ ...footprint });

  box(color, 0.95, width, height, depth, x, height / 2, z);
  box(0x8a8272, 0.95, width + 0.12, 0.55, depth + 0.12, x, 0.28, z);
  box(trim, 0.95, width + 0.2, 0.34, depth + 0.2, x, height + 0.2, z);
  contactShadow(width + 3.2, depth + 3.2, x, z, 0.02);

  // Facade direction: x-facing for rows, z-facing for cross-street blocks.
  let facadeX = 0;
  let facadeZ = 0;
  let along = depth;
  if (side !== 0) {
    facadeX = x - side * (width / 2 + 0.035);
    along = depth;
  } else {
    const crossZs = options.crossZs ?? CROSS_ZS;
    let nearest = crossZs[0];
    for (const cz of crossZs) {
      if (Math.abs(z - cz) < Math.abs(z - nearest)) nearest = cz;
    }
    const dir = z > nearest ? -1 : 1;
    facadeZ = z + dir * (depth / 2 + 0.035);
    along = width;
  }

  const addFacade = (offset: number, y: number, bandColor: number, thickness: number): void => {
    if (side !== 0) {
      box(bandColor, 0.6, thickness, 0.55, along * 0.7, facadeX - side * offset, y, z);
    } else {
      box(bandColor, 0.6, along * 0.7, 0.55, thickness, x, y, facadeZ + Math.sign(facadeZ - z) * offset);
    }
  };

  const bands = Math.max(1, Math.min(5, Math.floor((height - 2.5) / 3.2)));
  const windowColor = style === 1 ? 0x33495c : 0x5b6a74;
  for (let i = 0; i < bands; i += 1) {
    addFacade(0, 2.4 + i * 3.0, windowColor, 0.1);
    addFacade(0, 2.75 + i * 3.0, 0xd9d2be, 0.12);
  }

  if (style === 0) {
    // Apartment block: balconies and AC units.
    for (let i = 0; i < Math.min(3, bands); i += 1) {
      const by = 2.2 + i * 3.0;
      if (side !== 0) {
        box(trim, 0.9, 0.22, 0.9, Math.min(3.4, depth * 0.45), facadeX - side * 0.5, by, z);
        box(0x3b4146, 0.7, 0.5, 0.32, 0.4, facadeX - side * 0.62, by + 1.0, z + depth * 0.2);
      } else {
        box(trim, 0.9, Math.min(3.4, width * 0.45), 0.9, 0.22, x, by, facadeZ + Math.sign(facadeZ - z) * 0.5);
        box(0x3b4146, 0.7, 0.5, 0.32, 0.4, x + width * 0.2, by + 1.0, facadeZ + Math.sign(facadeZ - z) * 0.62);
      }
    }
  } else if (style === 1) {
    // Office tower: vertical glazing and a rooftop antenna.
    for (let i = 0; i < Math.min(4, Math.floor(width / 3)); i += 1) {
      const ox = -width / 2 + 1.5 + i * 3;
      if (side !== 0) {
        box(0x2a3b4a, 0.35, 0.1, height - 1.4, 1.1, facadeX - side * 0.06, height / 2, z + ox);
      } else {
        box(0x2a3b4a, 0.35, 1.1, height - 1.4, 0.1, x + ox, height / 2, facadeZ + Math.sign(facadeZ - z) * 0.06);
      }
    }
    cylinder('antenna', tankGeometry, 0x9aa0a6, 0.4, x, height + 2.2, z, { receive: false });
  } else if (style === 2) {
    // Shop row: bright awning and a painted sign band.
    const awning = [0xc94b33, 0x2f7f5b, 0x2d6fa8, 0xd4a12f, 0xa2557e][Math.floor(rnd() * 5)];
    if (side !== 0) {
      box(awning, 0.8, 0.8, 0.16, Math.min(4.6, depth * 0.6), facadeX - side * 0.42, 3.1, z);
      box(0xf0e6cf, 0.9, 0.1, 0.7, Math.min(3.8, depth * 0.5), facadeX - side * 0.05, 3.9, z);
    } else {
      box(awning, 0.8, Math.min(4.6, width * 0.6), 0.16, 0.8, x, 3.1, facadeZ + Math.sign(facadeZ - z) * 0.42);
      box(0xf0e6cf, 0.9, Math.min(3.8, width * 0.5), 0.7, 0.1, x, 3.9, facadeZ + Math.sign(facadeZ - z) * 0.05);
    }
  } else if (style === 3) {
    // Duplex with a pitched roof.
    const roof = trim;
    if (side !== 0) {
      box(roof, 0.9, width * 0.56, 0.24, depth + 0.5, x - width * 0.24, height + 0.9, z, { rz: 0.42 });
      box(roof, 0.9, width * 0.56, 0.24, depth + 0.5, x + width * 0.24, height + 0.9, z, { rz: -0.42 });
    } else {
      box(roof, 0.9, width + 0.5, 0.24, depth * 0.56, x, height + 0.9, z - depth * 0.24, { rx: -0.42 });
      box(roof, 0.9, width + 0.5, 0.24, depth * 0.56, x, height + 0.9, z + depth * 0.24, { rx: 0.42 });
    }
  } else if (style === 4) {
    // Warehouse: ribbed walls and a roller shutter.
    for (let i = 0; i < Math.min(6, Math.floor(along / 2)); i += 1) {
      const o = -along / 2 + 1.2 + i * 2;
      if (side !== 0) {
        box(0xb8b2a4, 0.9, 0.09, height * 0.8, 0.28, facadeX - side * 0.05, height * 0.45, z + o);
      } else {
        box(0xb8b2a4, 0.9, 0.28, height * 0.8, 0.09, x + o, height * 0.45, facadeZ + Math.sign(facadeZ - z) * 0.05);
      }
    }
    if (side !== 0) {
      box(0x6d7075, 0.7, 0.1, 3.2, 3.4, facadeX - side * 0.06, 1.6, z);
    } else {
      box(0x6d7075, 0.7, 3.4, 3.2, 0.1, x, 1.6, facadeZ + Math.sign(facadeZ - z) * 0.06);
    }
  } else {
    // Bungalow compound with a low fence and gate.
    if (side !== 0) {
      box(0x9c9486, 0.9, 0.25, 1.3, depth + 4, facadeX - side * 1.4, 0.65, z);
      box(0x9c9486, 0.9, 0.25, 1.3, 1.6, facadeX - side * 1.4, 0.65, z - depth / 2 - 2.2);
    } else {
      box(0x9c9486, 0.9, width + 4, 1.3, 0.25, x, 0.65, facadeZ + Math.sign(facadeZ - z) * 1.4);
    }
  }

  addWindowLights(x, z, width, depth, height, side, rnd);

  const tanks = 1 + Math.floor(rnd() * 2);
  for (let i = 0; i < tanks; i += 1) {
    cylinder(
      'tank',
      tankGeometry,
      0x3b4146,
      0.6,
      x + (rnd() - 0.5) * Math.max(1, width - 2.4),
      height + 0.95,
      z + (rnd() - 0.5) * Math.max(1, depth - 2.4),
      { receive: false }
    );
  }
  if (style !== 1) {
    box(0x5d6167, 0.7, 1.1, 0.9, 1.1, x + width * 0.25, height + 0.65, z - depth * 0.2);
  }
}

function addEnterableLandmark(
  parent: THREE.Object3D,
  colliders: Collider[],
  zone: LandmarkZone,
  opts: {
    wallColor: number;
    trimColor: number;
    signBg: string;
    signFg: string;
    signText: string;
    height: number;
    interiorColor: number;
    counterColor: number;
    lightColor: number;
  }
): void {
  const { side, z, width, depth } = zone;
  const x = side * (BUILD_LINE + width / 2);
  const h = opts.height;
  const doorW = 2.4;
  const doorH = 2.5;
  const wallT = 0.5;
  const frontX = x - side * (width / 2);
  const frontWallX = frontX + side * (wallT / 2);
  const backWallX = x + side * (width / 2 - wallT / 2);
  const sideSeg = Math.max(0.1, (depth - doorW) / 2);

  box(opts.wallColor, 0.95, width, h, wallT, x, h / 2, z - depth / 2 + wallT / 2);
  box(opts.wallColor, 0.95, width, h, wallT, x, h / 2, z + depth / 2 - wallT / 2);
  box(opts.wallColor, 0.95, wallT, h, depth, backWallX, h / 2, z);
  box(opts.wallColor, 0.95, wallT, h, sideSeg, frontWallX, h / 2, z - depth / 2 + sideSeg / 2);
  box(opts.wallColor, 0.95, wallT, h, sideSeg, frontWallX, h / 2, z + depth / 2 - sideSeg / 2);
  box(opts.wallColor, 0.95, wallT, h - doorH, doorW, frontWallX, doorH + (h - doorH) / 2, z);
  box(0x8a8272, 0.95, width + 0.14, 0.6, depth + 0.14, x, 0.3, z);
  box(opts.trimColor, 0.95, width + 0.24, 0.4, depth + 0.24, x, h + 0.22, z);
  contactShadow(width + 4, depth + 4, x, z, 0.02);

  box(opts.trimColor, 0.95, 0.08, 2.5, 0.12, frontX - side * 0.04, 1.43, z - doorW / 2 - 0.06);
  box(opts.trimColor, 0.95, 0.08, 2.5, 0.12, frontX - side * 0.04, 1.43, z + doorW / 2 + 0.06);
  box(opts.trimColor, 0.95, 0.08, 0.3, doorW + 0.24, frontX - side * 0.04, 2.78, z);

  if (zone.name === 'club') {
    // Neon tubes: a glowing fascia and two vertical strips frame the entrance.
    const neon = glowMat(opts.lightColor);
    const key = `neon:${opts.lightColor}`;
    const fx = frontX - side * 0.09;
    const neonX = frontX - side * 0.13;
    pushBatch(key, unitBox, neon, transform(fx, h - 0.42, z, 0.07, 0.1, depth - 0.9, 0, 0, 0), false, false);
    pushBatch(key, unitBox, neon, transform(fx, 2.98, z - depth / 2 + 0.7, 0.07, 0.07, 1.1, 0, 0, 0), false, false);
    pushBatch(key, unitBox, neon, transform(fx, 2.98, z + depth / 2 - 0.7, 0.07, 0.07, 1.1, 0, 0, 0), false, false);

    // Sign board: a dark backing panel with a lit edge keeps the lettering legible.
    const signWidth = Math.min(5.5, width * 0.7);
    const signBottom = h - 1.55 - signWidth / 8 - 0.16;
    const accent = parseInt(opts.signFg.replace('#', ''), 16);
    box(parseInt(opts.signBg.replace('#', ''), 16), 0.6, 0.1, signWidth / 4 + 0.5, signWidth + 0.5, frontX - side * 0.03, h - 1.55, z);
    pushBatch(key, unitBox, neon, transform(neonX, signBottom, z, 0.05, 0.06, signWidth, 0, 0, 0), false, false);

    // Vertical tubes run from the canopy to the sign, not across the lettering.
    const tubeBottom = 3.1;
    const tubeH = Math.max(0.2, signBottom - tubeBottom);
    pushBatch(key, unitBox, neon, transform(fx, tubeBottom + tubeH / 2, z - doorW / 2 - 0.22, 0.07, tubeH, 0.07, 0, 0, 0), false, false);
    pushBatch(key, unitBox, neon, transform(fx, tubeBottom + tubeH / 2, z + doorW / 2 + 0.22, 0.07, tubeH, 0.07, 0, 0, 0), false, false);

    // Marquee canopy over the pavement, lit from below.
    const canopyColor = new THREE.Color(opts.trimColor).multiplyScalar(0.55).getHex();
    box(canopyColor, 0.72, 1.7, 0.24, doorW + 1.3, frontX - side * 0.85, 3.72, z);
    pushBatch(key, unitBox, neon, transform(frontX - side * 1.68, 3.57, z, 0.09, 0.07, doorW + 1.1, 0, 0, 0), false, false);
    for (const dz of [-0.75, 0, 0.75]) {
      pushBatch(key, unitBox, neon, transform(frontX - side * 1.15, 3.56, z + dz, 0.16, 0.05, 0.16, 0, 0, 0), false, false);
    }

    // Ground-floor windows with glowing sills, flanking the entrance.
    const glass = new THREE.MeshStandardMaterial({
      color: 0x1c2431,
      roughness: 0.22,
      metalness: 0.15,
      emissive: opts.lightColor,
      emissiveIntensity: 0.16
    });
    const glassKey = `clubglass:${opts.lightColor}`;
    for (const wz of [-depth * 0.36, -depth * 0.21, depth * 0.21, depth * 0.36]) {
      box(opts.trimColor, 0.7, 0.05, 1.85, 1.32, frontX - side * 0.035, 2.85, z + wz);
      pushBatch(glassKey, unitBox, glass, transform(fx, 2.85, z + wz, 0.07, 1.5, 1.02, 0, 0, 0), false, false);
      box(opts.trimColor, 0.7, 0.045, 1.5, 0.05, fx, 2.85, z + wz);
      pushBatch(key, unitBox, neon, transform(neonX, 3.64, z + wz, 0.05, 0.06, 1.0, 0, 0, 0), false, false);
    }

    // Upper clerestory row so the tall frontage is not a flat slab.
    box(opts.trimColor, 0.8, 0.05, 0.14, depth - 0.8, frontX - side * 0.035, 4.32, z);
    for (const wz of [-depth * 0.3, 0, depth * 0.3]) {
      box(opts.trimColor, 0.7, 0.05, 1.15, 1.7, frontX - side * 0.035, 4.9, z + wz);
      pushBatch(glassKey, unitBox, glass, transform(fx, 4.9, z + wz, 0.07, 0.95, 1.5, 0, 0, 0), false, false);
      pushBatch(key, unitBox, neon, transform(neonX, 5.42, z + wz, 0.05, 0.06, 1.6, 0, 0, 0), false, false);
    }

    // Gig posters either side of the door.
    for (const pz of [-1.62, 1.62]) {
      box(0x0c0a10, 0.6, 0.06, 1.15, 0.62, frontX - side * 0.05, 1.75, z + pz);
      box(accent, 0.5, 0.04, 0.82, 0.4, frontX - side * 0.095, 1.75, z + pz);
    }
  }
  // Landmark shells get the same lit-window treatment as tall street blocks.
  let windowSeed = Math.abs(Math.floor(x * 31 + z * 17 + h * 7)) % 2147483647 || 1;
  addWindowLights(x, z, width, depth, h, side, () => {
    windowSeed = (windowSeed * 48271) % 2147483647;
    return windowSeed / 2147483647;
  });

  addSign(
    parent,
    opts.signText,
    opts.signBg,
    opts.signFg,
    frontX - side * 0.12,
    h - 1.55,
    z,
    -side * (Math.PI / 2),
    Math.min(5.5, width * 0.7)
  );

  const floorY = 0.06;
  box(opts.interiorColor, 0.95, width - 0.5, 0.1, depth - 0.5, x, floorY, z);
  box(opts.interiorColor, 0.95, 0.14, h - 0.4, depth - 0.5, x + side * (width / 2 - 0.32), (h - 0.4) / 2 + 0.1, z);
  box(opts.interiorColor, 0.95, width - 0.5, h - 0.4, 0.14, x, (h - 0.4) / 2 + 0.1, z + depth / 2 - 0.32);
  box(opts.interiorColor, 0.95, width - 0.5, h - 0.4, 0.14, x, (h - 0.4) / 2 + 0.1, z - depth / 2 + 0.32);

  box(opts.counterColor, 0.95, 2.8, 0.95, 0.7, x + side * (width / 4), 0.55, z);
  box(0xd9d2be, 0.95, 2.9, 0.08, 0.8, x + side * (width / 4), 1.06, z);

  box(opts.counterColor, 0.95, 0.3, 2.0, depth * 0.5, x + side * (width / 2 - 0.6), 1.1, z + depth * 0.18);

  const lampColor = opts.lightColor;
  for (const dz of [-depth * 0.25, depth * 0.25]) {
    pushBatch(
      `lamp:${lampColor}`,
      lampGeometry,
      glowMat(lampColor),
      transform(x, h - 0.7, z + dz, 1, 1, 1, 0, 0, 0),
      false,
      false
    );
    const light = new THREE.PointLight(lampColor, 6, 9, 1.8);
    light.position.set(x, h - 1.2, z + dz);
    if (!IS_ANDROID) parent.add(light);
  }

  colliders.push({ minX: x - width / 2, maxX: x + width / 2, minZ: z - depth / 2, maxZ: z - depth / 2 + wallT });
  colliders.push({ minX: x - width / 2, maxX: x + width / 2, minZ: z + depth / 2 - wallT, maxZ: z + depth / 2 });
  colliders.push({ minX: backWallX - wallT / 2, maxX: backWallX + wallT / 2, minZ: z - depth / 2, maxZ: z + depth / 2 });
  colliders.push({
    minX: frontWallX - wallT / 2,
    maxX: frontWallX + wallT / 2,
    minZ: z - depth / 2,
    maxZ: z - depth / 2 + sideSeg
  });
  colliders.push({
    minX: frontWallX - wallT / 2,
    maxX: frontWallX + wallT / 2,
    minZ: z + depth / 2 - sideSeg,
    maxZ: z + depth / 2
  });
}

function addPalm(
  colliders: Collider[],
  x: number,
  z: number,
  rnd: () => number,
  baseY = SIDEWALK_TOP
): void {
  if (overlapsHighBridgeCorridor(x - 1, x + 1, z - 1, z + 1, 2)) return;
  cylinder('palm-trunk', palmTrunkGeometry, 0x7a6039, 0.95, x, 2.2 + baseY, z, {
    rx: 0,
    ry: 0,
    rz: (rnd() - 0.5) * 0.12,
    receive: false
  });

  for (let i = 0; i < 7; i += 1) {
    const angle = (i / 7) * Math.PI * 2 + rnd() * 0.4;
    box(
      0x3c7d3f,
      0.9,
      0.34,
      0.06,
      2.1,
      x + Math.cos(angle) * 0.8,
      4.35 + baseY,
      z + Math.sin(angle) * 0.8,
      {
        rx: 0.22,
        ry: -angle,
        rz: -0.35 + rnd() * 0.3,
        receive: false
      }
    );
  }

  contactShadow(4.2, 4.2, x, z, baseY + 0.005);
  colliders.push({ minX: x - 0.35, maxX: x + 0.35, minZ: z - 0.35, maxZ: z + 0.35 });
}

function addStreetLight(colliders: Collider[], x: number, z: number, flip: boolean): void {
  if (overlapsHighBridgeCorridor(x - 0.8, x + 0.8, z - 0.8, z + 0.8, 2)) return;
  const dir = flip ? 1 : -1;
  const y0 = SIDEWALK_TOP;
  cylinder('street-pole', poleGeometry, 0x3c4146, 0.7, x, 3.2 + y0, z, { receive: false });
  box(0x3c4146, 0.7, 1.6, 0.09, 0.09, x + dir * 0.8, 6.35 + y0, z, {
    cast: false,
    receive: false
  });
  box(0xe8e2cd, 0.4, 0.7, 0.14, 0.24, x + dir * 1.5, 6.28 + y0, z, { receive: false });
  streetGlowMatrices.push(
    transform(x + dir * 1.5, 6.28 + y0, z + 0.16, 0.9, 0.14, 0.1, 0, 0, 0)
  );
  colliders.push({ minX: x - 0.25, maxX: x + 0.25, minZ: z - 0.25, maxZ: z + 0.25 });
}

function addKiosk(
  colliders: Collider[],
  x: number,
  z: number,
  color: number,
  rnd: () => number
): void {
  if (overlapsHighBridgeCorridor(x - 1.4, x + 1.4, z - 1.6, z + 1.6, 2)) return;
  const y0 = SIDEWALK_TOP;
  box(0xb59d7b, 0.95, 1.9, 1.0, 2.3, x, y0 + 0.5, z);
  box(0x8d7352, 0.95, 1.5, 0.55, 1.8, x, y0 + 1.25, z);
  for (const dx of [-0.82, 0.82]) {
    for (const dz of [-1.0, 1.0]) {
      box(0x6b6255, 0.95, 0.07, 2.15, 0.07, x + dx, y0 + 1.07, z + dz);
    }
  }
  box(color, 0.85, 2.35, 0.09, 2.7, x, y0 + 2.2, z);
  box(0xdcd6c4, 0.95, 2.15, 0.04, 0.5, x, y0 + 1.02, z + 1.25);
  box(0x3f6f4a, 0.95, 0.45, 0.3, 0.4, x + 0.55, y0 + 1.63, z + 0.5);
  box(0xc74c2e, 0.95, 0.35, 0.28, 0.35, x - 0.55, y0 + 1.62, z + 0.35);
  contactShadow(3.4, 3.8, x, z);
  colliders.push({ minX: x - 1.2, maxX: x + 1.2, minZ: z - 1.4, maxZ: z + 1.4 });
  if (rnd() > 0.5) {
    box(0x8b6b45, 0.95, 0.6, 0.5, 0.6, x - 1.0, y0 + 0.25, z + 1.6);
  }
}

function addBin(colliders: Collider[], x: number, z: number): void {
  if (overlapsHighBridgeCorridor(x - 0.6, x + 0.6, z - 0.6, z + 0.6, 2)) return;
  const y0 = SIDEWALK_TOP;
  cylinder('bin', binGeometry, 0x2e6b44, 0.8, x, y0 + 0.4, z, { receive: true });
  contactShadow(1.1, 1.1, x, z);
  colliders.push({ minX: x - 0.3, maxX: x + 0.3, minZ: z - 0.3, maxZ: z + 0.3 });
}

interface BankSpec {
  id: string;
  label: string;
  side: number;
  z: number;
  width: number;
  depth: number;
  height: number;
  wall: number;
  trim: number;
  signBg: string;
  signFg: string;
  amount: number;
}

const BANKS: BankSpec[] = [
  {
    id: 'gtbank',
    label: 'GOLDTRUST BANK',
    side: 1,
    z: -300,
    width: 20,
    depth: 13,
    height: 11,
    wall: 0xdcd5c6,
    trim: 0xf36f21,
    signBg: '#101013',
    signFg: '#f36f21',
    amount: 500
  },
  {
    id: 'firstbank',
    label: 'NORTHSTAR BANK',
    side: -1,
    z: 200,
    width: 19,
    depth: 13,
    height: 12,
    wall: 0xe2dbc9,
    trim: 0x0033a0,
    signBg: '#002a7a',
    signFg: '#f2c94c',
    amount: 500
  },
  {
    id: 'accessbank',
    label: 'HARBOUR BANK',
    side: 1,
    z: 330,
    width: 19,
    depth: 12,
    height: 10,
    wall: 0xe6dfd0,
    trim: 0xf36f21,
    signBg: '#0d1b2a',
    signFg: '#f36f21',
    amount: 500
  }
];

function buildAtmBooth(
  parent: THREE.Group,
  colliders: Collider[],
  x: number,
  z: number,
  side: number,
  bank: string
): void {
  const y0 = SIDEWALK_TOP;
  const depth = 1.5; // across the sidewalk, towards the road
  const width = 2.9; // along the road
  box(0xe8e2d2, 0.9, depth, 2.7, width, x, y0 + 1.35, z);
  box(0x2f3944, 0.85, depth + 0.35, 0.18, width + 0.35, x, y0 + 2.8, z);
  box(0x1a222b, 0.4, 0.08, 1.05, 1.15, x - side * (depth / 2 + 0.04), y0 + 1.72, z);
  box(0x39c97a, 0.35, 0.03, 0.78, 0.88, x - side * (depth / 2 + 0.09), y0 + 1.68, z);
  box(0x262d34, 0.5, 0.22, 0.32, 0.52, x - side * (depth / 2 + 0.12), y0 + 1.13, z);
  box(0xd7d0bf, 0.85, 0.9, 0.1, width + 0.2, x - side * 0.3, y0 + 2.62, z);
  addSign(parent, `ATM · ${bank}`, '#10202c', '#7ef0b0', x - side * (depth / 2 + 0.16), y0 + 3.45, z, -side * (Math.PI / 2), 2.6);
  contactShadow(width + 1.2, depth + 1.4, x, z);
  colliders.push({
    minX: Math.min(x - depth / 2, x + depth / 2),
    maxX: Math.max(x - depth / 2, x + depth / 2),
    minZ: z - width / 2,
    maxZ: z + width / 2
  });
}

function addBank(
  parent: THREE.Group,
  colliders: Collider[],
  buildings: Collider[],
  spec: BankSpec,
  atms: ServiceSpot[]
): void {
  const x = spec.side * (BUILD_LINE + spec.width / 2);
  const z = spec.z;
  const frontX = x - spec.side * (spec.width / 2);
  addBuilding(
    colliders,
    buildings,
    x,
    z,
    {
      width: spec.width,
      depth: spec.depth,
      height: spec.height,
      color: spec.wall,
      trim: spec.trim,
      side: spec.side,
      style: 1
    },
    () => 0.5
  );

  addSign(
    parent,
    spec.label,
    spec.signBg,
    spec.signFg,
    frontX - spec.side * 0.5,
    spec.height - 1.6,
    z,
    -spec.side * (Math.PI / 2),
    Math.min(9.2, spec.width * 0.62)
  );

  // Entrance canopy, columns and glass doors.
  box(spec.trim, 0.8, 1.25, 0.24, 5.4, frontX - spec.side * 1.0, 3.3, z);
  for (const dz of [-2.3, 2.3]) {
    box(0xd0c8b6, 0.85, 0.16, 3.1, 0.16, frontX - spec.side * 1.55, 1.55, z + dz);
  }
  box(0x2b3d4a, 0.35, 0.1, 2.4, 2.8, frontX - spec.side * 0.07, 1.2, z);
  box(0xd9d2be, 0.7, 0.06, 0.1, 0.1, frontX - spec.side * 0.15, 1.25, z);
  box(0xf0ead8, 0.9, 0.12, 0.22, spec.width * 0.72, frontX - spec.side * 0.05, 0.55, z);

  // ATM booth at the kerb, beside the entrance.
  const boothZ = z + spec.depth / 2 - 1.6;
  buildAtmBooth(parent, colliders, spec.side * (ROAD_HALF + 3.1), boothZ, spec.side, spec.label);
  atms.push({
    id: `atm-${spec.id}`,
    kind: 'atm',
    label: `${spec.label.toUpperCase()} ATM`,
    x: spec.side * (ROAD_HALF + 1.75),
    z: boothZ,
    facing: -spec.side * (Math.PI / 2),
    withdrawalAmount: spec.amount
  });
}

const POS_ACCENTS = [0xc94b33, 0x2f7f5b, 0x2f6fa8, 0xd4a12f, 0x8f2f5c];

function addPosStand(
  parent: THREE.Group,
  colliders: Collider[],
  side: number,
  z: number,
  accent: number
): ServiceSpot {
  const y0 = SIDEWALK_TOP;
  const x = side * (ROAD_HALF + 3.05);
  // Table.
  box(0x8a6b45, 0.95, 1.95, 0.76, 0.98, x, y0 + 0.38, z);
  box(0xb08a5a, 0.9, 2.05, 0.08, 1.08, x, y0 + 0.8, z);
  // POS terminal, cash box and a phone.
  box(0x22262b, 0.5, 0.3, 0.17, 0.44, x, y0 + 0.93, z);
  box(0x39c97a, 0.35, 0.03, 0.1, 0.31, x - side * 0.06, y0 + 0.92, z);
  box(0x2f6b4a, 0.8, 0.52, 0.3, 0.4, x + 0.62, y0 + 0.95, z);
  box(0xe8e2d2, 0.6, 0.16, 0.02, 0.34, x - 0.58, y0 + 0.85, z + 0.12);
  // Umbrella.
  box(0x8a8f96, 0.7, 0.08, 2.5, 0.08, x - side * 0.5, y0 + 1.25, z);
  for (let i = 0; i < 4; i += 1) {
    box(i % 2 === 0 ? 0xf0ece0 : accent, 0.9, 2.7, 0.09, 0.68, x - side * 0.5, y0 + 2.46, z - 1.02 + i * 0.68);
  }
  // Painted board so the stand reads from the road.
  addSign(parent, 'POS · TRANSFER', '#0b1c2c', '#ffd23f', x - side * 1.12, y0 + 1.55, z, -side * (Math.PI / 2), 2.1);
  contactShadow(2.8, 2.0, x, z);
  colliders.push({
    minX: Math.min(x - 1.05, x + 1.05),
    maxX: Math.max(x - 1.05, x + 1.05),
    minZ: z - 0.65,
    maxZ: z + 0.65
  });
  return {
    id: `pos-${side}-${z}`,
    kind: 'pos',
    label: 'POS AGENT',
    x: side * (ROAD_HALF + 1.8),
    z,
    facing: -side * (Math.PI / 2),
    withdrawalAmount: 250
  };
}

function inLandmarkZone(z: number, side: number, zones: LandmarkZone[], margin = 4): boolean {
  return zones.some(
    (lz) => lz.side === side && z > lz.z - lz.depth / 2 - margin && z < lz.z + lz.depth / 2 + margin
  );
}

function nearCross(z: number, margin: number): boolean {
  return CROSS_ZS.some((cz) => Math.abs(z - cz) < CROSS_HALF + margin);
}

/** Split a range into the stretches between cross streets. */
function buildSegments(
  from: number,
  to: number,
  crossZs: readonly number[] = CROSS_ZS,
  margin = 1.5
): Array<[number, number]> {
  const segments: Array<[number, number]> = [];
  let start = from;
  for (const cz of crossZs) {
    if (cz + CROSS_HALF + margin <= start) continue;
    if (cz - CROSS_HALF - margin >= to) break;
    const end = Math.max(start, cz - CROSS_HALF - margin);
    if (end - start > 1) segments.push([start, end]);
    start = Math.max(start, cz + CROSS_HALF + margin);
  }
  if (to - start > 1) segments.push([start, to]);
  return segments;
}

/**
 * True only where tarmac is actually rendered. The old helper let the Kano
 * boulevard and avenues run forever, so the lake and the duplicate cities had
 * phantom roads; cross streets also ran a few metres past their trimmed ends.
 */
function isRoadAt(x: number, z: number, includeCauseway = true): boolean {
  if (activeRoadNetwork && isRoadOnNetwork(activeRoadNetwork, x, z)) return true;
  return includeCauseway && onCauseway(x, z);
}

/** True inside the airport perimeter, where no city blocks may be generated. */
function inAirportGrounds(x: number, z: number): boolean {
  const dx = x - AIRPORT_X;
  const dz = z - AIRPORT_Z;
  return dx * dx + dz * dz <= AIRPORT_R * AIRPORT_R;
}

/**
 * East end of a cross street. Cross streets run to the world edge, except the
 * one the airport was built across: that arm stops at the perimeter fence so
 * no tarmac, paint or traffic ever reaches the apron.
 */
export function crossStreetEndX(cz: number): number {
  const corridor = Math.abs(cz - AIRPORT_Z);
  // The road band must actually reach into the airport circle.
  if (corridor >= AIRPORT_R) return WORLD_HALF_X;
  const reach = Math.sqrt(AIRPORT_R * AIRPORT_R - corridor * corridor);
  return Math.min(WORLD_HALF_X, AIRPORT_X - reach);
}

function onCrossBayBridge(x: number, z: number): boolean {
  if (x < WEST_DISTRICT_MAX_X || x > WEST_SHORE_X) return false;
  return CROSS_ZS.some((cz) => Math.abs(z - cz) <= CROSS_HALF + 4.5);
}

function onRiverBridgeDeck(x: number, z: number): boolean {
  return (
    x > RIVER_MIN_X &&
    x < RIVER_MAX_X &&
    CROSS_ZS.some((cz) => Math.abs(z - cz) <= CROSS_HALF + 2.1)
  );
}

/**
 * Kofar Mata — the historic quarter built around the old city gate.
 * Everything is laid out inside the reserved KOFAR_MATA_* bounds so it never
 * collides with the procedural blocks. The wall runs east-west with a real
 * walk-through gate; the dye pits and compounds fill the old town behind it.
 */
function buildKofarMata(
  group: THREE.Group,
  colliders: Collider[],
  buildings: Collider[],
  rnd: () => number
): void {
  const wallZ = -232;
  const wallMinX = KOFAR_MATA_MIN_X + 4;
  const wallMaxX = KOFAR_MATA_MAX_X - 4;
  const gateMinX = -102;
  const gateMaxX = -84;
  const gateCX = (gateMinX + gateMaxX) / 2;
  const gateW = gateMaxX - gateMinX;
  const wallH = 8.2;
  const wallT = 3.6;
  const mud = 0xb08d5f;
  const mudDark = 0x8f6f47;
  const cream = 0xd8bf94;

  // ── City wall: two runs either side of the gate opening ──
  for (const [x0, x1] of [[wallMinX, gateMinX], [gateMaxX, wallMaxX]] as Array<[number, number]>) {
    const cx = (x0 + x1) / 2;
    const w = x1 - x0;
    box(mud, 0.98, w, wallH, wallT, cx, wallH / 2, wallZ);
    box(mudDark, 0.98, w + 0.5, 0.45, wallT + 0.5, cx, 0.22, wallZ);
    for (let x = x0 + 1.6; x < x1 - 1; x += 3) {
      box(mud, 0.95, 1.8, 1.3, wallT + 0.2, x, wallH + 0.65, wallZ);
    }
    colliders.push({
      minX: x0, maxX: x1,
      minZ: wallZ - wallT / 2, maxZ: wallZ + wallT / 2,
      minY: 0, maxY: wallH + 1.3
    });
  }

  // ── Flanking gate towers ──
  for (const tx of [gateMinX - 3.2, gateMaxX + 3.2]) {
    box(mud, 0.95, 6.4, 11.5, 6.4, tx, 5.75, wallZ);
    box(cream, 0.95, 7, 0.5, 7, tx, 11.6, wallZ);
    for (const dx of [-2.2, 2.2]) {
      for (const dz of [-2.2, 2.2]) {
        box(mud, 0.95, 1.5, 1.5, 1.5, tx + dx, 12.4, wallZ + dz);
      }
    }
    colliders.push({
      minX: tx - 3.2, maxX: tx + 3.2,
      minZ: wallZ - 3.2, maxZ: wallZ + 3.2,
      minY: 0, maxY: 13.2
    });
  }

  // ── Gate arch above the walk-through opening ──
  box(mud, 0.95, gateW, 2.2, wallT + 1.2, gateCX, 7.1, wallZ);
  box(cream, 0.9, gateW + 1, 0.35, wallT + 1.6, gateCX, 8.35, wallZ);
  for (let i = 0; i < 7; i += 1) {
    const ax = gateMinX + 1.4 + i * (gateW - 2.8) / 6;
    const ay = 5.9 + Math.sin((i / 6) * Math.PI) * 1.35;
    box(mudDark, 0.9, 1.05, 0.8, wallT + 1.45, ax, ay, wallZ);
  }
  // Gatehouse sign, readable from the boulevard side of the wall.
  addSign(group, 'KOFAR MATA', '#3b2a17', '#ffd97a', gateCX, 10.0, wallZ + 2.1, 0, 9);
  addSign(group, 'ANCIENT CITY WALL', '#3b2a17', '#e8c98a', wallMinX + 16, 5.6, wallZ + 2.1, 0, 8);

  // ── Dye pits (the rigs) behind the gate ──
  const dyeColors = [0x1c3f8f, 0x2f6fa8, 0x6b3f96, 0x1f7a5c, 0xa8532c, 0x244a8c];
  const pits: Array<[number, number]> = [
    [-130, -260], [-115, -260], [-100, -260],
    [-130, -276], [-115, -276], [-100, -276],
    [-70, -260], [-70, -276], [-55, -268]
  ];
  pits.forEach(([px, pz], i) => {
    box(0x7a5c38, 0.95, 8.2, 0.18, 8.2, px, 0.09, pz);
    cylinder('dye-pit-rim', dyePitRimGeometry, mudDark, 0.97, px, 0.5, pz);
    cylinder('dye-pit-water', dyePitWaterGeometry, dyeColors[i % dyeColors.length], 0.28, px, 0.88, pz, {
      cast: false
    });
    colliders.push({
      minX: px - 3.6, maxX: px + 3.6,
      minZ: pz - 3.6, maxZ: pz + 3.6
    });
  });
  addSign(group, 'KOFAR MATA DYE PITS', '#243a52', '#ffe08a', -92, 3.6, -294, 0, 9);

  // ── Traditional flat-roofed mud-brick compounds ──
  const compounds: Array<[number, number, number, number]> = [
    [-134, -214, 12, 9], [-116, -214, 10, 8], [-58, -218, 11, 9],
    [-142, -298, 11, 9], [-122, -302, 10, 8], [-46, -298, 11, 9],
    [-84, -306, 9, 8]
  ];
  const earthTones = [0xa8845c, 0xb8956a, 0xc4a77a, 0x9c7a52];
  for (const [bx, bz, bw, bd] of compounds) {
    const bh = 4.4 + rnd() * 2.2;
    addBuilding(colliders, buildings, bx, bz, {
      width: bw,
      depth: bd,
      height: bh,
      color: earthTones[Math.floor(rnd() * earthTones.length)],
      trim: 0x7a5c38,
      side: 0,
      style: 5
    }, rnd);
    box(0x7a5c38, 0.95, bw + 0.4, 0.4, bd + 0.4, bx, bh + 0.35, bz);
  }

  // ── Cloth stalls and shading trees around the gate approach ──
  for (const [sx, sz, awning] of [
    [-72, -222, 0xc94b33], [-56, -248, 0x2f7f5b], [-138, -248, 0xd4a12f]
  ] as Array<[number, number, number]>) {
    box(0x8a6b45, 0.9, 4, 0.25, 3, sx, 1.0, sz);
    box(awning, 0.8, 4.4, 0.15, 3.4, sx, 2.6, sz, { rz: 0.12 });
    for (const dx of [-1.8, 1.8]) {
      box(0x6b5335, 0.9, 0.15, 2.4, 0.15, sx + dx, 1.3, sz - 1.4);
    }
    colliders.push({ minX: sx - 2, maxX: sx + 2, minZ: sz - 1.5, maxZ: sz + 1.5 });
  }
  for (const [tx, tz] of [[-146, -208], [-36, -306], [-62, -208], [-146, -308]]) {
    addPalm(colliders, tx, tz, rnd, 0);
  }
}

/** Build a displaced terrain grid for one of the expansion regions. */
function buildTerrainGrid(
  group: THREE.Group,
  minX: number,
  maxX: number,
  minZ: number,
  maxZ: number,
  height: (x: number, z: number) => number,
  lowColor: number,
  highColor: number,
  segments = 64
): void {
  const geo = new THREE.PlaneGeometry(maxX - minX, maxZ - minZ, segments, segments);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const low = new THREE.Color(lowColor);
  const high = new THREE.Color(highColor);
  const tmp = new THREE.Color();
  const cx = (minX + maxX) / 2;
  const cz = (minZ + maxZ) / 2;
  for (let i = 0; i < pos.count; i += 1) {
    const wx = pos.getX(i) + cx;
    const wz = pos.getZ(i) + cz;
    const h = height(wx, wz);
    pos.setY(i, h);
    const t = Math.min(1, Math.max(0, h / 45));
    tmp.copy(low).lerp(high, t);
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true })
  );
  mesh.position.set(cx, 0, cz);
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  group.add(mesh);
}

/**
 * A smooth ribbon road that follows the terrain height at every point. Corners
 * are mitered: both edges of adjoining segments meet at the same vertex, so a
 * bend never leaves a wedge gap or a folded-over flap.
 */
function buildRibbonRoad(
  group: THREE.Group,
  points: Array<[number, number]>,
  width: number,
  height: (x: number, z: number) => number,
  color = 0x3f4246
): void {
  const verts: number[] = [];
  const indices: number[] = [];
  const halfWidth = width / 2;
  for (let i = 0; i < points.length; i += 1) {
    const [x, z] = points[i];
    const before = points[Math.max(0, i - 1)];
    const after = points[Math.min(points.length - 1, i + 1)];
    const insetDir = (from: [number, number], to: [number, number]): [number, number] => {
      const dx = to[0] - from[0];
      const dz = to[1] - from[1];
      const len = Math.hypot(dx, dz) || 1;
      return [dx / len, dz / len];
    };
    const incoming = i === 0
      ? insetDir(points[i], after)
      : insetDir(before, points[i]);
    const outgoing = i === points.length - 1
      ? incoming
      : insetDir(points[i], after);
    // Surface normals of the two adjoining segments.
    const n1: [number, number] = [-incoming[1], incoming[0]];
    const n2: [number, number] = [-outgoing[1], outgoing[0]];
    let nx = n1[0] + n2[0];
    let nz = n1[1] + n2[1];
    const normalLen = Math.hypot(nx, nz);
    if (normalLen < 1e-5) {
      nx = n1[0];
      nz = n1[1];
    } else {
      nx /= normalLen;
      nz /= normalLen;
    }
    // Stretch the shared offset so the road keeps its width through the bend.
    // Clamping avoids a spike if a future point list doubles back sharply.
    const alignment = Math.max(0.4, nx * n1[0] + nz * n1[1]);
    const offset = THREE.MathUtils.clamp(halfWidth / alignment, halfWidth, halfWidth * 2.2);
    const y = height(x, z) + 0.09;
    verts.push(x + nx * offset, y, z + nz * offset, x - nx * offset, y, z - nz * offset);
    if (i < points.length - 1) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const road = new THREE.Mesh(
    geo,
    new THREE.MeshStandardMaterial({ color, roughness: 0.96, side: THREE.DoubleSide })
  );
  road.receiveShadow = true;
  group.add(road);
}

/** Winding road up through the Plateau massif, with guard rails on the bends. */
function buildMountainPass(group: THREE.Group, colliders: Collider[]): void {
  const pass = MOUNTAIN_PASS_POINTS;
  buildRibbonRoad(group, pass, 13, plateauHeightAt, 0x3c4044);
  // Painted centre line and roadside posts on every other bend.
  const line: number[] = [];
  for (let i = 0; i < pass.length - 1; i += 1) {
    const [x1, z1] = pass[i];
    const [x2, z2] = pass[i + 1];
    const steps = 6;
    for (let s = 0; s < steps; s += 1) {
      if (s % 2 !== 0) continue;
      const t = s / steps;
      const x = x1 + (x2 - x1) * t;
      const z = z1 + (z2 - z1) * t;
      line.push(x, plateauHeightAt(x, z) + 0.11, z);
    }
  }
  const dashGeo = new THREE.BufferGeometry();
  dashGeo.setAttribute('position', new THREE.Float32BufferAttribute(line, 3));
  group.add(new THREE.Points(
    dashGeo,
    new THREE.PointsMaterial({ color: 0xe8e2cf, size: 0.5, sizeAttenuation: true })
  ));
  for (let i = 1; i < pass.length - 1; i += 2) {
    const [x, z] = pass[i];
    const prev = pass[i - 1];
    const next = pass[i + 1];
    const dx = next[0] - prev[0];
    const dz = next[1] - prev[1];
    const len = Math.hypot(dx, dz) || 1;
    const y = plateauHeightAt(x, z);
    for (const side of [-1, 1]) {
      const px = x + (-dz / len) * side * 7.4;
      const pz = z + (dx / len) * side * 7.4;
      box(0xd8d2c4, 0.9, 0.28, 0.95, 0.28, px, y + 0.55, pz, { receive: false });
      colliders.push({ minX: px - 0.2, maxX: px + 0.2, minZ: pz - 0.2, maxZ: pz + 0.2 });
    }
  }
}

/** A lake with a sandy bed, foam ring, jetties and slow-moving boats. */
function buildLakeChad(group: THREE.Group, colliders: Collider[]): void {
  const bed = new THREE.Mesh(
    new THREE.PlaneGeometry(LAKE_RX * 2, LAKE_RZ * 2),
    mat(0x9c8a68, 1)
  );
  bed.rotation.x = -Math.PI / 2;
  bed.position.set(LAKE_CX, LAKE_BOTTOM_Y, LAKE_CZ);
  bed.receiveShadow = true;
  group.add(bed);

  const water = new THREE.Mesh(
    new THREE.CircleGeometry(1, 72),
    new THREE.MeshStandardMaterial({
      color: 0x2e7f96, roughness: 0.3, metalness: 0.15, transparent: true, opacity: 0.92
    })
  );
  water.rotation.x = -Math.PI / 2;
  water.scale.set(LAKE_RX, LAKE_RZ, 1);
  water.position.set(LAKE_CX, LAKE_SURFACE_Y, LAKE_CZ);
  water.receiveShadow = true;
  group.add(water);

  const foam = new THREE.Mesh(
    new THREE.RingGeometry(0.965, 1, 72),
    new THREE.MeshBasicMaterial({ color: 0xd6f2f0, transparent: true, opacity: 0.4, depthWrite: false })
  );
  foam.rotation.x = -Math.PI / 2;
  foam.scale.set(LAKE_RX, LAKE_RZ, 1);
  foam.position.set(LAKE_CX, LAKE_SURFACE_Y + 0.02, LAKE_CZ);
  group.add(foam);

  // Fishing jetties on the north and west shores.
  for (const [jx, jz, yaw] of [
    [LAKE_CX - 120, LAKE_MIN_Z + 46, 0],
    [LAKE_MIN_X + 44, LAKE_CZ + 60, Math.PI / 2]
  ] as Array<[number, number, number]>) {
    box(0x8a6b45, 0.95, 4, 0.25, 20, jx, 0.1, jz, { ry: yaw });
    for (const off of [-7, 0, 7]) {
      const px = jx + Math.cos(yaw) * off;
      const pz = jz - Math.sin(yaw) * off;
      box(0x6b5335, 0.9, 0.3, 1.1, 0.3, px + (yaw ? 1.8 : 0), 0.55, pz + (yaw ? 0 : 1.8));
    }
    colliders.push({
      minX: jx - 10, maxX: jx + 10, minZ: jz - 2, maxZ: jz + 2
    });
  }
  addSign(group, 'LAKE CHAD BASIN', '#123a4a', '#ffe08a', LAKE_CX, 4, LAKE_MIN_Z + 20, 0, 10);
}

/**
 * The Lake Chad crossing: a raised Onitsha-style bridge with approach ramps,
 * tall piers and parapets. The downhill exit feeds a curved shore connector so
 * the second city is reachable at street level from the east bank.
 */
function buildLakeCrossing(group: THREE.Group): void {
  const x = LAKE_FLYOVER_X;
  const approach = SCENIC_ROADS[1];
  const bridge = SCENIC_ROADS[2];
  const exit = SCENIC_ROADS[3];
  const south = SOUTH_CONNECTOR_ROAD;

  // Four continuous ribbons: desert-highway approach, raised lake crossing,
  // downhill exit and south state connector. Each ribbon uses its own width so
  // the 16 m desert approach tapers neatly into the 14 m bridge deck.
  buildRibbonRoad(group, approach.points, approach.halfWidth * 2, () => 0, 0x3f4246);
  buildRibbonRoad(group, bridge.points, bridge.halfWidth * 2, lakeBridgeHeightAt, 0x42474b);
  buildRibbonRoad(group, exit.points, exit.halfWidth * 2, () => 0, 0x3f4246);
  buildRibbonRoad(group, south.points, south.halfWidth * 2, () => 0, 0x3f4246);

  // Centre line dashes along the full route. The shore roads bend towards the
  // new city, so walk each segment instead of assuming the road runs straight.
  const dashes: number[] = [];
  let dashIndex = 0;
  for (const road of [approach, bridge, exit, south]) {
    for (let i = 0; i < road.points.length - 1; i += 1) {
      const [ax, az] = road.points[i];
      const [bx, bz] = road.points[i + 1];
      const length = Math.hypot(bx - ax, bz - az);
      if (length < 0.01) continue;
      for (let d = 0; d < length; d += 12) {
        if (dashIndex % 2 !== 0) {
          dashIndex += 1;
          continue;
        }
        dashIndex += 1;
        const t = d / length;
        const dx = ax + (bx - ax) * t;
        const dz = az + (bz - az) * t;
        dashes.push(dx, (road === bridge ? lakeBridgeHeightAt(dx, dz) : 0) + 0.12, dz);
      }
    }
  }
  const dashGeo = new THREE.BufferGeometry();
  dashGeo.setAttribute('position', new THREE.Float32BufferAttribute(dashes, 3));
  group.add(new THREE.Points(
    dashGeo,
    new THREE.PointsMaterial({ color: 0xf0e9d2, size: 0.5, sizeAttenuation: true })
  ));

  // Tall Onitsha-style piers carry the deck above the inland sea. Each pier
  // gets a wide cap so the span reads as a real high bridge from the water.
  for (let z = LAKE_MIN_Z + 30; z <= LAKE_MAX_Z - 30; z += 85) {
    const y = lakeHighBridgeHeightAt(x, z);
    if (y <= 0 || !inLakeChad(x, z)) continue;
    const height = y - LAKE_BOTTOM_Y;
    box(0x9a9d9a, 0.95, 3.2, height, 3.2, x, (y + LAKE_BOTTOM_Y) / 2, z);
    box(0xb9bcb8, 0.95, 7.2, 0.7, 4.4, x, y - 0.45, z);
    for (const side of [-1, 1]) {
      box(0x8f9490, 0.95, 1.1, height * 0.82, 1.1, x + side * 3.4,
        (y + LAKE_BOTTOM_Y) / 2, z, { rz: side * 0.18 });
    }
  }
  // Parapets follow the ramp profile instead of sitting at one flat height.
  for (const side of [-1, 1]) {
    const railX = x + side * (LAKE_FLYOVER_HALF_WIDTH + 0.1);
    for (let z = LAKE_FLYOVER_START_Z; z <= LAKE_FLYOVER_END_Z; z += 20) {
      const y = lakeHighBridgeHeightAt(x, z);
      box(0xc4c2ba, 0.9, 0.24, 1.25, 0.24, railX, y + 0.72, z);
    }
  }

  addSign(group, 'LAKE CHAD HIGH BRIDGE', '#123a4a', '#ffe08a', x,
    lakeHighBridgeHeightAt(x, LAKE_RAMP_IN_END_Z) + 4.2, LAKE_RAMP_IN_END_Z, 0, 11);
  addSign(group, 'MALAFA LAKE RESORT', '#123a4a', '#ffe08a', 1120, 4, 1388, 0, 9);
}

/**
 * A second full city grid on the south shore of Lake Chad. It deliberately
 * reuses Kano's x-coordinates and the same instanced builders; only the z grid
 * is shifted. That keeps roads, width lookups, collision indexing, minimap
 * projection and save coordinates compatible with the original city.
 */
function buildSouthCity(
  group: THREE.Group,
  colliders: Collider[],
  buildings: Collider[],
  centreZ = SOUTH_CITY_CENTER_Z,
  seed = 77200261
): void {
  const rnd = seededRandom(seed);
  const cityMinX = -WORLD_HALF_X;
  const cityMaxX = WORLD_HALF_X;
  const minZ = centreZ - ROAD_LENGTH / 2;
  const maxZ = centreZ + ROAD_LENGTH / 2;
  const crossZs = CROSS_ZS.map((z) => z + centreZ);

  // One landmass under every duplicate; adding it per city would z-fight.
  if (centreZ === SOUTH_CITY_CENTER_Z) {
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(
        SOUTH_STATE_MAX_X - SOUTH_STATE_MIN_X,
        SOUTH_STATE_MAX_Z - SOUTH_STATE_MIN_Z
      ),
      mat(0x71895b, 1)
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(
      (SOUTH_STATE_MIN_X + SOUTH_STATE_MAX_X) / 2,
      -0.04,
      (SOUTH_STATE_MIN_Z + SOUTH_STATE_MAX_Z) / 2
    );
    ground.receiveShadow = true;
    group.add(ground);
  }

  const nearSouthCross = (z: number, margin: number): boolean =>
    crossZs.some((cz) => Math.abs(z - cz) < CROSS_HALF + margin);
  const edgeZSegments: Array<[number, number]> = [];
  {
    let start = minZ;
    for (const cz of crossZs) {
      const end = Math.max(start, cz - CROSS_HALF - 6.5);
      if (end - start > 1) edgeZSegments.push([start, end]);
      start = Math.max(start, cz + CROSS_HALF + 6.5);
    }
    if (maxZ - start > 1) edgeZSegments.push([start, maxZ]);
  }
  const xSidewalkCuts = [
    { at: 0, half: ROAD_HALF + 0.34 },
    ...SIDE_ROADS.map((sx) => ({ at: sx, half: roadHalfFor(sx) + 1.5 }))
  ].sort((a, b) => a.at - b.at);
  const crossSidewalkSegments: Array<[number, number]> = [];
  {
    let start = cityMinX;
    for (const cut of xSidewalkCuts) {
      const end = Math.max(start, cut.at - cut.half);
      if (end - start > 1) crossSidewalkSegments.push([start, end]);
      start = Math.max(start, cut.at + cut.half);
    }
    if (cityMaxX - start > 1) crossSidewalkSegments.push([start, cityMaxX]);
  }

  // boulevard
  box(0x3f4246, 1, ROAD_HALF * 2, 0.2, ROAD_LENGTH, 0, -0.1, centreZ);
  for (const edgeX of [-(ROAD_HALF - 0.5), ROAD_HALF - 0.5]) {
    for (const [z0, z1] of edgeZSegments) {
      box(0xe8e2cf, 0.95, 0.16, 0.012, z1 - z0, edgeX, 0.013, (z0 + z1) / 2);
    }
  }
  for (const cx of [-0.22, 0.22]) {
    box(0xe6c445, 0.95, 0.12, 0.012, ROAD_LENGTH, cx, 0.013, centreZ);
  }
  for (const laneX of [-7.33, -3.67, 3.67, 7.33]) {
    for (let z = minZ + 3; z < maxZ - 8; z += 12) {
      if (nearSouthCross(z + 2, 9)) continue;
      box(0xe8e2cf, 0.95, 0.14, 0.012, 4, laneX, 0.013, z + 2);
    }
  }

  // parallel avenues and ring roads
  for (const sx of SIDE_ROADS) {
    const halfWidth = roadHalfFor(sx);
    box(0x3f4246, 1, halfWidth * 2, 0.2, ROAD_LENGTH, sx, -0.1, centreZ);
    for (const cx of [sx - 0.22, sx + 0.22]) {
      box(0xe6c445, 0.95, 0.12, 0.012, ROAD_LENGTH, cx, 0.013, centreZ);
    }
    for (const laneOffset of [-halfWidth * 0.52, halfWidth * 0.52]) {
      for (let z = minZ + 3; z < maxZ - 8; z += 12) {
        if (nearSouthCross(z + 2, 9)) continue;
        box(0xe8e2cf, 0.95, 0.14, 0.012, 4, sx + laneOffset, 0.013, z + 2);
      }
    }
    for (const edgeX of [sx - halfWidth + 0.5, sx + halfWidth - 0.5]) {
      for (const [z0, z1] of edgeZSegments) {
        box(0xe8e2cf, 0.95, 0.16, 0.012, z1 - z0, edgeX, 0.013, (z0 + z1) / 2);
      }
    }
  }

  // cross streets
  const crossSpan = cityMaxX - cityMinX;
  const crossMidX = (cityMinX + cityMaxX) / 2;
  for (const cz of crossZs) {
    box(0x3f4246, 1, crossSpan, 0.2, CROSS_HALF * 2, crossMidX, -0.1, cz);
    for (const dz of [-0.22, 0.22]) {
      box(0xe6c445, 0.95, crossSpan, 0.012, 0.12, crossMidX, 0.013, cz + dz);
    }
    for (const laneOffset of [-CROSS_HALF * 0.52, CROSS_HALF * 0.52]) {
      for (let x = cityMinX + 4; x < cityMaxX - 8; x += 12) {
        if (Math.abs(x + 2) < ROAD_HALF + 10) continue;
        if (SIDE_ROADS.some((sx) => Math.abs(x + 2 - sx) < roadHalfFor(sx) + 10)) continue;
        box(0xe8e2cf, 0.95, 4, 0.012, 0.14, x + 2, 0.013, cz + laneOffset);
      }
    }
    for (const edgeZ of [cz - CROSS_HALF + 0.5, cz + CROSS_HALF - 0.5]) {
      for (const [x0, x1] of crossSidewalkSegments) {
        if (x1 - x0 <= 1) continue;
        box(0xe8e2cf, 0.95, x1 - x0, 0.012, 0.16, (x0 + x1) / 2, 0.013, edgeZ);
      }
    }

    // Busy junction borders stay in the box batch instead of adding seven
    // transparent planes per city.
    for (const borderZ of [cz - CROSS_HALF + 0.4, cz + CROSS_HALF - 0.4]) {
      box(0xd8ac32, 0.95, ROAD_HALF * 2 - 0.6, 0.012, 0.14, 0, 0.018, borderZ);
    }
    for (const borderX of [-(ROAD_HALF - 0.4), ROAD_HALF - 0.4]) {
      box(0xd8ac32, 0.95, 0.14, 0.012, CROSS_HALF * 2 - 0.6, borderX, 0.018, cz);
    }

    // zebras and stop lines at the boulevard junction
    for (const dir of [-1, 1]) {
      box(0xe8e2cf, 0.95, ROAD_HALF - 1.4, 0.014, 0.34,
        dir * (ROAD_HALF / 2 + 0.35), 0.014, cz + dir * (CROSS_HALF + 5.6));
      for (let i = 0; i < 18; i += 1) {
        box(0xece7d8, 0.95, 0.56, 0.015, 3.8, -9.8 + i * 1.12, 0.015,
          cz + dir * (CROSS_HALF - 1.8));
      }
      box(0xe8e2cf, 0.95, 0.34, 0.014, CROSS_HALF - 1.4,
        dir * (ROAD_HALF + 5.6), 0.014, cz - dir * (CROSS_HALF / 2 + 0.3));
    }
    for (const [x0, x1] of crossSidewalkSegments) {
      const len = x1 - x0;
      if (len <= 1) continue;
      const cx = (x0 + x1) / 2;
      for (const dz of [-(CROSS_HALF + 1.5), CROSS_HALF + 1.5]) {
        box(0xaba494, 0.95, len, 0.18, 3, cx, 0.09, cz + dz);
      }
    }
  }

  // boulevard kerbs and paved footways
  for (const side of [-1, 1]) {
    box(0x928b7c, 0.95, 0.34, 0.18, ROAD_LENGTH, side * (ROAD_HALF + 0.17), 0.09, centreZ);
  }
  for (let z = minZ; z < maxZ; z += 12) {
    const slabZ = z + 6;
    if (nearSouthCross(slabZ, 5)) continue;
    const shade = Math.abs(z / 12) % 2 === 0 ? 0xaba494 : 0xb2ab9b;
    for (const side of [-1, 1]) {
      box(shade, 0.95, 6, 0.18, 12, side * (ROAD_HALF + 3.3), 0.09, slabZ);
    }
    box(0x8f8879, 0.95, 0.4, 0.02, 12, -ROAD_HALF - 0.6, 0.185, slabZ);
    box(0x8f8879, 0.95, 0.4, 0.02, 12, ROAD_HALF + 0.6, 0.185, slabZ);
  }
  const southZSegments = buildSegments(minZ, maxZ, crossZs);
  for (const sx of SIDE_ROADS) {
    const halfWidth = roadHalfFor(sx);
    for (const [z0, z1] of southZSegments) {
      const len = z1 - z0;
      if (len <= 1) continue;
      const cz = (z0 + z1) / 2;
      const shade = Math.abs(Math.round(cz / 12)) % 2 === 0 ? 0xaba494 : 0xb2ab9b;
      for (const dx of [-(halfWidth + 1.5), halfWidth + 1.5]) {
        box(shade, 0.95, 3, 0.18, len, sx + dx, 0.09, cz);
      }
      box(0x8f8879, 0.95, 0.4, 0.02, len, sx - halfWidth - 0.55, 0.185, cz);
      box(0x8f8879, 0.95, 0.4, 0.02, len, sx + halfWidth + 0.55, 0.185, cz);
    }
  }

  // Buildings: the same six rows per side, plus shops along each cross street.
  const palette = [
    0xcdbb9e, 0xbfa58a, 0xa7b79f, 0x98a6b6, 0xd4c6ab, 0xb29b84, 0xa9b9b3,
    0xc9a07a, 0x9db0a0, 0xc7b9d6, 0xe0cfa8, 0x8fa3b8, 0xb5836a, 0x7f9a8c
  ];
  const trims = [0xe4dcc9, 0xd9d0bd, 0xcbc2ae, 0xb8a88c, 0x8d7f6a];
  const pickStyle = (): number => Math.floor(rnd() * 6);
  const row = (
    side: number,
    baseX: number,
    minDepth: number,
    maxDepth: number,
    minHeight: number,
    maxHeight: number,
    gap: number,
    maxWidth = 14
  ): void => {
    for (const [from, to] of buildSegments(minZ, maxZ, crossZs, CROSS_HALF + 13)) {
      let z = from + 0.8;
      while (z < to - minDepth - 0.8) {
        const depth = minDepth + rnd() * (maxDepth - minDepth);
        if (z + depth > to - 0.8) break;
        const width = 7 + rnd() * Math.max(0, maxWidth - 7);
        const height = minHeight + rnd() * (maxHeight - minHeight);
        const x = side * (baseX + width / 2 + rnd() * 1.4);
        addBuilding(
          colliders,
          buildings,
          x,
          z + depth / 2,
          {
            width,
            depth,
            height,
            color: palette[Math.floor(rnd() * palette.length)],
            trim: trims[Math.floor(rnd() * trims.length)],
            side,
            style: pickStyle(),
            crossZs
          },
          rnd
        );
        z += depth + gap + rnd() * 2.5;
      }
    }
  };

  for (const side of [-1, 1]) {
    row(side, BUILD_LINE + 0.9, 9, 15, 6, 22, 1.6, 14);
    row(side, 37, 8, 12, 5, 16, 2, 16);
    row(side, SIDE_ROAD_X + SIDE_HALF + 4, 8, 13, 5, 17, 2, 10);
    row(side, OUTER_ROAD_X + OUTER_HALF + 3, 8, 12, 5, 15, 2, 11);
    row(side, (OUTER_ROAD_X + FAR_ROAD_X) / 2 - 8, 8, 13, 5, 17, 2, 11);
    row(side, FAR_ROAD_X + FAR_HALF + 4, 8, 12, 5, 16, 2, 12);
  }

  for (const cz of crossZs) {
    for (const [x0, x1] of crossSidewalkSegments) {
      let x = x0 + 2;
      while (x < x1 - 2) {
        const width = Math.min(7 + rnd() * 5, x1 - x - 2);
        if (width < 5) break;
        const depth = 7 + rnd() * 3;
        const height = 4 + rnd() * 11;
        for (const side of [-1, 1]) {
          const centreZ = cz + side * (CROSS_HALF + 4 + depth / 2);
          if (centreZ < minZ || centreZ > maxZ) continue;
          addBuilding(
            colliders,
            buildings,
            x + width / 2,
            centreZ,
            {
              width,
              depth,
              height,
              color: palette[Math.floor(rnd() * palette.length)],
              trim: trims[Math.floor(rnd() * trims.length)],
              side: 0,
              style: pickStyle(),
              crossZs
            },
            rnd
          );
        }
        x += width + 2 + rnd() * 2;
      }
    }
  }

  // Street furniture makes the duplicate read as a lived-in city, still inside
  // the shared instanced batches and collider index.
  let lampIndex = 0;
  for (let z = minZ + 18; z < maxZ - 18; z += 28) {
    if (nearSouthCross(z, 8)) continue;
    for (const side of [-1, 1]) {
      addStreetLight(colliders, side * (ROAD_HALF + 3.2), z, side > 0);
      if (lampIndex % 3 === 0) {
        addPalm(colliders, side * (ROAD_HALF + 5.2), z + 8, rnd);
      }
      if (lampIndex % 5 === 0) {
        addKiosk(colliders, side * (ROAD_HALF + 4.6), z - 9,
          [0xc94b33, 0x2f7f5b, 0x2d6fa8][lampIndex % 3], rnd);
      }
    }
    lampIndex += 1;
  }
  for (const sx of SIDE_ROADS) {
    const lightX = sx + roadHalfFor(sx) + 2.4;
    for (let z = minZ + 42; z < maxZ - 42; z += 56) {
      if (nearSouthCross(z, 8)) continue;
      addStreetLight(colliders, lightX, z, sx > 0);
    }
  }

  if (centreZ === SOUTH_CITY_CENTER_Z) {
    addWelcomeGantry(group, 'WELCOME TO SOUTH LAKE STATE', 'LAKE CITY · TWIN OF KANO',
      468, 1512, Math.PI / 2, 22);
    addSign(group, 'LAKE CITY', '#173a2b', '#9ff0bc', 0, 8, minZ + 18, 0, 10);
  } else {
    addWelcomeGantry(group, 'WELCOME TO NEW LAKE CITY', 'SECOND TWIN · KEEP LEFT',
      468, EXTRA_CITY_CENTER_Z + CROSS_ZS[0], Math.PI / 2, 22);
  }
}

/** Small villages and waystations that give the new states a sense of place. */
const STATE_SETTLEMENTS: Array<{ name: string; x: number; z: number; huts: number }> = [
  { name: 'GWAL KURMI', x: 630, z: -880, huts: 6 },
  { name: 'BARKIN LADI', x: 1090, z: -1080, huts: 5 },
  { name: 'KADUNA VILLAGE', x: -980, z: -240, huts: 6 },
  { name: 'DUNE CAMP', x: -420, z: -960, huts: 5 },
  { name: 'MALAFA LAKESIDE', x: 1130, z: 1300, huts: 6 }
];

function buildStateSettlements(group: THREE.Group, colliders: Collider[]): void {
  const rnd = seededRandom(88123);
  for (const settlement of STATE_SETTLEMENTS) {
    const centerY = terrainHeightAt(settlement.x, settlement.z);
    addSign(group, settlement.name, '#3a2a17', '#ffe08a',
      settlement.x, centerY + 4.8, settlement.z, 0, 9);
    for (let i = 0; i < settlement.huts; i += 1) {
      const angle = rnd() * Math.PI * 2;
      const radius = 13 + rnd() * 25;
      const hx = settlement.x + Math.cos(angle) * radius;
      const hz = settlement.z + Math.sin(angle) * radius;
      const y = terrainHeightAt(hx, hz);
      const w = 3 + rnd() * 1.7;
      box(0xc0a070, 0.95, w, 1.7, w * 0.9, hx, y + 0.85, hz);
      box(0x8a6a3a, 0.95, w * 1.35, 0.3, w * 1.25, hx, y + 1.85, hz, { ry: Math.PI / 4 });
      colliders.push({
        minX: hx - w / 2, maxX: hx + w / 2,
        minZ: hz - w * 0.45, maxZ: hz + w * 0.45
      });
      if (i % 2 === 0) addPalm(colliders, hx + 3.6, hz + 2.4, rnd, y);
    }
  }
}

/** Neighbourhood pitches are landmarks, not collision walls or mission logic. */
export const FOOTBALL_FIELDS: FootballField[] = [
  { id: 'sabon-gari-pitch', label: 'SABON GARI PITCH', x: -330, z: -118, width: 46, depth: 28 },
  { id: 'malafa-pitch', label: 'MALALA BEACH PITCH', x: 1130, z: 1300, width: 50, depth: 30 },
  { id: 'lake-city-pitch', label: 'LAKE CITY PITCH', x: -420, z: 1700, width: 54, depth: 32 },
  { id: 'new-lake-city-pitch', label: 'NEW LAKE CITY PITCH', x: 620, z: 3150, width: 54, depth: 32 }
];

function buildFootballFields(group: THREE.Group): void {
  for (const field of FOOTBALL_FIELDS) {
    const y = terrainHeightAt(field.x, field.z);
    box(0x3f7a45, 0.95, field.width, 0.06, field.depth,
      field.x, y + 0.02, field.z, { cast: false });
    // Touchlines, halfway line and two penalty boxes are all cheap box batches.
    const edgeY = y + 0.075;
    for (const side of [-1, 1]) {
      box(0xe8e8dc, 0.95, field.width, 0.012, 0.18,
        field.x, edgeY, field.z + side * field.depth / 2, { cast: false });
      box(0xe8e8dc, 0.95, 0.18, 0.012, field.depth,
        field.x + side * field.width / 2, edgeY, field.z, { cast: false });
      // Goals sit behind the byline; no collider so a player can walk through.
      const gx = field.x + side * (field.width / 2 + 1.5);
      box(0xf0f0e8, 0.9, 0.2, 2.4, 0.2, gx, y + 1.2, field.z - 3.2);
      box(0xf0f0e8, 0.9, 0.2, 2.4, 0.2, gx, y + 1.2, field.z + 3.2);
      box(0xf0f0e8, 0.9, 0.2, 0.2, 6.6, gx, y + 2.4, field.z);
    }
    box(0xe8e8dc, 0.95, 0.18, 0.012, field.depth, field.x, edgeY, field.z, { cast: false });
    for (const side of [-1, 1]) {
      const lineX = field.x + side * (field.width / 2 - 8);
      box(0xe8e8dc, 0.95, 0.18, 0.012, 14, lineX, edgeY, field.z - field.depth / 2 + 7);
      box(0xe8e8dc, 0.95, 0.18, 0.012, 14, lineX, edgeY, field.z + field.depth / 2 - 7);
    }
    addSign(group, field.label, '#123d22', '#e9ffe6',
      field.x, y + 4.4, field.z - field.depth / 2 - 4, 0, 8);
    // Two floodlight masts are emissive-only at night, not extra PointLights.
    for (const side of [-1, 1]) {
      const lx = field.x + side * (field.width / 2 + 4);
      const lz = field.z + side * (field.depth / 2 + 4);
      box(0x59605f, 0.9, 0.35, 9, 0.35, lx, y + 4.5, lz);
      addFeatureGlow(2.4, 0.4, 0.6, lx, y + 9.2, lz, 0xfff0c0);
    }
  }
}

/** Military posts at every main gate; interactive through the foot prompt. */
export const CHECKPOINTS: Checkpoint[] = [
  { id: 'kano-east', label: 'KANO EAST CHECKPOINT', x: DESERT_HIGHWAY_START_X + 24, z: DESERT_HIGHWAY_Z, yaw: -Math.PI / 2, side: 1 },
  { id: 'airport-road', label: 'AIRPORT ROAD CHECKPOINT', x: WORLD_HALF_X - 12, z: AIRPORT_ACCESS_Z, yaw: -Math.PI / 2, side: -1 },
  { id: 'lake-north', label: 'LAKE NORTH CHECKPOINT', x: LAKE_FLYOVER_X, z: LAKE_FLYOVER_START_Z - 32, yaw: 0, side: -1 },
  { id: 'lake-south', label: 'LAKE SOUTH CHECKPOINT', x: LAKE_FLYOVER_X, z: LAKE_FLYOVER_END_Z + 32, yaw: 0, side: 1 },
  { id: 'south-city', label: 'LAKE CITY CHECKPOINT', x: WORLD_HALF_X - 52, z: SOUTH_CONNECTOR_POINTS[SOUTH_CONNECTOR_POINTS.length - 1][1], yaw: -Math.PI / 2, side: -1 },
  { id: 'new-city', label: 'NEW LAKE CITY CHECKPOINT', x: WORLD_HALF_X - 52, z: EXTRA_CITY_CENTER_Z + CROSS_ZS[4], yaw: -Math.PI / 2, side: 1 },
  { id: 'plateau', label: 'PLATEAU STATE CHECKPOINT', x: PLATEAU_MIN_X + 40, z: PLATEAU_MIN_Z - 4, yaw: 0, side: -1 },
  { id: 'kaduna', label: 'KADUNA STATE CHECKPOINT', x: SAVANNA_MIN_X + 36, z: 0, yaw: Math.PI / 2, side: 1 },
  { id: 'katsina', label: 'KATSINA STATE CHECKPOINT', x: -300, z: DUNES_MIN_Z - 6, yaw: 0, side: -1 }
];

function buildCheckpoints(group: THREE.Group): void {
  for (const checkpoint of CHECKPOINTS) {
    const y = terrainHeightAt(checkpoint.x, checkpoint.z);
    const lateralX = Math.cos(checkpoint.yaw);
    const lateralZ = -Math.sin(checkpoint.yaw);
    for (const side of [-1, 1]) {
      const px = checkpoint.x + lateralX * side * 9;
      const pz = checkpoint.z + lateralZ * side * 9;
      // Low sandbag walls and a striped boom leave the driving lane open.
      box(0x8f8668, 0.95, 8, 1.1, 1.1, px, y + 0.55, pz, { ry: checkpoint.yaw });
      box(0xa89b73, 0.95, 8, 0.45, 1.3, px, y + 1.15, pz, { ry: checkpoint.yaw });
      box(0xe8d34a, 0.9, 0.35, 1.9, 0.35, px - lateralX * side * 4.5,
        y + 0.95, pz - lateralZ * side * 4.5);
      box(0x2d3136, 0.9, 0.35, 1.9, 0.35, px - lateralX * side * 3.6,
        y + 0.95, pz - lateralZ * side * 3.6);
    }
    const tentX = checkpoint.x + lateralX * checkpoint.side * 15;
    const tentZ = checkpoint.z + lateralZ * checkpoint.side * 15;
    box(0x4c5942, 0.9, 6, 2.6, 5, tentX, y + 1.3, tentZ, { ry: checkpoint.yaw });
    box(0x6e7c58, 0.9, 7, 0.3, 6, tentX, y + 2.75, tentZ, { ry: checkpoint.yaw });
    addSign(group, checkpoint.label, '#223a26', '#f3e2a6',
      tentX, y + 4.1, tentZ, checkpoint.yaw - Math.PI / 2, 8.5);
    addFeatureGlow(0.5, 0.5, 0.5, tentX - lateralX * checkpoint.side * 3.2,
      y + 3.1, tentZ - lateralZ * checkpoint.side * 3.2, checkpoint.side > 0 ? 0x63ff9a : 0xff5a4a);
  }
}

export function createCity(): City {
  batches.clear();
  windowLightMatrices.length = 0;
  windowLightColors.length = 0;
  beaconMatrices.length = 0;
  streetGlowMatrices.length = 0;
  featureGlowMatrices.length = 0;
  featureGlowColors.length = 0;
  const group = new THREE.Group();

  const roadNetwork = buildRoadNetwork({
    roadHalf: ROAD_HALF,
    crossHalf: CROSS_HALF,
    sideHalf: SIDE_HALF,
    outerHalf: OUTER_HALF,
    farHalf: FAR_HALF,
    halfWidthForAvenue: roadHalfFor,
    roadLength: ROAD_LENGTH,
    worldHalfX: WORLD_HALF_X,
    sideRoads: SIDE_ROADS,
    crossZs: CROSS_ZS,
    duplicateCenters: DUPLICATE_CITY_CENTER_ZS,
    westDistrictMinX: WEST_DISTRICT_MIN_X,
    westDistrictMaxX: WEST_DISTRICT_MAX_X,
    westShoreX: WEST_SHORE_X,
    causewayX: CAUSEWAY_X,
    causewayHalfW: CAUSEWAY_HALF_W,
    riverMinX: RIVER_MIN_X,
    riverMaxX: RIVER_MAX_X,
    crossStreetEndX,
    lake: {
      x: LAKE_FLYOVER_X,
      halfWidth: LAKE_FLYOVER_HALF_WIDTH,
      startZ: LAKE_FLYOVER_START_Z,
      endZ: LAKE_FLYOVER_END_Z,
      deckY: LAKE_HIGH_BRIDGE_DECK_Y,
      rampInEndZ: LAKE_RAMP_IN_END_Z,
      rampOutStartZ: LAKE_RAMP_OUT_START_Z
    },
    scenicRoads: SCENIC_ROADS.map((road, index) => ({
      id: `scenic:${index}`,
      points: road.points,
      halfWidth: road.halfWidth,
      elevated: road.heightAt === lakeBridgeHeightAt,
      heightAt: road.heightAt
    })),
    desert: {
      highwayZ: DESERT_HIGHWAY_Z,
      highwayHalf: DESERT_HIGHWAY_HALF_WIDTH,
      highwayStartX: DESERT_HIGHWAY_START_X,
      highwayEndX: DESERT_HIGHWAY_END_X,
      frontageZ: DESERT_FRONTAGE_Z,
      frontageHalf: DESERT_FRONTAGE_HALF_WIDTH,
      frontageStartX: DESERT_FRONTAGE_START_X,
      frontageEndX: DESERT_FRONTAGE_END_X,
      connectorXs: DESERT_CONNECTOR_XS,
      connectorHalf: DESERT_CONNECTOR_HALF_WIDTH
    }
  });
  activeRoadNetwork = roadNetwork;
  const colliders: Collider[] = [];
  const buildings: Collider[] = [];
  const rnd = seededRandom(20261022);
  const half = ROAD_LENGTH / 2;

  const landmarks: LandmarkZone[] = [
    { name: 'hotel', side: -1, z: 42, width: 15, depth: 13 },
    { name: 'club', side: 1, z: -28, width: 13, depth: 11 },
    { name: 'police', side: 1, z: 86, width: 12, depth: 10 },
    { name: 'market', side: -1, z: -58, width: 15, depth: 12 },
    { name: 'school', side: 1, z: -112, width: 14, depth: 12 },
    { name: 'hospital', side: 1, z: 20, width: 13, depth: 11 },
    // Kept clear of the cross street at z=-12 so the lobby never sits on the road.
    { name: 'shop', id: 'garage-lobby', label: 'GARAGE LOBBY', side: -1, z: 31, width: 12, depth: 7 },
    { name: 'garage', side: -1, z: 6, width: 12, depth: 10 },
    { name: 'restaurant', side: -1, z: 76, width: 11, depth: 9 },
    { name: 'shop', side: 1, z: 148, width: 10, depth: 9 },
    { name: 'house', label: "HAUWA'S HOME", side: -1, z: 150, width: 11, depth: 9 },
    { name: 'fuel', side: 1, z: -148, width: 10, depth: 8 },
    { name: 'club', id: 'club-onyx', label: 'CLUB ONYX', side: 1, z: -215, width: 14, depth: 11 },
    { name: 'shop', id: 'lapo-office', label: 'LOCAL MICROFINANCE', side: -1, z: -365, width: 11, depth: 9 },
    { name: 'club', id: 'club-shrine', label: 'THE SHRINE', side: -1, z: 230, width: 13, depth: 11 },
    { name: 'club', id: 'club-velvet', label: 'VELVET ROOM', side: 1, z: 374, width: 14, depth: 11 },
    ...PROPERTY_DEFINITIONS.map((property) => property.zone),
    // Appended last so existing interior room coordinates stay stable in saves.
    { name: 'shop', id: 'riverbend-offices', label: 'RIVERBEND OFFICES', side: -1, z: 300, width: 12, depth: 9 },
    // Reserved footprints for the new Sabon Gari venues. Their CitySite entries
    // are appended after the airport terminal below, so interior indices never
    // move for existing saves.
    { name: 'club', id: 'sabon-gari-bar', label: 'SABON GARI NIGHT SPOT', side: -1, z: -132, width: 12, depth: 10 },
    { name: 'shop', id: 'provision-store', label: 'SABON GARI PROVISIONS', side: 1, z: -144, width: 12, depth: 9 }
  ];
  const appendedSiteIds = new Set(['sabon-gari-bar', 'provision-store']);

  // Bank branches occupy real blocks, so keep the procedural rows clear of them.
  const bankZones: LandmarkZone[] = BANKS.map((bank) => ({
    name: 'shop',
    side: bank.side,
    z: bank.z,
    width: bank.width,
    depth: bank.depth
  }));
  const occupancyZones = [...landmarks, ...bankZones];

  const siteMeta: Record<SiteKind, { label: string; buildShell: boolean }> = {
    hotel: { label: 'HOTEL KANO', buildShell: false },
    club: { label: 'CLUB AYO', buildShell: false },
    police: { label: 'POLICE STATION', buildShell: false },
    market: { label: 'KURMI MARKET', buildShell: true },
    school: { label: 'COMMUNITY SCHOOL', buildShell: true },
    hospital: { label: 'GENERAL HOSPITAL', buildShell: true },
    garage: { label: 'OKADA GARAGE', buildShell: true },
    restaurant: { label: 'MAMA PUT', buildShell: true },
    shop: { label: 'CORNER SHOP', buildShell: true },
    house: { label: 'RESIDENCE', buildShell: true },
    fuel: { label: 'NATIONAL FUEL STATION', buildShell: true }
  };

  const siteFromZone = (zone: LandmarkZone): CitySite => {
    const x = zone.side * (BUILD_LINE + zone.width / 2);
    const frontX = x - zone.side * (zone.width / 2);
    const meta = siteMeta[zone.name];
    return {
      id: zone.id ?? zone.name,
      kind: zone.name,
      label: zone.label ?? meta.label,
      x,
      z: zone.z,
      side: zone.side,
      width: zone.width,
      depth: zone.depth,
      entranceX: frontX - zone.side * 1.9,
      entranceZ: zone.z,
      facing: zone.side * (Math.PI / 2),
      buildShell: meta.buildShell
    };
  };
  const sites: CitySite[] = landmarks
    .filter((zone) => !appendedSiteIds.has(zone.id ?? ''))
    .map(siteFromZone);
  // Appended last so every existing hidden room keeps its save-stable index.
  // The terminal facade faces +Z, so its entrance sits just past the glass wall
  // and well clear of the airport approach road.
  sites.push({
    id: 'airport-terminal',
    kind: 'shop',
    label: 'MALLAM AMINU KANO INTERNATIONAL AIRPORT',
    x: AIRPORT_X + 135,
    z: AIRPORT_Z - 140,
    side: 0,
    width: 150,
    depth: 60,
    entranceX: AIRPORT_X + 135,
    entranceZ: AIRPORT_Z - 140 + 60 / 2 + 2.2,
    facing: Math.PI,
    buildShell: false
  });
  // New venues are appended AFTER the terminal so every old interior index
  // (and therefore every version 1 save) keeps pointing at the same room.
  for (const zone of landmarks.filter((candidate) => appendedSiteIds.has(candidate.id ?? ''))) {
    sites.push(siteFromZone(zone));
  }
  // Appended last so hidden room indices in every saved profile stay put. The
  // compound and facade are drawn by the city; this adds only the walk-up door
  // and marker for the multi-room interior. It is free to enter for now.
  sites.push({
    id: 'lemo-mansion',
    kind: 'house',
    label: 'RIJIYAR LEMO MANSION',
    x: MANSION_HOUSE_X,
    z: MANSION_Z,
    side: 1,
    width: MANSION_HOUSE_WIDTH,
    depth: MANSION_HOUSE_DEPTH,
    entranceX: MANSION_HOUSE_X - MANSION_HOUSE_WIDTH / 2 - 1.9,
    entranceZ: MANSION_Z,
    facing: Math.PI / 2,
    buildShell: false
  });
  const properties: PropertyListing[] = PROPERTY_DEFINITIONS.map((definition) => {
    const site = sites.find((candidate) => candidate.id === definition.siteId);
    if (!site) throw new Error(`Missing site for property ${definition.siteId}`);
    return {
      ...definition,
      x: site.x,
      z: site.z,
      entranceX: site.entranceX,
      entranceZ: site.entranceZ
    };
  });

  const garageSite = sites.find((site) => site.kind === 'garage');
  if (!garageSite) throw new Error('Garage site is required to build its forecourt');
  const garageFrontX = garageSite.entranceX + garageSite.side * 1.9;
  const garageSidewalkWidth = 2.1;
  const garageForecourtRoadEdgeX = garageSite.side * (
    ROAD_HALF + 0.3 + garageSidewalkWidth
  );
  const forecourtWidth = Math.abs(garageFrontX - garageForecourtRoadEdgeX);
  const forecourtX = (garageFrontX + garageForecourtRoadEdgeX) / 2;
  // Keep the forecourt inside its own block: it used to run south across the
  // cross street at z=-12, putting the lot (and its parked cars) on the road.
  const parkingStartZ = garageSite.z - 6;
  const parkingEndZ = garageSite.z + 54;
  const drivewayStartZ = garageSite.z - 3.1;
  const drivewayEndZ = garageSite.z + 3.1;
  const forecourtCenterY = 0.22;
  const forecourtHeight = 0.12;
  const forecourtSurfaceY = forecourtCenterY + forecourtHeight / 2;

  // Ground is split at the river so the water is not hidden under a plane, and
  // it stops at the west shoreline so the open ocean is left uncovered.
  const GROUND_EXTRA = 140;
  // Dirt/sand sits this far below the road surface (y = 0) instead of 4 cm.
  // The airport apron is a full circle of painted tarmac laid over the desert
  // plane; at 4 cm the two were close enough for the depth buffer to lose them
  // against each other at shallow angles, which is the "ground flipping and
  // glitching" seen only at the airfield. A 10 cm step is invisible from a
  // vehicle but unambiguous in the depth buffer.
  const GROUND_SINK = -0.1;
  const westGroundWidth = RIVER_MIN_X - WEST_SHORE_X;
  const westGround = new THREE.Mesh(
    new THREE.PlaneGeometry(westGroundWidth, ROAD_LENGTH + GROUND_EXTRA * 2),
    mat(0x8b806a, 1)
  );
  westGround.rotation.x = -Math.PI / 2;
  westGround.position.set((RIVER_MIN_X + WEST_SHORE_X) / 2, -0.04, 0);
  westGround.receiveShadow = true;
  group.add(westGround);
  const westDistrictWidth = WEST_DISTRICT_MAX_X - WEST_DISTRICT_MIN_X;
  const westDistrictGround = new THREE.Mesh(
    new THREE.PlaneGeometry(westDistrictWidth, ROAD_LENGTH + GROUND_EXTRA * 2),
    mat(0x8b806a, 1)
  );
  westDistrictGround.rotation.x = -Math.PI / 2;
  westDistrictGround.position.set(
    (WEST_DISTRICT_MIN_X + WEST_DISTRICT_MAX_X) / 2,
    -0.04,
    0
  );
  westDistrictGround.receiveShadow = true;
  group.add(westDistrictGround);
  const eastGroundMinX = RIVER_MAX_X;
  // Stop where the desert plane begins. This used to be extended to
  // AIRPORT_X + AIRPORT_R so the apron had ground under it, but the desert
  // plane already covers x >= 660 (including the whole airport). Leaving both
  // planes at y = -0.04 over the same 400 m band made them z-fight, so the
  // ground visibly flipped between city dirt and desert sand while moving.
  const eastGroundMaxX = WORLD_HALF_X + GROUND_EXTRA;
  const eastGroundMinZ = -half - GROUND_EXTRA;
  const eastGroundMaxZ = half + GROUND_EXTRA;
  const subwayOpenings = RAIL_STATIONS.map((station) => ({
    minX: station.accessX - SUBWAY_ENTRANCE_HALF_WIDTH,
    maxX: station.accessX + SUBWAY_ENTRANCE_HALF_WIDTH,
    minZ: station.z + SUBWAY_STAIR_BOTTOM_Z_OFFSET,
    maxZ: station.accessZ
  }));
  const groundCutsX = [
    eastGroundMinX,
    eastGroundMaxX,
    ...subwayOpenings.flatMap((opening) => [opening.minX, opening.maxX])
  ].sort((a, b) => a - b);
  const groundCutsZ = [
    eastGroundMinZ,
    eastGroundMaxZ,
    ...subwayOpenings.flatMap((opening) => [opening.minZ, opening.maxZ])
  ].sort((a, b) => a - b);
  const eastGroundMaterial = mat(0x8b806a, 1);
  for (let xIndex = 0; xIndex < groundCutsX.length - 1; xIndex += 1) {
    const minX = groundCutsX[xIndex];
    const maxX = groundCutsX[xIndex + 1];
    if (maxX <= eastGroundMinX || minX >= eastGroundMaxX || maxX - minX < 0.01) continue;
    for (let zIndex = 0; zIndex < groundCutsZ.length - 1; zIndex += 1) {
      const minZ = groundCutsZ[zIndex];
      const maxZ = groundCutsZ[zIndex + 1];
      if (maxZ <= eastGroundMinZ || minZ >= eastGroundMaxZ || maxZ - minZ < 0.01) continue;
      const centerX = (minX + maxX) / 2;
      const centerZ = (minZ + maxZ) / 2;
      if (subwayOpenings.some((opening) =>
        centerX > opening.minX && centerX < opening.maxX &&
        centerZ > opening.minZ && centerZ < opening.maxZ
      )) continue;
      const groundTile = new THREE.Mesh(
        new THREE.PlaneGeometry(maxX - minX, maxZ - minZ),
        eastGroundMaterial
      );
      groundTile.rotation.x = -Math.PI / 2;
      groundTile.position.set(centerX, GROUND_SINK, centerZ);
      groundTile.receiveShadow = true;
      group.add(groundTile);
    }
  }

  // ------------------------------------------------------------------ ocean
  // Deep ocean beyond the city edges and across the whole western strip. The
  // city ground plane stops at WEST_SHORE_X; the sea fills everything beyond it.
  const oceanSize = OCEAN_EDGE * 2;

  // Hand-painted swell so the sea reads as open water instead of flat paint.
  // Uses Math.random, not the seeded city RNG, so the layout is unchanged.
  const oceanCanvas = document.createElement('canvas');
  oceanCanvas.width = 256;
  oceanCanvas.height = 256;
  const octx = oceanCanvas.getContext('2d') as CanvasRenderingContext2D;
  const oceanGrad = octx.createLinearGradient(0, 0, 0, 256);
  oceanGrad.addColorStop(0, '#0a2f49');
  oceanGrad.addColorStop(0.5, '#0f4762');
  oceanGrad.addColorStop(1, '#0a2f49');
  octx.fillStyle = oceanGrad;
  octx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 110; i += 1) {
    const y = Math.random() * 256;
    const w = 14 + Math.random() * 52;
    const x = Math.random() * 256;
    octx.strokeStyle = `rgba(150, 220, 238, ${(0.03 + Math.random() * 0.10).toFixed(3)})`;
    octx.lineWidth = 0.6 + Math.random() * 1.7;
    octx.beginPath();
    octx.moveTo(x, y);
    octx.quadraticCurveTo(x + w * 0.5, y - 3.2, x + w, y);
    octx.stroke();
  }
  for (let i = 0; i < 300; i += 1) {
    octx.fillStyle = `rgba(214, 246, 255, ${(0.03 + Math.random() * 0.10).toFixed(3)})`;
    octx.fillRect(Math.random() * 256, Math.random() * 256, 1.5, 0.8);
  }
  const oceanTexture = new THREE.CanvasTexture(oceanCanvas);
  oceanTexture.wrapS = THREE.RepeatWrapping;
  oceanTexture.wrapT = THREE.RepeatWrapping;
  oceanTexture.repeat.set(60, 60);

  const ocean = new THREE.Mesh(
    new THREE.PlaneGeometry(oceanSize, oceanSize),
    new THREE.MeshStandardMaterial({
      map: oceanTexture,
      color: 0xc9e8f2,
      roughness: 0.38,
      metalness: 0.18
    })
  );
  ocean.rotation.x = -Math.PI / 2;
  ocean.position.set(0, OCEAN_SURFACE_Y, 0);
  ocean.receiveShadow = true;
  group.add(ocean);

  // Foam where the bank meets the open sea, so the ground edge is not a hard
  // cut floating above the water.
  const shoreFoam = new THREE.Mesh(
    new THREE.PlaneGeometry(9, ROAD_LENGTH + GROUND_EXTRA * 2),
    new THREE.MeshBasicMaterial({
      color: 0xd6f2f0,
      transparent: true,
      opacity: 0.42,
      depthWrite: false
    })
  );
  shoreFoam.rotation.x = -Math.PI / 2;
  shoreFoam.position.set(WEST_SHORE_X + 2.4, OCEAN_SURFACE_Y + 0.02, 0);
  group.add(shoreFoam);

  // Shoreline foam ring where the city ground meets the deep water.
  const shoreRing = new THREE.Mesh(
    new THREE.RingGeometry(OCEAN_EDGE - SHORE_BLEND, OCEAN_EDGE, 64),
    new THREE.MeshBasicMaterial({
      color: 0x7fcfc8,
      transparent: true,
      opacity: 0.55,
      depthWrite: false
    })
  );
  shoreRing.rotation.x = -Math.PI / 2;
  shoreRing.position.set(0, OCEAN_SURFACE_Y + 0.01, 0);
  shoreRing.receiveShadow = true;
  group.add(shoreRing);

  const desertLandStartX = WORLD_HALF_X + GROUND_EXTRA;
  const desertLandEndX = DESERT_HIGHWAY_END_X + 60;
  const desertMaterial = new THREE.MeshStandardMaterial({ color: 0xb18a54, roughness: 1 });
  const desertGround = new THREE.Mesh(
    new THREE.PlaneGeometry(
      desertLandEndX - desertLandStartX,
      ROAD_LENGTH + GROUND_EXTRA * 2
    ),
    desertMaterial
  );
  desertGround.rotation.x = -Math.PI / 2;
  desertGround.position.set(
    (desertLandStartX + desertLandEndX) / 2,
    GROUND_SINK,
    0
  );
  desertGround.receiveShadow = true;
  group.add(desertGround);

  const desertShoulderMaterial = new THREE.MeshStandardMaterial({ color: 0x72604a, roughness: 1 });
  const desertRoadMaterial = new THREE.MeshStandardMaterial({ color: 0x34383b, roughness: 0.96 });
  const desertRoad = new THREE.Mesh(
    new THREE.PlaneGeometry(
      DESERT_HIGHWAY_END_X - DESERT_HIGHWAY_START_X,
      DESERT_HIGHWAY_HALF_WIDTH * 2
    ),
    desertRoadMaterial
  );
  desertRoad.rotation.x = -Math.PI / 2;
  desertRoad.position.set(
    (DESERT_HIGHWAY_START_X + DESERT_HIGHWAY_END_X) / 2,
    0,
    DESERT_HIGHWAY_Z
  );
  desertRoad.receiveShadow = true;
  group.add(desertRoad);

  // Frontage road running below the highway, plus two connectors tying it back
  // into the main route.
  const frontageRoad = new THREE.Mesh(
    new THREE.PlaneGeometry(
      DESERT_FRONTAGE_END_X - DESERT_FRONTAGE_START_X,
      DESERT_FRONTAGE_HALF_WIDTH * 2
    ),
    desertRoadMaterial
  );
  frontageRoad.rotation.x = -Math.PI / 2;
  frontageRoad.position.set(
    (DESERT_FRONTAGE_START_X + DESERT_FRONTAGE_END_X) / 2,
    0,
    DESERT_FRONTAGE_Z
  );
  frontageRoad.receiveShadow = true;
  group.add(frontageRoad);

  const connectorMinZ = DESERT_FRONTAGE_Z - DESERT_FRONTAGE_HALF_WIDTH;
  const connectorMaxZ = DESERT_HIGHWAY_Z + DESERT_HIGHWAY_HALF_WIDTH;
  for (const connectorX of DESERT_CONNECTOR_XS) {
    const connector = new THREE.Mesh(
      new THREE.PlaneGeometry(
        DESERT_CONNECTOR_HALF_WIDTH * 2,
        connectorMaxZ - connectorMinZ
      ),
      desertRoadMaterial
    );
    connector.rotation.x = -Math.PI / 2;
    connector.position.set(
      connectorX,
      0.002,
      (connectorMinZ + connectorMaxZ) / 2
    );
    connector.receiveShadow = true;
    group.add(connector);

    const connectorShoulder = new THREE.Mesh(
      new THREE.PlaneGeometry(1.6, connectorMaxZ - connectorMinZ),
      desertShoulderMaterial
    );
    connectorShoulder.rotation.x = -Math.PI / 2;
    connectorShoulder.position.set(
      connectorX + DESERT_CONNECTOR_HALF_WIDTH + 0.8,
      0.001,
      (connectorMinZ + connectorMaxZ) / 2
    );
    connectorShoulder.receiveShadow = true;
    group.add(connectorShoulder);
  }

  for (const side of [-1, 1]) {
    const shoulder = new THREE.Mesh(
      new THREE.PlaneGeometry(DESERT_HIGHWAY_END_X - DESERT_HIGHWAY_START_X, 3.2),
      desertShoulderMaterial
    );
    shoulder.rotation.x = -Math.PI / 2;
    shoulder.position.set(
      (DESERT_HIGHWAY_START_X + DESERT_HIGHWAY_END_X) / 2,
      0.001,
      DESERT_HIGHWAY_Z + side * (DESERT_HIGHWAY_HALF_WIDTH + 1.5)
    );
    shoulder.receiveShadow = true;
    group.add(shoulder);
  }

  const desertMarkingMaterial = new THREE.MeshBasicMaterial({
    color: 0xe7d59b,
    toneMapped: false
  });
  const addDesertMarking = (x: number, z: number, length: number, width: number): void => {
    const marking = new THREE.Mesh(new THREE.PlaneGeometry(length, width), desertMarkingMaterial);
    marking.rotation.x = -Math.PI / 2;
    marking.position.set(x, 0.006, z);
    group.add(marking);
  };
  for (const side of [-1, 1]) {
    addDesertMarking(
      (DESERT_HIGHWAY_START_X + DESERT_HIGHWAY_END_X) / 2,
      DESERT_HIGHWAY_Z + side * (DESERT_HIGHWAY_HALF_WIDTH - 0.7),
      DESERT_HIGHWAY_END_X - DESERT_HIGHWAY_START_X,
      0.16
    );
    for (let x = DESERT_HIGHWAY_START_X + 18; x < DESERT_HIGHWAY_END_X - 4; x += 30) {
      addDesertMarking(x, DESERT_HIGHWAY_Z + side * (DESERT_HIGHWAY_HALF_WIDTH / 2), 14, 0.11);
    }
  }
  for (const offset of [-0.24, 0.24]) {
    addDesertMarking(
      (DESERT_HIGHWAY_START_X + DESERT_HIGHWAY_END_X) / 2,
      DESERT_HIGHWAY_Z + offset,
      DESERT_HIGHWAY_END_X - DESERT_HIGHWAY_START_X,
      0.12
    );
  }
  for (let x = DESERT_FRONTAGE_START_X + 16; x < DESERT_FRONTAGE_END_X - 8; x += 22) {
    addDesertMarking(x, DESERT_FRONTAGE_Z, 11, 0.1);
  }
  for (const connectorX of DESERT_CONNECTOR_XS) {
    for (let z = connectorMinZ + 8; z < connectorMaxZ - 6; z += 16) {
      addDesertMarking(connectorX, z, 0.1, 9);
    }
  }

  const mountainColors = [0x776044, 0x806848, 0x8c704a, 0x6e5a43];
  const mountainSites: Array<{ x: number; z: number; radius: number; height: number }> = [
    // The northern band sits clear of the airport circle: these six used to
    // stand where the enlarged perimeter now is, so they were pushed to the
    // open desert south of the field.
    { x: 700, z: -535, radius: 48, height: 45 },
    { x: 830, z: -545, radius: 66, height: 61 },
    { x: 960, z: -530, radius: 74, height: 72 },
    { x: 1060, z: -555, radius: 43, height: 40 },
    { x: 1110, z: -405, radius: 82, height: 78 },
    { x: 1200, z: -180, radius: 58, height: 53 },
    { x: 620, z: -495, radius: 55, height: 47 },
    { x: 795, z: 180, radius: 77, height: 70 },
    { x: 1180, z: -500, radius: 60, height: 56 },
    { x: 1080, z: 210, radius: 88, height: 84 },
    { x: 1200, z: 35, radius: 65, height: 60 },
    { x: 730, z: 510, radius: 52, height: 43 },
    { x: 855, z: 505, radius: 78, height: 72 },
    { x: 1035, z: 510, radius: 60, height: 58 },
    { x: 1190, z: 545, radius: 82, height: 79 }
  ];
  for (const [index, site] of mountainSites.entries()) {
    const geometry = new THREE.ConeGeometry(1, 1, 7, 2);
    const vertices = geometry.getAttribute('position');
    for (let vertex = 0; vertex < vertices.count; vertex += 1) {
      const y = vertices.getY(vertex);
      if (y < 0.49) {
        const variation = 0.82 + rnd() * 0.36;
        vertices.setX(vertex, vertices.getX(vertex) * variation);
        vertices.setZ(vertex, vertices.getZ(vertex) * (0.82 + rnd() * 0.36));
        vertices.setY(vertex, y * (0.9 + rnd() * 0.2));
      }
    }
    vertices.needsUpdate = true;
    geometry.computeVertexNormals();
    const mountain = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({
        color: mountainColors[index % mountainColors.length],
        roughness: 1,
        flatShading: true
      })
    );
    mountain.position.set(site.x, site.height / 2 - 0.04, site.z);
    mountain.scale.set(site.radius, site.height, site.radius * (0.82 + rnd() * 0.3));
    mountain.receiveShadow = true;
    group.add(mountain);
    colliders.push({
      minX: site.x - site.radius * 0.72,
      maxX: site.x + site.radius * 0.72,
      minZ: site.z - site.radius * 0.72,
      maxZ: site.z + site.radius * 0.72,
      minY: 0, maxY: site.height
    });
  }

  const duneColors = [0xc1a06b, 0xa98754, 0x97764d];
  for (let i = 0; i < 18; i += 1) {
    const x = WORLD_HALF_X + GROUND_EXTRA + 35 + rnd() *
      (DESERT_HIGHWAY_END_X - WORLD_HALF_X - GROUND_EXTRA - 70);
    const z = -half - GROUND_EXTRA + 40 + rnd() * (DESERT_HIGHWAY_Z + half + GROUND_EXTRA - 110);
    // The apron is a paved field, not a sand pit: no dunes on the tarmac.
    if (Math.hypot(x - AIRPORT_X, z - AIRPORT_Z) < AIRPORT_R + 55) continue;
    const dune = new THREE.Mesh(
      new THREE.SphereGeometry(1, 8, 5),
      new THREE.MeshStandardMaterial({
        color: duneColors[i % duneColors.length],
        roughness: 1,
        flatShading: true
      })
    );
    dune.position.set(x, 0.35, z);
    dune.scale.set(30 + rnd() * 55, 1.1 + rnd() * 1.8, 14 + rnd() * 24);
    dune.receiveShadow = true;
    group.add(dune);
  }

  // Solid edge lines break at every junction so paint never runs through the
  // crossing, the way real kerb lines stop at a corner.
  const edgeZSegments: Array<[number, number]> = [];
  {
    let start = -half;
    for (const cz of CROSS_ZS) {
      const end = Math.max(start, cz - CROSS_HALF - 6.5);
      if (end - start > 1) edgeZSegments.push([start, end]);
      start = Math.max(start, cz + CROSS_HALF + 6.5);
    }
    if (half - start > 1) edgeZSegments.push([start, half]);
  }
  const edgeXSegments: Array<[number, number]> = [];
  {
    let start = WEST_SHORE_X;
    const cuts = [
      { at: 0, half: ROAD_HALF },
      ...SIDE_ROADS.map((sx) => ({ at: sx, half: roadHalfFor(sx) }))
    ].sort((a, b) => a.at - b.at);
    for (const cut of cuts) {
      const end = Math.max(start, cut.at - cut.half - 7);
      if (end - start > 1) edgeXSegments.push([start, end]);
      start = Math.max(start, cut.at + cut.half + 7);
    }
    if (WORLD_HALF_X - start > 1) edgeXSegments.push([start, WORLD_HALF_X]);
  }

  // --- Road markings. Nigerian arterial roads: solid white edge lines, long
  // dashed lane dividers, double-yellow centre lines, zebra crossings and
  // yellow box junctions at the busy boulevard crossings.
  box(0x3f4246, 1, ROAD_HALF * 2, 0.2, ROAD_LENGTH, 0, -0.1, 0);
  for (const edgeX of [-(ROAD_HALF - 0.5), ROAD_HALF - 0.5]) {
    for (const [z0, z1] of edgeZSegments) {
      box(0xe8e2cf, 0.95, 0.16, 0.012, z1 - z0, edgeX, 0.013, (z0 + z1) / 2);
    }
  }
  for (const cx of [-0.22, 0.22]) {
    box(0xe6c445, 0.95, 0.12, 0.012, ROAD_LENGTH, cx, 0.013, 0);
  }
  for (const laneX of [-7.33, -3.67, 3.67, 7.33]) {
    for (let z = -half + 3; z < half - 8; z += 12) {
      if (nearCross(z + 2, 9)) continue;
      box(0xe8e2cf, 0.95, 0.14, 0.012, 4.0, laneX, 0.013, z + 2);
    }
  }

  // --- Parallel avenues.
  for (const sx of SIDE_ROADS) {
    const halfWidth = roadHalfFor(sx);
    box(0x3f4246, 1, halfWidth * 2, 0.2, ROAD_LENGTH, sx, -0.1, 0);
    for (const cx of [sx - 0.22, sx + 0.22]) {
      box(0xe6c445, 0.95, 0.12, 0.012, ROAD_LENGTH, cx, 0.013, 0);
    }
    for (const laneOffset of [-halfWidth * 0.52, halfWidth * 0.52]) {
      for (let z = -half + 3; z < half - 8; z += 12) {
        if (nearCross(z + 2, 9)) continue;
        box(0xe8e2cf, 0.95, 0.14, 0.012, 4.0, sx + laneOffset, 0.013, z + 2);
      }
    }
    for (const edgeX of [sx - halfWidth + 0.5, sx + halfWidth - 0.5]) {
      for (const [z0, z1] of edgeZSegments) {
        box(0xe8e2cf, 0.95, 0.16, 0.012, z1 - z0, edgeX, 0.013, (z0 + z1) / 2);
      }
    }
  }

  // --- Cross streets. They stop at the west shoreline; the causeway takes over
  // the crossing from there. The arm the airport sits across stops at the
  // perimeter fence instead of running out over the apron.
  const westCrossSpanX = WEST_DISTRICT_MAX_X - WEST_DISTRICT_MIN_X;
  const westCrossMidX = (WEST_DISTRICT_MIN_X + WEST_DISTRICT_MAX_X) / 2;
  const westSidewalkSegments: Array<[number, number]> = [];
  {
    let start = WEST_DISTRICT_MIN_X;
    for (const sx of SIDE_ROADS) {
      if (sx <= WEST_DISTRICT_MIN_X || sx >= WEST_DISTRICT_MAX_X) continue;
      const halfWidth = roadHalfFor(sx);
      const end = sx - halfWidth - 1.5;
      if (end - start > 1) westSidewalkSegments.push([start, end]);
      start = sx + halfWidth + 1.5;
    }
    if (WEST_DISTRICT_MAX_X - start > 1) westSidewalkSegments.push([start, WEST_DISTRICT_MAX_X]);
  }
  for (const cz of CROSS_ZS) {
    const roadEndX = crossStreetEndX(cz);
    const armSpanX = roadEndX - WEST_SHORE_X;
    const armMidX = (WEST_SHORE_X + roadEndX) / 2;
    box(0x3f4246, 1, armSpanX, 0.2, CROSS_HALF * 2, armMidX, -0.1, cz);
    for (const dz of [-0.22, 0.22]) {
      box(0xe6c445, 0.95, armSpanX, 0.012, 0.12, armMidX, 0.013, cz + dz);
    }
    for (const laneOffset of [-CROSS_HALF * 0.52, CROSS_HALF * 0.52]) {
      for (let x = WEST_SHORE_X + 4; x < WORLD_HALF_X - 8; x += 12) {
        if (x + 6 > roadEndX) continue;
        if (Math.abs(x + 2) < ROAD_HALF + 10) continue;
        if (SIDE_ROADS.some((sx) => Math.abs(x + 2 - sx) < roadHalfFor(sx) + 10)) continue;
        box(0xe8e2cf, 0.95, 4.0, 0.012, 0.14, x + 2, 0.013, cz + laneOffset);
      }
    }
    for (const edgeZ of [cz - CROSS_HALF + 0.5, cz + CROSS_HALF - 0.5]) {
      for (const [rawStart, rawEnd] of edgeXSegments) {
        const x0 = rawStart;
        const x1 = Math.min(rawEnd, roadEndX);
        if (x1 - x0 <= 1) continue;
        box(0xe8e2cf, 0.95, x1 - x0, 0.012, 0.16, (x0 + x1) / 2, 0.013, edgeZ);
      }
    }

    box(0x3f4246, 1, westCrossSpanX, 0.2, CROSS_HALF * 2, westCrossMidX, -0.1, cz);
    for (const dz of [-0.22, 0.22]) {
      box(0xe6c445, 0.95, westCrossSpanX, 0.012, 0.12, westCrossMidX, 0.013, cz + dz);
    }
    for (const dz of [-(CROSS_HALF + 1.5), CROSS_HALF + 1.5]) {
      for (const [x0, x1] of westSidewalkSegments) {
        const segmentLength = x1 - x0;
        if (segmentLength <= 1) continue;
        box(0xaba494, 0.95, segmentLength, 0.18, 2.8, (x0 + x1) / 2, 0.09, cz + dz);
      }
    }
    for (let x = WEST_DISTRICT_MIN_X + 10; x < WEST_DISTRICT_MAX_X - 8; x += 12) {
      if (SIDE_ROADS.some((sx) => Math.abs(x + 2 - sx) < roadHalfFor(sx) + 10)) continue;
      box(0xe8e2cf, 0.95, 4, 0.012, 0.14, x + 2, 0.013, cz + CROSS_HALF * 0.5);
      box(0xe8e2cf, 0.95, 4, 0.012, 0.14, x + 2, 0.013, cz - CROSS_HALF * 0.5);
    }

    // Every cross street now uses the same flat bay deck. The two causeway
    // junctions get their street-level connector from the causeway block below.
    if (!CAUSEWAY_APPROACH_ZS.includes(cz)) {
      const bayBridgeLength = WEST_SHORE_X - WEST_DISTRICT_MAX_X;
      const bayBridgeCenter = (WEST_SHORE_X + WEST_DISTRICT_MAX_X) / 2;
      box(0x4f5a66, 0.92, bayBridgeLength, 0.5, CROSS_HALF * 2, bayBridgeCenter, -0.25, cz);
      box(0x3f4246, 1, bayBridgeLength, 0.08, CROSS_HALF * 2 - 1.4, bayBridgeCenter, 0.04, cz);
      for (const dz of [-0.22, 0.22]) {
        box(0xe6c445, 0.95, bayBridgeLength - 4, 0.012, 0.12, bayBridgeCenter, 0.09, cz + dz);
      }
      for (const dz of [-(CROSS_HALF + 1.5), CROSS_HALF + 1.5]) {
        box(0xaba494, 0.95, bayBridgeLength, 0.18, 2.8, bayBridgeCenter, 0.09, cz + dz);
      }
      for (const dz of [-(CROSS_HALF + 3.1), CROSS_HALF + 3.1]) {
        box(0x5f6a70, 0.7, bayBridgeLength, 0.12, 0.12, bayBridgeCenter, 0.8, cz + dz);
        for (let x = WEST_DISTRICT_MAX_X + 2; x < WEST_SHORE_X; x += 3.2) {
          box(0x5f6a70, 0.7, 0.1, 0.8, 0.1, x, 0.4, cz + dz, { cast: false });
        }
      }
      for (let x = WEST_DISTRICT_MAX_X + 14; x < WEST_SHORE_X - 8; x += 22) {
        box(0x8f8879, 0.9, 1.5, 1.3, 1.5, x, -1.05, cz, { cast: false });
      }
    }
  }

  // --- Junction furniture: stop lines, zebra crossings on all four arms and
  // a yellow box junction at every boulevard crossing.
  const junctionGeometry = new THREE.PlaneGeometry(ROAD_HALF * 2 - 0.6, CROSS_HALF * 2 - 0.6);
  for (const cz of CROSS_ZS) {
    for (const dir of [-1, 1]) {
      // Boulevard stop line, on the approaching half of the carriageway.
      box(
        0xe8e2cf,
        0.95,
        ROAD_HALF - 1.4,
        0.014,
        0.34,
        dir * (ROAD_HALF / 2 + 0.35),
        0.014,
        cz + dir * (CROSS_HALF + 5.6)
      );
      // Zebra: bars run with the traffic, repeated across the road.
      for (let i = 0; i < 18; i += 1) {
        box(
          0xece7d8,
          0.95,
          0.56,
          0.015,
          3.8,
          -9.8 + i * 1.12,
          0.015,
          cz + dir * (CROSS_HALF - 1.8)
        );
      }
      // Cross-street stop line and zebra on the arm beside the boulevard.
      box(
        0xe8e2cf,
        0.95,
        0.34,
        0.014,
        CROSS_HALF - 1.4,
        dir * (ROAD_HALF + 5.6),
        0.014,
        cz - dir * (CROSS_HALF / 2 + 0.3)
      );
    }

    const boxMesh = new THREE.Mesh(junctionGeometry, getJunctionMaterial());
    boxMesh.rotation.x = -Math.PI / 2;
    boxMesh.position.set(0, 0.017, cz);
    boxMesh.renderOrder = 1;
    group.add(boxMesh);
  }

  // Side-road/cross-street junctions now come from the canonical node list.
  // One merged mesh keeps the extra surfaces to a single draw call on Android.
  const junctionEdgeById = new Map(roadNetwork.edges.map((edge) => [edge.id, edge]));
  const sideJunctionGeometries: THREE.BufferGeometry[] = [];
  for (const junction of roadNetwork.junctions) {
    if (junction.x === 0) continue; // boulevard junction patch above
    const connected = junction.edgeIds
      .map((id) => junctionEdgeById.get(id))
      .filter((edge): edge is NonNullable<typeof edge> => Boolean(edge));
    const crossEdge = connected.find((edge) => edge.kind === 'cross-street');
    if (!crossEdge) continue;
    const avenueEdge = connected.find((edge) => edge.kind === 'avenue' || edge.kind === 'boulevard');
    const patch = new THREE.PlaneGeometry(
      Math.max(1, crossEdge.halfWidth * 2 - 0.6),
      Math.max(1, (avenueEdge?.halfWidth ?? CROSS_HALF) * 2 - 0.6)
    );
    patch.rotateX(-Math.PI / 2);
    patch.translate(junction.x, 0.018, junction.z);
    sideJunctionGeometries.push(patch);
  }
  if (sideJunctionGeometries.length) {
    const merged = mergeGeometries(sideJunctionGeometries, false);
    for (const patch of sideJunctionGeometries) patch.dispose();
    if (merged) {
      const mesh = new THREE.Mesh(merged, getJunctionMaterial());
      mesh.renderOrder = 1;
      group.add(mesh);
    }
  }

  // --- Curbs and sidewalks.
  for (const side of [-1, 1]) {
    const curbX = side * (ROAD_HALF + 0.17);
    if (side !== garageSite.side) {
      box(0x928b7c, 0.95, 0.34, 0.18, ROAD_LENGTH, curbX, 0.09, 0);
      continue;
    }
    for (const [start, end] of [
      [-half, drivewayStartZ],
      [drivewayEndZ, half]
    ]) {
      if (end <= start) continue;
      box(0x928b7c, 0.95, 0.34, 0.18, end - start, curbX, 0.09, (start + end) / 2);
    }
  }

  for (let z = -half; z < half; z += 12) {
    const slabZ = z + 6;
    const slabEnd = z + 12;
    const shade = Math.abs(z / 12) % 2 === 0 ? 0xaba494 : 0xb2ab9b;
    if (!nearCross(slabZ, 5)) {
      for (const side of [-1, 1]) {
        const fullWidth = 6.0;
        const fullCenterX = side * (ROAD_HALF + 3.3);
        const sections = side === garageSite.side
          ? [
              { start: z, end: Math.min(slabEnd, parkingStartZ), width: fullWidth, centerX: fullCenterX },
              {
                start: Math.max(z, parkingStartZ),
                end: Math.min(slabEnd, drivewayStartZ),
                width: garageSidewalkWidth,
                centerX: side * (ROAD_HALF + 0.3 + garageSidewalkWidth / 2)
              },
              {
                start: Math.max(z, drivewayEndZ),
                end: Math.min(slabEnd, parkingEndZ),
                width: garageSidewalkWidth,
                centerX: side * (ROAD_HALF + 0.3 + garageSidewalkWidth / 2)
              },
              { start: Math.max(z, parkingEndZ), end: slabEnd, width: fullWidth, centerX: fullCenterX }
            ]
          : [{ start: z, end: slabEnd, width: fullWidth, centerX: fullCenterX }];
        for (const section of sections) {
          if (section.end - section.start <= 0.01) continue;
          box(
            shade,
            0.95,
            section.width,
            0.18,
            section.end - section.start,
            section.centerX,
            0.09,
            (section.start + section.end) / 2
          );
        }
      }
      box(0x8f8879, 0.95, 0.4, 0.02, 12, -ROAD_HALF - 0.6, 0.185, slabZ);
      box(0x8f8879, 0.95, 0.4, 0.02, 12, ROAD_HALF + 0.6, 0.185, slabZ);
    }
  }

  const zSegments = buildSegments(-half, half);
  for (const sx of SIDE_ROADS) {
    const halfWidth = roadHalfFor(sx);
    for (const [z0, z1] of zSegments) {
      const len = z1 - z0;
      if (len <= 1) continue;
      const cz = (z0 + z1) / 2;
      for (const dx of [-(halfWidth + 1.5), halfWidth + 1.5]) {
        const shade = Math.abs(Math.round(cz / 12)) % 2 === 0 ? 0xaba494 : 0xb2ab9b;
        const centreX = sx + dx;
        if (sx === EAST_ROAD_X && dx > 0) {
          const minX = centreX - 1.5;
          const maxX = centreX + 1.5;
          const cutsX = [
            minX,
            maxX,
            ...subwayOpenings.flatMap((opening) =>
              [opening.minX, opening.maxX].filter((edge) => edge > minX && edge < maxX)
            )
          ].sort((a, b) => a - b);
          const cutsZ = [
            z0,
            z1,
            ...subwayOpenings.flatMap((opening) =>
              [opening.minZ, opening.maxZ].filter((edge) => edge > z0 && edge < z1)
            )
          ].sort((a, b) => a - b);
          for (let xIndex = 0; xIndex < cutsX.length - 1; xIndex += 1) {
            for (let zIndex = 0; zIndex < cutsZ.length - 1; zIndex += 1) {
              const tileX = (cutsX[xIndex] + cutsX[xIndex + 1]) / 2;
              const tileZ = (cutsZ[zIndex] + cutsZ[zIndex + 1]) / 2;
              if (subwayOpenings.some((opening) =>
                tileX > opening.minX && tileX < opening.maxX &&
                tileZ > opening.minZ && tileZ < opening.maxZ
              )) continue;
              box(
                shade,
                0.95,
                cutsX[xIndex + 1] - cutsX[xIndex],
                0.18,
                cutsZ[zIndex + 1] - cutsZ[zIndex],
                tileX,
                0.09,
                tileZ
              );
            }
          }
        } else {
          box(shade, 0.95, 3.0, 0.18, len, centreX, 0.09, cz);
        }
      }
      box(0x8f8879, 0.95, 0.4, 0.02, len, sx - halfWidth - 0.55, 0.185, cz);
      box(0x8f8879, 0.95, 0.4, 0.02, len, sx + halfWidth + 0.55, 0.185, cz);
    }
  }

  // Split the cross-street sidewalks at the boulevard, avenues and ring roads,
  // not at the cross streets themselves. Without the boulevard cut, every cross
  // street laid a raised sidewalk band straight across the main carriageway.
  const crossSidewalkCuts = [
    { at: 0, half: ROAD_HALF + 0.34 },
    ...SIDE_ROADS.map((sx) => ({ at: sx, half: roadHalfFor(sx) + 1.5 }))
  ].sort((a, b) => a.at - b.at);
  const xSegments: Array<[number, number]> = [];
  {
    let start = WEST_SHORE_X;
    for (const cut of crossSidewalkCuts) {
      const end = Math.max(start, cut.at - cut.half);
      if (end - start > 1) xSegments.push([start, end]);
      start = Math.max(start, cut.at + cut.half);
    }
    if (WORLD_HALF_X - start > 1) xSegments.push([start, WORLD_HALF_X]);
  }
  for (const cz of CROSS_ZS) {
    const roadEndX = crossStreetEndX(cz);
    for (const [segStart, segEnd] of xSegments) {
      const x0 = segStart;
      const x1 = Math.min(segEnd, roadEndX);
      const len = x1 - x0;
      if (len <= 1) continue;
      const cx = (x0 + x1) / 2;
      const bridgeStart = RIVER_MIN_X - 5;
      const bridgeEnd = RIVER_MAX_X + 5;
      const sidewalkSegments: Array<[number, number]> = [];
      if (x0 < bridgeStart) sidewalkSegments.push([x0, Math.min(x1, bridgeStart)]);
      if (x1 > bridgeEnd) sidewalkSegments.push([Math.max(x0, bridgeEnd), x1]);
      for (const [sidewalkStart, rawSidewalkEnd] of sidewalkSegments) {
        const sidewalkEnd = Math.min(rawSidewalkEnd, roadEndX);
        const sidewalkLen = sidewalkEnd - sidewalkStart;
        if (sidewalkLen <= 1) continue;
        const sidewalkCx = (sidewalkStart + sidewalkEnd) / 2;
        for (const dz of [-(CROSS_HALF + 1.5), CROSS_HALF + 1.5]) {
          box(0xaba494, 0.95, sidewalkLen, 0.18, 3.0, sidewalkCx, 0.09, cz + dz);
        }
      }
      box(0x8f8879, 0.95, len, 0.02, 0.4, cx, 0.185, cz - CROSS_HALF - 0.55);
      box(0x8f8879, 0.95, len, 0.02, 0.4, cx, 0.185, cz + CROSS_HALF + 0.55);
    }
    for (const side of [-1, 1]) {
      box(
        0xaba494,
        0.95,
        RIVER_MAX_X - RIVER_MIN_X + 10,
        0.18,
        2.1,
        (RIVER_MIN_X + RIVER_MAX_X) / 2,
        0.09,
        cz + side * (CROSS_HALF + 1.05)
      );
    }
  }

  // ------------------------------------------------------------------ river
  // A broad river splits the old city from the new east-bank district. Quay
  // walls drop ~1.3 m to the water, every cross street becomes a bridge, and
  // two of those bridges get signature towers.
  const riverWidth = RIVER_MAX_X - RIVER_MIN_X;
  const riverCx = (RIVER_MIN_X + RIVER_MAX_X) / 2;

  // Riverbed (keeps the light ground plane from showing through the water).
  box(0x203432, 1, riverWidth + 6, 0.25, ROAD_LENGTH, riverCx, -3.5, 0, { cast: false });
  // Muddy shallows either side.
  box(0x4a4a33, 1, 5, 0.2, ROAD_LENGTH, RIVER_MIN_X + 3, -1.7, 0, { cast: false });
  box(0x4a4a33, 1, 5, 0.2, ROAD_LENGTH, RIVER_MAX_X - 3, -1.7, 0, { cast: false });

  // Quay walls on both banks.
  for (const [x, dir] of [[RIVER_MIN_X - 0.55, -1], [RIVER_MAX_X + 0.55, 1]] as Array<[number, number]>) {
    box(0x9a917f, 0.95, 1.1, 1.75, ROAD_LENGTH, x, -0.72, 0);
    box(0x7f7767, 0.95, 0.25, 0.22, ROAD_LENGTH, x + dir * 0.62, 0.18, 0);
    box(0x6d6557, 0.95, 1.3, 0.14, ROAD_LENGTH, x, -1.55, 0, { cast: false });
  }

  // Water surface with a hand-painted ripple texture that slowly drifts.
  const waterCanvas = document.createElement('canvas');
  waterCanvas.width = 128;
  waterCanvas.height = 128;
  const wctx = waterCanvas.getContext('2d') as CanvasRenderingContext2D;
  wctx.fillStyle = '#2d666f';
  wctx.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 34; i += 1) {
    const wy = rnd() * 128;
    const amp = 1 + rnd() * 2.4;
    wctx.strokeStyle = `rgba(196, 232, 232, ${0.05 + rnd() * 0.1})`;
    wctx.lineWidth = 0.8 + rnd() * 1.8;
    wctx.beginPath();
    for (let x = 0; x <= 128; x += 8) {
      const yy = wy + Math.sin(x * 0.13 + i) * amp;
      if (x === 0) wctx.moveTo(x, yy);
      else wctx.lineTo(x, yy);
    }
    wctx.stroke();
  }
  const waterTexture = new THREE.CanvasTexture(waterCanvas);
  waterTexture.wrapS = THREE.RepeatWrapping;
  waterTexture.wrapT = THREE.RepeatWrapping;
  waterTexture.repeat.set(4, 26);
  const waterMaterial = new THREE.MeshStandardMaterial({
    color: 0x4c8b92,
    map: waterTexture,
    roughness: 0.22,
    metalness: 0.28,
    transparent: true,
    opacity: 0.9
  });
  const water = new THREE.Mesh(new THREE.PlaneGeometry(riverWidth, ROAD_LENGTH), waterMaterial);
  water.rotation.x = -Math.PI / 2;
  water.position.set(riverCx, RIVER_SURFACE_Y, 0);
  water.receiveShadow = true;
  group.add(water);

  // Foam lines hugging each quay.
  for (const fx of [RIVER_MIN_X + 0.9, RIVER_MAX_X - 0.9]) {
    box(0xb7cfcb, 0.8, 0.9, 0.03, ROAD_LENGTH, fx, RIVER_SURFACE_Y + 0.02, 0, {
      cast: false,
      receive: false
    });
  }

  // Promenade paving and railings along both banks, broken at the bridges,
  // the jetties and the market steps.
  const jettyZs = JETTY_ZS;
  const promenadeSegments: Array<[number, number]> = [];
  {
    let start = -half;
    for (const cz of CROSS_ZS) {
      const end = Math.max(start, cz - CROSS_HALF - 2.2);
      if (end - start > 1) promenadeSegments.push([start, end]);
      start = Math.max(start, cz + CROSS_HALF + 2.2);
    }
    if (half - start > 1) promenadeSegments.push([start, half]);
  }
  const nearJetty = (z: number): boolean => jettyZs.some((jz) => Math.abs(z - jz) < 6.5);
  const railRanges = (z0: number, z1: number): Array<[number, number]> => {
    const ranges: Array<[number, number]> = [];
    let start = z0;
    for (const jz of jettyZs) {
      const g0 = jz - 5.5;
      const g1 = jz + 5.5;
      if (g1 <= start || g0 >= z1) continue;
      if (g0 > start) ranges.push([start, Math.min(g0, z1)]);
      start = Math.max(start, g1);
    }
    if (start < z1) ranges.push([start, z1]);
    return ranges;
  };

  for (const [x, dir] of [[RIVER_MIN_X - 3.2, 1], [RIVER_MAX_X + 3.2, -1]] as Array<[number, number]>) {
    for (const [z0, z1] of promenadeSegments) {
      const len = z1 - z0;
      if (len <= 1) continue;
      const cz = (z0 + z1) / 2;
      // Paved promenade.
      box(0xbab2a0, 0.95, 5.6, 0.18, len, x, 0.09, cz);
      box(0x8f8879, 0.95, 0.4, 0.02, len, x - dir * 2.6, 0.185, cz, { cast: false });
      // Railing rides the water edge, with a gap at each jetty.
      const segs = railRanges(z0, z1);
      for (const [a, b] of segs) {
        const l = b - a;
        if (l < 0.5) continue;
        box(0x3d444a, 0.7, 0.07, 0.07, l, x + dir * 1.9, 0.55, (a + b) / 2, { cast: false });
        box(0x3d444a, 0.7, 0.09, 0.09, l, x + dir * 1.9, 1.02, (a + b) / 2, { cast: false });
        colliders.push({
          minX: x + dir * 1.9 - 0.2,
          maxX: x + dir * 1.9 + 0.2,
          minZ: a,
          maxZ: b
        });
      }
      for (let z = z0 + 1.2; z < z1 - 0.7; z += 2.4) {
        if (!segs.some(([a, b]) => z > a && z < b)) continue;
        box(0x3d444a, 0.7, 0.09, 1.02, 0.09, x + dir * 1.9, 0.62, z, { cast: false });
      }
    }
    // Promenade palms every so often.
    for (let z = -half + 18; z < half - 18; z += 52) {
      if (nearCross(z, 12) || nearJetty(z)) continue;
      addPalm(colliders, x - dir * 1.4, z, rnd);
    }
  }

  // Jetties: timber piers reaching over the water on both banks, with an open
  // end so the player can jump in and swim.
  for (const jz of jettyZs) {
    for (const [edgeX, dir] of [[RIVER_MIN_X, 1], [RIVER_MAX_X, -1]] as Array<[number, number]>) {
      const deckCx = edgeX + dir * ((JETTY_DECK_OUT - JETTY_DECK_IN) / 2);
      const deckW = JETTY_DECK_IN + JETTY_DECK_OUT;
      // Deck planking, flush with the promenade.
      box(0x8a6b45, 0.95, deckW, 0.22, 6.2, deckCx, 0.05, jz);
      for (let i = 0; i < 7; i += 1) {
        box(0x7a5c3a, 0.95, 0.2, 0.25, 6.2, edgeX + dir * (-JETTY_DECK_IN + 0.5 + i * 1.15), 0.16, jz, {
          cast: false
        });
      }
      // Piles holding the pier above the water.
      for (const dx of [-2.6, 0.6, 3.8]) {
        for (const dz of [-2.6, 2.6]) {
          box(0x5a4a34, 0.9, 0.22, 2.2, 0.22, edgeX + dir * dx, -1.05, jz + dz);
        }
      }
      // Kerb rail down both sides, left open at the pier head.
      for (const dz of [-3.05, 3.05]) {
        box(0x3d444a, 0.7, 6.6, 0.06, 0.06, edgeX + dir * 1.6, 0.55, jz + dz, { cast: false });
        box(0x3d444a, 0.7, 6.8, 0.08, 0.08, edgeX + dir * 1.6, 1.0, jz + dz, { cast: false });
        for (let i = 0; i < 4; i += 1) {
          box(0x3d444a, 0.7, 0.08, 1.0, 0.08, edgeX + dir * (-2.6 + i * 1.75), 0.6, jz + dz, {
            cast: false
          });
        }
      }
      // Bollards for the boatmen.
      for (const dz of [-2.2, 2.2]) {
        cylinder('bin', binGeometry, 0x2b2d30, 0.85, edgeX + dir * 4.9, 0.35, jz + dz);
      }
      // Tyre fenders on the quay face.
      for (const dz of [-2.4, 0, 2.4]) {
        cylinder('bin', binGeometry, 0x1c1e20, 0.95, edgeX + dir * 0.1, -0.55, jz + dz, {
          rx: Math.PI / 2,
          rz: Math.PI / 2
        });
      }
    }
  }

  // Every cross street gets a bridge deck, piers and guard rails.
  for (const cz of CROSS_ZS) {
    const deckDepth = CROSS_HALF * 2 + 4.4;
    box(0x8f8879, 0.95, riverWidth + 10, 0.55, deckDepth, riverCx, -0.32, cz);
    for (const dz of [-(CROSS_HALF + 2.1), CROSS_HALF + 2.1]) {
      box(0x7d7668, 0.95, riverWidth + 10, 0.85, 0.55, riverCx, -0.3, cz + dz);
      // Handrail and posts.
      box(0x5f6a70, 0.7, riverWidth + 8, 0.09, 0.09, riverCx, 1.05, cz + dz, { cast: false });
      for (let x = RIVER_MIN_X - 2; x <= RIVER_MAX_X + 2; x += 3.2) {
        box(0x5f6a70, 0.7, 0.09, 1.0, 0.09, x, 0.58, cz + dz, { cast: false });
      }
    }
    // Piers in the water.
    for (const px of [RIVER_MIN_X + 9, riverCx, RIVER_MAX_X - 9]) {
      box(0x8f8879, 0.95, 2.2, 3.2, 2.6, px, -1.85, cz);
      box(0x6d6557, 0.95, 2.8, 0.25, 3.2, px, -0.1, cz, { cast: false });
    }
    // Bridge lamps at both landfalls.
    for (const lx of [RIVER_MIN_X - 5, RIVER_MAX_X + 5]) {
      for (const dz of [-(CROSS_HALF + 2.1), CROSS_HALF + 2.1]) {
        box(0x3c4146, 0.7, 0.14, 4.2, 0.14, lx, 2.1, cz + dz);
        box(0xfff1c4, 0.4, 0.55, 0.16, 0.55, lx, 4.2, cz + dz, { cast: false });
      }
    }
  }

  // Signature crossing 1: cable-stayed pylons on the Dala bridge.
  for (const px of [RIVER_MIN_X + 7, RIVER_MAX_X - 7]) {
    for (const dz of [-(CROSS_HALF + 2.1), CROSS_HALF + 2.1]) {
      box(0xd8d2c0, 0.75, 1.0, 16, 1.0, px, 7.4, -180 + dz);
    }
    box(0xd8d2c0, 0.75, 1.0, 0.9, CROSS_HALF * 2 + 5.2, px, 15.2, -180);
    // Stay cables fanning along x, in the plane of each bridge edge.
    for (const dz of [-(CROSS_HALF + 2.1), CROSS_HALF + 2.1]) {
      for (let i = 1; i <= 5; i += 1) {
        const targetX = RIVER_MIN_X + 7 + (i - 1) * 7.5;
        if (targetX > RIVER_MAX_X - 7) break;
        for (const side of [-1, 1]) {
          const x1 = px + side * 0.6;
          const x2 = targetX;
          const dx = x2 - x1;
          const dy = 0.55 - 15.0;
          const len = Math.hypot(dx, dy);
          box(0xe7e3d5, 0.5, len, 0.07, 0.07, (x1 + x2) / 2, 7.6, -180 + dz, {
            rz: Math.atan2(dy, dx),
            cast: false
          });
        }
      }
    }
  }

  // Signature crossing 2: a shallow concrete arch on the Sabon Gari bridge.
  for (const dz of [-(CROSS_HALF + 2.4), CROSS_HALF + 2.4]) {
    const steps = 12;
    for (let i = 0; i < steps; i += 1) {
      const x0 = RIVER_MIN_X - 4 + (riverWidth + 8) * (i / steps);
      const x1 = RIVER_MIN_X - 4 + (riverWidth + 8) * ((i + 1) / steps);
      const arch = (t: number): number => Math.sin(Math.PI * t) * 7.2;
      const y0 = arch(i / steps);
      const y1 = arch((i + 1) / steps);
      const dx = x1 - x0;
      const dy = y1 - y0;
      box(0xcfc8b6, 0.85, Math.hypot(dx, dy) + 0.2, 0.6, 0.8, (x0 + x1) / 2, 0.9 + (y0 + y1) / 2, 128 + dz);
    }
    for (const px of [RIVER_MIN_X + 4, RIVER_MAX_X - 4]) {
      box(0xcfc8b6, 0.9, 1.4, 6.4, 1.2, px, 3.0, 128 + dz);
    }
  }

  // A footbridge over the boulevard so pedestrians cross without dodging
  // danfos. The deck is carried on kerbside columns and each end has a real
  // flight of stairs on both sides, built up from the pavement as solid blocks
  // so every step is supported rather than hanging in mid air.
  {
    const fz = FOOTBRIDGE_Z;
    const deckTop = FOOTBRIDGE_DECK_Y;
    const deckHalfX = FOOTBRIDGE_DECK_HALF_X;
    const deckHalfZ = FOOTBRIDGE_DECK_HALF_Z;
    const deckThick = 0.4;
    const deckMidY = deckTop - deckThick / 2;
    const stairX = FOOTBRIDGE_STAIR_X;
    const stairW = FOOTBRIDGE_STAIR_HALF_W * 2;
    const stepRise = FOOTBRIDGE_STEP_RISE;
    const stepRun = FOOTBRIDGE_STEP_RUN;
    const stepCount = FOOTBRIDGE_STEP_COUNT;
    const stairRun = FOOTBRIDGE_STAIR_RUN;

    // Main deck slab plus the soffit beam that makes it read as structure.
    box(0x8a94a0, 0.8, deckHalfX * 2, deckThick, deckHalfZ * 2, 0, deckMidY, fz);
    box(0x6f7883, 0.85, deckHalfX * 2 - 1.6, 0.45, deckHalfZ * 2 - 0.9, 0, deckMidY - 0.4, fz, {
      cast: false
    });
    // Paved walking surface with a painted centre stripe.
    box(0xb3ac9c, 0.95, deckHalfX * 2 - 0.5, 0.06, deckHalfZ * 2 - 0.5, 0, deckTop + 0.03, fz);
    box(0xe8e2cf, 0.95, deckHalfX * 2 - 2, 0.02, 0.16, 0, deckTop + 0.07, fz, { cast: false });

    // Kerbside columns, clear of the carriageway, holding the deck up.
    for (const dx of [-12.8, 12.8]) {
      box(0x6f7883, 0.85, 1.3, deckTop - deckThick, 1.5, dx, (deckTop - deckThick) / 2, fz);
      box(0x5f6a70, 0.85, 1.9, 0.35, 2.1, dx, 0.18, fz);
      // Cross head under the deck.
      box(0x7c8590, 0.85, 2.2, 0.4, deckHalfZ * 2 + 0.4, dx, deckTop - deckThick - 0.2, fz, {
        cast: false
      });
    }

    // Handrails along the deck.
    for (const dz of [-deckHalfZ + 0.12, deckHalfZ - 0.12]) {
      box(0x5f6a70, 0.7, deckHalfX * 2 - 0.6, 0.1, 0.1, 0, deckTop + 1.05, fz + dz, { cast: false });
      for (let x = -deckHalfX + 0.8; x <= deckHalfX - 0.8; x += 1.5) {
        box(0x5f6a70, 0.7, 0.09, 1.0, 0.09, x, deckTop + 0.56, fz + dz, { cast: false });
      }
    }

    // Four stair flights: one at each end of the deck, on both faces.
    const flightAngle = Math.atan2(deckTop - SIDEWALK_TOP, stairRun);
    const flightLen = Math.hypot(stairRun, deckTop - SIDEWALK_TOP);
    for (const sx of [-stairX, stairX]) {
      for (const dir of [-1, 1]) {
        const zEdge = fz + dir * deckHalfZ;
        for (let i = 0; i < stepCount; i += 1) {
          const top = deckTop - i * stepRise;
          const cz = zEdge + dir * (i + 0.5) * stepRun;
          // Solid riser block sitting on the pavement: nothing floats.
          box(0xa9a08c, 0.95, stairW, top, stepRun, sx, top / 2, cz);
          // Nosing highlight so the treads read as separate steps.
          box(0xd8d2c0, 0.9, stairW - 0.16, 0.04, 0.09, sx, top + 0.02, cz - dir * stepRun * 0.42, {
            cast: false
          });
        }
        // Sloped stringer rails down both sides of the flight.
        for (const dz of [-stairW / 2 + 0.08, stairW / 2 - 0.08]) {
          const railMidZ = zEdge + dir * stairRun / 2;
          const railMidY = (deckTop + SIDEWALK_TOP) / 2 + 0.95;
          const rx = dir > 0 ? flightAngle : -flightAngle;
          box(0x5f6a70, 0.7, 0.1, 0.1, flightLen, sx + dz, railMidY, railMidZ, {
            rx,
            cast: false
          });
          box(0x5f6a70, 0.7, 0.08, 0.08, flightLen, sx + dz, railMidY - 0.46, railMidZ, {
            rx,
            cast: false
          });
          // Posts every third step, planted on the steps themselves.
          for (let i = 0; i < stepCount; i += 3) {
            const top = deckTop - i * stepRise;
            const cz = zEdge + dir * (i + 0.5) * stepRun;
            box(0x5f6a70, 0.7, 0.07, 0.95, 0.07, sx + dz, top + 0.48, cz, { cast: false });
          }
        }
      }
    }

    // Deck nameplate hanging on the south rail, facing oncoming traffic.
    addSign(group, 'KOFAR WAMBAI \u00b7 FOOTBRIDGE', '#1b2a33', '#ffd24a', 0, deckTop + 0.55, fz - deckHalfZ - 0.06, Math.PI, 6);
  }

  // ----------------------------------------------------------- ocean causeway
  // A street-level bridge carries north-south traffic across the open water
  // west of the city. Both approaches are flat continuations of the cross
  // streets, so no ramp lifts a car above the grid.
  {
    const deckLen = ROAD_LENGTH;
    const deckTop = CAUSEWAY_DECK_Y;
    const deckThick = 0.22;
    const deckMidY = deckTop - deckThick / 2;
    const deckW = CAUSEWAY_HALF_W * 2;

    // Main carriageway deck.
    box(0x4f5a66, 0.92, deckW, deckThick, deckLen, CAUSEWAY_X, deckMidY, 0);
    // Wearing course plus painted lanes.
    box(0x3f4246, 1, deckW - 1.6, 0.08, deckLen, CAUSEWAY_X, deckTop + 0.04, 0);
    for (let z = -deckLen / 2 + 4; z < deckLen / 2 - 4; z += 12) {
      box(0xe6c445, 0.95, 0.14, 0.02, 4.4, CAUSEWAY_X, deckTop + 0.09, z);
    }
    for (const dx of [-CAUSEWAY_HALF_W + 1.1, CAUSEWAY_HALF_W - 1.1]) {
      box(0xe8e2cf, 0.95, 0.16, 0.02, deckLen - 2, CAUSEWAY_X + dx, deckTop + 0.09, 0);
    }

    // Parapets down both edges.
    for (const dx of [-CAUSEWAY_HALF_W + 0.22, CAUSEWAY_HALF_W - 0.22]) {
      box(0x9aa4ad, 0.85, 0.44, 0.95, deckLen, CAUSEWAY_X + dx, deckTop + 0.48, 0);
      box(0x7c8590, 0.85, 0.52, 0.28, deckLen, CAUSEWAY_X + dx, deckTop + 0.14, 0);
    }

    // Piers marching out across the water.
    for (let z = -deckLen / 2 + 22; z <= deckLen / 2 - 22; z += 46) {
      for (const dx of [-CAUSEWAY_HALF_W + 2.6, CAUSEWAY_HALF_W - 2.6]) {
        const pierX = CAUSEWAY_X + dx;
        const topY = deckTop - deckThick;
        const pierH = topY - OCEAN_SURFACE_Y;
        box(0x8f8879, 0.9, 1.7, pierH, 1.7, pierX, (topY + OCEAN_SURFACE_Y) / 2, z, {
          cast: false
        });
      }
    }

    // Flat bank approaches join the west district and the city grid.
    const addCausewayApproach = (startX: number, endX: number, az: number): void => {
      const length = Math.abs(endX - startX);
      const midX = (startX + endX) / 2;
      box(0x4f5a66, 0.92, length, deckThick, deckW, midX, deckMidY, az);
      box(0x3f4246, 1, length - 1.4, 0.08, deckW - 1.6, midX, deckTop + 0.04, az);
      for (const dz of [-CAUSEWAY_HALF_W + 0.22, CAUSEWAY_HALF_W - 0.22]) {
        box(0x9aa4ad, 0.85, length - 1, 0.8, 0.44, midX, deckTop + 0.5, az + dz);
      }
    };
    for (const az of CAUSEWAY_APPROACH_ZS) {
      addCausewayApproach(WEST_DISTRICT_MAX_X, CAUSEWAY_X - CAUSEWAY_HALF_W, az);
      addCausewayApproach(CAUSEWAY_APPROACH_START_X, WEST_SHORE_X, az);
    }

    addSign(
      group,
      'BARCA DA TEKU \u00b7 OCEAN CAUSEWAY',
      '#12303f',
      '#e8f6ff',
      CAUSEWAY_X,
      deckTop + 2.6,
      -CROSS_HALF - 14,
      0,
      7
    );
  }

  // ------------------------------------------------------------------ boats
  const boats: Array<{ group: THREE.Group; speed: number; baseZ: number; baseY: number }> = [];
  const makeBoat = (color: number, canopy: number, light = false): THREE.Group => {
    const g = new THREE.Group();
    const hullShape = new THREE.Shape();
    hullShape.moveTo(0, -3.8);
    hullShape.lineTo(0.82, -3.05);
    hullShape.lineTo(1.18, -1.9);
    hullShape.lineTo(1.2, 2.45);
    hullShape.lineTo(0.82, 3.35);
    hullShape.lineTo(-0.82, 3.35);
    hullShape.lineTo(-1.2, 2.45);
    hullShape.lineTo(-1.18, -1.9);
    hullShape.lineTo(-0.82, -3.05);
    hullShape.closePath();
    const hull = new THREE.Mesh(
      new THREE.ExtrudeGeometry(hullShape, {
        depth: 0.52,
        bevelEnabled: true,
        bevelSegments: 1,
        steps: 1,
        bevelSize: 0.07,
        bevelThickness: 0.08
      }),
      mat(color, 0.45)
    );
    hull.rotation.x = -Math.PI / 2;
    hull.position.y = -0.42;
    g.add(hull);
    const floor = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.08, 5.25), mat(0x8a6b45, 0.8));
    floor.position.y = -0.02;
    g.add(floor);
    // Boat parts must be children of the boat group. The batched box() helper
    // writes world-space matrices, which dropped planks and rails at the world
    // origin (blocking the boulevard) every time a boat was built.
    for (const side of [-1, 1]) {
      const gunwale = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 5.2), mat(0xe6dfcc, 0.65));
      gunwale.position.set(side * 1.05, 0.23, -0.05);
      g.add(gunwale);
    }
    for (const z of [-2.2, -0.8, 0.7, 2.05]) {
      const plank = new THREE.Mesh(new THREE.BoxGeometry(1.75, 0.1, 0.34), mat(0x8a6b45, 0.85));
      plank.position.set(0, 0.24, z);
      g.add(plank);
    }
    if (canopy !== 0) {
      for (const [px, pz] of [[-0.9, -2.2], [0.9, -2.2], [-0.9, 2.2], [0.9, 2.2]]) {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.065, 0.9, 7), mat(0x3b3a34, 0.8));
        pole.position.set(px, 0.52, pz);
        g.add(pole);
        const window = new THREE.Mesh(
          new THREE.BoxGeometry(0.06, 0.46, 1.5),
          new THREE.MeshStandardMaterial({
            color: 0x7ab5c2,
            roughness: 0.18,
            metalness: 0.15,
            transparent: true,
            opacity: 0.32,
            depthWrite: false
          })
        );
        window.position.set(px * 0.92, 0.58, (pz < 0 ? -1 : 1) * 2.0);
        g.add(window);
      }
      const roof = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.16, 5.2), mat(canopy, 0.68));
      roof.position.set(0, 1.03, -0.15);
      g.add(roof);
      for (const side of [-1, 1]) {
        const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.12, 0.04), mat(0xf0d889, 0.4));
        lamp.position.set(side * 0.54, 1.14, 2.25);
        g.add(lamp);
      }
    }
    const motor = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.42, 0.4), mat(0x24262a, 0.6));
    motor.position.set(0, 0.1, -3.35);
    g.add(motor);
    if (light) {
      const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.14, 8), glowMat(0x3a6bff));
      beacon.position.set(0, 0.55, -2.6);
      g.add(beacon);
    }
    // Wake drags behind the stern and sells the motion from the bank.
    const wakeMat = new THREE.MeshBasicMaterial({
      color: 0xd8efea,
      transparent: true,
      opacity: 0.32,
      depthWrite: false
    });
    const wake = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 6.5), wakeMat);
    wake.rotation.x = -Math.PI / 2;
    wake.position.set(0, -0.12, -5.4);
    g.add(wake);
    g.position.y = RIVER_SURFACE_Y + 0.15;
    group.add(g);
    return g;
  };

  const boatColors = [0xb04a2f, 0x2f6fa8, 0xd4a12f, 0x2f7f5b, 0x8f2f5c];
  const boatLanes = [RIVER_MIN_X + 13, RIVER_MAX_X - 13, RIVER_MIN_X + 13, RIVER_MAX_X - 13];
  const boatDirs = [1, -1, -1, 1];
  for (let i = 0; i < 4; i += 1) {
    const canopy = i % 2 === 0 ? boatColors[(i + 2) % boatColors.length] : 0;
    const b = makeBoat(boatColors[i % boatColors.length], canopy, i === 3);
    b.position.x = boatLanes[i];
    const baseZ = -half + 60 + i * 240;
    b.position.z = baseZ;
    b.rotation.y = boatDirs[i] > 0 ? 0 : Math.PI;
    boats.push({
      group: b,
      speed: 2.6 + i * 0.5,
      baseZ,
      baseY: RIVER_SURFACE_Y + 0.15
    });
  }

  // Ocean traffic: boats crossing the bay so they slide underneath the causeway.
  const oceanBoats: Array<{
    group: THREE.Group;
    speed: number;
    dir: number;
    baseZ: number;
    minX: number;
    maxX: number;
  }> = [];
  const oceanBoatZs = [-330, -120, 60, 246];
  const oceanBoatRanges: Array<[number, number]> = [
    [-690, WEST_DISTRICT_MIN_X - 8],
    [CAUSEWAY_X + CAUSEWAY_HALF_W + 3, WEST_SHORE_X - 8]
  ];
  for (let i = 0; i < oceanBoatZs.length; i += 1) {
    const canopy = i % 2 === 0 ? boatColors[(i + 1) % boatColors.length] : 0;
    const b = makeBoat(boatColors[(i + 3) % boatColors.length], canopy, i === 2);
    const [minX, maxX] = oceanBoatRanges[i % oceanBoatRanges.length];
    b.position.set(minX + 8 + (i % 2) * 28, OCEAN_SURFACE_Y + 0.15, oceanBoatZs[i]);
    b.rotation.y = i % 2 === 0 ? Math.PI / 2 : -Math.PI / 2;
    oceanBoats.push({
      group: b,
      speed: 3.4 + i * 0.45,
      dir: i % 2 === 0 ? 1 : -1,
      baseZ: oceanBoatZs[i],
      minX,
      maxX
    });
  }

  // Moored cargo ships / barges, kept clear of the bridges.
  const makeShip = (x: number, z: number, yaw: number, hullColor: number): void => {
    const hullLen = 44;
    box(0x2f3b42, 0.9, 11.5, 1.5, hullLen + 2, x, RIVER_SURFACE_Y - 0.75, z, { ry: yaw, cast: false });
    box(hullColor, 0.85, 10.6, 2.4, hullLen, x, RIVER_SURFACE_Y + 0.55, z, { ry: yaw });
    box(0x8f2f2f, 0.9, 10.8, 0.5, hullLen - 1, x, RIVER_SURFACE_Y + 1.55, z, { ry: yaw, cast: false });
    // Deck cargo: stacked containers.
    const cargoColors = [0xb04a2f, 0x2f6fa8, 0xd4a12f, 0x2f7f5b, 0x8a8f96, 0x8f2f5c];
    for (let row = 0; row < 6; row += 1) {
      for (let stack = 0; stack < 2; stack += 1) {
        const ch = 2.4;
        box(
          cargoColors[(row + stack) % cargoColors.length],
          0.85,
          2.2,
          ch,
          2.4,
          x + (stack === 0 ? -1.3 : 1.3),
          RIVER_SURFACE_Y + 2.0 + ch / 2 + stack * 0.0,
          z - 16 + row * 5.2,
          { ry: yaw }
        );
      }
    }
    // Bridge house and funnel at the stern.
    box(0xe4dcc9, 0.85, 7.2, 3.4, 7, x, RIVER_SURFACE_Y + 3.8, z + 16, { ry: yaw });
    for (let i = 0; i < 3; i += 1) {
      box(0x2b4258, 0.25, 1.0, 0.5, 5.8, x + 3.62, RIVER_SURFACE_Y + 4.7 + i * 0.1, z + 16, {
        ry: yaw,
        cast: false
      });
    }
    box(0x1f2226, 0.8, 1.2, 2.8, 1.2, x + 2.2, RIVER_SURFACE_Y + 6.2, z + 18, { ry: yaw });
    box(0x11151a, 0.9, 1.5, 0.25, 1.5, x + 2.2, RIVER_SURFACE_Y + 7.7, z + 18, { ry: yaw, cast: false });
    // Mast and navigation light.
    box(0xd8d2c0, 0.7, 0.12, 6.0, 0.12, x - 3.6, RIVER_SURFACE_Y + 5.2, z + 17, { cast: false });
    box(0xff3a2a, 0.3, 0.3, 0.3, 0.3, x - 3.6, RIVER_SURFACE_Y + 8.3, z + 17, { cast: false });
    // Mooring ropes and bollards on the quay.
    for (const dz of [-14, 14]) {
      cylinder('bin', binGeometry, 0x2b2d30, 0.8, x - 8.4, 0.3, z + dz, { rx: Math.PI / 2, rz: 0 });
    }
    // Bridge/forecastle details.
    box(0x8f8879, 0.9, 7.8, 0.4, 2.2, x, RIVER_SURFACE_Y + 2.2, z - 18, { ry: yaw, cast: false });
    addSign(group, 'KANO RIVER BARGE', '#11242c', '#ffe08a', x + 5.7, RIVER_SURFACE_Y + 2.6, z + 12, Math.PI / 2, 5.4);
  };
  makeShip(RIVER_MIN_X + 11, -428, 0, 0x3f4a52);
  makeShip(RIVER_MAX_X - 11, 470, Math.PI, 0x4a3f38);
  makeShip(RIVER_MIN_X + 12, 330, 0, 0x35424a);

  const palette = [
    0xcdbb9e, 0xbfa58a, 0xa7b79f, 0x98a6b6, 0xd4c6ab, 0xb29b84, 0xa9b9b3,
    0xc9a07a, 0x9db0a0, 0xc7b9d6, 0xe0cfa8, 0x8fa3b8, 0xb5836a, 0x7f9a8c
  ];
  const trims = [0xe4dcc9, 0xd9d0bd, 0xcbc2ae, 0xb8a88c, 0x8d7f6a];
  const pickStyle = (): number => Math.floor(rnd() * 6);
  const westEstates = [
    { x: -444, z: -410 },
    { x: -584, z: -100 },
    { x: -584, z: 300 }
  ];
  const busStations = [
    { id: 'west-terminal', label: 'WEST BUS TERMINAL', x: -384, z: -258 },
    { id: 'kofar-wambai-stop', label: 'KOFAR WAMBAI STOP', x: -584, z: -60 },
    { id: 'estate-terminal', label: 'ESTATE TERMINAL', x: -444, z: 220 },
    { id: 'bompai-terminal', label: 'BOMPAI CITY STOP', x: -220, z: -192 },
    { id: 'dala-terminal', label: 'DALA BUS PARK', x: -198, z: -358 },
    { id: 'kano-central-stop', label: 'KANO CENTRAL STOP', x: 224, z: -22 },
    { id: 'kofar-wambai-east', label: 'KOFAR WAMBAI EAST', x: 334, z: 18 },
    { id: 'tarauni-terminal', label: 'TARAUNI BUS TERMINAL', x: 454, z: 30 }
  ];
  const westEstate = westEstates[0];
  const railStations = RAIL_STATIONS;
  for (const station of railStations) {
    colliders.push(
      {
        minX: station.accessX - SUBWAY_ENTRANCE_HALF_WIDTH - 0.25,
        maxX: station.accessX - SUBWAY_STAIR_HALF_WIDTH,
        minZ: station.z + SUBWAY_STAIR_BOTTOM_Z_OFFSET,
        maxZ: station.accessZ
      },
      {
        minX: station.accessX + SUBWAY_STAIR_HALF_WIDTH,
        maxX: station.accessX + SUBWAY_ENTRANCE_HALF_WIDTH + 0.25,
        minZ: station.z + SUBWAY_STAIR_BOTTOM_Z_OFFSET,
        maxZ: station.accessZ
      }
    );
  }
  const row = (
    side: number,
    baseX: number,
    minDepth: number,
    maxDepth: number,
    minHeight: number,
    maxHeight: number,
    gap: number,
    maxWidth = 14
  ): void => {
    // Walk each stretch between cross streets so every block gets built up.
    for (const [from, to] of zSegments) {
      let z = from + 0.8;
      while (z < to - minDepth - 0.8) {
        const depth = minDepth + rnd() * (maxDepth - minDepth);
        if (z + depth > to - 0.8) break;
        if (baseX < 35 && inLandmarkZone(z + depth / 2, side, occupancyZones, depth / 2 + 2)) {
          z += depth + gap;
          continue;
        }
        const width = 7 + rnd() * Math.max(0, maxWidth - 7);
        const height = minHeight + rnd() * (maxHeight - minHeight);
        const x = side * (baseX + width / 2 + rnd() * 1.4);
        const centreZ = z + depth / 2;
        // Kofar Mata is hand-built; keep the procedural rows out of the quarter.
        if (inKofarMata(x, centreZ, depth / 2 + 2)) {
          z += depth + gap;
          continue;
        }
        // Keep the airport apron and its fence line clear of street blocks.
        if (
          inAirportGrounds(x, centreZ) ||
          inAirportGrounds(x - width / 2, centreZ) ||
          inAirportGrounds(x + width / 2, centreZ)
        ) {
          z += depth + gap;
          continue;
        }
        // The gated mansion keeps its plot and the houses beside its fence
        // clear of procedural rows.
        if (inMansionPlot(x, centreZ, width / 2 + MANSION_SETBACK + 6)) {
          z += depth + gap;
          continue;
        }
        if (RAIL_STATIONS.some(
          (station) =>
            Math.abs(x - station.accessX) < width / 2 + 2 &&
            centreZ > station.z - 3 &&
            centreZ < station.accessZ + 3
        )) {
          z += depth + gap;
          continue;
        }
        if (
          side === -1 &&
          baseX > 350 &&
          (westEstates.some(
            (estate) => Math.abs(x - estate.x) < 26 && Math.abs(centreZ - estate.z) < 22
          ) ||
            busStations.some(
              (station) => Math.abs(x - station.x) < 16 && Math.abs(centreZ - station.z) < 22
            ))
        ) {
          z += depth + gap;
          continue;
        }
        addBuilding(
          colliders,
          buildings,
          x,
          centreZ,
          {
            width,
            depth,
            height,
            color: palette[Math.floor(rnd() * palette.length)],
            trim: trims[Math.floor(rnd() * trims.length)],
            side,
            style: pickStyle()
          },
          rnd
        );
        z += depth + gap + rnd() * 2.5;
      }
    }
  };

  // Six parallel rows per side fill each block from the boulevard to the far ring.
  for (const side of [-1, 1]) {
    row(side, BUILD_LINE + 0.9, 9, 15, 6, 20, 1.6, 14);
    row(side, 37, 8, 12, 5, 14, 2, 16);
    row(side, SIDE_ROAD_X + SIDE_HALF + 4, 8, 13, 5, 16, 2, 10);
    row(side, OUTER_ROAD_X + OUTER_HALF + 3, 8, 12, 5, 14, 2, 11);
    row(side, (OUTER_ROAD_X + FAR_ROAD_X) / 2 - 8, 8, 13, 5, 16, 2, 11);
    row(side, FAR_ROAD_X + FAR_HALF + 4, 8, 12, 5, 15, 2, 12);
  }

  // Develop the new west-bank district beyond the bay causeway.
  row(-1, 370, 9, 15, 5, 13, 2.2, 14);
  row(-1, 430, 10, 17, 7, 16, 2.4, 17);
  row(-1, 490, 9, 15, 5, 13, 2.2, 14);
  row(-1, 560, 9, 15, 6, 14, 2.2, 13);
  row(-1, 600, 9, 14, 5, 13, 2, 12);
  for (const cz of CROSS_ZS) {
    for (const [x0, x1] of westSidewalkSegments) {
      let x = x0 + 2;
      while (x < x1 - 2) {
        const width = Math.min(7 + rnd() * 5, x1 - x - 2);
        const depth = 7 + rnd() * 3;
        const height = 4 + rnd() * 10;
        for (const side of [-1, 1]) {
          const centreX = x + width / 2;
          const centreZ = cz + side * (CROSS_HALF + 4 + depth / 2);
          const reserved = westEstates.some(
            (estate) => Math.abs(centreX - estate.x) < 27 && Math.abs(centreZ - estate.z) < 22
          ) || busStations.some(
            (station) => Math.abs(centreX - station.x) < 16 && Math.abs(centreZ - station.z) < 22
          ) || inMansionPlot(centreX, centreZ, width / 2 + MANSION_SETBACK + 6);
          if (reserved) continue;
          addBuilding(
            colliders,
            buildings,
            centreX,
            centreZ,
            {
              width,
              depth,
              height,
              color: palette[Math.floor(rnd() * palette.length)],
              trim: trims[Math.floor(rnd() * trims.length)],
              side: 0,
              style: pickStyle()
            },
            rnd
          );
        }
        x += width + 2 + rnd() * 2;
      }
    }
  }

  // Gated estate with a large modern mansion, landscaped court and swimming pool.
  addBuilding(colliders, buildings, westEstate.x, westEstate.z, {
    width: 26,
    depth: 18,
    height: 9.5,
    color: 0xd5c8ae,
    trim: 0x544e43,
    side: -1,
    style: 2
  }, rnd);
  box(0x302d28, 0.85, 29, 0.55, 21, westEstate.x, 9.8, westEstate.z);
  box(0x544e43, 0.85, 12, 0.22, 23, westEstate.x, 10.15, westEstate.z);
  box(0xefe2c4, 0.65, 0.4, 3.6, 0.4, westEstate.x - 8, 2.15, westEstate.z + 9.3);
  box(0xefe2c4, 0.65, 0.4, 3.6, 0.4, westEstate.x + 8, 2.15, westEstate.z + 9.3);
  box(0x8b806a, 0.95, 4.8, 0.18, 7.5, westEstate.x + 16, 0.09, westEstate.z - 1);
  box(0x3f82a0, 0.28, 7.5, 0.05, 3.2, westEstate.x + 16, 0.04, westEstate.z - 9);
  box(0x9b8c70, 0.9, 0.35, 1.45, 28, westEstate.x - 22, 0.72, westEstate.z);
  box(0x9b8c70, 0.9, 44, 1.45, 0.35, westEstate.x, 0.72, westEstate.z - 14);
  box(0x9b8c70, 0.9, 44, 1.45, 0.35, westEstate.x, 0.72, westEstate.z + 14);
  for (const zSign of [-1, 1]) {
    const wallCenterZ = westEstate.z + zSign * 9.5;
    box(0x9b8c70, 0.9, 0.35, 1.45, 9, westEstate.x + 22, 0.72, wallCenterZ);
    colliders.push({
      minX: westEstate.x + 21.82,
      maxX: westEstate.x + 22.18,
      minZ: wallCenterZ - 4.5,
      maxZ: wallCenterZ + 4.5
    });
  }
  colliders.push(
    {
      minX: westEstate.x - 22.18,
      maxX: westEstate.x - 21.82,
      minZ: westEstate.z - 14,
      maxZ: westEstate.z + 14
    },
    {
      minX: westEstate.x - 22,
      maxX: westEstate.x + 22,
      minZ: westEstate.z - 14.18,
      maxZ: westEstate.z - 13.82
    },
    {
      minX: westEstate.x - 22,
      maxX: westEstate.x + 22,
      minZ: westEstate.z + 13.82,
      maxZ: westEstate.z + 14.18
    }
  );
  for (const x of [westEstate.x - 17, westEstate.x - 5, westEstate.x + 7, westEstate.x + 19]) {
    addPalm(colliders, x, westEstate.z - 10, rnd, 0);
    addPalm(colliders, x, westEstate.z + 10, rnd, 0);
  }

  // Rijiyar Lemo mansion: a gated modern villa in the east GRA. The shell is
  // deliberately oversized for the staircase and rooms. Everything is built
  // through the shared box batches, and the fence uses explicit colliders. The
  // house is nudged east so the portico and shell are centred in the compound.
  {
    const px = MANSION_X;
    const mx = MANSION_HOUSE_X;
    const mz = MANSION_Z;
    const plotX0 = px - MANSION_PLOT_HALF_X;
    const plotX1 = px + MANSION_PLOT_HALF_X;
    const plotZ0 = mz - MANSION_PLOT_HALF_Z;
    const plotZ1 = mz + MANSION_PLOT_HALF_Z;
    const houseW = MANSION_HOUSE_WIDTH;
    const houseD = MANSION_HOUSE_DEPTH;
    const houseH = 15.2;
    const houseWest = mx - houseW / 2;
    const porticoSpan = houseD - 6;
    const gateHalf = 4;

    // Main house, with a raised plinth and a grand west-facing portico.
    addBuilding(colliders, buildings, mx, mz, {
      width: houseW,
      depth: houseD,
      height: houseH,
      color: 0xe8dfc9,
      trim: 0x4d4b44,
      side: 1,
      style: 3
    }, rnd);
    box(0xb7a98a, 0.92, houseW + 4, 0.42, houseD + 3, mx, 0.21, mz + 1);
    box(0x4d4b44, 0.86, houseW + 0.9, 0.4, houseD + 0.9, mx, houseH - 0.45, mz);
    box(0xe8dfc9, 0.9, houseW + 1.5, 0.26, houseD + 1.5, mx, houseH - 0.12, mz);

    box(0x4d4b44, 0.86, 6.6, 0.5, porticoSpan, houseWest - 3.3, 7.2, mz);
    for (const zOff of [-9, -3, 3, 9]) {
      box(0xefe5cb, 0.86, 0.9, 6.6, 0.9, houseWest - 3.3, 3.5, mz + zOff);
      box(0xb7a98a, 0.86, 1.3, 0.3, 1.3, houseWest - 3.3, 0.35, mz + zOff);
      box(0x4d4b44, 0.84, 1.3, 0.3, 1.3, houseWest - 3.3, 6.85, mz + zOff);
    }
    box(0x26323a, 0.7, 0.14, 5.2, 3.6, houseWest - 0.08, 2.8, mz);
    box(0xcbb37f, 0.7, 0.08, 5, 0.15, houseWest - 0.17, 2.8, mz);
    box(0xe4d8ba, 0.9, 7.2, 0.32, porticoSpan, houseWest - 3.6, 8, mz);
    box(0x4d4b44, 0.84, 0.18, 0.9, porticoSpan, houseWest - 6.9, 8.55, mz);
    for (let zOff = -porticoSpan / 2 + 1; zOff <= porticoSpan / 2 - 1; zOff += 2.2) {
      box(0x4d4b44, 0.84, 0.16, 1, 0.16, houseWest - 6.9, 8.55, mz + zOff);
    }
    for (const zOff of [-10, -5, 5, 10]) {
      box(0x537083, 0.45, 0.16, 2.8, 2.6, houseWest - 0.08, 11.4, mz + zOff);
      box(0xf2e8cf, 0.75, 0.22, 0.25, 3.1, houseWest - 0.17, 12.9, mz + zOff);
    }
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const tx = mx + sx * (houseW / 2 - 2.5);
        const tz = mz + sz * (houseD / 2 - 2.5);
        box(0xe8dfc9, 0.9, 5, houseH - 2.2, 5, tx, (houseH - 2.2) / 2, tz);
        box(0x4d4b44, 0.86, 6.2, 0.4, 6.2, tx, houseH - 2, tz);
        box(0x4d4b44, 0.86, 4.6, 0.5, 4.6, tx, houseH - 1.55, tz, { ry: Math.PI / 4 });
      }
    }
    addSign(group, 'LEMO MANSION', '#1b2b33', '#ffe0a3', houseWest - 0.24, 12.2, mz, -Math.PI / 2, 11);

    // Facade detailing: stone fins, framed glazing and a warm-lit entrance.
    const facadeX = houseWest - 0.1;
    for (const zOff of [-12, -8, -4, 4, 8, 12]) {
      box(0xd8c9a8, 0.9, 0.16, 11.8, 0.46, facadeX, 7.4, mz + zOff);
      box(0x4d4b44, 0.85, 0.22, 0.2, 12.2, facadeX - 0.1, 7.4, mz + zOff);
    }
    for (const zOff of [-9, 9]) {
      box(0x273b47, 0.35, 0.12, 3.2, 3.4, facadeX - 0.08, 4.1, mz + zOff);
      box(0xf2e8cf, 0.85, 0.2, 3.5, 0.16, facadeX - 0.16, 5.85, mz + zOff);
      box(0xf2e8cf, 0.85, 0.2, 3.5, 0.16, facadeX - 0.16, 2.35, mz + zOff);
      for (const side of [-1, 1]) {
        box(0xf2e8cf, 0.85, 0.2, 3.4, 0.16, facadeX - 0.16, 4.1, mz + zOff + side * 1.68);
      }
      addFeatureGlow(0.07, 2.9, 0.12, facadeX - 0.17, 4.1, mz + zOff, 0xffd9a3);
    }
    for (const zOff of [-10, -5, 5, 10]) {
      box(0xf2e8cf, 0.85, 0.2, 0.18, 3.2, facadeX - 0.16, 9.95, mz + zOff);
      box(0xf2e8cf, 0.85, 0.2, 0.18, 3.2, facadeX - 0.16, 12.85, mz + zOff);
      box(0x4d4b44, 0.82, 0.2, 3.1, 0.14, facadeX - 0.17, 11.4, mz + zOff);
      addFeatureGlow(0.07, 2.5, 0.12, facadeX - 0.19, 11.4, mz + zOff, 0xffdfab);
    }
    for (const side of [-1, 1]) {
      box(0x26323a, 0.7, 0.1, 3.6, 2.35, facadeX - 0.14, 2.7, mz + side * 1.25);
      box(0xd9c06a, 0.65, 0.14, 0.55, 0.09, facadeX - 0.22, 2.55, mz + side * 0.38);
      addFeatureGlow(0.42, 0.1, 0.42, facadeX - 0.26, 4.55, mz + side * 3.3, 0xffe2a3);
    }
    box(0xf2e8cf, 0.85, 0.24, 0.2, 5.2, facadeX - 0.18, 4.75, mz);
    addFeatureGlow(0.9, 0.12, 0.3, facadeX - 0.3, 4.9, mz, 0xfff0c0);

    // Night wash: broader additive panels make the facade and entrance legible
    // after dark while staying inside the single feature-night-lights batch.
    for (const zOff of [-12, -6, 0, 6, 12]) {
      addFeatureGlow(0.1, 6.4, 0.5, facadeX - 0.24, 5.1, mz + zOff, 0xffd7a0);
    }
    addFeatureGlow(0.12, 0.12, houseD - 3, facadeX - 0.25, 8.55, mz, 0xffd9a3);
    addFeatureGlow(0.12, 0.12, houseD - 4, facadeX - 0.26, 14.6, mz, 0xffe2a3);
    addFeatureGlow(0.1, 3.2, 2.2, facadeX - 0.3, 3.1, mz, 0xfff0c0);
    for (const zOff of [-9, 9]) {
      addFeatureGlow(0.1, 3.0, 2.6, facadeX - 0.22, 4.1, mz + zOff, 0xffd9a3);
    }
    for (const zOff of [-10, -5, 5, 10]) {
      addFeatureGlow(0.1, 2.7, 2.4, facadeX - 0.22, 11.4, mz + zOff, 0xffdfab);
    }

    // First-floor balcony over the portico, with glass balustrade and lighting.
    box(0xe4d8ba, 0.9, 5.2, 0.24, porticoSpan, facadeX - 2.6, 8.95, mz);
    box(0x4d4b44, 0.84, 0.16, 1.0, porticoSpan, facadeX - 5.15, 9.75, mz);
    for (let zOff = -porticoSpan / 2 + 0.6; zOff <= porticoSpan / 2 - 0.5; zOff += 1.5) {
      box(0x4d4b44, 0.84, 0.12, 1.0, 0.12, facadeX - 5.15, 9.35, mz + zOff);
      box(0x537083, 0.4, 0.07, 0.85, 1.3, facadeX - 5.1, 9.35, mz + zOff);
      addFeatureGlow(0.09, 0.07, 0.7, facadeX - 5.2, 9.0, mz + zOff, 0xffd9a3);
    }
    addFeatureGlow(0.12, 0.12, porticoSpan - 1, facadeX - 5.22, 9.05, mz, 0xffd9a3);
    for (const zOff of [-8, 8]) {
      box(0xb08a58, 0.9, 1.5, 0.6, 1.5, facadeX - 3.1, 9.3, mz + zOff);
      box(0x3f7a4f, 0.9, 1.3, 1.3, 1.3, facadeX - 3.1, 10.25, mz + zOff);
    }

    // Roof line: parapet caps, slim pergola and solar panels for a modern finish.
    box(0xd8c9a8, 0.9, houseW + 2, 0.28, houseD + 2, mx, houseH + 1.15, mz);
    for (const sx of [-1, 1]) {
      box(0x263746, 0.4, 5.6, 0.14, 4.2, mx + sx * 7, houseH + 1.45, mz, { rx: 0.16 });
      box(0x4d4b44, 0.84, 0.18, 4.4, 0.18, mx + sx * 7, houseH + 1.25, mz - 2.2);
    }
    for (const zOff of [-9, -3, 3, 9]) {
      addFeatureGlow(0.5, 0.08, 0.5, houseWest - 3.3, 0.18, mz + zOff, 0xffd9a3);
    }

    // Courtyard, driveway and a small fountain beyond the portico.
    box(0x4f7a4c, 0.95, 30, 0.08, 28, mx - 4, 0.05, mz);
    box(0x8b806a, 0.95, 16, 0.12, 8, plotX0 + 8, 0.07, mz);
    box(0xb9ab8f, 0.9, 6, 0.5, 6, mx - 2, 0.3, mz - 18);
    box(0x3f82a0, 0.28, 4.6, 0.08, 4.6, mx - 2, 0.58, mz - 18);
    box(0xf0e5c8, 0.8, 0.4, 1.3, 0.4, mx - 2, 1.1, mz - 18);

    // Wall and rail fence. The west side keeps a clear gate opening so a
    // future interior entrance can sit on the same axis as the portico.
    const addFenceWall = (ax: number, az: number, bx: number, bz: number): void => {
      const minX = Math.min(ax, bx);
      const maxX = Math.max(ax, bx);
      const minZ = Math.min(az, bz);
      const maxZ = Math.max(az, bz);
      const horizontal = maxX - minX >= maxZ - minZ;
      const length = horizontal ? maxX - minX : maxZ - minZ;
      if (length <= 0.5) return;
      const cx = (ax + bx) / 2;
      const cz = (az + bz) / 2;
      const w = horizontal ? length : 0.45;
      const d = horizontal ? 0.45 : length;
      box(0x9b8c70, 0.92, w, 1.15, d, cx, 0.575, cz);
      for (const railY of [1.65, 2.15]) {
        box(0x514c43, 0.8, w, 0.12, d, cx, railY, cz);
      }
      for (let t = 2; t <= length - 2; t += 2) {
        if (horizontal) {
          box(0x514c43, 0.8, 0.12, 1.1, 0.12, minX + t, 1.75, cz);
        } else {
          box(0x514c43, 0.8, 0.12, 1.1, 0.12, cx, 1.75, minZ + t);
        }
      }
      for (let t = 4; t < length; t += 8) {
        if (horizontal) box(0x6e6557, 0.88, 0.34, 2.4, 0.34, minX + t, 1.2, cz);
        else box(0x6e6557, 0.88, 0.34, 2.4, 0.34, cx, 1.2, minZ + t);
      }
      colliders.push(horizontal
        ? { minX, maxX, minZ: cz - 0.24, maxZ: cz + 0.24 }
        : { minX: cx - 0.24, maxX: cx + 0.24, minZ, maxZ });
    };
    addFenceWall(plotX0, plotZ0, plotX0, mz - gateHalf);
    addFenceWall(plotX0, mz + gateHalf, plotX0, plotZ1);
    addFenceWall(plotX1, plotZ0, plotX1, plotZ1);
    addFenceWall(plotX0, plotZ0, plotX1, plotZ0);
    addFenceWall(plotX0, plotZ1, plotX1, plotZ1);

    for (const gateZ of [mz - gateHalf, mz + gateHalf]) {
      box(0x6e6557, 0.88, 1, 5, 1, plotX0, 2.5, gateZ);
      colliders.push({
        minX: plotX0 - 0.5,
        maxX: plotX0 + 0.5,
        minZ: gateZ - 0.5,
        maxZ: gateZ + 0.5
      });
      addFeatureGlow(0.5, 0.75, 0.5, plotX0, 5.35, gateZ, 0xffe2a3);
    }
    box(0x514c43, 0.84, 1, 0.8, gateHalf * 2 + 1, plotX0, 5.35, mz);
    addFeatureGlow(0.12, 0.08, gateHalf * 2 - 0.5, plotX0 + 0.4, 2.32, mz, 0xffd9a3);
    addSign(group, 'LEMO ESTATE', '#1b2b33', '#ffe0a3', plotX0 - 0.52, 5.35, mz, -Math.PI / 2, 8);
    // Open gate leaves sit inside the plot and have no colliders, so the
    // courtyard stays walkable until an interior entrance is added.
    box(0x514c43, 0.8, 5, 0.14, 0.14, plotX0 + 2.5, 1.5, mz - gateHalf - 0.45, { ry: 0.16 });
    box(0x514c43, 0.8, 5, 0.14, 0.14, plotX0 + 2.5, 1.5, mz + gateHalf + 0.45, { ry: -0.16 });

    // Paved arrival court, drainage and low bollard lighting on both edges.
    box(0xcbbb98, 0.92, houseWest - plotX0 - 1, 0.1, 8.6, (plotX0 + houseWest) / 2, 0.09, mz);
    box(0x8d8069, 0.92, 0.5, 0.04, 8.6, plotX0 + 7, 0.15, mz);
    for (const side of [-1, 1]) {
      addFeatureGlow(houseWest - plotX0 - 3, 0.06, 0.14,
        (plotX0 + houseWest) / 2, 0.2, mz + side * 4.6, 0xffd9a3);
    }
    for (let x = plotX0 + 2; x < houseWest - 1; x += 3) {
      for (const side of [-1, 1]) {
        box(0x6e6557, 0.86, 0.28, 0.55, 0.28, x, 0.34, mz + side * 4.6);
        addFeatureGlow(0.22, 0.08, 0.22, x, 0.64, mz + side * 4.6, 0xffd9a3);
      }
      box(0x5c5f5c, 0.8, 1.4, 0.04, 0.2, x, 0.11, mz - 4.95);
    }

    // Security gatehouse, tucked inside the north wall away from the gate gap.
    const guardX = plotX0 + 6;
    const guardZ = plotZ0 + 6;
    box(0xe8dfc9, 0.9, 5.5, 3.6, 5, guardX, 1.8, guardZ);
    box(0x4d4b44, 0.86, 6.2, 0.3, 5.7, guardX, 3.75, guardZ);
    box(0x273b47, 0.4, 2.4, 1.5, 0.1, guardX + 2.8, 2.15, guardZ);
    box(0xf2e8cf, 0.85, 0.16, 1.8, 0.18, guardX + 2.85, 2.15, guardZ - 0.9);
    box(0xf2e8cf, 0.85, 0.16, 1.8, 0.18, guardX + 2.85, 2.15, guardZ + 0.9);
    colliders.push({ minX: guardX - 2.75, maxX: guardX + 2.75, minZ: guardZ - 2.5, maxZ: guardZ + 2.5 });
    addSign(group, 'SECURITY', '#1b2b33', '#ffe0a3', guardX + 2.9, 3.25, guardZ, Math.PI / 2, 4);
    addFeatureGlow(0.45, 0.1, 0.45, guardX + 2.9, 3.3, guardZ - 2.1, 0xffd9a3);

    // Covered parking for two cars, linked to the arrival court by a paved path.
    const carX = mx + 5;
    const carZ = plotZ0 + 7;
    box(0xcbbb98, 0.92, 15, 0.08, 8, carX, 0.08, carZ);
    box(0xd8c9a8, 0.9, 15, 0.28, 8.4, carX, 4.25, carZ);
    box(0x4d4b44, 0.86, 15.4, 0.18, 8.8, carX, 4.48, carZ);
    for (const postX of [carX - 6.5, carX + 6.5]) {
      for (const postZ of [carZ - 3.2, carZ + 3.2]) {
        box(0xefe5cb, 0.88, 0.55, 4.1, 0.55, postX, 2.05, postZ);
        colliders.push({ minX: postX - 0.3, maxX: postX + 0.3, minZ: postZ - 0.3, maxZ: postZ + 0.3 });
        addFeatureGlow(0.3, 0.08, 0.3, postX, 4.05, postZ, 0xffe2a3);
      }
    }
    box(0xcbbb98, 0.92, 4, 0.08, Math.abs(mz - carZ), plotX0 + 8, 0.08, (mz + carZ) / 2);
    addFeatureGlow(14, 0.08, 0.16, carX, 4.05, carZ, 0xfff0c0);
    addFeatureGlow(2.8, 0.08, 0.22, carX, 4.0, carZ, 0xfff0c0);

    // Outdoor seating on the south lawn, with planters and hedge lines.
    const loungeX = mx - 4;
    const loungeZ = plotZ1 - 6;
    box(0xd8c9a8, 0.92, 9, 0.08, 6, loungeX, 0.08, loungeZ);
    box(0x6d4f37, 0.86, 2.4, 0.16, 1.4, loungeX, 0.82, loungeZ);
    box(0x4d4b44, 0.84, 0.16, 0.8, 0.16, loungeX, 0.43, loungeZ);
    for (const side of [-1, 1]) {
      box(0x8f4f3f, 0.86, 1.4, 0.55, 1.2, loungeX + side * 2.2, 0.42, loungeZ);
      box(0x8f4f3f, 0.86, 1.2, 0.55, 1.4, loungeX, 0.42, loungeZ + side * 1.9);
      addFeatureGlow(0.24, 0.08, 0.24, loungeX + side * 2.2, 0.78, loungeZ, 0xffd9a3);
    }
    for (let z = plotZ0 + 4; z <= plotZ1 - 4; z += 4) {
      box(0x3f7a4f, 0.9, 0.6, 1.2, 0.8, plotX1 - 1.2, 0.5, z);
    }
    for (let x = plotX0 + 6; x <= plotX1 - 6; x += 4) {
      box(0x3f7a4f, 0.9, 0.8, 1.2, 0.6, x, 0.45, plotZ1 - 1.2);
    }
    for (const pxz of [[plotX0 + 3, mz - 9], [plotX0 + 3, mz + 9], [houseWest - 2, mz - 12], [houseWest - 2, mz + 12]] as Array<[number, number]>) {
      box(0xb08a58, 0.9, 1.2, 0.7, 1.2, pxz[0], 0.4, pxz[1]);
      box(0x3f7a4f, 0.9, 1.1, 1.5, 1.1, pxz[0], 1.4, pxz[1]);
      addFeatureGlow(0.18, 0.08, 0.18, pxz[0], 0.8, pxz[1], 0xffd9a3);
    }
    for (const z of [plotZ0 + 10, mz - 14, mz + 14, plotZ1 - 10]) {
      addFeatureGlow(0.3, 0.09, 0.3, plotX1 - 0.6, 2.35, z, 0xffd9a3);
    }

    for (const [px, pz] of [
      [plotX0 + 5, plotZ0 + 5], [plotX1 - 5, plotZ0 + 5],
      [plotX0 + 5, plotZ1 - 5], [plotX1 - 5, plotZ1 - 5],
      [plotX1 - 5, mz]
    ] as Array<[number, number]>) {
      addPalm(colliders, px, pz, rnd, 0);
    }
  }

  for (const estate of westEstates.slice(1)) {
    addBuilding(colliders, buildings, estate.x, estate.z, {
      width: 23,
      depth: 17,
      height: 8.5,
      color: 0xe0d5bf,
      trim: 0x55514a,
      side: -1,
      style: 2
    }, rnd);
    box(0x302d28, 0.85, 26, 0.5, 20, estate.x, 8.9, estate.z);
    box(0x3f82a0, 0.28, 8, 0.05, 3.2, estate.x + 15, 0.04, estate.z - 8);
    box(0x9b8c70, 0.9, 0.35, 1.35, 27, estate.x - 21, 0.68, estate.z);
    box(0x9b8c70, 0.9, 42, 1.35, 0.35, estate.x, 0.68, estate.z - 13.5);
    box(0x9b8c70, 0.9, 42, 1.35, 0.35, estate.x, 0.68, estate.z + 13.5);
    for (const zSign of [-1, 1]) {
      const wallCenterZ = estate.z + zSign * 9;
      box(0x9b8c70, 0.9, 0.35, 1.35, 9, estate.x + 21, 0.68, wallCenterZ);
      colliders.push({
        minX: estate.x + 20.82,
        maxX: estate.x + 21.18,
        minZ: wallCenterZ - 4.5,
        maxZ: wallCenterZ + 4.5
      });
    }
    colliders.push(
      { minX: estate.x - 21.18, maxX: estate.x - 20.82, minZ: estate.z - 13.5, maxZ: estate.z + 13.5 },
      { minX: estate.x - 21, maxX: estate.x + 21, minZ: estate.z - 13.68, maxZ: estate.z - 13.32 },
      { minX: estate.x - 21, maxX: estate.x + 21, minZ: estate.z + 13.32, maxZ: estate.z + 13.68 }
    );
    for (const x of [estate.x - 16, estate.x - 4, estate.x + 8, estate.x + 18]) {
      addPalm(colliders, x, estate.z - 9.5, rnd, 0);
      addPalm(colliders, x, estate.z + 9.5, rnd, 0);
    }
  }

  for (const station of busStations) {
    box(0x494b4b, 0.9, 12, 0.22, 13, station.x, 3.45, station.z);
    box(0x273b4a, 0.7, 12.4, 0.24, 0.8, station.x, 3.45, station.z + 6.5);
    for (const dx of [-5.2, 5.2]) {
      for (const dz of [-5.6, 5.6]) {
        box(0x5b5e5e, 0.7, 0.18, 3.3, 0.18, station.x + dx, 1.65, station.z + dz);
        colliders.push({
          minX: station.x + dx - 0.22,
          maxX: station.x + dx + 0.22,
          minZ: station.z + dz - 0.22,
          maxZ: station.z + dz + 0.22
        });
      }
    }
    box(0x8a6b45, 0.9, 6.2, 0.25, 0.9, station.x, 0.78, station.z - 3.3);
    colliders.push({
      minX: station.x - 3.2,
      maxX: station.x + 3.2,
      minZ: station.z - 3.9,
      maxZ: station.z - 2.7
    });
    box(0x2f6fa8, 0.6, 3.8, 1.8, 0.14, station.x, 2.45, station.z + 6.5);
    box(0xe8e2cf, 0.95, 10, 0.06, 1.8, station.x, 0.04, station.z + 9.5);
    box(0xe6c445, 0.95, 0.18, 0.03, 1.1, station.x - 4.2, 0.03, station.z + 9.5);
    addSign(group, station.label, '#17364b', '#ffe08a', station.x, 4.2, station.z + 7, 0, 6);
  }

  // The east bank: a newer, taller grid reached over the river bridges.
  row(1, RIVER_MAX_X + 10, 9, 15, 6, 23, 1.8, 15);
  row(1, EAST_ROAD_X + 12, 8, 13, 5, 19, 2, 12);
  row(1, (EAST_ROAD_X + EAST_FAR_X) / 2 - 8, 8, 13, 5, 18, 2, 12);
  row(1, EAST_FAR_X + 12, 8, 13, 5, 16, 2, 12);

  // Buildings facing the cross streets fill the blocks between every avenue.
  for (const cz of CROSS_ZS) {
    for (const side of [-1, 1]) {
      for (const sign of [-1, 1]) {
        let x = SIDE_ROAD_X + 24;
        while (x < FAR_ROAD_X - FAR_HALF - 14) {
          const width = 7 + rnd() * 6;
          if (x + width > FAR_ROAD_X - FAR_HALF - 8) break;
          const centre = sign * (x + width / 2);
          const blocked = SIDE_ROADS.some(
            (sx) =>
              Math.abs(sx) > SIDE_ROAD_X &&
              Math.abs(Math.abs(centre) - Math.abs(sx)) < roadHalfFor(sx) + width / 2 + 3
          );
          if (blocked) {
            x += 5;
            continue;
          }
          const depth = 7 + rnd() * 4;
          const height = 4 + rnd() * 11;
          const centreZ = cz + side * (CROSS_HALF + 4 + depth / 2);
          if (inMansionPlot(sign * centre, centreZ, width / 2 + MANSION_SETBACK + 6)) {
            x += width + 2 + rnd() * 2;
            continue;
          }
          addBuilding(
            colliders,
            buildings,
            sign * (x + width / 2),
            centreZ,
            {
              width,
              depth,
              height,
              color: palette[Math.floor(rnd() * palette.length)],
              trim: trims[Math.floor(rnd() * trims.length)],
              side: 0,
              style: pickStyle()
            },
            rnd
          );
          x += width + 2 + rnd() * 2;
        }
      }
    }
  }

  // Corner buildings along the east-bank cross streets.
  for (const cz of CROSS_ZS) {
    for (const side of [-1, 1]) {
      let x = RIVER_MAX_X + 14;
      while (x < WORLD_HALF_X - 12) {
        const width = 7 + rnd() * 6;
        if (x + width > WORLD_HALF_X - 10) break;
        const centre = x + width / 2;
        const blocked = SIDE_ROADS.some(
          (sx) => sx > RIVER_MAX_X && Math.abs(centre - sx) < roadHalfFor(sx) + width / 2 + 3
        );
        if (blocked) {
          x += 5;
          continue;
        }
        const depth = 7 + rnd() * 4;
        const height = 5 + rnd() * 14;
        const centreZ = cz + side * (CROSS_HALF + 4 + depth / 2);
        // Keep the east-bank cross-street blocks clear of the mansion approach.
        if (inMansionPlot(centre, centreZ, width / 2 + MANSION_SETBACK + 6)) {
          x += width + 2 + rnd() * 2;
          continue;
        }
        // Blocks that would land on the airport apron are simply not built.
        if (!inAirportGrounds(centre, centreZ)) {
          addBuilding(
            colliders,
            buildings,
            centre,
            centreZ,
            {
              width,
              depth,
              height,
              color: palette[Math.floor(rnd() * palette.length)],
              trim: trims[Math.floor(rnd() * trims.length)],
              side: 0,
              style: pickStyle()
            },
            rnd
          );
        }
        x += width + 2 + rnd() * 2;
      }
    }
  }

  // Courtyard greenery so the deep blocks don't read as empty lots.
  const nearBuilding = (x: number, z: number, margin: number): boolean =>
    buildings.some(
      (b) =>
        x > b.minX - margin &&
        x < b.maxX + margin &&
        z > b.minZ - margin &&
        z < b.maxZ + margin
    );
  const inLandmarkFootprint = (x: number, z: number): boolean =>
    occupancyZones.some((l) => {
      const x0 = l.side * BUILD_LINE;
      const x1 = l.side * (BUILD_LINE + l.width);
      return (
        x > Math.min(x0, x1) - 3 &&
        x < Math.max(x0, x1) + 3 &&
        Math.abs(z - l.z) < l.depth / 2 + 3
      );
    });
  const inWestSite = (x: number, z: number): boolean =>
    westEstates.some(
      (estate) => Math.abs(x - estate.x) < 26 && Math.abs(z - estate.z) < 22
    ) ||
    busStations.some(
      (station) => Math.abs(x - station.x) < 12 && Math.abs(z - station.z) < 22
    ) ||
    inMansionPlot(x, z, 6);
  const onStreet = (x: number, z: number): boolean =>
    Math.abs(x) < ROAD_HALF + 6 ||
    SIDE_ROADS.some((sx) => Math.abs(x - sx) < roadHalfFor(sx) + 6) ||
    CROSS_ZS.some((cz) => Math.abs(z - cz) < CROSS_HALF + 6);

  for (let i = 0; i < 340; i += 1) {
    const x = -WORLD_HALF_X + 10 + rnd() * (WORLD_HALF_X * 2 - 20);
    const z = -half + 10 + rnd() * (half * 2 - 20);
    const onWestLand = x >= WEST_DISTRICT_MIN_X + 8 && x <= WEST_DISTRICT_MAX_X - 8;
    if (x < WEST_SHORE_X + 8 && !onWestLand) continue;
    if (
      onStreet(x, z) ||
      isRiverAt(x, z) ||
      nearBuilding(x, z, 2.5) ||
      inLandmarkFootprint(x, z) ||
      inWestSite(x, z) ||
      inAirportGrounds(x, z)
    ) continue;
    addPalm(colliders, x, z, rnd, 0);
  }
  for (let i = 0; i < 260; i += 1) {
    const x = WEST_DISTRICT_MIN_X + 10 + rnd() * (WEST_DISTRICT_MAX_X - WEST_DISTRICT_MIN_X - 20);
    const z = -half + 10 + rnd() * (half * 2 - 20);
    if (onStreet(x, z) || nearBuilding(x, z, 3) || inLandmarkFootprint(x, z) || inWestSite(x, z)) continue;
    addPalm(colliders, x, z, rnd, 0);
  }

  const landmarkByName = (name: SiteKind): LandmarkZone => landmarks.find((l) => l.name === name)!;

  addEnterableLandmark(group, colliders, landmarkByName('hotel'), {
    wallColor: 0xd8c9a8,
    trimColor: 0x8a6f3d,
    signBg: '#1a2744',
    signFg: '#f0d878',
    signText: 'HOTEL KANO',
    height: 14,
    interiorColor: 0xc4b89a,
    counterColor: 0x6b5232,
    lightColor: 0xffe8b0
  });
  addEnterableLandmark(group, colliders, landmarkByName('club'), {
    wallColor: 0x5f4c76,
    trimColor: 0xd4a12f,
    signBg: '#2a1040',
    signFg: '#ff6ad5',
    signText: 'CLUB AYO',
    height: 8,
    interiorColor: 0x4a3a55,
    counterColor: 0x2a2035,
    lightColor: 0xd06aff
  });
  addEnterableLandmark(group, colliders, landmarkByName('police'), {
    wallColor: 0xb8c4d0,
    trimColor: 0x26418c,
    signBg: '#1a3060',
    signFg: '#e8e8e6',
    signText: 'POLICE',
    height: 7,
    interiorColor: 0xa8b4c0,
    counterColor: 0x3a4a5c,
    lightColor: 0xcfe0ff
  });

  // Extra nightclubs spread along the boulevard so the nightlife is not all
  // crammed into one block. Each has its own sign, shell and interior.
  const clubZones: Array<{
    id: string;
    opts: Parameters<typeof addEnterableLandmark>[3];
  }> = [
    {
      id: 'club-onyx',
      opts: {
        wallColor: 0x5c566e,
        trimColor: 0x8a5cff,
        signBg: '#120818',
        signFg: '#a97bff',
        signText: 'CLUB ONYX',
        height: 9,
        interiorColor: 0x2a2035,
        counterColor: 0x141018,
        lightColor: 0x8a5cff
      }
    },
    {
      id: 'club-shrine',
      opts: {
        wallColor: 0x6b5348,
        trimColor: 0xd4a12f,
        signBg: '#200a06',
        signFg: '#ff8a3a',
        signText: 'THE SHRINE',
        height: 8,
        interiorColor: 0x3a2420,
        counterColor: 0x1a0f0c,
        lightColor: 0xff5a2a
      }
    },
    {
      id: 'club-velvet',
      opts: {
        wallColor: 0x66465c,
        trimColor: 0xff4f8a,
        signBg: '#1a0410',
        signFg: '#ff7aa8',
        signText: 'VELVET ROOM',
        height: 10,
        interiorColor: 0x3a1a2c,
        counterColor: 0x180810,
        lightColor: 0xff4f8a
      }
    },
    {
      id: 'sabon-gari-bar',
      opts: {
        wallColor: 0x4d5f4a,
        trimColor: 0xf0b64a,
        signBg: '#14220f',
        signFg: '#ffe08a',
        signText: 'SABON GARI NIGHT SPOT',
        height: 9,
        interiorColor: 0x263022,
        counterColor: 0x151a12,
        lightColor: 0x8dff9c
      }
    }
  ];
  for (const club of clubZones) {
    const zone = landmarks.find((l) => l.id === club.id);
    if (zone) addEnterableLandmark(group, colliders, zone, club.opts);
  }
  // Disco beams spill out of every club at night. They are pure coloured
  // geometry in the shared night batch, so the point-light budget is untouched.
  for (const zone of landmarks.filter((l) => l.name === 'club')) {
    const cx = zone.side * (BUILD_LINE + zone.width / 2);
    const facadeX = cx - zone.side * (zone.width / 2 + 0.1);
    const colors = [0xff3ea5, 0x33d6ff, 0xffd15c, 0x9b5cff];
    for (let i = 0; i < colors.length; i += 1) {
      const z = zone.z - zone.depth / 2 + (i + 0.5) * zone.depth / colors.length;
      addFeatureGlow(0.28, 3.4, 0.28, facadeX, 3.4, z, colors[i]);
      addFeatureGlow(1.1, 1.1, 0.12, facadeX - zone.side * 0.12, 1.2, z, colors[i]);
    }
  }
  const provisionZone = landmarks.find((l) => l.id === 'provision-store');
  if (provisionZone) {
    addEnterableLandmark(group, colliders, provisionZone, {
      wallColor: 0xc7a86e,
      trimColor: 0x2f6f4a,
      signBg: '#1d351f',
      signFg: '#ffe9a8',
      signText: 'SABON GARI PROVISIONS',
      height: 8,
      interiorColor: 0xb9a984,
      counterColor: 0x6d5836,
      lightColor: 0xffe4a6
    });
    const cx = provisionZone.side * (BUILD_LINE + provisionZone.width / 2);
    for (let i = 0; i < 4; i += 1) {
      const z = provisionZone.z - provisionZone.depth / 2 + (i + 0.5) * provisionZone.depth / 4;
      addFeatureGlow(1.8, 0.6, 0.15,
        cx - provisionZone.side * (provisionZone.width / 2 + 0.12),
        3.2, z, 0xffe2a4);
    }
  }

  // Banks with branded facades and ATM booths at the kerb.
  const atms: ServiceSpot[] = [];
  const posStands: ServiceSpot[] = [];
  for (const bank of BANKS) addBank(group, colliders, buildings, bank, atms);

  // POS agents working the kerb, umbrella and all.
  const posPlaces = [
    { side: -1, z: 22 },
    { side: 1, z: -96 },
    { side: -1, z: -246 },
    { side: 1, z: 92 },
    { side: -1, z: 330 },
    { side: 1, z: 464 }
  ];
  const reserved: Array<{ x: number; z: number }> = [];
  for (const atm of atms) reserved.push({ x: atm.x, z: atm.z });
  for (let i = 0; i < posPlaces.length; i += 1) {
    const place = posPlaces[i];
    const stand = addPosStand(
      group,
      colliders,
      place.side,
      place.z,
      POS_ACCENTS[i % POS_ACCENTS.length]
    );
    posStands.push(stand);
    reserved.push({ x: stand.x, z: stand.z });
  }
  const reservedNear = (x: number, z: number, margin: number): boolean =>
    reserved.some((p) => Math.abs(p.x - x) < margin && Math.abs(p.z - z) < margin);

  // Palms only every 34 m, alternating sides so the avenue feels open.
  for (const side of [-1, 1]) {
    for (let z = -half + 20; z <= half - 20; z += 34) {
      if (
        inLandmarkZone(z, side, occupancyZones, 8) ||
        nearCross(z, 8) ||
        reservedNear(side * (ROAD_HALF + 4.6), z, 4)
      ) {
        continue;
      }
      addPalm(colliders, side * (ROAD_HALF + 4.6), z + (rnd() - 0.5) * 3, rnd);
    }
  }

  // Street lights on both kerbs of every road. The boulevard now gets a lamp
  // every ~58 m and each avenue ~92 m, with the instanced night glow added by
  // addStreetLight. These stay emissive-only so the point-light budget is safe.
  for (let i = 0; i * 58 < ROAD_LENGTH; i += 1) {
    const z = -half + 40 + i * 58;
    if (z > half - 20) break;
    if (nearCross(z, 14)) continue;
    addStreetLight(colliders, -(ROAD_HALF + 0.95), z, true);
    const staggerZ = z + 29;
    if (staggerZ <= half - 20 && !nearCross(staggerZ, 14)) {
      addStreetLight(colliders, ROAD_HALF + 0.95, staggerZ, false);
    }
  }

  for (const sx of SIDE_ROADS) {
    const halfWidth = roadHalfFor(sx);
    for (let z = -half + 70; z <= half - 70; z += 92) {
      if (nearCross(z, 14)) continue;
      const curb = sx + Math.sign(sx) * (halfWidth + 0.95);
      addStreetLight(colliders, curb, z, sx < 0);
      const staggerZ = z + 46;
      if (staggerZ <= half - 70 && !nearCross(staggerZ, 14)) {
        addStreetLight(
          colliders,
          curb - Math.sign(sx) * (2 * halfWidth + 1.9),
          staggerZ,
          sx >= 0
        );
      }
    }
  }

  const kioskColors = [0xc74c37, 0x2f7f5b, 0x2f6fa8, 0xd4a12f, 0xa2557e];
  for (const side of [-1, 1]) {
    for (let z = -half + 30; z <= half - 30; z += 58) {
      if (
        inLandmarkZone(z, side, occupancyZones, 6) ||
        nearCross(z, 9) ||
        reservedNear(side * (ROAD_HALF + 2.6), z, 8)
      ) {
        continue;
      }
      addKiosk(
        colliders,
        side * (ROAD_HALF + 2.6),
        z + (rnd() - 0.5) * 10,
        kioskColors[Math.floor(rnd() * kioskColors.length)],
        rnd
      );
    }
    for (let z = -half + 18; z <= half - 18; z += 46) {
      if (
        inLandmarkZone(z, side, occupancyZones, 6) ||
        nearCross(z, 9) ||
        Math.abs(z - FOOTBRIDGE_Z) < 20 ||
        reservedNear(side * (ROAD_HALF + 1.5), z, 6)
      ) {
        continue;
      }
      addBin(colliders, side * (ROAD_HALF + 1.5), z + (rnd() - 0.5) * 8);
    }
  }

  const market = landmarkByName('market');
  const marketFrontX = market.side * BUILD_LINE;
  for (let i = 0; i < 4; i += 1) {
    const stallZ = market.z + (i < 2 ? -6.4 + i * 3.2 : 3.2 + (i - 2) * 3.2);
    box(kioskColors[i % kioskColors.length], 0.85, 2.2, 0.12, 2.4, marketFrontX - market.side * 2.4, 2.35, stallZ);
    box(0x8b6b45, 0.95, 0.12, 2.2, 0.12, marketFrontX - market.side * 3.4, 1.1, stallZ - 1);
    box(0x8b6b45, 0.95, 0.12, 2.2, 0.12, marketFrontX - market.side * 3.4, 1.1, stallZ + 1);
    colliders.push({
      minX: Math.min(marketFrontX - market.side * 3.4, marketFrontX - market.side * 1.4) - 0.1,
      maxX: Math.max(marketFrontX - market.side * 3.4, marketFrontX - market.side * 1.4) + 0.1,
      minZ: stallZ - 1.2,
      maxZ: stallZ + 1.2
    });
  }

  for (const cz of CROSS_ZS) {
    for (const sx of [-SIDE_ROAD_X, SIDE_ROAD_X]) {
      for (const dx of [-1.4, 1.4]) {
        for (const dz of [-1.4, 1.4]) {
          box(0x2b2d30, 0.9, 0.18, 0.02, 0.18, sx + dx, 0.014, cz + dz);
        }
      }
    }
  }

  box(
    0x55595a,
    0.95,
    forecourtWidth,
    forecourtHeight,
    parkingEndZ - parkingStartZ,
    forecourtX,
    forecourtCenterY,
    (parkingStartZ + parkingEndZ) / 2
  );
  // All bays sit north of the cross street; the gap between offsets 20 and 32
  // keeps the garage-lobby doorway at z=31 clear.
  const parkingSpaces: ParkingSpace[] = [8, 14, 20, 32, 38, 44, 50].map((offset) => ({
    x: forecourtX,
    z: garageSite.z + offset,
    yaw: 0,
    surfaceY: forecourtSurfaceY
  }));
  const parkingLineOffsets = [5, 11, 17, 23, 29, 35, 41, 47, 53];
  for (const offset of parkingLineOffsets) {
    box(
      0xe8e2cf,
      0.95,
      forecourtWidth - 0.4,
      0.018,
      0.09,
      forecourtX,
      0.29,
      garageSite.z + offset
    );
  }
  const drivewayZ = garageSite.z;
  box(
    0x55595a,
    0.95,
    garageSidewalkWidth,
    forecourtHeight,
    drivewayEndZ - drivewayStartZ,
    garageSite.side * (ROAD_HALF + 0.3 + garageSidewalkWidth / 2),
    forecourtCenterY,
    drivewayZ
  );
  for (const zOffset of [-3.1, 3.1]) {
    box(
      0xe6c445,
      0.95,
      forecourtWidth - 0.3,
      0.018,
      0.12,
      forecourtX,
      0.3,
      drivewayZ + zOffset
    );
  }
  addSign(group, 'GARAGE DRIVE-IN · PARKING', '#303c3f', '#ffd24a', garageFrontX, 2.1, drivewayZ, -Math.PI / 2, 4.4);

  const fuelSite = sites.find((site) => site.kind === 'fuel');
  if (!fuelSite) throw new Error('Fuel station site is required to build its forecourt');
  const fuelApproach = fuelPumpApproach(fuelSite);
  const fuelCanopyX = fuelApproach.x - fuelSite.side * 2;
  const fuelForecourtRoadEdgeX = fuelSite.side * (ROAD_HALF + 0.3);
  const fuelForecourtWidth = Math.abs(fuelSite.entranceX - fuelForecourtRoadEdgeX);
  const fuelForecourtX = (fuelSite.entranceX + fuelForecourtRoadEdgeX) / 2;
  box(0x5b5e5e, 0.95, fuelForecourtWidth, 0.12, 27, fuelForecourtX, 0.07, fuelSite.z);

  for (const xOffset of [-5.2, 5.2]) {
    for (const zOffset of [-9, 9]) {
      box(0xe4e1d8, 0.9, 0.38, 4.8, 0.38, fuelCanopyX + xOffset, 2.4, fuelSite.z + zOffset);
    }
  }
  box(0xf1eee4, 0.8, 12, 0.42, 21, fuelCanopyX, 5.05, fuelSite.z);
  box(0x167d45, 0.8, 12.35, 0.22, 21.35, fuelCanopyX, 5.37, fuelSite.z);
  box(0xffffff, 0.75, 12.5, 0.12, 21.5, fuelCanopyX, 5.54, fuelSite.z);
  addSign(
    group,
    'NATIONAL FUEL',
    '#167d45',
    '#ffffff',
    fuelCanopyX - fuelSite.side * 6.3,
    5.15,
    fuelSite.z,
    -fuelSite.side * Math.PI / 2,
    4.8
  );

  for (const zOffset of [-4.5, 0, 4.5]) {
    const pumpZ = fuelSite.z + zOffset;
    const pumpX = fuelCanopyX - fuelSite.side * 1.1;
    box(0xaba494, 0.9, 2.8, 0.2, 1.4, pumpX, 0.2, pumpZ);
    box(0xf2f0e8, 0.8, 1.05, 1.65, 0.9, pumpX, 1.12, pumpZ);
    box(
      0x167d45,
      0.75,
      0.08,
      0.38,
      0.54,
      pumpX - fuelSite.side * 0.57,
      1.55,
      pumpZ
    );
    box(0x292d2f, 0.8, 0.08, 0.12, 0.22, pumpX - fuelSite.side * 0.62, 1.15, pumpZ - 0.23);
    colliders.push({
      minX: pumpX - 1.4,
      maxX: pumpX + 1.4,
      minZ: pumpZ - 0.7,
      maxZ: pumpZ + 0.7
    });
    for (const direction of [-1, 1]) {
      box(0xe6c445, 0.8, 0.22, 0.8, 0.22, pumpX + direction * 1.55, 0.48, pumpZ);
    }
  }
  addSign(
    group,
    'FUEL · DIESEL',
    '#26343d',
    '#ffd24a',
    fuelCanopyX - fuelSite.side * 6.2,
    4.05,
    fuelSite.z,
    -fuelSite.side * Math.PI / 2,
    4.2
  );

  // --- Dead-end barriers -------------------------------------------------
  // Every piece of tarmac that stops for good gets a red warning sign and a
  // solid barrier, so nobody drives through empty air or into an invisible
  // wall at the edge of the map.
  const addRoadEnd = (
    x: number,
    z: number,
    across: 'x' | 'z',
    faceYaw: number,
    halfWidth: number,
    baseY = 0,
    /** Extra metres past the kerb so the barrier also closes the pavements. */
    shoulder = 3.2
  ): void => {
    const red = 0xc9342b;
    const white = 0xf0e9db;
    const railHalf = halfWidth + shoulder;
    const spanX = across === 'x' ? railHalf * 2 + 0.9 : 0.7;
    const spanZ = across === 'x' ? 0.7 : railHalf * 2 + 0.9;
    // Concrete kerb under the barrier.
    box(0x6b6f73, 0.95, spanX, 0.28, spanZ, x, baseY + 0.14, z);
    // Chequered red-and-white rail.
    const segments = Math.max(8, Math.round(railHalf / 1.2));
    for (let i = 0; i < segments; i += 1) {
      const t0 = -railHalf + (i / segments) * railHalf * 2;
      const t1 = -railHalf + ((i + 1) / segments) * railHalf * 2;
      const colour = i % 2 === 0 ? red : white;
      const cx = across === 'x' ? x + (t0 + t1) / 2 : x;
      const cz = across === 'x' ? z : z + (t0 + t1) / 2;
      const w = across === 'x' ? Math.abs(t1 - t0) : 0.46;
      const d = across === 'x' ? 0.46 : Math.abs(t1 - t0);
      box(colour, 0.8, w, 0.6, d, cx, baseY + 0.78, cz);
    }
    // End posts.
    for (const side of [-1, 1]) {
      const px = across === 'x' ? x + side * (railHalf + 0.35) : x;
      const pz = across === 'x' ? z : z + side * (railHalf + 0.35);
      box(0x3c4045, 0.85, 0.38, 1.55, 0.38, px, baseY + 0.78, pz);
      box(0xd7c23d, 0.7, 0.46, 0.16, 0.46, px, baseY + 1.6, pz);
    }
    // Big red board facing the traffic that is about to run out of road.
    addSign(
      group,
      'NO ROAD AHEAD',
      '#8a1414',
      '#ffe9e9',
      x + Math.sin(faceYaw) * 0.55,
      baseY + 2.55,
      z + Math.cos(faceYaw) * 0.55,
      faceYaw,
      Math.min(6.6, halfWidth * 1.5)
    );
    colliders.push({
      minX: across === 'x' ? x - railHalf - 0.5 : x - 0.7,
      maxX: across === 'x' ? x + railHalf + 0.5 : x + 0.7,
      minZ: across === 'x' ? z - 0.7 : z - railHalf - 0.5,
      maxZ: across === 'x' ? z + 0.7 : z + railHalf + 0.5
    });
  };

  // Boulevards and avenues run out at the north and south ends of the map.
  for (const roadX of [0, ...SIDE_ROADS]) {
    const halfW = roadX === 0 ? ROAD_HALF : roadHalfFor(roadX);
    const shoulder = roadX === 0 ? 5.2 : 3.6;
    addRoadEnd(roadX, half - 4, 'x', Math.PI, halfW, 0, shoulder);
    // The far southern end of this avenue opens into the Plateau mountain pass.
    if (roadX !== 468) addRoadEnd(roadX, -half + 4, 'x', 0, halfW, 0, shoulder);
  }

  // Cross streets stop at the desert on the east and at the west shoreline.
  // The arm that becomes the airport access road keeps its end open, and the
  // arm that ends at the airport fence gets its barrier there instead.
  for (const cz of CROSS_ZS) {
    if (Math.abs(cz - DESERT_HIGHWAY_Z) > 0.5 && cz !== AIRPORT_ACCESS_Z) {
      addRoadEnd(crossStreetEndX(cz) - 4, cz, 'z', -Math.PI / 2, CROSS_HALF);
    }
    addRoadEnd(WEST_DISTRICT_MIN_X + 4, cz, 'z', Math.PI / 2, CROSS_HALF);
  }

  // Desert highway and frontage road ends.
  addRoadEnd(
    DESERT_HIGHWAY_END_X - 4,
    DESERT_HIGHWAY_Z,
    'z',
    -Math.PI / 2,
    DESERT_HIGHWAY_HALF_WIDTH,
    0,
    1.4
  );
  addRoadEnd(
    DESERT_FRONTAGE_END_X - 4,
    DESERT_FRONTAGE_Z,
    'z',
    -Math.PI / 2,
    DESERT_FRONTAGE_HALF_WIDTH,
    0,
    1.4
  );
  addRoadEnd(
    DESERT_FRONTAGE_START_X + 4,
    DESERT_FRONTAGE_Z,
    'z',
    Math.PI / 2,
    DESERT_FRONTAGE_HALF_WIDTH,
    0,
    1.4
  );

  // The causeway barriers sit on the flat bridge deck.
  addRoadEnd(CAUSEWAY_X, half - 4, 'x', Math.PI, CAUSEWAY_HALF_W, CAUSEWAY_DECK_Y, 0.9);
  addRoadEnd(CAUSEWAY_X, -half + 4, 'x', 0, CAUSEWAY_HALF_W, CAUSEWAY_DECK_Y, 0.9);

  // ------------------------------------------------------------------ airport
  // A really big international airport on the east coast, enclosed by a
  // round perimeter fence. Runway, terminal, control tower, hangars & fuel depot.
  const radarGroup = new THREE.Group();
  const windsockGroup = new THREE.Group();

  {
    const apx = AIRPORT_X;
    const apz = AIRPORT_Z;
    const apr = AIRPORT_R;
    const fenceY = 2.6;
    // Panels stay about 9 m long whatever the perimeter length, so the 260 m
    // ring does not turn into 72 giant sheets.
    const fenceSegs = 184;
    const postHeight = 3.4;
    // Two panels of the ring are left open for the access road gate. The gap is
    // centred on the gate angle so the road meets the fence right in the middle.
    const gateSegs = 2;
    const gateSegIndex =
      Math.round((AIRPORT_GATE_ANGLE / (Math.PI * 2)) * fenceSegs) - Math.floor(gateSegs / 2);

    // The apron follows the fence: a square pad would hang 100 m outside the
    // circular perimeter at each diagonal corner.
    //
    // Do NOT put a polygon offset on this surface. A negative bias (the usual
    // "pull the decal forward" trick) is unreliable once the ground beneath is
    // involved: on the Mali/Adreno drivers used by the target phones it threw
    // the apron *behind* the desert plane, so the field looked like it kept
    // flipping between tarmac and sand as the camera moved. Instead the ground
    // planes are sunk to -0.1 (see GROUND_SINK) and the apron sits at 0, which
    // is a plain depth test every GPU gets right.
    const apronGeometry = new THREE.CircleGeometry(apr - 1, 96);
    apronGeometry.rotateX(-Math.PI / 2);
    const apronMaterial = new THREE.MeshStandardMaterial({
      color: 0x9aa0a6,
      roughness: 0.9,
      metalness: 0,
      flatShading: true
    });
    const apron = new THREE.Mesh(apronGeometry, apronMaterial);
    apron.position.set(apx, 0, apz);
    apron.receiveShadow = true;
    group.add(apron);
    // No contact blob over the whole field: at this size it only added a dark
    // smudge (and fought the apron in the depth buffer). Buildings keep theirs.

    // The chain-link sheeting merges into one mesh; posts and rails stay in
    // the instanced batch alongside the rest of the street furniture.
    const linkMaterial = getChainLinkMaterial();
    const segLen = 2 * apr * Math.sin(Math.PI / fenceSegs);
    if (linkMaterial.map) linkMaterial.map.repeat.set(segLen / 1.3, fenceY / 1.3);
    const postGeometry = new THREE.CylinderGeometry(0.05, 0.065, postHeight, 7);
    const panels: THREE.BufferGeometry[] = [];

    for (let i = 0; i < fenceSegs; i += 1) {
      const inGate = i >= gateSegIndex && i < gateSegIndex + gateSegs;
      const a0 = (i / fenceSegs) * Math.PI * 2;
      const a1 = ((i + 1) / fenceSegs) * Math.PI * 2;
      const x0 = apx + Math.cos(a0) * apr;
      const z0 = apz + Math.sin(a0) * apr;
      const x1 = apx + Math.cos(a1) * apr;
      const z1 = apz + Math.sin(a1) * apr;
      const cx = (x0 + x1) / 2;
      const cz = (z0 + z1) / 2;
      const len = Math.hypot(x1 - x0, z1 - z0);
      // A box/plane's local +X maps to (cos ry, -sin ry), so the rotation is
      // the negated heading. With +yaw the panels lie across the fence line at
      // every diagonal segment instead of along it.
      const yaw = -Math.atan2(z1 - z0, x1 - x0);

      // A driven post at every joint except the one in the middle of the gate
      // opening; both gate-edge posts stay as the frame.
      if (!(inGate && i > gateSegIndex)) {
        cylinder('fence-post', postGeometry, 0x8b9299, 0.62, x0, postHeight / 2, z0);
      }
      if (inGate) continue;
      // Top rail carries the mesh, bottom rail keeps it out of the dirt.
      box(0x2f343a, 0.85, len, 0.15, 0.13, cx, fenceY + 0.14, cz, { ry: yaw });
      box(0x2f343a, 0.85, len, 0.11, 0.11, cx, 0.13, cz, { ry: yaw });

      const panel = new THREE.PlaneGeometry(len, fenceY);
      panel.rotateY(yaw);
      panel.translate(cx, fenceY / 2, cz);
      panels.push(panel);

      colliders.push({
        minX: Math.min(x0, x1) - 1,
        maxX: Math.max(x0, x1) + 1,
        minZ: Math.min(z0, z1) - 1,
        maxZ: Math.max(z0, z1) + 1,
        minY: 0, maxY: postHeight
      });
    }

    const mergedPanels = mergeGeometries(panels, false);
    for (const panel of panels) panel.dispose();
    if (mergedPanels) {
      const fenceMesh = new THREE.Mesh(mergedPanels, linkMaterial);
      fenceMesh.castShadow = true;
      fenceMesh.receiveShadow = true;
      group.add(fenceMesh);
    }

    // Concertina razor wire: loops packed tight enough to overlap the way a
    // real coil sits on a perimeter fence, not a loose row of rings. It stops
    // either side of the gate so the entrance is clear overhead too.
    const coilSpacing = 0.45;
    const coilRadius = 0.45;
    const gateA0 = (gateSegIndex / fenceSegs) * Math.PI * 2;
    const gateA1 = ((gateSegIndex + gateSegs) / fenceSegs) * Math.PI * 2;
    const coilStart = gateA1;
    const coilSpan = Math.PI * 2 - (gateA1 - gateA0);
    const coilLoops = Math.max(1, Math.round((apr * coilSpan) / coilSpacing));
    const coilCurve = new PerimeterCoilCurve(
      apx, apz, apr, fenceY + coilRadius, coilRadius, coilLoops, fenceSegs,
      coilStart, coilSpan
    );
    const coilMesh = new THREE.Mesh(
      new THREE.TubeGeometry(coilCurve, coilLoops * 7, 0.035, 3, false),
      getRazorWireMaterial()
    );
    coilMesh.castShadow = true;
    group.add(coilMesh);

    const gateAngles = [0, Math.PI / 2, Math.PI, 3 * Math.PI / 2];
    for (const ga of gateAngles) {
      const gx = apx + Math.cos(ga) * (apr - 3);
      const gz = apz + Math.sin(ga) * (apr - 3);
      // Maintenance gates closed across the fence line: the panel spans along
      // the tangent, which is the negated heading plus a quarter turn.
      const gateYaw = -ga - Math.PI / 2;
      box(0x4a525a, 0.9, 6, fenceY, 0.3, gx, fenceY / 2, gz, { ry: gateYaw });
      box(0x4a525a, 0.9, 6, 0.16, 0.3, gx, fenceY + 0.16, gz, { ry: gateYaw });
    }

    // ------------------------------------------------------------------ Runway & Markings
    // Long enough to feel like a real runway but short enough that both ends
    // stay inside the 260 m perimeter (at 600 the strip poked through the
    // fence at both ends).
    const rwLen = 470;
    const rwW = 80;
    box(0x45484d, 0.9, rwW, 0.2, rwLen, apx, 0.1, apz, { cast: false });
    box(0x33363a, 0.9, rwW + 6, 0.12, rwLen + 6, apx, 0.08, apz, { cast: false });

    // Paint stacking (from the apron at y = 0):
    //   shoulder top 0.14, runway top 0.20, threshold 0.222,
    //   centreline 0.226, designations 0.230, taxiway 0.19,
    //   taxiway line 0.235, crossing marks 0.245.
    // Every layer has its own height now. Previously several of them shared a
    // top exactly (or sat *under* the runway), so they flickered on and off as
    // the camera moved.
    const RUNWAY_TOP = 0.2;
    const THRESHOLD_Y = RUNWAY_TOP + 0.002;
    const CENTRELINE_Y = RUNWAY_TOP + 0.006;
    const DESIGNATION_Y = RUNWAY_TOP + 0.01;

    // Centerline dashes
    for (let i = -rwLen / 2 + 20; i < rwLen / 2 - 20; i += 24) {
      box(0xf0e6cf, 0.9, 3.2, 0.04, 10, apx, CENTRELINE_Y + 0.02, apz + i, { cast: false });
    }

    // Night-only airfield lighting lives in the shared emissive batch. Real
    // PointLights stay inside the global 4/6 budget used by the whole scene.
    for (let i = -rwLen / 2 + 12; i <= rwLen / 2 - 12; i += 16) {
      for (const side of [-1, 1]) {
        addFeatureGlow(0.65, 0.22, 0.65,
          apx + side * (rwW / 2 + 1.6), 0.55, apz + i, 0xfff2c8);
      }
    }
    for (const end of [-1, 1]) {
      const endZ = apz + end * (rwLen / 2 - 2);
      for (let s = -rwW / 2 + 6; s <= rwW / 2 - 6; s += 12) {
        addFeatureGlow(0.8, 0.22, 0.8, apx + s, 0.55, endZ,
          end < 0 ? 0x67ff9c : 0xff5b4a);
      }
    }

    // Threshold edge lights
    for (let i = -rwLen / 2 + 12; i <= rwLen / 2 - 12; i += 18) {
      for (const side of [-1, 1]) {
        box(0xfff1c4, 0.4, 0.25, 0.25, 0.25, apx + side * (rwW / 2 + 1.6), 0.38, apz + i, { cast: false });
      }
    }

    // Runway end threshold bars ("09" & "27")
    for (const tZ of [-rwLen / 2 + 16, rwLen / 2 - 16]) {
      for (let s = -18; s <= 18; s += 5) {
        box(0xffffff, 0.9, 2.2, 0.04, 12, apx + s, THRESHOLD_Y + 0.02, apz + tZ, { cast: false });
      }
    }
    // "09" & "27" designation markings
    box(0xffffff, 0.9, 7, 0.04, 2, apx - 10, DESIGNATION_Y + 0.02, apz - rwLen / 2 + 40, { cast: false });
    box(0xffffff, 0.9, 1.8, 0.04, 10, apx - 12, DESIGNATION_Y + 0.02, apz - rwLen / 2 + 40, { cast: false });
    box(0xffffff, 0.9, 1.8, 0.04, 10, apx - 8, DESIGNATION_Y + 0.02, apz - rwLen / 2 + 40, { cast: false });
    box(0xffffff, 0.9, 7, 0.04, 2, apx + 10, DESIGNATION_Y + 0.02, apz - rwLen / 2 + 40, { cast: false });
    box(0xffffff, 0.9, 1.8, 0.04, 10, apx + 8, DESIGNATION_Y + 0.02, apz - rwLen / 2 + 40, { cast: false });
    box(0xffffff, 0.9, 1.8, 0.04, 10, apx + 12, DESIGNATION_Y + 0.02, apz - rwLen / 2 + 40, { cast: false });

    // No collider: tarmac is drivable ground. A solid box here walled the
    // field in half and made the aircraft parked on it unreachable.

    // ------------------------------------------------------------------ Taxiway Guidance Paths
    // Taxiways connect the runway to all airport facilities with no blockers.
    const taxys = [
      { x: apx - 90,  z: apz - 60, len: 300 },
      { x: apx - 100, z: apz - 150, len: 320 },
      // Keep this parallel taxiway clear of the runway strip (x = apx +/- 40).
      // It used to sit at apx + 20, which laid a 28 m dirt strip straight down
      // the eastern third of the runway.
      { x: apx + 64,  z: apz - 120, len: 280 },
      { x: apx + 80,  z: apz - 40,  len: 200 },
      { x: apx + 130, z: apz - 200, len: 250 },
      { x: apx + 60,  z: apz - 40,  len: 180 }
    ];
    for (const t of taxys) {
      // Trim each strip to the perimeter so no yellow line runs out under the
      // fence into the desert.
      const fenceReach = Math.sqrt(Math.max(0, apr * apr - (t.x - apx) * (t.x - apx))) - 5;
      const len = Math.min(t.len, fenceReach * 2);
      if (len < 12) continue;
      // Taxiway slab top 0.19, its centre line painted at 0.235.
      // Asphalt grey, not the old muddy brown: a 28 m wide dirt-coloured strip
      // across the apron read as sand, which is exactly the "the airport ground
      // keeps flipping to desert" look the field had.
      box(0x55595f, 0.9, 28, 0.18, len, t.x, 0.10, t.z, { cast: false });
      box(0xf5cd2e, 0.9, 1.4, 0.03, len, t.x, 0.22, t.z, { cast: false });
      for (let z = t.z - len / 2 + 10; z <= t.z + len / 2 - 10; z += 26) {
        for (const side of [-1, 1]) {
          addFeatureGlow(0.45, 0.18, 0.45, t.x + side * 14, 0.42, z, 0x4aa8ff);
        }
      }
    }
    // Cross taxiways
    const cx = [apx - 90, apx - 10, apx + 10, apx + 60];
    const cz = [apz - 60, apz - 120, apz - 180, apz + 10, apz - 220];
    for (const x of cx) {
      for (const z of cz) {
        if (Math.abs(x - apx) + Math.abs(z - apz) < 200) continue;
        box(0xf5cd2e, 0.9, 1.4, 0.03, 1.4, x, 0.23, z, { cast: false });
      }
    }

    // ------------------------------------------------------------------ Terminal 2: East Terminal
    {
      const tw = 150, td = 60, th = 26;
      // East of the runway strip (x = apx ± 40) so the terminal does not stand
      // on the active runway, still inside the enlarged perimeter.
      const tx = apx + 135;
      const tz = apz - 140;

      // Base terminal concourse
      addBuilding(colliders, buildings, tx, tz, {
        width: tw, depth: td, height: th,
        color: 0x2c3540, trim: 0x5c728a, side: 0, style: 1
      }, () => 0.5);

      // Glass Curtain Facade (Front facing apron)
      box(0x3a7bd5, 0.2, tw - 4, th - 2, 0.6, tx, th / 2, tz + td / 2 + 0.3);
      for (let m = -tw / 2 + 8; m <= tw / 2 - 8; m += 10) {
        box(0x1a232a, 0.8, 0.4, th, 0.8, tx + m, th / 2, tz + td / 2 + 0.4);
      }

      // Aerodynamic sweeping roof wing canopy
      box(0xdedede, 0.7, tw + 12, 1.4, td + 14, tx, th + 0.8, tz);
      box(0x1a232a, 0.9, tw + 6, 0.5, td + 8, tx, th + 1.4, tz);

      // Departures Elevated Drop-off Flyover Ramp
      box(0x4d5258, 0.9, 120, 0.5, 20, tx + 20, 6.5, tz + td / 2 + 18);
      box(0x3d4248, 0.9, 120, 7, 0.4, tx + 20, 3.2, tz + td / 2 + 26);
      for (let p = -45; p <= 60; p += 25) {
        box(0x8a929a, 0.8, 2.8, 7, 2.8, tx + 20 + p, 3.2, tz + td / 2 + 16);
      }

      // Signs & Flight Schedule Board
      addSign(group, '9JA INTERNATIONAL TERMINAL', '#0d1b2a', '#ffd24a', tx, th - 2.6, tz + td / 2 + 0.4, 0, 16);
      addSign(group, 'DEPARTURES LEVEL 2', '#1b263b', '#48cae4', tx + 25, th - 4.2, tz + td / 2 + 0.4, 0, 12);
      addSign(group, 'FLIGHTS: ABUJA [BOARDING]  |  LONDON [ON TIME]', '#0a192f', '#00f5d4', tx, 4.0, tz + td / 2 + 0.4, 0, 14);

      // 3D Telescopic Boarding Jetways
      for (let i = 0; i < 3; i += 1) {
        const jz = tz - 12 + i * 12;
        const jx = tx - tw / 2 - 10;
        box(0x5a6b78, 0.8, 24, 3.8, 3.8, jx, 4.8, jz, { ry: -Math.PI / 2 });
        box(0x7fb3d5, 0.3, 22, 1.2, 4.0, jx, 5.2, jz, { ry: -Math.PI / 2, cast: false });
        box(0x1a1a1a, 0.9, 2.8, 4.2, 4.2, jx - 11, 4.8, jz);
        box(0xd8e2dc, 0.8, 4.8, 4.2, 5.2, jx - 14, 4.8, jz);
        box(0x2b2d30, 0.9, 0.6, 4.8, 0.6, jx - 8, 2.4, jz - 1.6);
        box(0x2b2d30, 0.9, 0.6, 4.8, 0.6, jx - 8, 2.4, jz + 1.6);
        box(0x111111, 0.9, 1.4, 1.4, 0.6, jx - 8, 0.7, jz - 1.8);
        box(0x111111, 0.9, 1.4, 1.4, 0.6, jx - 8, 0.7, jz + 1.8);
        addFeatureGlow(0.5, 0.5, 0.5, jx - 14, 5.2, jz, 0x8fd8ff);
        addFeatureGlow(0.4, 0.9, 0.4, jx - 8, 1.2, jz, 0xfff0c8);
      }

      // Roof HVAC units & hazard beacon
      box(0x707a82, 0.8, 6, 2.2, 4, tx - 12, th + 2.1, tz - 4);
      box(0x707a82, 0.8, 5, 2.2, 4, tx + 12, th + 2.1, tz + 4);
      box(0xf0f0f0, 0.7, 3.6, 3.6, 3.6, tx + 18, th + 2.8, tz - 6);
      addEmissiveLight(group, 0.3, 0.8, 0.3, 0xff1100, 0xff0000, 3.0, tx, th + 3.0, tz);

      // Warm curtain-wall wash and bright apron floods guide arrivals at night.
      addFeatureGlow(tw - 8, 0.35, 0.25, tx, th - 1.4, tz + td / 2 + 0.65, 0xffd79a);
      for (let m = -tw / 2 + 18; m <= tw / 2 - 18; m += 30) {
        addFeatureGlow(0.5, 9, 0.5, tx + m, 4.5, tz + td / 2 + 5, 0xfff0c8);
      }
      addFeatureGlow(0.6, 1.2, 0.6, tx, th + 3.2, tz, 0xff2a1e);
      // Departures ramp canopy strips mark the drop-off lane and entrances.
      for (let p = -45; p <= 60; p += 25) {
        addFeatureGlow(0.6, 0.35, 5.5, tx + 20 + p, 7.1, tz + td / 2 + 18, 0xffe9b0);
      }
      for (const m of [-tw / 2 + 24, tw / 2 - 24]) {
        addFeatureGlow(0.8, 2.6, 0.8, tx + m, 1.4, tz + td / 2 + 1.0, 0xffd79a);
      }
      // Roof-mounted flood banks: the visible fixtures share the glow batch,
      // while one real light per bank actually lifts the apron and the player.
      const terminalFloods: Array<[string, number]> = [
        ['airport-terminal-flood-west', -tw / 2 + 20],
        ['airport-terminal-flood-east', tw / 2 - 20]
      ];
      for (const [name, offset] of terminalFloods) {
        const fx = tx + offset;
        const fy = th + 5;
        const fz = tz + td / 2 - 8;
        addFeatureGlow(3.4, 0.5, 1.1, fx, fy, fz, 0xfff3d2);
        addAirportFloodLight(group, name, 0xfff1cf, 3800, 250, fx, fy, fz);
      }
    }
    // ------------------------------------------------------------------ Jet Garage (Hangar) with Catwalk
    // A large arcade-style hangar where aircraft are parked on a rotating carousel.
    {
      const gW = 150, gD = 130, gH = 30;
      // North-west apron: the old spot (apz - 280) fell outside the enlarged
      // perimeter. This one clears the runway, the gate road and the fence.
      // Pulled west so the wider shell never overlaps the x=apx±40 runway strip.
      const gX = apx - 125;
      const gZ = apz + 40;

      // Garage roof and walls
      box(0x8a929a, 0.7, gW, gH, gD, gX, gH / 2, gZ);
      box(0x5a6b78, 0.7, gW + 2, gH - 4, gD + 2, gX, (gH - 4) / 2, gZ);
      box(0x5a6b78, 0.7, 1.2, gH - 4, gD + 2, gX, (gH - 4) / 2, gZ);

      // Garage door (arched roof)
      box(0x4a525a, 0.8, gW, 0.6, 1.8, gX, gH + 0.3, gZ);
      box(0x1a1c1e, 0.9, gW - 4, 4.6, 0.2, gX, gH + 2.6, gZ, { cast: false });

      // Interior catwalks (walkways for inspection)
      box(0x3a3d42, 0.9, 14, 0.4, 1.2, gX + 14, 2, gZ - 14);
      box(0x3a3d42, 0.9, 14, 0.4, 1.2, gX - 14, 2, gZ + 14);
      box(0x3a3d42, 0.9, 14, 0.4, 1.2, gX + 42, 2, gZ + 42);
      box(0x3a3d42, 0.9, 14, 0.4, 1.2, gX - 42, 2, gZ - 42);

      // Rotating aircraft carousel
      const carouselRadius = 32;
      const carouselCenterX = gX;
      const carouselCenterZ = gZ + 10;
      const numAircraft = 4;
      for (let i = 0; i < numAircraft; i += 1) {
        const angle = (i / numAircraft) * Math.PI * 2;
        const cx = carouselCenterX + Math.cos(angle) * carouselRadius;
        const cz = carouselCenterZ + Math.sin(angle) * carouselRadius;

        // Full-size regional jets on the carousel: a 48 m fuselage and a 30 m
        // wingspan, still instanced so the hangar stays in the box draw batch.
        box(0x2c3540, 0.9, 48, 3.2, 9.6, cx, 1.75, cz, { ry: 0 });
        box(0x2c3540, 0.9, 45, 0.8, 9.0, cx, 3.4, cz, { ry: 0 });
        box(0x3a7bd5, 0.4, 13, 0.5, 30, cx + 2, 2.05, cz, { ry: 0, cast: false });
        box(0x3a7bd5, 0.4, 10, 0.4, 17, cx + 20, 2.4, cz, { ry: 0, cast: false });
        box(0x8a929a, 0.8, 8, 7, 0.7, cx + 20, 6.2, cz, { ry: 0 });
        box(0xd4a12f, 0.8, 4, 2.4, 3, cx - 25, 1.8, cz, { ry: 0 });
        box(0x16202a, 0.3, 5, 0.5, 2.2, cx - 17, 3.6, cz, { ry: 0 });

        colliders.push({
          minX: cx - 24, maxX: cx + 24,
          minZ: cz - 15, maxZ: cz + 15
        });
      }

      // Carousel center support
      box(0x7b8895, 0.9, 0.4, 4, 0.4, gX, 2, gZ + 10);

      // Catwalk railings
      for (const offset of [-6, 6]) {
        box(0x1a232a, 0.9, 2, 0.05, 0.8, gX + offset * 5, 2.1, gZ - 14 + offset * 0.8, { cast: false });
      }

      // Aircraft turntable (the rotating platform)
      box(0x4a525a, 0.9, carouselRadius * 2 + 8, 0.2, 18, gX, 0.1, gZ + 10, { cast: false });

      // Hangar roof flood bank, paired with the terminal and tower banks so
      // the whole apron stays readable after dark.
      const hy = gH + 5;
      const hz = gZ + 28;
      addFeatureGlow(3.0, 0.45, 1.0, gX, hy, hz, 0xfff3d2);
      addAirportFloodLight(group, 'airport-hangar-flood', 0xfff1cf, 3200, 230, gX, hy, hz);
    }

    // ------------------------------------------------------------------ Control Tower with Rotating Radar
    {
      const tw = 12, th = 34;
      // Kept off the perimeter: (apx + 200, apz - 200) was 283 m from centre,
      // i.e. outside a 260 m fence.
      const tX = apx + 165, tZ = apz - 175;

      box(0xcdd6df, 0.8, tw, th, tw, tX, th / 2, tZ);
      box(0x7b8895, 0.9, tw + 2, th - 4, 1.2, tX, (th - 4) / 2, tZ);
      box(0x7b8895, 0.9, 1.2, th - 4, tw + 2, tX, (th - 4) / 2, tZ);

      box(0x5a6b78, 0.8, tw + 6, 0.6, tw + 6, tX, th + 0.3, tZ);
      box(0x1b3040, 0.3, tw + 5.2, 4.6, tw + 5.2, tX, th + 2.6, tZ);
      box(0xd8e2dc, 0.8, tw + 6.2, 0.6, tw + 6.2, tX, th + 5.2, tZ);

      colliders.push({
        minX: tX - tw / 2 - 1, maxX: tX + tw / 2 + 1,
        minZ: tZ - tw / 2 - 1, maxZ: tZ + tw / 2 + 1,
        minY: 0, maxY: th + 5.6
      });

      // Rotating Radar Dish Assembly on tower roof
      radarGroup.position.set(tX, th + 5.5, tZ);
      const ped = new THREE.Mesh(
        new THREE.CylinderGeometry(0.6, 0.8, 1.8, 12),
        new THREE.MeshStandardMaterial({ color: 0x3a424a, roughness: 0.5 })
      );
      ped.position.set(0, 0.9, 0);
      radarGroup.add(ped);

      const dish = new THREE.Mesh(
        new THREE.BoxGeometry(6.2, 2.4, 0.3),
        new THREE.MeshStandardMaterial({ color: 0xe0e6ed, roughness: 0.3 })
      );
      dish.position.set(0, 2.4, 0);
      radarGroup.add(dish);

      const horn = new THREE.Mesh(
        new THREE.CylinderGeometry(0.15, 0.3, 1.2, 8),
        new THREE.MeshStandardMaterial({ color: 0xff3300, roughness: 0.4 })
      );
      horn.rotation.x = Math.PI / 2;
      horn.position.set(0, 2.4, 0.8);
      radarGroup.add(horn);

      group.add(radarGroup);

      // Top hazard beacon light on tower
      addEmissiveLight(group, 0.4, 1.0, 0.4, 0xff0000, 0xff0000, 4.0, tX, th + 9.2, tZ);
      addFeatureGlow(0.9, 1.2, 0.9, tX, th + 9.2, tZ, 0xff3b2e);
      for (const side of [-1, 1]) {
        addFeatureGlow(0.7, 0.3, 0.7, tX + side * (tw / 2 + 1), th + 2.6, tZ, 0x8fe0ff);
      }
      // Cab corner strips and mid-shaft hazard marks make the tower readable
      // from every approach at night. All of it shares the one feature-glow
      // batch, so there is no extra light or draw call per fixture.
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          addFeatureGlow(
            0.35, 3.4, 0.35,
            tX + sx * (tw / 2 + 1), th + 2.6, tZ + sz * (tw / 2 + 1),
            0x8fe0ff
          );
        }
      }
      for (const level of [8, 18, 27]) {
        addFeatureGlow(0.45, 0.8, 0.45, tX + tw / 2 + 0.5, level, tZ, 0xff6a3c);
        addFeatureGlow(0.45, 0.8, 0.45, tX - tw / 2 - 0.5, level, tZ, 0xff6a3c);
      }
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          addFeatureGlow(0.6, 1.6, 0.6, tX + sx * (tw / 2 + 4), 1.0, tZ + sz * (tw / 2 + 4), 0xfff0c8);
        }
      }
      // Tower-top flood bank. The fixture is a night-glow instance; the light
      // itself throws real illumination down the apron and onto the player.
      addFeatureGlow(2.8, 0.45, 1.0, tX, th + 8, tZ, 0xfff3d2);
      addAirportFloodLight(group, 'airport-tower-flood', 0xfff2d8, 4400, 280, tX, th + 8, tZ);

      // Dynamic Windsock Pole
      windsockGroup.position.set(tX - 10, 0, tZ - 12);
      const wsPole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.1, 0.14, 8, 8),
        new THREE.MeshStandardMaterial({ color: 0x4a525a, roughness: 0.7 })
      );
      wsPole.position.set(0, 4, 0);
      windsockGroup.add(wsPole);

      const wsSock = new THREE.Mesh(
        new THREE.CylinderGeometry(0.5, 0.2, 2.4, 12),
        new THREE.MeshStandardMaterial({ color: 0xff4400, roughness: 0.5 })
      );
      wsSock.rotation.z = Math.PI / 2;
      wsSock.position.set(1.2, 7.8, 0);
      windsockGroup.add(wsSock);

      group.add(windsockGroup);
    }

    // ------------------------------------------------------------------ Arch-Roof Hangars & Aviation Fuel Depot
    {
      const hw = 28, hd = 22, hh = 11;
      for (const hx of [apx + 70, apx + 100, apx + 130]) {
        box(0x8a929a, 0.7, hw, hh, hd, hx, hh / 2, apz + 62);
        box(0x4a525a, 0.9, hw + 1, 0.6, hd + 1, hx, hh + 0.3, apz + 62);
        box(0x1a1c1e, 0.9, hw - 4, hh - 2, 0.2, hx, (hh - 2) / 2, apz + 62 - hd / 2 + 0.1, { cast: false });
        box(0xd4a12f, 0.8, 3.2, 1.4, 1.8, hx - 6, 0.7, apz + 62);
        box(0x3a424a, 0.8, 2.2, 2.2, 2.2, hx + 6, 1.1, apz + 62);

        colliders.push({
          minX: hx - hw / 2, maxX: hx + hw / 2,
          minZ: apz + 62 - hd / 2, maxZ: apz + 62 + hd / 2,
          minY: 0, maxY: hh + 0.6
        });
      }

      // Aviation Fuel Depot
      const fX = apx + 180, fZ = apz + 30;
      box(0x9aa0a6, 0.9, 24, 1.4, 20, fX, 0.7, fZ);
      box(0x2b2d30, 0.9, 22, 1.2, 18, fX, 0.8, fZ, { cast: false });
      for (const tOff of [-5.5, 5.5]) {
        const fuelTank = new THREE.Mesh(
          new THREE.CylinderGeometry(4.2, 4.2, 7.5, 20),
          new THREE.MeshStandardMaterial({ color: 0xd0d5dd, roughness: 0.4 })
        );
        fuelTank.position.set(fX + tOff, 4.5, fZ);
        group.add(fuelTank);

        const stripe = new THREE.Mesh(
          new THREE.CylinderGeometry(4.25, 4.25, 1.2, 20),
          new THREE.MeshStandardMaterial({ color: 0xf5cd2e, roughness: 0.5 })
        );
        stripe.position.set(fX + tOff, 5.2, fZ);
        group.add(stripe);
      }
      addSign(group, 'JET-A & AVGAS FUEL DEPOT', '#b7094c', '#ffffff', fX, 8.5, fZ + 10, 0, 8);
      colliders.push({ minX: fX - 12, maxX: fX + 12, minZ: fZ - 10, maxZ: fZ + 10, minY: 0, maxY: 8.5 });

      // Fuel Service Tanker Truck
      box(0x005f73, 0.8, 3.2, 2.4, 3.6, fX - 16, 1.2, fZ + 4);
      box(0xca6702, 0.7, 3.4, 2.2, 7.2, fX - 16, 1.8, fZ - 2);
    }

    // Baggage carts on the east apron, clear of the runway strip.
    for (let i = 0; i < 4; i += 1) {
      const gx = apx + 95 + i * 7;
      const gz = apz + 20;
      box(0xd4a12f, 0.9, 2.8, 1.8, 4.6, gx, 1, gz);
      box(0x3b4146, 0.9, 2.4, 0.7, 4.2, gx, 1.35, gz);
      colliders.push({ minX: gx - 1.5, maxX: gx + 1.5, minZ: gz - 2.4, maxZ: gz + 2.4 });
    }

    // ------------------------------------------------------------------ Helipad
    const hx = apx + 80, hz = apz + 100;
    box(0x3a3d42, 0.9, 22, 0.15, 22, hx, 0.08, hz, { cast: false });
    // Slab top is 0.155; the paint sits at 0.166 so it is 1 mm clear of it
    // instead of floating a centimetre and a half above the pad.
    for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
      box(0xf5cd2e, 0.9, 1.8, 0.02, 0.4, hx + Math.cos(a) * 9, 0.166, hz + Math.sin(a) * 9, { ry: -a, cast: false });
    }
    box(0xf5cd2e, 0.9, 1.2, 0.02, 6.4, hx - 2.2, 0.167, hz, { cast: false });
    box(0xf5cd2e, 0.9, 1.2, 0.02, 6.4, hx + 2.2, 0.167, hz, { cast: false });
    box(0xf5cd2e, 0.9, 5.6, 0.02, 1.2, hx, 0.167, hz, { cast: false });

    // ------------------------------------------------------------------ Airport Access Road
    // Leaves the z=-336 cross street at the east city edge, crosses the desert
    // on the diagonal and meets the perimeter gate at the north-west corner.
    const gateA = AIRPORT_GATE_ANGLE;
    const gateX = apx + Math.cos(gateA) * apr;
    const gateZ = apz + Math.sin(gateA) * apr;
    const accessStartX = 508;
    const accessStartZ = AIRPORT_ACCESS_Z;
    const accessEndX = gateX;
    const accessEndZ = gateZ;
    const accessDx = accessEndX - accessStartX;
    const accessDz = accessEndZ - accessStartZ;
    const accessLen = Math.hypot(accessDx, accessDz);
    const accessYaw = -Math.atan2(accessDz, accessDx);
    const accessDirX = accessDx / accessLen;
    const accessDirZ = accessDz / accessLen;
    const accessMidX = (accessStartX + accessEndX) / 2;
    const accessMidZ = (accessStartZ + accessEndZ) / 2;
    const accessHalf = 8;
    // Road slab top at 0.04: just proud of the apron (0) and the desert
    // (-0.1) so its edges never z-fight with either.
    box(0x3f4246, 1, accessLen, 0.2, accessHalf * 2, accessMidX, -0.06, accessMidZ, { ry: accessYaw });

    // Double centre line and edge lines, laid along the same heading.
    for (const off of [-0.22, 0.22]) {
      box(
        0xe6c445, 0.95, accessLen, 0.012, 0.12,
        accessMidX - accessDirZ * off, 0.046, accessMidZ + accessDirX * off,
        { ry: accessYaw }
      );
    }
    for (const off of [-accessHalf + 0.5, accessHalf - 0.5]) {
      box(
        0xe8e2cf, 0.95, accessLen, 0.012, 0.16,
        accessMidX - accessDirZ * off, 0.046, accessMidZ + accessDirX * off,
        { ry: accessYaw }
      );
    }
    // Big roadside sign, set back from the approach and turned to face the
    // traffic driving out of the city.
    const signT = 0.45;
    addSign(
      group,
      '9JA INTERNATIONAL AIRPORT',
      '#1b2a33',
      '#ffd24a',
      accessStartX + accessDx * signT - accessDirZ * 9,
      fenceY + 1.4,
      accessStartZ + accessDz * signT + accessDirX * 9,
      Math.atan2(-accessDirX, -accessDirZ),
      13
    );

    // ------------------------------------------------------------------ Interactive Gate
    // The boom, booth and signals stand on the corner where the access road
    // cuts through the perimeter, so everything is laid out relative to the
    // gate point: inward toward the apron, tangent along the fence line.
    const inwardX = -Math.cos(gateA);
    const inwardZ = -Math.sin(gateA);
    const tangentX = -Math.sin(gateA);
    const tangentZ = Math.cos(gateA);
    const fenceYaw = -Math.atan2(tangentZ, tangentX);

    const gateArmGroup = new THREE.Group();
    gateArmGroup.position.set(gateX, 1.3, gateZ);
    gateArmGroup.rotation.y = fenceYaw;

    const armMesh = new THREE.Mesh(
      new THREE.BoxGeometry(12, 0.16, 0.16),
      new THREE.MeshStandardMaterial({ color: 0xee3322, roughness: 0.6 })
    );
    armMesh.position.set(6, 0, 0);
    gateArmGroup.add(armMesh);

    for (let s = 1; s < 6; s += 2) {
      const stripe = new THREE.Mesh(
        new THREE.BoxGeometry(1.2, 0.18, 0.18),
        new THREE.MeshStandardMaterial({ color: 0xffffea, roughness: 0.6 })
      );
      stripe.position.set(s * 1.25 + 2, 0, 0);
      gateArmGroup.add(stripe);
    }
    group.add(gateArmGroup);

    // Interior airport road: continues through the gate into the apron,
    // curves toward the terminal so the entrance feels like a real road.
    const inRoadStartX = gateX + inwardX * 10;
    const inRoadStartZ = gateZ + inwardZ * 10;
    const inRoadEndX = apx + 80;
    const inRoadEndZ = apz + 30;
    const inRoadDx = inRoadEndX - inRoadStartX;
    const inRoadDz = inRoadEndZ - inRoadStartZ;
    const inRoadLen2 = Math.hypot(inRoadDx, inRoadDz);
    const inRoadYaw = -Math.atan2(inRoadDz, inRoadDx);
    const inRoadMidX = (inRoadStartX + inRoadEndX) / 2;
    const inRoadMidZ = (inRoadStartZ + inRoadEndZ) / 2;
    box(0x3f4246, 1, inRoadLen2, 0.2, 14, inRoadMidX, -0.04, inRoadMidZ, { ry: inRoadYaw });
    for (const off of [-6.5, 6.5]) {
      box(0xe8e2cf, 0.95, inRoadLen2, 0.012, 0.14,
        inRoadMidX - inRoadDz * off / inRoadLen2 * 2, 0.074, inRoadMidZ + inRoadDx * off / inRoadLen2 * 2,
        { ry: inRoadYaw });
    }

    const boothX = gateX + inwardX * 1.2 + tangentX * 3.8;
    const boothZ = gateZ + inwardZ * 1.2 + tangentZ * 3.8;
    box(0x3a424a, 0.9, 2.8, 2.6, 3.2, boothX, 1.3, boothZ, { ry: fenceYaw });
    box(0xd8c8a8, 0.9, 3.0, 0.3, 3.4, boothX, 2.75, boothZ, { ry: fenceYaw });

    const signalX = gateX + inwardX * 3.8 - tangentX * 0.2;
    const signalZ = gateZ + inwardZ * 3.8 - tangentZ * 0.2;
    const signalRed = addEmissiveLight(group, 0.2, 0.2, 0.15, 0xff2222, 0xff0000, 2.0, signalX, 2.2, signalZ);
    const signalGreen = addEmissiveLight(group, 0.2, 0.2, 0.15, 0x22ff44, 0x00ff44, 0.5, signalX, 1.9, signalZ);

    let gateAngle = 0;
    let gateOpen = false;

    var airportGate: AirportGate = {
      group,
      armGroup: gateArmGroup,
      boothPosition: new THREE.Vector3(gateX, 0, gateZ),
      open: false,
      angle: 0,
      update: (dt: number, playerPos: THREE.Vector3, playerSpeed: number) => {
        const dist = playerPos.distanceTo(gateArmGroup.position);
        let breached = false;
        if (dist < 14) {
          gateOpen = true;
          if (playerSpeed > 9 && dist < 5 && gateAngle < 0.3) {
            breached = true;
          }
        } else if (dist > 18) {
          gateOpen = false;
        }

        const targetAngle = gateOpen ? Math.PI / 2.2 : 0;
        gateAngle += (targetAngle - gateAngle) * Math.min(1.0, dt * 5.0);
        gateArmGroup.rotation.z = gateAngle;

        signalGreen.visible = gateOpen;
        signalRed.visible = !gateOpen;

        return { open: gateOpen, breached };
      }
    };
  }

  // Hand-built historic quarter (wall, gate, dye pits, compounds). Built last
  // so it layers cleanly over the ground and road surfaces.
  buildKofarMata(group, colliders, buildings, rnd);

  // ── The States: real heightfield terrain, a mountain pass and a inland sea ──
  // Use the same clamped height function as groundHeightAt() so vehicles,
  // signs and huts never float above (or sink into) the rendered grid.
  buildTerrainGrid(group, PLATEAU_MIN_X, PLATEAU_MAX_X, PLATEAU_MIN_Z, PLATEAU_MAX_Z,
    terrainHeightAt, 0x6f8a52, 0xa8a49c, 72);
  buildTerrainGrid(group, SAVANNA_MIN_X, SAVANNA_MAX_X, SAVANNA_MIN_Z, SAVANNA_MAX_Z,
    terrainHeightAt, 0x7d9655, 0xa8a06e, 48);
  buildTerrainGrid(group, DUNES_MIN_X, DUNES_MAX_X, DUNES_MIN_Z, DUNES_MAX_Z,
    terrainHeightAt, 0xc2a26a, 0xdcc18c, 40);
  buildMountainPass(group, colliders);
  buildLakeChad(group, colliders);
  buildLakeCrossing(group);
  for (const [index, centre] of DUPLICATE_CITY_CENTER_ZS.entries()) {
    buildSouthCity(group, colliders, buildings, centre, 77200261 + index * 9173);
  }
  // The second grid is reached by a straight boulevard continuation, drawn in
  // the same instanced road batch so it adds no extra draw call.
  {
    const [fromX, fromZ] = INTERCITY_CONNECTOR_POINTS[0];
    const [toX, toZ] = INTERCITY_CONNECTOR_POINTS[INTERCITY_CONNECTOR_POINTS.length - 1];
    const length = Math.hypot(toX - fromX, toZ - fromZ);
    const midX = (fromX + toX) / 2;
    const midZ = (fromZ + toZ) / 2;
    const yaw = -Math.atan2(toZ - fromZ, toX - fromX);
    box(0x3f4246, 1, ROAD_HALF * 2, 0.2, length, midX, -0.1, midZ, { ry: yaw });
    for (const offset of [-0.22, 0.22]) {
      box(0xe6c445, 0.95, 0.12, 0.012, length,
        midX + Math.cos(yaw) * offset, 0.013, midZ - Math.sin(yaw) * offset, { ry: yaw });
    }
  }
  buildFootballFields(group);
  buildCheckpoints(group);
  // State border gantries. The wide spans straddle the highways so they read
  // as proper welcome structures rather than floating sign boards.
  addWelcomeGantry(group, 'WELCOME TO PLATEAU STATE', 'HIGHLANDS · WATCH THE BENDS',
    600, -664, 0);
  addWelcomeGantry(group, 'WELCOME TO LAKE CHAD BASIN', 'MALAFA · CROSSING AHEAD',
    620, 664, Math.PI);
  addWelcomeGantry(group, 'WELCOME TO KADUNA STATE', 'SAVANNA ROAD · SLOW DOWN',
    -664, 0, Math.PI / 2);
  addWelcomeGantry(group, 'WELCOME TO KATSINA STATE', 'DUNE COUNTRY AHEAD',
    -300, -706, 0);
  addWelcomeGantry(group, 'WELCOME TO KANO', 'CITY OF MILLIONS · DRIVE CAREFULLY',
    DESERT_HIGHWAY_START_X, DESERT_HIGHWAY_Z, -Math.PI / 2, 22);
  buildStateSettlements(group, colliders);

  // Sale boards on the buyable houses. They face the street so the player can
  // spot a property while driving past before deciding to stop. The game hides
  // each board when its house is owned, so the world matches the save data.
  const propertySigns: Record<string, THREE.Object3D> = {};
  for (const property of properties) {
    const site = sites.find((candidate) => candidate.id === property.siteId);
    const side = site?.side ?? 1;
    propertySigns[property.siteId] = addSign(
      group,
      `FOR SALE · N${property.price}`,
      '#173a2b',
      '#9ff0bc',
      property.entranceX - side * 0.4,
      2.35,
      property.z,
      -side * Math.PI / 2,
      3.6
    );
  }

  flushBatches(group);
  const nightLights = buildCityNightLights(group);

  const districts: District[] = [
    { name: 'Kano Municipal', x: 0, z: 26, radius: 52 },
    { name: 'Kurmi Market', x: -14, z: -58, radius: 34 },
    { name: 'Sabon Gari', x: 0, z: -118, radius: 44 },
    { name: 'Nassarawa GRA', x: 58, z: 40, radius: 62 },
    { name: 'Fagge', x: -58, z: 30, radius: 58 },
    { name: 'Giginyu', x: 58, z: 128, radius: 54 },
    { name: 'Hotoro', x: 0, z: 150, radius: 36 },
    { name: 'Kurna', x: -52, z: 150, radius: 40 },
    { name: 'Dala', x: 0, z: -152, radius: 32 },
    { name: 'Kofar Mata', x: KOFAR_MATA_CENTER_X, z: KOFAR_MATA_CENTER_Z, radius: 78 },
    { name: 'Tarauni', x: 150, z: 300, radius: 110 },
    { name: 'Ungogo', x: -150, z: 320, radius: 120 },
    { name: 'Zaria Road', x: -160, z: -300, radius: 120 },
    { name: 'Gwammaja', x: 150, z: -220, radius: 105 },
    { name: 'Bompai', x: -160, z: -140, radius: 95 },
    { name: 'Sharada', x: 150, z: 120, radius: 100 },
    { name: 'Kofar Wambai', x: 280, z: 0, radius: 90 },
    { name: 'Sabon Gari East', x: 392, z: 60, radius: 120 },
    { name: 'Hotoro East', x: 430, z: 300, radius: 110 },
    { name: 'Rijiyar Lemo', x: 420, z: -300, radius: 120 },
    { name: 'Kurna Asabe', x: 470, z: 140, radius: 100 },
    { name: 'Airport City', x: 560, z: -200, radius: 120 },
    { name: 'Kofar Wambai West', x: -510, z: 0, radius: 125 },
    { name: 'Sahara Highway', x: 900, z: DESERT_HIGHWAY_Z, radius: 360 },
    { name: 'Plateau State', x: 900, z: -980, radius: 340 },
    { name: 'Lake Chad Basin', x: LAKE_CX, z: LAKE_CZ, radius: 360 },
    { name: 'South Lake State', x: 0, z: SOUTH_CITY_CENTER_Z, radius: 420 },
    { name: 'Lake City', x: 0, z: SOUTH_CITY_CENTER_Z + 40, radius: 160 },
    { name: 'Malafo South', x: -300, z: SOUTH_CITY_CENTER_Z + 260, radius: 150 },
    { name: 'New Lake City', x: 0, z: EXTRA_CITY_CENTER_Z, radius: 420 },
    { name: 'New Lake City Centre', x: 0, z: EXTRA_CITY_CENTER_Z + 40, radius: 160 },
    { name: 'Kaduna State', x: -980, z: 0, radius: 340 },
    { name: 'Katsina State', x: -330, z: -1000, radius: 340 }
  ];

  /** Ground surface, excluding the pedestrian footbridge for vehicle queries. */
  const computeGroundHeight = (
    x: number,
    z: number,
    axis?: 'x' | 'z',
    referenceY?: number,
    excludeElevated = false
  ): number => {
    for (const station of railStations) {
      if (
        Math.abs(x - station.accessX) <= SUBWAY_STAIR_HALF_WIDTH &&
        z >= station.z + SUBWAY_STAIR_BOTTOM_Z_OFFSET &&
        z <= station.accessZ
      ) {
        const progress = (station.accessZ - z) / (station.accessZ - station.z - SUBWAY_STAIR_BOTTOM_Z_OFFSET);
        return progress * SUBWAY_PLATFORM_HEIGHT;
      }
      if (
        referenceY !== undefined &&
        referenceY < -3.5 &&
        x >= station.x - 10 &&
        x <= station.accessX + SUBWAY_STAIR_HALF_WIDTH &&
        Math.abs(z - station.z) <= 13
      ) return SUBWAY_PLATFORM_HEIGHT;
    }
    if (!excludeElevated) {
      const travelAxis = axis ?? 'z';
      const bridge = footbridgeHeightAt(x, z);
      if (
        bridge > 0 &&
        referenceY !== undefined &&
        Math.abs(bridge - referenceY) <= 0.75
      ) return bridge;
      const deck = bridgeDeckYAt(x, z, travelAxis, referenceY);
      if (deck > 0) return deck;
    }
    const scenic = excludeElevated
      ? scenicRoadHeightAt(x, z, [SCENIC_ROADS[0]])
      : scenicRoadHeightAt(x, z);
    if (scenic !== null) return scenic;
    if (
      inPlateau(x, z) ||
      (x >= SAVANNA_MIN_X && x <= SAVANNA_MAX_X && z >= SAVANNA_MIN_Z && z <= SAVANNA_MAX_Z) ||
      (x >= DUNES_MIN_X && x <= DUNES_MAX_X && z >= DUNES_MIN_Z && z <= DUNES_MAX_Z)
    ) return terrainHeightAt(x, z);
    // Ground queries under the high bridge see lake bottom; vehicle surface
    // queries add the deck back in resolveRoadSurface when the layer commits.
    if (onLakeCrossing(x, z)) return LAKE_BOTTOM_Y;
    if (onCauseway(x, z)) return CAUSEWAY_DECK_Y + 0.08;
    if (inLakeChad(x, z)) return LAKE_BOTTOM_Y;
    if (onCrossBayBridge(x, z)) return 0.08;
    if (isRoadAt(x, z)) return 0;
    if (
      x >= DESERT_HIGHWAY_START_X &&
      x <= DESERT_HIGHWAY_END_X + 60 &&
      Math.abs(z) <= half + GROUND_EXTRA
    ) return 0;
    if (onJettyDeck(x, z)) return 0.16;
    if (inSouthState(x, z)) return isRoadAt(x, z) ? 0 : SIDEWALK_TOP;
    if (x < WEST_SHORE_X) {
      return x >= WEST_DISTRICT_MIN_X && x <= WEST_DISTRICT_MAX_X
        ? SIDEWALK_TOP
        : OCEAN_SURFACE_Y;
    }
    const d = Math.max(Math.abs(x), Math.abs(z));
    if (
      d > WORLD_HALF_X + 140 &&
      d < OCEAN_EDGE &&
      !inAirportGrounds(x, z)
    ) return OCEAN_SURFACE_Y;
    return SIDEWALK_TOP;
  };

  const city: City = {
    worldType: 'kano',
    group,
    colliders,
    buildings,
    roadHalfWidth: ROAD_HALF,
    sidewalkTop: SIDEWALK_TOP,
    minZ: -half,
    maxZ: half,
    worldMinX: SAVANNA_MIN_X - 60,
    worldMaxX: DESERT_HIGHWAY_END_X + 60,
    worldMinZ: PLATEAU_MIN_Z - 60,
    worldMaxZ: SOUTH_STATE_MAX_Z + 20,
    landmarks,
    sites,
    properties,
    propertySigns,
    scenicRoads: SCENIC_ROADS.map((road) => ({
      points: road.points,
      halfWidth: road.halfWidth,
      elevated: road.heightAt === lakeBridgeHeightAt
    })),
    roadNetwork,
    validateRoadNetwork: () => validateRoadNetwork(roadNetwork),
    districts,
    atms,
    posStands,
    transitStops: [
      ...busStations,
      { id: 'kofar-mata', label: 'KOFAR MATA PARK', x: -40, z: -204 }
    ],
    railStations,
    parkingSpaces,
    crossZs: [...CROSS_ZS, ...ALL_DUPLICATE_CROSS_ZS],
    sideRoads: SIDE_ROADS,
    checkpoints: CHECKPOINTS,
    footballFields: FOOTBALL_FIELDS,
    airportGate,
    radarGroup,
    windsockGroup,
    river: {
      minX: RIVER_MIN_X,
      maxX: RIVER_MAX_X,
      minZ: -half,
      maxZ: half,
      surfaceY: RIVER_SURFACE_Y
    },
    waterAt: (
      x: number,
      z: number,
      _axis?: 'x' | 'z',
      referenceY?: number,
      layer?: RoadLayer
    ) => {
      // The elevated crossing is dry for its whole corridor, including the
      // ramp feet that sit outside the lake's elliptical water outline. Check
      // this before generic water bodies so a vehicle cannot be reclassified
      // as ground/water halfway up a ramp.
      if (activeRoadNetwork && crossingAt(activeRoadNetwork, x, z, 'lake')) {
        const surface = crossingSurfaceAt(activeRoadNetwork, x, z, referenceY);
        const onDeck = layer === 'lake-high-bridge' ||
          (surface !== null && surface.layer === 'lake-high-bridge') ||
          lakeHighBridgeWalkHeightAt(x, z, referenceY) !== null;
        if (onDeck) return null;
      }
      // The inland sea stays water under the high bridge; only traffic on the
      // deck or ramps is treated as dry land. The newer south state is dry.
      if (inLakeChad(x, z)) {
        const walkerDeck = lakeHighBridgeWalkHeightAt(x, z, referenceY);
        const networkDeck = activeRoadNetwork
          ? crossingSurfaceAt(activeRoadNetwork, x, z, referenceY)
          : null;
        // Both ramp ends are first-class approaches in the canonical model;
        // direction or a stale saved layer can no longer drop a vehicle into
        // the lake while it is on the deck.
        const onDeck = layer === 'lake-high-bridge' ||
          (networkDeck !== null && networkDeck.layer === 'lake-high-bridge') ||
          walkerDeck !== null;
        return onDeck ? null : LAKE_SURFACE_Y;
      }
      if (
        inPlateau(x, z) ||
        (x >= SAVANNA_MIN_X && x <= SAVANNA_MAX_X && z >= SAVANNA_MIN_Z && z <= SAVANNA_MAX_Z) ||
        (x >= DUNES_MIN_X && x <= DUNES_MAX_X && z >= DUNES_MIN_Z && z <= DUNES_MAX_Z)
      ) return null;
      if (
        x >= DESERT_HIGHWAY_START_X &&
        x <= DESERT_HIGHWAY_END_X + 60 &&
        Math.abs(z) <= half + GROUND_EXTRA
      ) return null;
      // The duplicated city sits on its own dry landmass beyond the lake.
      if (inSouthState(x, z)) return null;
      if (
        isRiverAt(x, z) &&
        !isRoadAt(x, z) &&
        !onRiverBridgeDeck(x, z) &&
        !onJettyDeck(x, z)
      ) {
        return RIVER_SURFACE_Y;
      }
      // Every bridge is a ground-level road now, so only its ribbon stays dry.
      if (
        x < WEST_SHORE_X &&
        !isRoadAt(x, z, false) &&
        !onCrossBayBridge(x, z) &&
        !(x >= WEST_DISTRICT_MIN_X && x <= WEST_DISTRICT_MAX_X)
      ) {
        return OCEAN_SURFACE_Y;
      }
      // Ocean beyond the city ground edge, but never across the airport.
      const d = Math.max(Math.abs(x), Math.abs(z));
      if (
        d > WORLD_HALF_X + 140 &&
        d < OCEAN_EDGE &&
        !inAirportGrounds(x, z)
      ) return OCEAN_SURFACE_Y;
      return null;
    },
    update: (dt: number) => {
      waterTexture.offset.y -= dt * 0.014;
      waterTexture.offset.x += dt * 0.0025;
      oceanTexture.offset.y -= dt * 0.006;
      oceanTexture.offset.x += dt * 0.0022;
      if (radarGroup) radarGroup.rotation.y += dt * 1.5;
      if (windsockGroup) windsockGroup.rotation.z = Math.sin(Date.now() * 0.003) * 0.08;
      for (const boat of oceanBoats) {
        let x = boat.group.position.x + boat.speed * dt * boat.dir;
        if (x > boat.maxX) x = boat.minX;
        else if (x < boat.minX) x = boat.maxX;
        boat.group.position.x = x;
        boat.group.position.y =
          OCEAN_SURFACE_Y + 0.15 + Math.sin((x + boat.baseZ) * 0.12) * 0.06;
        boat.group.rotation.z = Math.sin((x + boat.baseZ) * 0.1) * 0.02;
      }
      for (const boat of boats) {
        const dir = Math.cos(boat.group.rotation.y) >= 0 ? 1 : -1;
        const speed = boat.speed;
        let z = boat.group.position.z + speed * dt * dir;
        if (z > half + 26) z = -half - 26;
        else if (z < -half - 26) z = half + 26;
        boat.group.position.z = z;
        boat.group.position.y = boat.baseY + Math.sin((z + boat.baseZ) * 0.2) * 0.045;
        boat.group.rotation.z = Math.sin((z + boat.baseZ) * 0.16) * 0.015;
      }
    },
    setNightMode: (enabled: boolean) => {
      nightLights.visible = enabled;
    },
    isRoad: isRoadAt,
    groundHeightAt: (x: number, z: number, axis?: 'x' | 'z', referenceY?: number) =>
      computeGroundHeight(x, z, axis, referenceY),
    roadSurfaceAt: (x, z, axis, layer, referenceY) => resolveRoadSurface(
      x,
      z,
      axis,
      layer,
      computeGroundHeight(x, z, axis, undefined, true),
      referenceY
    ),
    deckHeightAt: bridgeDeckYAt,
    districtAt: (x: number, z: number) => {
      let best = districts[0];
      let bestDistance = Infinity;
      for (const d of districts) {
        const distance = Math.hypot(x - d.x, z - d.z);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = d;
        }
      }
      return best.name;
    }
  };

  return city;
}
