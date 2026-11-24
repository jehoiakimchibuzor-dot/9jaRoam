import * as THREE from 'three';
import type { ThemeName } from './ThemeService.ts';

export interface MapPalette {
  base: string;
  water: string;
  land: string;
  district: string;
  river: string;
  plateau: string;
  savanna: string;
  dunes: string;
  lake: string;
  building: string;
  road: string;
  /** Elevated decks and their approach ramps read separately from street grid. */
  elevatedRoad: string;
  rampRoad: string;
  raceRoute: string;
  raceGate: string;
  raceGateActive: string;
  raceGateCleared: string;
  scenic: string;
  labelBg: string;
  labelFg: string;
  furniture: string;
  furnitureFaint: string;
  border: string;
  miniBase: string;
  miniWater: string;
  miniDistrict: string;
  miniRiver: string;
  miniBuilding: string;
  miniRoadMajor: string;
  miniRoad: string;
  miniElevatedRoad: string;
  miniRampRoad: string;
  miniBridge: string;
  miniScenic: string;
  miniCentre: string;
  miniCentreMinor: string;
  northBg: string;
  northFg: string;
}

export const DARK_MAP_PALETTE: MapPalette = {
  base: '#102b3a',
  water: '#173b4d',
  land: '#777665',
  district: '#65705c',
  river: '#327481',
  plateau: '#687f58',
  savanna: '#87905d',
  dunes: '#bfa36f',
  lake: '#2c6f85',
  building: '#39443f',
  road: '#555d62',
  elevatedRoad: '#d2a44a',
  rampRoad: 'rgba(255, 210, 74, 0.62)',
  raceRoute: 'rgba(255, 210, 74, 0.72)',
  raceGate: '#12191c',
  raceGateActive: '#ffd24a',
  raceGateCleared: '#55e18c',
  scenic: '#6c757a',
  labelBg: 'rgba(17, 26, 29, 0.76)',
  labelFg: 'rgba(235, 231, 211, 0.82)',
  furniture: 'rgba(244, 240, 229, 0.82)',
  furnitureFaint: 'rgba(244, 240, 229, 0.7)',
  border: 'rgba(225, 233, 223, 0.18)',
  miniBase: 'rgba(10, 16, 22, 0.94)',
  miniWater: '#173b4d',
  miniDistrict: '#58614f',
  miniRiver: '#2f6d78',
  miniBuilding: '#243230',
  miniRoadMajor: '#5b6168',
  miniRoad: '#4d535a',
  miniElevatedRoad: '#ffd24a',
  miniRampRoad: 'rgba(255, 210, 74, 0.72)',
  miniBridge: '#4d8da8',
  miniScenic: '#606a70',
  miniCentre: '#c9b35c',
  miniCentreMinor: '#9a8b4c',
  northBg: 'rgba(12, 19, 26, 0.84)',
  northFg: 'rgba(244, 240, 229, 0.86)'
};

export const LIGHT_MAP_PALETTE: MapPalette = {
  base: '#f5f1e6',
  water: '#a7cbd6',
  land: '#e8dfc5',
  district: '#d6ddbd',
  river: '#79b8c8',
  plateau: '#adc59a',
  savanna: '#c9cf86',
  dunes: '#e8c88a',
  lake: '#82bdcf',
  building: '#8a8d7e',
  road: '#b6ae98',
  elevatedRoad: '#9a6a12',
  rampRoad: 'rgba(138, 90, 10, 0.65)',
  raceRoute: 'rgba(138, 90, 10, 0.78)',
  raceGate: '#fffdf8',
  raceGateActive: '#8a5a0a',
  raceGateCleared: '#167a45',
  scenic: '#8e9688',
  labelBg: 'rgba(255, 253, 248, 0.96)',
  labelFg: '#101713',
  furniture: '#26332c',
  furnitureFaint: '#3e4c43',
  border: 'rgba(40, 48, 40, 0.45)',
  miniBase: 'rgba(255, 253, 246, 0.98)',
  miniWater: '#a7cbd6',
  miniDistrict: '#d6ddbd',
  miniRiver: '#79b8c8',
  miniBuilding: '#8a8d7e',
  miniRoadMajor: '#b6ae98',
  miniRoad: '#cbc3ae',
  miniElevatedRoad: '#8a5a0a',
  miniRampRoad: 'rgba(138, 90, 10, 0.72)',
  miniBridge: '#5f9db0',
  miniScenic: '#8e9688',
  miniCentre: '#8a5a0a',
  miniCentreMinor: '#a86a00',
  northBg: 'rgba(255, 255, 255, 0.96)',
  northFg: '#101713'
};

export function paletteForTheme(theme: ThemeName): MapPalette {
  return theme === 'light' ? LIGHT_MAP_PALETTE : DARK_MAP_PALETTE;
}

export interface MapBounds {
  worldMinX: number;
  worldMaxX: number;
  worldMinZ: number;
  worldMaxZ: number;
}

export interface WorldMapTransform {
  left: number;
  top: number;
  scale: number;
  mapWidth: number;
  mapHeight: number;
}

export const MAP_PADDING = 34;

/** Pure map projection used by both the renderer and the unit tests. */
export function worldMapTransformFor(
  bounds: MapBounds,
  zoom: number,
  panX: number,
  panY: number,
  width: number,
  height: number
): WorldMapTransform {
  const scale =
    Math.min(
      (width - MAP_PADDING * 2) / (bounds.worldMaxX - bounds.worldMinX),
      (height - MAP_PADDING * 2) / (bounds.worldMaxZ - bounds.worldMinZ)
    ) * zoom;
  const mapWidth = (bounds.worldMaxX - bounds.worldMinX) * scale;
  const mapHeight = (bounds.worldMaxZ - bounds.worldMinZ) * scale;
  return {
    left: (width - mapWidth) / 2 + panX,
    top: (height - mapHeight) / 2 + panY,
    scale,
    mapWidth,
    mapHeight
  };
}

/** Canvas pixel → clamped ground position. +x is mirrored, +z points up. */
export function mapPixelToWorld(
  bounds: MapBounds,
  transform: WorldMapTransform,
  px: number,
  py: number
): THREE.Vector3 {
  return new THREE.Vector3(
    THREE.MathUtils.clamp(
      bounds.worldMaxX - (px - transform.left) / transform.scale,
      bounds.worldMinX,
      bounds.worldMaxX
    ),
    0,
    THREE.MathUtils.clamp(
      bounds.worldMaxZ - (py - transform.top) / transform.scale,
      bounds.worldMinZ,
      bounds.worldMaxZ
    )
  );
}
