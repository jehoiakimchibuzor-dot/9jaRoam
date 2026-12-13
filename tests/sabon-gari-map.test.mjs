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
  buildingRoadClearance,
  createSabonGariCity,
  generateSabonGariHouses,
  getSabonGariSpawn,
  ringDistance
} from '../src/game/world/SabonGariCity.ts';
import {
  NigerianBuildingFactory,
  storeysFor
} from '../src/game/world/NigerianBuildingFactory.ts';

// The building factory paints its detail textures on canvases in the browser;
// Node only needs a harmless stub with the 2D calls those painters use.
if (typeof globalThis.document === 'undefined') {
  const gradient = { addColorStop() {} };
  const noop = () => {};
  const context = {
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    fillRect: noop,
    clearRect: noop,
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    fill: noop,
    arc: noop,
    strokeRect: noop,
    fillText: noop,
    measureText: () => ({ width: 0 })
  };
  globalThis.document = {
    createElement: (tag) => (tag === 'canvas'
      ? { width: 0, height: 0, getContext: () => context }
      : {})
  };
}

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
  // Junction repair may split segments where a spur lands mid-road, so the
  // repaired graph can only gain edges over the raw point count.
  assert.ok(network.edges.length >= expectedEdgeCount);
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
  // Houses that cannot be fitted clear of the carriageway are removed, so the
  // playable city has fewer buildings than the raw OSM import.
  assert.ok(city.buildings.length < map.buildings.length);
  assert.ok(city.buildings.length > 2500);
  assert.equal(city.colliders.length, city.buildings.length);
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
  const factoryGroup = city.group.children.find((child) => child.name === 'NigerianBuildings');
  assert.ok(factoryGroup, 'city contains the NigerianBuildingFactory output');
  const detailNames = new Set(factoryGroup.children.map((child) => child.name));
  for (const name of ['windows', 'doors', 'detail-boxes', 'detail-cylinders']) {
    assert.ok(detailNames.has(name), `factory emitted ${name}`);
  }
  const windows = factoryGroup.children.find((child) => child.name === 'windows');
  assert.ok(windows.count > 1000, 'window instances cover the housing stock');
  assert.ok(city.colliders.some((building) => building.maxY >= 16), 'five-storey blocks reach full height');
  const cityMaxWidth = Math.max(...city.buildings.map((building) => building.maxX - building.minX));
  assert.ok(cityMaxWidth >= 8 && cityMaxWidth <= 30, 'generated plots keep human-scale widths');
});

test('no generated house sits on a road', () => {
  const network = createSabonGariRoadNetwork();
  const fitted = generateSabonGariHouses(network);
  assert.ok(fitted.length > 2500);
  assert.ok(fitted.length < map.buildings.length, 'houses on the carriageway are removed');
  for (const building of fitted) {
    assert.ok(
      buildingRoadClearance(building.ring, network) >= 1.29,
      `${building.id} clears the road corridor`
    );
  }
});

test('generated houses keep a clear gap and come in back-to-back pairs', () => {
  const network = createSabonGariRoadNetwork();
  const fitted = generateSabonGariHouses(network);
  const frontRow = fitted.filter((building) => building.frontRow);
  const backRow = fitted.filter((building) => !building.frontRow);
  assert.ok(frontRow.length > 0, 'front row exists');
  assert.equal(backRow.length, frontRow.length, 'every front house has a back-row twin');
  const byId = new Map(fitted.map((building) => [building.id, building]));
  for (const front of frontRow) {
    const back = byId.get(front.id.replace(/:front$/, ':back'));
    assert.ok(back, `${front.id} has a corresponding back house`);
    const dot = front.facing.x * back.facing.x + front.facing.z * back.facing.z;
    assert.ok(dot <= -0.99, `${front.id} pair faces opposite directions`);
  }
  for (const building of fitted) {
    const length = Math.hypot(building.facing.x, building.facing.z);
    assert.ok(Math.abs(length - 1) < 0.01, `${building.id} facing is a unit direction`);
  }
  const bounds = fitted.map((building) => ({
    minX: Math.min(...building.ring.map((point) => point.x)),
    maxX: Math.max(...building.ring.map((point) => point.x)),
    minZ: Math.min(...building.ring.map((point) => point.z)),
    maxZ: Math.max(...building.ring.map((point) => point.z))
  }));
  let checked = 0;
  for (let i = 0; i < fitted.length; i += 1) {
    for (let j = i + 1; j < fitted.length; j += 1) {
      const dx = Math.max(bounds[i].minX - bounds[j].maxX, bounds[j].minX - bounds[i].maxX, 0);
      const dz = Math.max(bounds[i].minZ - bounds[j].maxZ, bounds[j].minZ - bounds[i].maxZ, 0);
      if (dx * dx + dz * dz >= 1.44) continue; // bounding boxes alone guarantee the gap
      checked += 1;
      assert.ok(
        ringDistance(fitted[i].ring, fitted[j].ring) >= 1.19,
        `${fitted[i].id} and ${fitted[j].id} keep a clear gap`
      );
    }
  }
  assert.ok(checked > 0, 'neighbour pairs were actually checked');
});

test('NigerianBuildingFactory is deterministic by building id', () => {
  assert.equal(storeysFor('building-42', 120), storeysFor('building-42', 120));
  for (const area of [10, 60, 120, 200, 400]) {
    const storeys = storeysFor('building-42', area);
    assert.ok(storeys >= 1 && storeys <= 5);
  }
  const ring = [
    { x: 0, z: 0 }, { x: 10, z: 0 }, { x: 10, z: 8 }, { x: 0, z: 8 }
  ];
  const first = new NigerianBuildingFactory().add({ id: 'test-1', ring });
  const second = new NigerianBuildingFactory().add({ id: 'test-1', ring });
  assert.ok(first);
  assert.deepEqual(first, second);
  assert.ok(first.height >= 9.66, 'minimum two-storey height includes the parapet');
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
  assert.equal(result.roads[0].halfWidth, 8.5);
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
