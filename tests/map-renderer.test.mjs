import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DARK_MAP_PALETTE,
  LIGHT_MAP_PALETTE,
  mapPixelToWorld,
  paletteForTheme,
  worldMapTransformFor
} from '../src/game/systems/MapGeometry.ts';

const bounds = { worldMinX: -100, worldMaxX: 100, worldMinZ: -50, worldMaxZ: 50 };

test('themes only select map colours', () => {
  assert.equal(paletteForTheme('dark'), DARK_MAP_PALETTE);
  assert.equal(paletteForTheme('light'), LIGHT_MAP_PALETTE);
  assert.notEqual(DARK_MAP_PALETTE.miniBase, LIGHT_MAP_PALETTE.miniBase);
  assert.notEqual(DARK_MAP_PALETTE.labelFg, LIGHT_MAP_PALETTE.labelFg);
  assert.notEqual(DARK_MAP_PALETTE.road, LIGHT_MAP_PALETTE.road);
  assert.notEqual(DARK_MAP_PALETTE.raceGateActive, LIGHT_MAP_PALETTE.raceGateActive);
  assert.notEqual(DARK_MAP_PALETTE.miniRoad, LIGHT_MAP_PALETTE.miniRoad);
  assert.equal('elevatedRoad' in DARK_MAP_PALETTE, false);
  assert.equal('miniElevatedRoad' in LIGHT_MAP_PALETTE, false);
});

test('world map transform fits the city with padding and honours zoom and pan', () => {
  const base = worldMapTransformFor(bounds, 1, 0, 0, 900, 700);
  assert.ok(Math.abs(base.scale - 832 / 200) < 1e-9);
  assert.equal(base.mapWidth, 832);
  assert.equal(base.left, 34);
  assert.equal(base.top, 142);

  const zoomed = worldMapTransformFor(bounds, 2, 10, -20, 900, 700);
  assert.ok(Math.abs(zoomed.scale - base.scale * 2) < 1e-9);
  assert.equal(zoomed.mapWidth, base.mapWidth * 2);
  assert.equal(zoomed.left, base.left - base.mapWidth / 2 + 10);
  assert.equal(zoomed.top, base.top - base.mapHeight / 2 - 20);
});

test('canvas centre maps to the world centre and out-of-range taps clamp', () => {
  const width = 900;
  const height = 700;
  const transform = worldMapTransformFor(bounds, 1, 0, 0, width, height);
  const centre = mapPixelToWorld(bounds, transform, width / 2, height / 2);
  assert.ok(Math.abs(centre.x) < 1e-9);
  assert.ok(Math.abs(centre.z) < 1e-9);
  assert.equal(centre.y, 0);

  const farLeft = mapPixelToWorld(bounds, transform, -1000, height / 2);
  const farRight = mapPixelToWorld(bounds, transform, width + 1000, height / 2);
  assert.equal(farLeft.x, bounds.worldMaxX);
  assert.equal(farRight.x, bounds.worldMinX);
});
