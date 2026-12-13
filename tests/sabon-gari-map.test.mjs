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
const RENDERED_BUILDING_KINDS = new Set([
  'apartments',
  'bungalow',
  'cabin',
  'detached',
  'farmhouse',
  'house',
  'houseboat',
  'residential',
  'semidetached_house',
  'static_caravan',
  'terrace',
  'yes'
]);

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

test('Sabon Gari roads are broad, with major routes wider than residential streets', () => {
  const widthFor = (highway) => {
    const roads = map.roads.filter((road) => road.highway === highway);
    assert.ok(roads.length > 0, `expected mapped ${highway} roads`);
    return Math.min(...roads.map((road) => road.halfWidth * 2));
  };
  assert.ok(widthFor('service') >= 9);
  assert.ok(widthFor('residential') >= 11);
  assert.ok(widthFor('secondary') >= 17);
  assert.ok(widthFor('tertiary') >= 14);
  assert.ok(widthFor('secondary') > widthFor('tertiary'));
  assert.ok(widthFor('tertiary') > widthFor('residential'));
  assert.ok(widthFor('residential') > widthFor('service'));
});

test('every mapped junction gets a broad road surface', () => {
  const city = createSabonGariCity();
  const network = createSabonGariRoadNetwork();
  const junctionMesh = city.group.children.find((child) => child.name === 'Sabon Gari road junctions');
  assert.ok(junctionMesh);
  const positions = junctionMesh.geometry.getAttribute('position');

  for (const junction of network.junctions) {
    const radius = Math.max(
      4.5,
      ...junction.edgeIds.map((id) =>
        (network.edges.find((edge) => edge.id === id)?.halfWidth ?? 0) * 1.25
      )
    );
    let boundaryVertices = 0;
    for (let index = 0; index < positions.count; index += 1) {
      const distance = Math.hypot(
        positions.getX(index) - junction.x,
        positions.getZ(index) - junction.z
      );
      if (Math.abs(distance - radius) < 0.02) boundaryVertices += 1;
    }
    assert.ok(boundaryVertices >= 12, `junction at ${junction.x},${junction.z} has a full-size surface`);
  }
});

test('Sabon Gari includes detailed homes and Nigerian-style multi-storey blocks', () => {
  const city = createSabonGariCity();
  const names = new Set(city.group.children.map((child) => child.name));
  assert.ok(names.has('Sabon Gari building shells'));
  assert.ok(names.has('Sabon Gari flat roofs'));
  assert.ok(names.has('Sabon Gari roof parapets'));
  assert.ok(names.has('Sabon Gari storey bands'));
  assert.ok(names.has('Sabon Gari balcony slabs'));
  assert.ok(names.has('Sabon Gari balcony rails'));
  assert.ok(names.has('Sabon Gari doors'));
  assert.ok(names.has('Sabon Gari windows'));
  assert.ok(names.has('Sabon Gari rooftop water tanks'));
  assert.ok(city.colliders.some((building) => building.maxY >= 12.7));
  const mapMaxWidth = Math.max(...map.buildings.map((building) => {
    const xs = building.points.map(([x]) => x);
    return Math.max(...xs) - Math.min(...xs);
  }));
  const cityMaxWidth = Math.max(...city.buildings.map((building) => building.maxX - building.minX));
  assert.ok(cityMaxWidth >= mapMaxWidth * 1.39);
});

test('Sabon Gari dataset includes clipped roads, building footprints and attribution', () => {
  assert.equal(map.source, 'OpenStreetMap');
  assert.equal(map.license, 'ODbL-1.0');
  assert.equal(map.attribution, '© OpenStreetMap contributors');
  assert.ok(map.roads.length >= 20);
  assert.ok(map.buildings.length >= 100);
  assert.ok(map.buildings.every((building) => RENDERED_BUILDING_KINDS.has(building.kind)));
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
    <way id="20"><nd ref="1"/><nd ref="2"/><nd ref="3"/><nd ref="1"/>
      <tag k="building" v="yes"/>
    </way>
    <way id="21"><nd ref="1"/><nd ref="2"/><nd ref="3"/><nd ref="1"/>
      <tag k="building" v="church"/>
    </way>
    <way id="22"><nd ref="1"/><nd ref="2"/><nd ref="3"/><nd ref="1"/>
      <tag k="building" v="house"/>
    </way>
  </osm>`;
  const result = createSabonGariDataset(xml);
  assert.equal(result.roads.length, 1);
  assert.equal(result.roads[0].name, 'Test & Road');
  assert.equal(result.roads[0].halfWidth, 5.5);
  assert.equal('user' in result.roads[0], false);
  assert.deepEqual(result.buildings.map((building) => building.kind), ['yes', 'house']);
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
