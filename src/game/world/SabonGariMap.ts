import rawData from './data/sabon-gari.json' with { type: 'json' };
import { buildRoadNetworkFromLines, type RoadNetwork } from './RoadNetwork.ts';

export interface SabonGariRoad {
  readonly id: string;
  readonly name: string | null;
  readonly highway: string;
  readonly halfWidth: number;
  readonly oneway: string | null;
  readonly points: readonly (readonly [number, number])[];
}

export interface SabonGariBuilding {
  readonly id: string;
  readonly kind: string;
  readonly points: readonly (readonly [number, number])[];
}

export interface SabonGariMapData {
  readonly source: 'OpenStreetMap';
  readonly license: 'ODbL-1.0';
  readonly attribution: string;
  readonly sourceUrl: string;
  readonly bounds: {
    readonly minX: number;
    readonly maxX: number;
    readonly minZ: number;
    readonly maxZ: number;
  };
  readonly origin: { readonly lat: number; readonly lon: number };
  readonly roads: readonly SabonGariRoad[];
  readonly buildings: readonly SabonGariBuilding[];
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPoint(value: unknown): value is readonly [number, number] {
  return Array.isArray(value) &&
    value.length === 2 &&
    isFiniteNumber(value[0]) &&
    isFiniteNumber(value[1]);
}

function isSabonGariMapData(value: unknown): value is SabonGariMapData {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (
    candidate.source !== 'OpenStreetMap' ||
    candidate.license !== 'ODbL-1.0' ||
    candidate.attribution !== '© OpenStreetMap contributors' ||
    typeof candidate.sourceUrl !== 'string' ||
    typeof candidate.bounds !== 'object' ||
    candidate.bounds === null ||
    typeof candidate.origin !== 'object' ||
    candidate.origin === null ||
    !Array.isArray(candidate.roads) ||
    !Array.isArray(candidate.buildings)
  ) return false;

  const bounds = candidate.bounds as Record<string, unknown>;
  const origin = candidate.origin as Record<string, unknown>;
  return ['minX', 'maxX', 'minZ', 'maxZ'].every((key) => isFiniteNumber(bounds[key])) &&
    isFiniteNumber(origin.lat) &&
    isFiniteNumber(origin.lon) &&
    candidate.roads.every((road) => {
      if (typeof road !== 'object' || road === null) return false;
      const item = road as Record<string, unknown>;
      return typeof item.id === 'string' &&
        (typeof item.name === 'string' || item.name === null) &&
        typeof item.highway === 'string' &&
        isFiniteNumber(item.halfWidth) &&
        (typeof item.oneway === 'string' || item.oneway === null) &&
        Array.isArray(item.points) &&
        item.points.length >= 2 &&
        item.points.every(isPoint);
    }) &&
    candidate.buildings.every((building) => {
      if (typeof building !== 'object' || building === null) return false;
      const item = building as Record<string, unknown>;
      return typeof item.id === 'string' &&
        typeof item.kind === 'string' &&
        Array.isArray(item.points) &&
        item.points.length >= 3 &&
        item.points.every(isPoint);
    });
}

const mapData: unknown = rawData;

if (!isSabonGariMapData(mapData)) {
  throw new Error('Invalid Sabon Gari OpenStreetMap dataset');
}

export const SABON_GARI_MAP: SabonGariMapData = mapData;

export function projectSabonGariCoordinate(lat: number, lon: number): readonly [number, number] {
  const x = (lon - SABON_GARI_MAP.origin.lon) *
    111320 * Math.cos(SABON_GARI_MAP.origin.lat * Math.PI / 180);
  const z = (SABON_GARI_MAP.origin.lat - lat) * 110574;
  return [x, z];
}

export function createSabonGariRoadNetwork(): RoadNetwork {
  return buildRoadNetworkFromLines(repairRoadConnections(SABON_GARI_MAP.roads));
}

/** Road centrelines after junction repair — the same lines the network is built from. */
export function getSabonGariRoadLines() {
  return repairRoadConnections(SABON_GARI_MAP.roads);
}

type RoadPoint = readonly [number, number];

/**
 * OSM ways that meet at a T-junction often end *on* a through road without
 * sharing one of its nodes, so the canonical graph built from raw points
 * fragments into islands even though the tarmac touches. Snap each line
 * endpoint that lands within a few metres of another road onto that segment
 * (splitting it there), and merge endpoints that nearly coincide. Geometry
 * moves by at most the snap distance; the map structure is unchanged.
 */
function repairRoadConnections(
  roads: readonly { id: string; highway: string; halfWidth: number; points: readonly RoadPoint[] }[]
): { id: string; highway: string; halfWidth: number; points: readonly RoadPoint[] }[] {
  const SNAP_METRES = 5;
  const lines = roads.map((road) => ({
    id: road.id,
    highway: road.highway,
    halfWidth: road.halfWidth,
    points: road.points.map((point): RoadPoint => [point[0], point[1]])
  }));

  const projectOnSegment = (
    px: number, pz: number, ax: number, az: number, bx: number, bz: number
  ): { x: number; z: number; t: number; distance: number } => {
    const dx = bx - ax;
    const dz = bz - az;
    const lenSq = dx * dx + dz * dz || 1e-9;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / lenSq));
    const x = ax + dx * t;
    const z = az + dz * t;
    return { x, z, t, distance: Math.hypot(px - x, pz - z) };
  };

  // Endpoint → segment snaps (T-junctions), two passes so a snapped split can
  // itself serve as the landing point for another spur.
  for (let pass = 0; pass < 2; pass += 1) {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const endIndex of [0, line.points.length - 1]) {
        const [ex, ez] = line.points[endIndex];
        let best: { lineIndex: number; segmentIndex: number; x: number; z: number; distance: number } | null = null;
        for (let j = 0; j < lines.length; j += 1) {
          if (j === i) continue;
          const other = lines[j];
          for (let s = 0; s < other.points.length - 1; s += 1) {
            const [ax, az] = other.points[s];
            const [bx, bz] = other.points[s + 1];
            const hit = projectOnSegment(ex, ez, ax, az, bx, bz);
            if (hit.distance <= SNAP_METRES && hit.distance > 0.01
              && (!best || hit.distance < best.distance)) {
              best = { lineIndex: j, segmentIndex: s, x: hit.x, z: hit.z, distance: hit.distance };
            }
          }
        }
        if (!best) continue;
        const target = lines[best.lineIndex];
        const [tx, tz] = target.points[best.segmentIndex];
        if (Math.hypot(tx - best.x, tz - best.z) > 0.01
          && Math.hypot(target.points[best.segmentIndex + 1][0] - best.x, target.points[best.segmentIndex + 1][1] - best.z) > 0.01) {
          target.points.splice(best.segmentIndex + 1, 0, [best.x, best.z]);
        }
        line.points[endIndex] = [best.x, best.z];
      }
    }
  }

  // Endpoint → endpoint merges for corners that stop a few metres short.
  const endpoints: { lineIndex: number; endIndex: number; x: number; z: number }[] = [];
  lines.forEach((line, lineIndex) => {
    endpoints.push({ lineIndex, endIndex: 0, x: line.points[0][0], z: line.points[0][1] });
    const last = line.points.length - 1;
    endpoints.push({ lineIndex, endIndex: last, x: line.points[last][0], z: line.points[last][1] });
  });
  for (let a = 0; a < endpoints.length; a += 1) {
    for (let b = a + 1; b < endpoints.length; b += 1) {
      const first = endpoints[a];
      const second = endpoints[b];
      if (first.lineIndex === second.lineIndex) continue;
      const distance = Math.hypot(first.x - second.x, first.z - second.z);
      if (distance > SNAP_METRES || distance <= 0.01) continue;
      const mx = (first.x + second.x) / 2;
      const mz = (first.z + second.z) / 2;
      lines[first.lineIndex].points[first.endIndex] = [mx, mz];
      lines[second.lineIndex].points[second.endIndex] = [mx, mz];
      first.x = mx; first.z = mz;
      second.x = mx; second.z = mz;
    }
  }

  return lines;
}
