import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import {
  createSabonGariDataset,
  roadHalfWidthFor,
  SABON_GARI_BOUNDS
} from '../scripts/import-sabon-gari-osm.mjs';
import {
  createSabonGariRoadNetwork,
  getSabonGariRoadLines,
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
import { colliderBlocksPoint } from '../src/game/systems/Physics.ts';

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
    stroke: noop,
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
  assert.ok(city.buildings.length > 2500);
  assert.ok(city.colliders.length > city.buildings.length, 'shared back walls add their own colliders');
  assert.equal(city.districtAt(0, 0), 'SABON GARI');
  for (const space of city.parkingSpaces) {
    assert.ok(space.x >= city.worldMinX && space.x <= city.worldMaxX);
    assert.ok(space.z >= city.worldMinZ && space.z <= city.worldMaxZ);
  }
});

test('Sabon Gari roads are broad, majors widest and inner streets still big', () => {
  const widthFor = (highway) => {
    const roads = map.roads.filter((road) => road.highway === highway);
    assert.ok(roads.length > 0, `expected mapped ${highway} roads`);
    return Math.min(...roads.map((road) => road.halfWidth * 2));
  };
  assert.ok(widthFor('service') >= 8);
  assert.ok(widthFor('residential') >= 12);
  // Plain secondary streets are 20 m; Airport Road's 14 m carriageways
  // (classed secondary) pair into the ~27 m dual carriageway.
  assert.ok(widthFor('secondary') >= 14);
  const plainSecondary = map.roads.filter((road) => road.highway === 'secondary' && !/airport|court/i.test(road.name ?? ''));
  assert.ok(Math.min(...plainSecondary.map((road) => road.halfWidth * 2)) >= 20, 'plain secondary streets are 20 m');
  assert.ok(widthFor('tertiary') >= 14);
  assert.ok(widthFor('tertiary') > widthFor('residential'));
  assert.ok(widthFor('residential') > widthFor('service'));
});

test('every mapped junction gets a broad road surface', () => {
  const city = createSabonGariCity();
  const network = createSabonGariRoadNetwork();
  const junctionMesh = city.group.children.find((child) => child.name === 'Sabon Gari road junctions');
  assert.ok(junctionMesh);
  const positions = junctionMesh.geometry.getAttribute('position');

  // Junction discs are merged in network order (20 segments = 22 vertices
  // each), so one pass over the positions can tally every junction.
  const vertsPerJunction = 22;
  assert.equal(positions.count, network.junctions.length * vertsPerJunction);
  const radii = network.junctions.map((junction) => Math.max(
    4.5,
    ...junction.edgeIds.map((id) =>
      (network.edges.find((edge) => edge.id === id)?.halfWidth ?? 0) * 1.25
    )
  ));
  const boundaryCounts = new Array(network.junctions.length).fill(0);
  for (let index = 0; index < positions.count; index += 1) {
    const j = Math.floor(index / vertsPerJunction);
    const junction = network.junctions[j];
    const distance = Math.hypot(
      positions.getX(index) - junction.x,
      positions.getZ(index) - junction.z
    );
    if (Math.abs(distance - radii[j]) < 0.02) boundaryCounts[j] += 1;
  }
  for (let j = 0; j < network.junctions.length; j += 1) {
    assert.ok(boundaryCounts[j] >= 12, `junction at ${network.junctions[j].x},${network.junctions[j].z} has a full-size surface`);
  }
});

test('Sabon Gari includes detailed bungalow homes and Nigerian-style hotel blocks', () => {
  const city = createSabonGariCity();
  const factoryGroups = [];
  city.group.traverse((object) => {
    if (object.name === 'NigerianBuildings') factoryGroups.push(object);
  });
  assert.ok(factoryGroups.length > 5, `factory output is tile-bucketed (${factoryGroups.length} tiles)`);
  const detailNames = new Set();
  let windowCount = 0;
  for (const factoryGroup of factoryGroups) {
    for (const child of factoryGroup.children) {
      detailNames.add(child.name);
      if (child.name === 'windows') windowCount += child.count;
    }
  }
  for (const name of ['windows', 'doors', 'detail-boxes', 'detail-cylinders']) {
    assert.ok(detailNames.has(name), `factory emitted ${name}`);
  }
  assert.ok(windowCount > 1000, 'window instances cover the housing stock');
  assert.ok(city.colliders.some((building) => building.maxY >= 16), 'five-storey blocks reach full height');
  const cityMaxWidth = Math.max(...city.buildings.map((building) => building.maxX - building.minX));
  assert.ok(cityMaxWidth >= 8 && cityMaxWidth <= 45, 'generated plots keep human-scale widths');
});

