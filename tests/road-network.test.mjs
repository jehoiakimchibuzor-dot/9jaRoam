import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRoadNetwork,
  crossingAt,
  crossingSurfaceAt,
  isRoadOnNetwork,
  roadSurfaceOnNetwork,
  validateRoadNetwork
} from '../src/game/world/RoadNetwork.ts';

function makeNetwork() {
  return buildRoadNetwork({
    roadHalf: 11,
    crossHalf: 9,
    sideHalf: 9,
    outerHalf: 8,
    farHalf: 8,
    halfWidthForAvenue: (x) => (Math.abs(x) >= 207 ? 8 : Math.abs(x) >= 135 ? 8 : 9),
    roadLength: 1040,
    worldHalfX: 520,
    sideRoads: [-64, 64, 136, 208, 372, 468],
    crossZs: [-488, -336, -180, -12, 128, 264, 412],
    duplicateCenters: [],
    westDistrictMinX: -640,
    westDistrictMaxX: -413,
    westShoreX: -240,
    causewayX: -344,
    causewayHalfW: 9,
    riverMinX: 250,
    riverMaxX: 310,
    crossStreetEndX: (z) => (z === -336 ? 520 : 1240),
    lake: {
      x: 1000,
      halfWidth: 7,
      startZ: 620,
      endZ: 1380,
      deckY: 18,
      rampInEndZ: 700,
      rampOutStartZ: 1260
    },
    scenicRoads: [
      {
        id: 'lake-approach',
        points: [[1000, 412], [1000, 620]],
        halfWidth: 8,
        elevated: false,
        heightAt: () => 0
      },
      {
        id: 'lake-exit',
        points: [[1000, 1380], [1000, 1420]],
        halfWidth: 7,
        elevated: false,
        heightAt: () => 0
      }
    ],
    desert: {
      highwayZ: 412,
      highwayHalf: 12,
      highwayStartX: 520,
      highwayEndX: 1240,
      frontageZ: 360,
      frontageHalf: 9,
      frontageStartX: 592,
      frontageEndX: 1226,
      connectorXs: [700, 1000],
      connectorHalf: 8
    }
  });
}

test('canonical network is internally consistent and connected', () => {
  const network = makeNetwork();
  assert.deepEqual(validateRoadNetwork(network), []);
  assert.ok(network.edges.length > 20);
  assert.ok(network.junctions.length > 20);
  assert.equal(network.crossings.length, 8);
  assert.equal(new Set(network.edges.map((edge) => edge.id)).size, network.edges.length);
  for (const edge of network.edges) {
    assert.ok(edge.halfWidth > 0, `invalid width on ${edge.id}`);
    assert.ok(network.nodes.some((node) => node.id === edge.from));
    assert.ok(network.nodes.some((node) => node.id === edge.to));
  }
});

test('network coverage matches real roads and rejects phantom roads', () => {
  const network = makeNetwork();
  assert.equal(isRoadOnNetwork(network, 0, 0), true);
  assert.equal(isRoadOnNetwork(network, 64, -12), true);
  assert.equal(isRoadOnNetwork(network, 280, -180), true);
  assert.equal(isRoadOnNetwork(network, 1000, 1000), true);
  assert.equal(isRoadOnNetwork(network, 0, 1000), false);
  assert.equal(isRoadOnNetwork(network, 700, -336), false);
  assert.equal(isRoadOnNetwork(network, -900, -900), false);
});

test('all seven Kano river crossings and the lake crossing are registered', () => {
  const network = makeNetwork();
  const river = network.crossings.filter((crossing) => crossing.kind === 'river');
  assert.equal(river.length, 7);
  assert.deepEqual(river.map((crossing) => crossing.id).sort(),
    [-488, -336, -180, -12, 128, 264, 412].map((z) => `river:${z}`).sort());
  for (const crossing of river) {
    assert.ok(network.edges.some((edge) => edge.id === crossing.edgeId));
    assert.equal(crossing.heightAt(280, Number(crossing.id.split(':')[1])), 0);
  }
  assert.ok(crossingAt(network, 1000, 1000, 'lake'));
});

test('Lake Chad bridge surface is direction-independent', () => {
  const network = makeNetwork();
  // Southbound approach (from z > endZ) commits on both positions.
  assert.equal(crossingSurfaceAt(network, 1000, 1360, 0)?.layer, 'lake-high-bridge');
  assert.equal(crossingSurfaceAt(network, 1000, 1338, 3)?.layer, 'lake-high-bridge');
  // Northbound approach (from z < startZ) does the same.
  assert.equal(crossingSurfaceAt(network, 1000, 640, 0)?.layer, 'lake-high-bridge');
  assert.equal(crossingSurfaceAt(network, 1000, 663, 0.1)?.layer, 'lake-high-bridge');
  const deck = crossingSurfaceAt(network, 1000, 1000, 18);
  assert.equal(deck?.layer, 'lake-high-bridge');
  assert.ok(deck && deck.height > 17 && deck.height < 19);
  assert.equal(crossingSurfaceAt(network, 1000, 1000, 0)?.layer, 'ground');
});

test('road surface falls back to ordinary ground outside elevated crossings', () => {
  const network = makeNetwork();
  assert.deepEqual(
    roadSurfaceOnNetwork(network, 200, -180, 'lake-high-bridge', 0, 0),
    { height: 0, layer: 'ground', onDeck: false }
  );
  const elevated = roadSurfaceOnNetwork(network, 1000, 1000, 'lake-high-bridge', 0, 18);
  assert.equal(elevated.layer, 'lake-high-bridge');
  assert.ok(elevated.height > 17);
});

test('junction at the audited x=64 z=-12 intersection is part of the network', () => {
  const network = makeNetwork();
  assert.ok(network.junctions.some((junction) => junction.x === 64 && junction.z === -12));
  assert.equal(isRoadOnNetwork(network, 64, -12), true);
});
