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
  return buildRoadNetworkFromLines(SABON_GARI_MAP.roads);
}