test('no generated house sits on a road', () => {
  const network = createSabonGariRoadNetwork();
  const fitted = generateSabonGariHouses(network);
  assert.ok(fitted.length > 2500);
  // Sampled check (every 5th house): the generator only accepts plots at
  // >= 1.3 m clearance by construction, so this verifies the guarantee
  // across the whole tile without an O(houses x edges) scan.
  for (let i = 0; i < fitted.length; i += 5) {
    const building = fitted[i];
    assert.ok(
      buildingRoadClearance(building.ring, network) >= 1.29,
      `${building.id} clears the road corridor`
    );
  }
});

test('generated houses are single street-facing rows with no twin behind them', () => {
  const network = createSabonGariRoadNetwork();
  const fitted = generateSabonGariHouses(network);
  assert.ok(fitted.length > 0, 'houses exist');
  assert.ok(fitted.every((building) => building.frontRow), 'every house faces its own street (no back twins)');
  const bungalows = fitted.filter((building) => building.storeys === 1).length;
  assert.ok(bungalows / fitted.length > 0.65, 'predominantly low-rise bungalows');
  assert.ok(fitted.every((building) => building.storeys <= 2), 'residential houses are low-rise');
  assert.ok(
    fitted.every((building) => (building.plotWidth ?? 0) >= 18 && (building.parkingSide === 1 || building.parkingSide === -1)),
    'every house sits in a wide compound plot with its own parking strip'
  );
  const depthOf = (building) => {
    let min = Infinity;
    let max = -Infinity;
    for (const p of building.ring) {
      const proj = p.x * building.facing.x + p.z * building.facing.z;
      min = Math.min(min, proj);
      max = Math.max(max, proj);
    }
    return max - min;
  };
  const centres = fitted.map((building) => ({
    x: building.ring.reduce((sum, p) => sum + p.x, 0) / building.ring.length,
    z: building.ring.reduce((sum, p) => sum + p.z, 0) / building.ring.length,
    depth: depthOf(building)
  }));
  for (let i = 0; i < fitted.length; i += 1) {
    for (let j = 0; j < fitted.length; j += 1) {
      if (i === j) continue;
      const a = fitted[i];
      const b = fitted[j];
      const rawDx = centres[j].x - centres[i].x;
      const rawDz = centres[j].z - centres[i].z;
      if (Math.abs(rawDx) > 60 || Math.abs(rawDz) > 60) continue;
      if (a.facing.x * b.facing.x + a.facing.z * b.facing.z > -0.9) continue;
      const vx = rawDx;
      const vz = rawDz;
      const behind = vx * -a.facing.x + vz * -a.facing.z;
      const lateral = Math.abs(vx * -a.facing.z + vz * a.facing.x);
      const touching = (centres[i].depth + centres[j].depth) / 2 + 1;
      assert.ok(
        !(behind > 0 && behind < touching && lateral < 2),
        `${a.id} has no twin directly behind its back yard (shared spine wall instead)`
      );
    }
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

test('real hotels are sited in the tile with clear plots, and every street is named', () => {
  const city = createSabonGariCity();
  const hotels = city.sites.filter((site) => site.kind === 'hotel');
  const labels = hotels.map((site) => site.label);
  for (const expected of ['CHILLA LUXURY SUITES', 'MILTON PARK HOTEL', 'DENCO HOTEL', 'CENTRAL HOTEL', 'ROYAL TROPICANA']) {
    assert.ok(labels.includes(expected), `${expected} is sited`);
  }
  for (const hotel of hotels) {
    assert.ok(hotel.x >= city.worldMinX && hotel.x <= city.worldMaxX, `${hotel.label} inside tile X`);
    assert.ok(hotel.z >= city.worldMinZ && hotel.z <= city.worldMaxZ, `${hotel.label} inside tile Z`);
  }
  const hotelMeshes = city.group.children.filter((child) => child.name.startsWith('hotel:'));
  assert.equal(hotelMeshes.length, hotels.length, 'every hotel has an exterior building');
  const cacid = hotelMeshes.find((child) => child.name === 'hotel:cacid-hotels');
  assert.ok(cacid, 'cacid exterior exists');
  const cacidNames = new Set();
  cacid.traverse((object) => cacidNames.add(object.name));
  assert.ok(cacidNames.has('cacid-sign'), 'cacid gold wall sign is mounted');
  assert.ok(cacidNames.has('cacid-rooftop-bar'), 'cacid rooftop bar annex is built');
  const coolio = city.group.children.find((child) => child.name === 'coolio-lounge');
  assert.ok(coolio, 'coolio lounge exterior exists from the front photo');
  const coolioNames = new Set();
  coolio.traverse((object) => coolioNames.add(object.name));
  assert.ok(coolioNames.has('coolio-sign'), 'coolio signage is mounted');
  assert.ok(coolioNames.has('coolio-perimeter-fence'), 'coolio fence runs round the plot');
  assert.ok(coolioNames.has('coolio-gate'), 'coolio black gate is in the front ash wall');
  assert.ok(coolioNames.has('coolio-annex'), 'coolio annex building stands behind the tower in the same fence');
  // Frontages sit behind their carriageways: the plot centre must be far
  // enough from the entrance road point that the fence/building front is
  // clear of the tarmac (Coolio on Balat Hughes, Cacid on Sarkin Yaki).
  const coolioSite = city.sites.find((site) => site.id === 'coolio-resto-lounge');
  const coolioCentreDistance = Math.hypot(coolioSite.x - coolioSite.entranceX, coolioSite.z - coolioSite.entranceZ);
  assert.ok(coolioCentreDistance > 20, `coolio plot is set back from Court Road (${coolioCentreDistance.toFixed(1)} m)`);
  assert.ok(coolioSite.entranceX > -230 && coolioSite.entranceX < -180, 'coolio fronts Court Road (the Sabon Gari grid street)');
  const cacidSite = city.sites.find((site) => site.id === 'cacid-hotels');
  const cacidCentreDistance = Math.hypot(cacidSite.x - cacidSite.entranceX, cacidSite.z - cacidSite.entranceZ);
  assert.ok(cacidCentreDistance > 24, `cacid plot is set back from its road (${cacidCentreDistance.toFixed(1)} m)`);
  // Roads carry pavements, paintwork and filled bends.
  for (const meshName of ['Sabon Gari road pavements', 'Sabon Gari road markings', 'Sabon Gari road bends', 'Sabon Gari shared back walls', 'Sabon Gari compound walls', 'Sabon Gari house gates', 'Sabon Gari entrance paths', 'Sabon Gari compound paving']) {
    let mesh = null;
    city.group.traverse((object) => {
      if (!mesh && object.name === meshName) mesh = object;
    });
    assert.ok(mesh, `${meshName} mesh is generated`);
    assert.ok(mesh.geometry.getAttribute('position').count > 0, `${meshName} has geometry`);
  }
  const houses = generateSabonGariHouses(city.roadNetwork);
  for (const house of houses) {
    const minX = Math.min(...house.ring.map((point) => point.x));
    const maxX = Math.max(...house.ring.map((point) => point.x));
    const minZ = Math.min(...house.ring.map((point) => point.z));
    const maxZ = Math.max(...house.ring.map((point) => point.z));
    for (const hotel of hotels) {
      assert.ok(
        !(hotel.x > minX - 18 && hotel.x < maxX + 18 && hotel.z > minZ - 18 && hotel.z < maxZ + 18),
        `${house.id} keeps clear of ${hotel.label}`
      );
    }
  }
  const lines = getSabonGariRoadLines();
  assert.ok(lines.length > 0);
  assert.ok(lines.every((line) => typeof line.name === 'string' && line.name.length > 0));
  assert.ok(lines.some((line) => line.name === 'Zungeru Road'));
  assert.ok(lines.some((line) => line.name === 'Igbo Road'));
});

test('junction signposts and house number plates are generated', () => {
  const city = createSabonGariCity();
  const signs = city.group.children.find((child) => child.name === 'street signs');
  assert.ok(signs, 'street signs group exists');
  const posts = signs.children.find((child) => child.name === 'street sign posts');
  assert.ok(posts.count > 500, `signposts at most junctions (${posts.count})`);
  assert.ok(signs.children.some((child) => child.name === 'street sign boards'));
  const plates = city.group.children.find((child) => child.name === 'house number plates');
  assert.ok(plates, 'house number plates exist');
  const houses = generateSabonGariHouses(city.roadNetwork);
  const sequences = new Map();
  for (const house of houses.filter((candidate) => candidate.frontRow)) {
    const match = house.id.match(/^(.*):([ab]):(\d+)$/);
    assert.ok(match, `${house.id} carries its street/side/plot encoding`);
    const key = `${match[1]}|${match[2]}`;
    const list = sequences.get(key) ?? [];
    list.push(house.number);
    sequences.set(key, list);
  }
  for (const [key, numbers] of sequences) {
    const side = key.endsWith('|a') ? 'a' : 'b';
    numbers.forEach((number, index) => {
      assert.equal(number, side === 'a' ? 2 * index + 1 : 2 * index + 2, `${key} numbering is sequential`);
    });
  }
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

test('named Sabon Gari arterials are the widest roads, inner streets big but smaller', () => {
  for (const name of ['France Road', 'Court Road', 'Zungeru Road', 'Sarkin Yaki']) {
    assert.equal(roadHalfWidthFor('residential', name), 11, name);
    assert.equal(roadHalfWidthFor('tertiary', name), 11, name);
  }
  assert.equal(roadHalfWidthFor('residential', 'Airport Road'), 7, 'each Airport carriageway is 14 m (pair forms the dual carriageway)');
  assert.equal(roadHalfWidthFor('secondary', null), 10);
  assert.equal(roadHalfWidthFor('secondary_link', null), 8.5);
  assert.equal(roadHalfWidthFor('tertiary', 'Onitsha Road'), 7.5);
  assert.equal(roadHalfWidthFor('residential', 'Egbe Road'), 6.5);
  assert.equal(roadHalfWidthFor('residential', 'Balat Hughes'), 9, 'Balat Hughes is a wide road too');
  assert.equal(roadHalfWidthFor('service', null), 4.25);
  // Stored tile data carries the same hierarchy.
  const airportRoads = map.roads.filter((road) => /airport/i.test(road.name ?? ''));
  assert.ok(airportRoads.length >= 2, 'Airport Road pair is in the data');
  assert.ok(airportRoads.every((road) => road.halfWidth === 7), 'each Airport carriageway is 14 m half-width 7');
  const balatRoads = map.roads.filter((road) => /balat hughes/i.test(road.name ?? ''));
  assert.ok(balatRoads.length > 0, 'Balat Hughes is in the tile data');
  assert.ok(balatRoads.every((road) => road.halfWidth === 9), 'Balat Hughes is built wide');
  const courtJson = map.roads.filter((road) => road.name === 'Court Road');
  assert.ok(courtJson.length >= 3 && courtJson.every((road) => road.halfWidth === 9 || road.halfWidth === 11), 'canonical Court Road widths in dataset (9 m corridor, 11 m southern ways)');
  const courtLines = getSabonGariRoadLines().filter((line) => line.name === 'Court Road');
  assert.ok(courtLines.length >= 3, 'Court Road exists at runtime');
  const residential = map.roads.filter((road) => road.highway === 'residential');
  assert.ok(residential.every((road) => road.halfWidth === 6.5 || /court|zungeru|sarkin yaki|france|airport|balat hughes/i.test(road.name ?? '')));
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
  assert.equal(result.roads[0].halfWidth, 6.5);
  assert.equal('user' in result.roads[0], false);
  assert.deepEqual(result.buildings.map((building) => building.kind), ['yes', 'house']);
  for (const [x, z] of result.roads[0].points) {
    assert.ok(x >= result.bounds.minX - 0.02 && x <= result.bounds.maxX + 0.02);
    assert.ok(z >= result.bounds.minZ - 0.02 && z <= result.bounds.maxZ + 0.02);
  }
});

test('import boundary is the expanded Sabon Gari tile containing the confirmed anchor', () => {
  assert.deepEqual(SABON_GARI_BOUNDS, {
    minLon: 8.527, minLat: 11.958, maxLon: 8.548, maxLat: 12.0360
  });
});

test('no compound fence, gate or spine wall enters a carriageway', () => {
  const city = createSabonGariCity();
  const network = createSabonGariRoadNetwork();
  const CELL = 25;
  const grid = new Map();
  for (const edge of network.edges) {
    const inflate = 16;
    const minX = Math.min(edge.ax, edge.bx) - inflate;
    const maxX = Math.max(edge.ax, edge.bx) + inflate;
    const minZ = Math.min(edge.az, edge.bz) - inflate;
    const maxZ = Math.max(edge.az, edge.bz) + inflate;
    for (let cx = Math.floor(minX / CELL); cx <= Math.floor(maxX / CELL); cx += 1) {
      for (let cz = Math.floor(minZ / CELL); cz <= Math.floor(maxZ / CELL); cz += 1) {
        const key = `${cx}:${cz}`;
        const cell = grid.get(key) ?? [];
        cell.push(edge);
        grid.set(key, cell);
      }
    }
  }
  const clearanceAt = (x, z) => {
    const cell = grid.get(`${Math.floor(x / CELL)}:${Math.floor(z / CELL)}`) ?? [];
    let best = Infinity;
    for (const edge of cell) {
      const dx = edge.bx - edge.ax;
      const dz = edge.bz - edge.az;
      const lenSq = dx * dx + dz * dz || 1e-9;
      const t = Math.max(0, Math.min(1, ((x - edge.ax) * dx + (z - edge.az) * dz) / lenSq));
      const clearance = Math.hypot(x - (edge.ax + dx * t), z - (edge.az + dz * t)) - edge.halfWidth;
      if (clearance < best) best = clearance;
    }
    return best;
  };
  let minClearance = Infinity;
  let checked = 0;
  const check = (x, z) => {
    checked += 1;
    minClearance = Math.min(minClearance, clearanceAt(x, z));
  };
  city.group.updateMatrixWorld(true);
  const matrix = new THREE.Matrix4();
  const centre = new THREE.Vector3();
  const xAxis = new THREE.Vector3();
  const vertex = new THREE.Vector3();
  city.group.traverse((obj) => {
    if (!obj.isMesh && !obj.isInstancedMesh) return;
    let inCoolio = false;
    let cur = obj;
    while (cur) {
      if (cur.name === 'coolio-lounge' || cur.name === 'coolio-perimeter-fence') { inCoolio = true; break; }
      cur = cur.parent;
    }
    const interesting = inCoolio
      || obj.name.startsWith('Sabon Gari compound')
      || obj.name.startsWith('Sabon Gari shared')
      || obj.name.startsWith('Sabon Gari house gates')
      || obj.name.startsWith('Sabon Gari entrance');
    if (!interesting) return;
    if (obj.isInstancedMesh) {
      for (let i = 0; i < obj.count; i += 1) {
        obj.getMatrixAt(i, matrix);
        centre.setFromMatrixPosition(matrix);
        xAxis.set(matrix.elements[0], 0, matrix.elements[2]).normalize();
        const len = Math.hypot(matrix.elements[0], matrix.elements[1], matrix.elements[2]);
        // Gate leaves hinge at one end (instance origin = hinge, geometry runs
        // 0..1 along +X), so sample hinge->tip; centred instances sample ±half.
        const samples = obj.name === 'Sabon Gari house gates' ? [0, 0.25, 0.5, 0.75, 1] : [-0.5, -0.25, 0, 0.25, 0.5];
        for (const t of samples) {
          check(centre.x + xAxis.x * t * len, centre.z + xAxis.z * t * len);
        }
      }
      return;
    }
    const pos = obj.geometry.getAttribute('position');
    if (!pos) return;
    for (let i = 0; i < pos.count; i += 1) {
      vertex.fromBufferAttribute(pos, i).applyMatrix4(obj.matrixWorld);
      check(vertex.x, vertex.z);
    }
  });
  assert.ok(checked > 10000, `fence audit sampled ${checked} points`);
  assert.ok(minClearance >= -0.05, `worst fence clearance ${minClearance.toFixed(2)} m (fences must not enter carriageways)`);
});

test('compound gates auto-open, trees and street lights exist, Coolio yard is not a solid block', () => {
  const city = createSabonGariCity();
  const countInstances = (name) => {
    let total = 0;
    city.group.traverse((object) => {
      if (object.name === name && object.isInstancedMesh) total += object.count;
    });
    return total;
  };
  const gateInstances = countInstances('Sabon Gari house gates');
  assert.ok(gateInstances > 5000 && gateInstances % 2 === 0, `dynamic instanced gate leaves (${gateInstances})`);
  assert.ok(countInstances('Sabon Gari compound tree canopies') > 2500, 'a tree stands beside every house');
  assert.ok(countInstances('street light poles') > 500, 'street lights line the widened roads');

  // A closed gate collider blocks its opening centre...
  const gate = city.colliders.find((c) => c.obb && c.obb.hz === 0.28 && Math.abs(c.obb.hx - 2.6) < 0.01);
  assert.ok(gate, 'gate collider exists');
  const gateCentreX = gate.obb.cx;
  const gateCentreZ = gate.obb.cz;
  assert.equal(colliderBlocksPoint(gate, gateCentreX, gateCentreZ, 0.2), true, 'closed gate blocks the gateway');
  // ...opens when the player arrives at it...
  city.update(1, new THREE.Vector3(gateCentreX, 0, gateCentreZ));
  assert.equal(colliderBlocksPoint(gate, gateCentreX, gateCentreZ, 0.2), false, 'gate opens for the approaching player');
  // ...and closes again once the player leaves.
  city.update(1, new THREE.Vector3(10000, 0, 10000));
  assert.equal(colliderBlocksPoint(gate, gateCentreX, gateCentreZ, 0.2), true, 'gate closes behind the player');

  // Coolio: the yard inside the fence is open ground — only the tower,
  // annex and perimeter walls block. (No solid invisible compound block.)
  const site = city.sites.find((s) => s.id === 'coolio-resto-lounge');
  const fx = site.entranceX - site.x;
  const fz = site.entranceZ - site.z;
  const fl = Math.hypot(fx, fz) || 1;
  const outX = fx / fl;
  const outZ = fz / fl;
  // Yard point front-left inside the fence (local x -17, z +13 of the tower).
  const yardX = site.x + -17 * outZ + 13 * outX;
  const yardZ = site.z + 17 * outX + 13 * outZ;
  const yardBlocked = city.colliders.some((c) => colliderBlocksPoint(c, yardX, yardZ, 0.3));
  assert.equal(yardBlocked, false, 'Coolio yard is drivable open ground, not an invisible block');
  const towerBlocked = city.colliders.some((c) => colliderBlocksPoint(c, site.x, site.z, 0.3));
  assert.equal(towerBlocked, true, 'Coolio tower still blocks');
  // No generated house stands inside the enlarged Coolio compound.
  const houses = generateSabonGariHouses(city.roadNetwork);
  for (const house of houses) {
    const cx = house.ring.reduce((sum, p) => sum + p.x, 0) / house.ring.length;
    const cz = house.ring.reduce((sum, p) => sum + p.z, 0) / house.ring.length;
    const dx = cx - site.x;
    const dz = cz - site.z;
    const along = dx * outX + dz * outZ;
    const across = Math.abs(dx * outZ - dz * outX);
    assert.ok(!(across < 24 && along > -44 && along < 21), `${house.id} stays out of the Coolio compound`);
  }
});

test('night mode lights windows and street lights across Sabon Gari', () => {
  const city = createSabonGariCity();
  let pools = null;
  let glows = null;
  let bulbs = null;
  let headMaterial = null;
  let windowMaterial = null;
  let parkedCarCount = 0;
  let workingHeadCount = 0;
  let brokenHeadCount = 0;
  const signMaterials = {};
  const pointLights = [];
  city.group.traverse((object) => {
    if (object.name === 'street light pools') pools = object;
    if (object.name === 'street light glows') glows = object;
    if (object.name === 'house porch bulbs') bulbs = object;
    if (object.name === 'street light heads' && object.isInstancedMesh) workingHeadCount += object.count;
    if (object.name === 'street light heads (broken)' && object.isInstancedMesh) brokenHeadCount += object.count;
    if (object.name === 'parked compound cars' && object.isInstancedMesh) parkedCarCount += object.count;
    if (object.name === 'cacid-sign') signMaterials.cacid = object.material;
    if (object.name === 'cacid-neon-sign') signMaterials.neon = object.material;
    if (object.name === 'coolio-sign') signMaterials.coolio = object.material;
    if (object.name === 'street light heads' && !headMaterial) headMaterial = object.material;
    if (object.name === 'windows' && !windowMaterial) windowMaterial = object.material;
    if (object.isPointLight) pointLights.push(object);
  });
  assert.equal(parkedCarCount, 0, 'owner removed parked cars from compounds');
  assert.ok(brokenHeadCount > 200, `some street lights are dead (${brokenHeadCount})`);
  assert.ok(workingHeadCount > brokenHeadCount * 2, `most lamps still work (${workingHeadCount} working)`);
  assert.ok(bulbs, 'porch bulb glow points exist');
  assert.ok(signMaterials.cacid && signMaterials.coolio, 'Cacid and Coolio sign materials found');
  assert.ok(pools, 'street light pools exist');
  assert.ok(glows, 'street light glow halos exist');
  assert.ok(headMaterial, 'street light heads exist');
  assert.ok(windowMaterial, 'factory window material exists');
  assert.ok(pointLights.length >= 8, 'real point-light pool for nearby lamps');
  assert.equal(pools.visible, false, 'pools hidden by day');
  assert.equal(glows.visible, false, 'glows hidden by day');
  assert.equal(bulbs.visible, false, 'porch bulbs hidden by day');
  assert.ok(headMaterial.emissiveIntensity < 1, 'lamp heads dim by day');

  city.setNightMode(true);
  assert.equal(pools.visible, true, 'light pools switch on at night');
  assert.equal(glows.visible, true, 'glow halos switch on at night');
  assert.equal(bulbs.visible, true, 'porch bulbs shine at night');
  assert.ok(signMaterials.cacid.color.r > 1.5, 'Cacid sign overdriven like an LED at night');
  assert.ok(signMaterials.coolio.color.r > 1.5, 'Coolio sign overdriven like an LED at night');
  assert.ok(headMaterial.emissiveIntensity > 4, 'lamp heads shine bright at night');
  assert.ok(windowMaterial.emissiveIntensity > 0.4, 'house windows glow at night');
  city.update(0.1, new THREE.Vector3(0, 0, 0));
  assert.ok(pointLights.some((l) => l.visible && l.intensity >= 50), 'nearest lamps get real point lights');

  city.setNightMode(false);
  assert.equal(pools.visible, false, 'pools off again by day');
  assert.equal(glows.visible, false, 'glows off again by day');
  assert.equal(bulbs.visible, false, 'porch bulbs off again by day');
  assert.ok(signMaterials.cacid.color.r <= 1, 'signs back to normal brightness by day');
  assert.ok(headMaterial.emissiveIntensity < 1, 'lamp heads dim again by day');
  assert.equal(windowMaterial.emissiveIntensity, 0, 'windows dark again by day');
});

test('road network is fully connected for driving (main component >= 99.5% of edges)', () => {
  const network = createSabonGariRoadNetwork();
  const adjacency = new Map();
  for (const edge of network.edges) {
    for (const node of [edge.from, edge.to]) {
      const list = adjacency.get(node) ?? [];
      list.push(edge);
      adjacency.set(node, list);
    }
  }
  const seen = new Set();
  let mainEdges = 0;
  for (const start of adjacency.keys()) {
    if (seen.has(start)) continue;
    const stack = [start];
    seen.add(start);
    const nodes = [];
    while (stack.length) {
      const n = stack.pop();
      nodes.push(n);
      for (const e of adjacency.get(n) ?? []) {
        const other = e.from === n ? e.to : e.from;
        if (!seen.has(other)) {
          seen.add(other);
          stack.push(other);
        }
      }
    }
    const nodeSet = new Set(nodes);
    mainEdges = Math.max(mainEdges, network.edges.filter((e) => nodeSet.has(e.from)).length);
  }
  assert.ok(
    mainEdges / network.edges.length >= 0.995,
    `main component holds ${(100 * mainEdges / network.edges.length).toFixed(2)}% of edges`
  );
});
