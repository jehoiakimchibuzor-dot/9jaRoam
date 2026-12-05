import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  createSabonGariDataset,
  SABON_GARI_BOUNDS
} from '../scripts/import-sabon-gari-osm.mjs';
import {
  createSabonGariRoadNetwork,
  projectSabonGariCoordinate
} from '../src/game/world/SabonGariMap.ts';
import {
  createSabonGariCity,
  getSabonGariSpawn
} from '../src/game/world/SabonGariCity.ts';

const sourcePath = new URL('../src/game/world/data/sabon-gari.json', import.meta.url);
const map = JSON.parse(await readFile(sourcePath, 'utf8'));

test('Sabon Gari origin projects to the game-world origin', () => {
  const [x, z] = projectSabonGariCoordinate(12.0239829, 8.5363982);
  assert.ok(Math.abs(x) < 1e-8);
  assert.ok(Math.abs(z) < 1e-8);
});

test('imported Sabon Gari streets produce the canonical driveable road graph', () => {
  const network = createSabonGariRoadNetwork();
  const expectedEdgeCount = map.roads.reduce((count, road) => count + road.points.length - 1, 0);
  assert.equal(network.edges.length, expectedEdgeCount);
  assert.ok(network.nodes.length > network.edges.length / 2);
  assert.ok(network.junctions.length > 0);
  assert.ok(network.edges.some((edge) => edge.kind === 'avenue'));
  assert.ok(network.edges.some((edge) => edge.kind === 'cross-street'));
  assert.ok(network.edges.every((edge) => edge.layer === 'ground' && edge.halfWidth > 0));
});

test('playable Sabon Gari city uses real roads, footprints, bounds and starter bays', () => {
  const city = createSabonGariCity();
  const spawn = getSabonGariSpawn();
  assert.equal(city.worldType, 'sabon-gari');
  assert.equal(city.isRoad(spawn.x, spawn.z), true);
  assert.equal(city.roadSurfaceAt(spawn.x, spawn.z, 'z', 'ground').height, 0.08);
  assert.equal(city.parkingSpaces.length, 7);
  assert.equal(city.buildings.length, map.buildings.length);
  assert.equal(city.colliders.length, map.buildings.length);
  assert.equal(city.districtAt(0, 0), 'SABON GARI');
  for (const space of city.parkingSpaces) {
    assert.ok(space.x >= city.worldMinX && space.x <= city.worldMaxX);
    assert.ok(space.z >= city.worldMinZ && space.z <= city.worldMaxZ);
  }
});

test('Sabon Gari dataset includes clipped roads, building footprints and attribution', () => {
  assert.equal(map.source, 'OpenStreetMap');
  assert.equal(map.license, 'ODbL-1.0');
  assert.equal(map.attribution, '© OpenStreetMap contributors');
  assert.ok(map.roads.length >= 20);
  assert.ok(map.buildings.length >= 100);
  assert.ok(map.roads.some((road) => road.name === 'Zungeru Road'));
  assert.ok(map.roads.some((road) => road.name === 'Onitsha Road'));
  for (const point of map.roads.flatMap((road) => road.points)
    .concat(map.buildings.flatMap((building) => building.points))) {
    assert.ok(point[0] >= map.bounds.minX - 0.02);
    assert.ok(point[0] <= map.bounds.maxX + 0.02);
    assert.ok(point[1] >= map.bounds.minZ - 0.02);
    assert.ok(point[1] <= map.bounds.maxZ + 0.02);
  }
});

test('OSM converter retains only game geometry and clips long roads to the tile', () => {
  const xml = `<osm>
    <node id="1" lat="12.019" lon="8.527"/>
    <node id="2" lat="12.024" lon="8.533"/>
    <node id="3" lat="12.030" lon="8.539"/>
    <node id="4" lat="12.031" lon="8.540"/>
    <way id="10"><nd ref="1"/><nd ref="2"/><nd ref="3"/><nd ref="4"/>
      <tag k="highway" v="residential"/><tag k="name" v="Test &amp; Road"/>
      <tag k="user" v="must not be copied"/>
    </way>
  </osm>`;
  const result = createSabonGariDataset(xml);
  assert.equal(result.roads.length, 1);
  assert.equal(result.roads[0].name, 'Test & Road');
  assert.equal('user' in result.roads[0], false);
  for (const [x, z] of result.roads[0].points) {
    assert.ok(x >= result.bounds.minX - 0.02 && x <= result.bounds.maxX + 0.02);
    assert.ok(z >= result.bounds.minZ - 0.02 && z <= result.bounds.maxZ + 0.02);
  }
});

test('import boundary is the Sabon Gari tile containing the confirmed anchor', () => {
  assert.deepEqual(SABON_GARI_BOUNDS, {
    minLon: 8.527, minLat: 12.019, maxLon: 8.539, maxLat: 12.030
  });
});
