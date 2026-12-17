import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSabonGariCity,
  createSabonGariFenceAuditOverlay
} from '../src/game/world/SabonGariCity.ts';

// Same browser-canvas stub as sabon-gari-map.test.mjs (factory paints textures).
if (typeof globalThis.document === 'undefined') {
  const gradient = { addColorStop() {} };
  const noop = () => {};
  const context = new Proxy({}, {
    get: (_target, prop) => {
      if (prop === 'createLinearGradient' || prop === 'createRadialGradient') return () => gradient;
      if (prop === 'measureText') return () => ({ width: 0 });
      return noop;
    },
    set: () => true
  });
  globalThis.document = {
    createElement: (tag) => (tag === 'canvas'
      ? { width: 0, height: 0, getContext: () => context }
      : {})
  };
}

test('compound builder records attempted fence segments for every house', () => {
  const city = createSabonGariCity();
  const houses = city.group.userData.sabonGariHouses;
  const segments = city.group.userData.sabonGariFenceSegments;
  const network = city.group.userData.sabonGariNetwork;
  assert.ok(houses.length > 1000, `expected thousands of houses, got ${houses.length}`);
  assert.ok(segments.length > houses.length * 4, `expected >4 recorded segments per house, got ${segments.length}`);

  const byHouse = new Map();
  for (const segment of segments) {
    const list = byHouse.get(segment.houseId) ?? [];
    list.push(segment);
    byHouse.set(segment.houseId, list);
  }
  const kinds = new Set(['front', 'gate', 'party', 'spine']);
  for (const house of houses) {
    const list = byHouse.get(house.id) ?? [];
    assert.ok(list.length >= 4, `${house.id}: expected front/gate/party/spine records, got ${list.length}`);
    for (const kind of kinds) {
      assert.ok(list.some((s) => s.kind === kind), `${house.id}: missing ${kind} record`);
    }
    for (const segment of list) {
      assert.ok(Number.isFinite(segment.x1) && Number.isFinite(segment.z1), `${house.id}: finite segment start`);
      assert.ok(Number.isFinite(segment.x2) && Number.isFinite(segment.z2), `${house.id}: finite segment end`);
      assert.equal(typeof segment.built, 'boolean', `${house.id}: built flag recorded`);
    }
  }

  // Phase 1 lot layer: one 4-corner lot polygon per generated house.
  const lots = city.group.userData.sabonGariLots;
  assert.equal(lots.length, houses.length, 'one lot polygon per house');
  for (const lot of lots) {
    assert.equal(lot.polygon.length, 4, `${lot.houseId}: lot has 4 corners`);
  }

  // The audit overlay builds colour-coded line geometry from the records.
  const overlay = createSabonGariFenceAuditOverlay(segments, houses, network);
  assert.equal(overlay.name, 'Sabon Gari fence audit overlay');
  assert.equal(overlay.children.length, 1);
  const lines = overlay.children[0];
  const positions = lines.geometry.getAttribute('position');
  const colors = lines.geometry.getAttribute('color');
  assert.ok(positions.count >= segments.length * 2, 'overlay has a line per recorded segment');
  assert.equal(colors.count, positions.count, 'overlay colours match positions');
});
